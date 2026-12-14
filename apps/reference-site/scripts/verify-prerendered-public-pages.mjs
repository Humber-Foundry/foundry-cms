import { readFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const appRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
// Node runs this file without the TypeScript loader. Match ADR-0016's root slug.
export const homePageSlug = "";

export async function readPublishedDefinition(root) {
  return JSON.parse(
    await readFile(join(root, "foundry/published-site.json"), "utf8"),
  );
}

/**
 * The language settings of a site with one language. It matches
 * `singleLanguageSite` in `src/site-languages.ts`. Node runs this file
 * without the TypeScript loader, so it holds its own copy.
 * `verify-prerendered-public-pages.test.mjs` checks that the two agree.
 * See ADR-0053.
 */
const singleLanguageSite = Object.freeze({
  default: "en",
  available: Object.freeze(["en"]),
  addressMode: "single",
});

/**
 * The language settings of the published site, from `site.languages`. A file
 * stored before schema 1.8.0 has none. The 1.8.0 projection gives such a site
 * one language, so this does too. This file reads the stored file, not the
 * projected one, because an installation runs it with no access to the
 * projection module (ADR-0053).
 */
export function publishedSiteLanguages(definition) {
  return definition?.site?.languages ?? singleLanguageSite;
}

/**
 * Each page shown in `language`, home page included, with its id and its web
 * address in that language. The web address of a page below the home page
 * is its translated web address, else its stored one (spec #291 decision 4).
 * The home page keeps the empty slug. The prerender check and the sitemap
 * list these (ADR-0062). This is the rule of `languageView` in
 * `@humber-foundry/site-definition`. Node runs this file without the
 * TypeScript loader, so it holds its own copy, and
 * `verify-prerendered-public-pages.test.mjs` checks that the two agree.
 */
export function languagePages(definition, languages, language) {
  return (definition.pages ?? [])
    .filter((page) => page.languages === undefined || page.languages.includes(language))
    .map((page) => ({
      id: page.id,
      slug:
        language === languages.default || page.slug === homePageSlug
          ? page.slug
          : page.translations?.[language]?.[`${page.id}.slug`]?.value ?? page.slug,
    }));
}

/**
 * The address of one page in one language: `/<lang>/` for the home page,
 * else `/<lang>/<slug>`. It matches `languagePagePath` in
 * `src/public-language.ts`. `copy-static-public-pages.test.mjs` checks that
 * the sitemap alternates agree with the app's `hreflang` links.
 */
export function languagePagePath(language, slug) {
  return slug === homePageSlug ? `/${language}/` : `/${language}/${slug}`;
}

function languagePageSlugs(definition, languages, language) {
  return languagePages(definition, languages, language)
    .map(({ slug }) => slug)
    .filter((slug) => slug !== homePageSlug);
}

/**
 * Each public HTML file: `source` is the file Next.js writes under
 * `.next/server/app`, and `target` is the static asset path a visitor asks
 * for (ADR-0051). The home page and the post list come first.
 *
 * In `prefixed` mode Next.js writes `/<lang>` as `<lang>.html`. It is served
 * from `<lang>/index.html`, so the address is `/<lang>/` and `/<lang>`
 * redirects to it (ADR-0053). Each other page shown in a language is served
 * at `/<lang>/<slug>` from `<lang>/<slug>.html`, with its web address in that
 * language (ADR-0061). `/` is the language chooser.
 */
export function publicHtmlFiles(definition, languages) {
  const files = [
    { source: "index.html", target: "index.html" },
    { source: "blog.html", target: "blog.html" },
  ];
  if (languages.addressMode === "prefixed") {
    for (const language of languages.available) {
      files.push({ source: `${language}.html`, target: `${language}/index.html` });
      for (const slug of languagePageSlugs(definition, languages, language)) {
        const path = `${language}/${slug}.html`;
        files.push({ source: path, target: path });
      }
    }
  } else {
    for (const page of definition.pages ?? []) {
      if (page.slug !== homePageSlug) {
        const path = page.slug === "index" ? "index/index.html" : `${page.slug}.html`;
        files.push({ source: path, target: path });
      }
    }
  }
  for (const post of definition.blog?.posts ?? []) {
    if (post.targetVisibility === "public") {
      const path = `blog/${post.slug}.html`;
      files.push({ source: path, target: path });
    }
  }
  return files;
}

export async function verifyPrerenderedPublicPages(root, languages) {
  const definition = await readPublishedDefinition(root);
  const files = publicHtmlFiles(
    definition,
    languages ?? publishedSiteLanguages(definition),
  );
  for (const { source } of files) {
    try {
      const html = await stat(join(root, ".next/server/app", source));
      if (!html.isFile() || html.size === 0) {
        throw new Error("empty or not a file");
      }
    } catch {
      throw new Error(`Missing prerendered public HTML: ${source}`);
    }
  }
  return files.length;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const count = await verifyPrerenderedPublicPages(appRoot);
  console.log(`Verified ${count} prerendered public HTML files.`);
}

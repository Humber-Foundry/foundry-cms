import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  homePage,
  referenceSiteDefinition,
  RICH_TEXT_VERSION,
  setTranslation,
  siteDefinitionMediaAssetIds,
} from "@humber-foundry/site-definition";
import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";

import { languageAlternatePaths } from "../src/public-language.ts";
import {
  aboutPageId,
  teamPageId,
  twoLanguageSite,
} from "../src/test-support/two-language-site.ts";
import {
  builtPublishedPhotoList,
  copyStaticPublicPages,
  maximumStaticFiles,
} from "./copy-static-public-pages.mjs";

const roots = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const builtFiles = [
  "index.html",
  "about.html",
  "contact.html",
  "blog.html",
  "blog/first-post.html",
  "_not-found.html",
];

async function fixture({
  pages = [{ slug: "" }, { slug: "about" }, { slug: "contact" }],
  posts = [
    { slug: "first-post", targetVisibility: "public" },
    { slug: "draft-post", targetVisibility: "unpublished" },
  ],
  files = builtFiles,
  html = {},
  photos = [],
} = {}) {
  const root = await mkdtemp(join(tmpdir(), "foundry-static-"));
  roots.push(root);
  await mkdir(join(root, "foundry"));
  await mkdir(join(root, ".next/server/app/blog"), { recursive: true });
  await mkdir(join(root, ".open-next/assets/_next"), { recursive: true });
  await writeFile(
    join(root, "foundry/published-site.json"),
    JSON.stringify({ site: { id: "site_fixture", canonicalOrigin: "https://example.org" }, pages, blog: { posts } }),
  );
  for (const path of files) {
    await mkdir(join(root, ".next/server/app", path, ".."), { recursive: true });
    await writeFile(join(root, ".next/server/app", path), html[path] ?? `<html>${path}</html>`);
  }
  await publishPhotos(root, photos);
  return root;
}

/**
 * Writes the published photo list as the build prerenders it. The real list
 * comes from `siteDefinitionMediaAssetIds`, which media-references.test.ts
 * tests. Here each test gives the list by hand.
 */
async function publishPhotos(root, ids) {
  const path = join(root, ".next/server/app", builtPublishedPhotoList);
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, JSON.stringify(ids));
}

function asset(root, path) {
  return readFile(join(root, ".open-next/assets", path), "utf8");
}

function flightScripts(...chunks) {
  return chunks.map((chunk) => `<script>self.__next_f.push(${JSON.stringify([1, chunk])})</script>`).join("");
}

function embeddedFlight(html) {
  const chunks = [...html.matchAll(/self\.__next_f\.push\((\[[\s\S]*?\])\)/gu)].map((match) => {
    const [kind, value] = JSON.parse(match[1]);
    return kind === 3 ? Buffer.from(value, "base64") : Buffer.from(value);
  });
  return Buffer.concat(chunks).toString("utf8");
}

describe("static public output", () => {
  it("writes a sitemap and robots file from published routes and revision dates", async () => {
    const root = await fixture({
      pages: [{ id: "page_home", slug: "" }, { id: "page_about", slug: "about" }],
      posts: [
        { id: "00000000-0000-4000-8000-000000000001", slug: "first-post", targetVisibility: "public" },
        { id: "00000000-0000-4000-8000-000000000002", slug: "draft-post", targetVisibility: "unpublished" },
      ],
    });
    await writeFile(join(root, "foundry/published-dates.json"), JSON.stringify({
      version: 1,
      pages: { page_home: "2026-12-01" },
      posts: { "00000000-0000-4000-8000-000000000001": "2026-12-03" },
    }));
    await copyStaticPublicPages(root);
    const sitemap = await asset(root, "sitemap.xml");
    expect(sitemap).toContain("<loc>https://example.org/</loc><lastmod>2026-12-01</lastmod>");
    expect(sitemap).toContain("<loc>https://example.org/about</loc></url>");
    expect(sitemap).toContain("<loc>https://example.org/blog/first-post</loc><lastmod>2026-12-03</lastmod>");
    expect(sitemap).not.toContain("draft-post");
    expect(sitemap).not.toMatch(/\/(?:dash|api|__foundry)/u);
    expect(await asset(root, "robots.txt")).toBe(
      "User-agent: *\nDisallow: /dash\nDisallow: /api\nDisallow: /__foundry\nSitemap: https://example.org/sitemap.xml\n",
    );
  });

  it("keeps the sitemap of a single-language site free of language alternates", async () => {
    const root = await fixture({ pages: [{ id: "page_home", slug: "" }, { id: "page_about", slug: "about" }], posts: [] });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await copyStaticPublicPages(root, { languages: { default: "en", available: ["en", "fr"], addressMode: "single" } });
    expect(await asset(root, "sitemap.xml")).toBe(
      '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
        "<url><loc>https://example.org/</loc></url><url><loc>https://example.org/about</loc></url></urlset>\n",
    );
  });

  describe("the sitemap of a prefixed site", () => {
    const postId = "00000000-0000-4000-8000-000000000001";
    const englishPostId = "00000000-0000-4000-8000-000000000002";
    const origin = "https://example.org";

    /** The two-language fixture of #296, built as the static copy step sees it. */
    async function prefixedSite() {
      const definition = twoLanguageSite();
      const published = {
        ...definition,
        site: { ...definition.site, canonicalOrigin: origin },
        blog: {
          posts: [
            {
              id: postId,
              slug: "first-post",
              targetVisibility: "public",
              translations: { fr: { [`${postId}.slug`]: { value: "premier-article", basis: "first-post" } } },
            },
            { id: englishPostId, slug: "english-only", targetVisibility: "public", languages: ["en"] },
          ],
        },
      };
      const root = await fixture({
        files: [
          "index.html", "_not-found.html",
          "en.html", "en/about.html", "en/team.html", "fr.html", "fr/a-propos.html",
          "en/blog.html", "en/blog/first-post.html", "en/blog/english-only.html",
          "fr/blog.html", "fr/blog/premier-article.html",
        ],
      });
      await writeFile(join(root, "foundry/published-site.json"), JSON.stringify(published));
      await writeFile(join(root, "foundry/published-dates.json"), JSON.stringify({
        version: 1,
        pages: { [aboutPageId]: "2026-12-02", page_home: "2026-12-01" },
        posts: { [postId]: "2026-12-03" },
      }));
      const written = await copyStaticPublicPages(root);
      return { written, sitemap: await asset(root, "sitemap.xml") };
    }

    /** Each `<url>` of the sitemap: its address, its date and its alternates. */
    function entries(sitemap) {
      return [...sitemap.matchAll(/<url>([\s\S]*?)<\/url>/gu)].map(([, body]) => ({
        loc: body.match(/<loc>([^<]*)<\/loc>/u)[1],
        lastmod: body.match(/<lastmod>([^<]*)<\/lastmod>/u)?.[1],
        alternates: Object.fromEntries(
          [...body.matchAll(/<xhtml:link rel="alternate" hreflang="([^"]+)" href="([^"]+)"\/>/gu)]
            .map(([, language, href]) => [language, href]),
        ),
      }));
    }

    /** The static file Cloudflare serves for one address (ADR-0051, ADR-0061). */
    function servedFile(loc) {
      const path = new URL(loc).pathname;
      if (path.endsWith("/")) return `${path.slice(1)}index.html`;
      return `${path.slice(1)}.html`;
    }

    it("lists the chooser, then each page once per language it is shown in, then the posts", async () => {
      const { sitemap } = await prefixedSite();
      expect(sitemap).toContain('xmlns:xhtml="http://www.w3.org/1999/xhtml"');
      expect(entries(sitemap).map(({ loc }) => loc)).toEqual([
        `${origin}/`,
        `${origin}/en/`,
        `${origin}/en/about`,
        `${origin}/en/team`,
        `${origin}/fr/`,
        `${origin}/fr/a-propos`,
        `${origin}/en/blog/first-post`,
        `${origin}/en/blog/english-only`,
        `${origin}/fr/blog/premier-article`,
      ]);
    });

    it("lists only addresses that the static copy step writes as files", async () => {
      const { written, sitemap } = await prefixedSite();
      for (const { loc } of entries(sitemap)) {
        expect(written, loc).toContain(servedFile(loc));
      }
    });

    it("gives each page entry its alternates in every language that shows it, plus x-default", async () => {
      const found = entries((await prefixedSite()).sitemap);
      const about = { en: `${origin}/en/about`, fr: `${origin}/fr/a-propos`, "x-default": `${origin}/` };
      expect(found.find(({ loc }) => loc === `${origin}/en/about`)).toEqual({ loc: `${origin}/en/about`, lastmod: "2026-12-02", alternates: about });
      expect(found.find(({ loc }) => loc === `${origin}/fr/a-propos`)).toEqual({ loc: `${origin}/fr/a-propos`, lastmod: "2026-12-02", alternates: about });
      const home = { en: `${origin}/en/`, fr: `${origin}/fr/`, "x-default": `${origin}/` };
      for (const loc of [`${origin}/`, `${origin}/en/`, `${origin}/fr/`]) {
        expect(found.find((entry) => entry.loc === loc)).toEqual({ loc, lastmod: "2026-12-01", alternates: home });
      }
    });

    it("gives each page the same alternates as the hreflang links of its head", async () => {
      const found = entries((await prefixedSite()).sitemap);
      const definition = twoLanguageSite();
      for (const page of definition.pages) {
        const expected = Object.fromEntries(
          Object.entries(languageAlternatePaths(definition, page.id))
            .map(([language, path]) => [language, `${origin}${path}`]),
        );
        const own = found.filter(({ alternates }) => alternates.en === expected.en && alternates.fr === expected.fr);
        expect(own.length, page.id).toBeGreaterThan(0);
        for (const entry of own) expect(entry.alternates, page.id).toEqual(expected);
      }
    });

    it("gives a page hidden in a language no entry and no alternate in it", async () => {
      const found = entries((await prefixedSite()).sitemap);
      expect(found.map(({ loc }) => loc)).not.toContain(`${origin}/fr/team`);
      expect(found.find(({ loc }) => loc === `${origin}/en/team`).alternates).toEqual({
        en: `${origin}/en/team`,
        "x-default": `${origin}/`,
      });
      expect(teamPageId).toBe("page_team");
    });

    it("lists each post once per language it is shown in, with its alternates in each of them (#302)", async () => {
      const found = entries((await prefixedSite()).sitemap);
      const firstPost = {
        en: `${origin}/en/blog/first-post`,
        fr: `${origin}/fr/blog/premier-article`,
        "x-default": `${origin}/`,
      };
      for (const loc of [firstPost.en, firstPost.fr]) {
        expect(found.find((entry) => entry.loc === loc)).toEqual({ loc, lastmod: "2026-12-03", alternates: firstPost });
      }
      expect(found.find(({ loc }) => loc === `${origin}/en/blog/english-only`).alternates).toEqual({
        en: `${origin}/en/blog/english-only`,
        "x-default": `${origin}/`,
      });
      expect(found.map(({ loc }) => loc)).not.toContain(`${origin}/blog/first-post`);
    });
  });

  it("omits lastmod and warns once when an older installation has no dates file", async () => {
    const root = await fixture();
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    await copyStaticPublicPages(root);
    expect(await asset(root, "sitemap.xml")).toContain("<loc>https://example.org/about</loc>");
    expect(await asset(root, "sitemap.xml")).not.toContain("<lastmod>");
    expect(warning).toHaveBeenCalledExactlyOnceWith(
      "Published dates file is missing; sitemap entries will omit lastmod.",
    );
  });

  it("rejects a malformed present dates file before writing public assets", async () => {
    for (const dates of [
      { version: 1, pages: [], posts: {} },
      { version: 1, pages: { page_unused: "2026-99-99" }, posts: {} },
      { version: 1, pages: {}, posts: { invalid_id: "2026-12-01" } },
    ]) {
      const root = await fixture();
      await writeFile(join(root, "foundry/published-dates.json"), JSON.stringify(dates));
      await expect(copyStaticPublicPages(root)).rejects.toThrow("Invalid published dates file");
      await expect(asset(root, "sitemap.xml")).rejects.toThrow();
    }
  });

  it("accepts the final file count at the limit and rejects one over before writing", async () => {
    expect(maximumStaticFiles).toBe(20_000);
    const atLimit = await fixture({ pages: [{ slug: "" }], posts: [], files: ["index.html", "blog.html", "_not-found.html"] });
    await expect(copyStaticPublicPages(atLimit, { staticFileLimit: 5 })).resolves.toEqual([
      "index.html", "blog.html", "404.html", "sitemap.xml", "robots.txt",
    ]);
    const overLimit = await fixture({ pages: [{ slug: "" }], posts: [], files: ["index.html", "blog.html", "_not-found.html"] });
    await writeFile(join(overLimit, ".open-next/assets/existing.txt"), "existing");
    await expect(copyStaticPublicPages(overLimit, { staticFileLimit: 5 })).rejects.toThrow(/static asset count.*5 files/iu);
    expect(await asset(overLimit, "existing.txt")).toBe("existing");
    await expect(asset(overLimit, "index.html")).rejects.toThrow();
    await expect(asset(overLimit, "404.html")).rejects.toThrow();
  });

  it("removes a photo no longer published while preserving other media files", async () => {
    const root = await fixture({
      pages: [{ slug: "", sections: [{ imageSrc: "/api/media/asset_old" }] }],
      posts: [],
      files: ["index.html", "blog.html", "_not-found.html"],
      photos: ["asset_old"],
    });
    await copyStaticPublicPages(root, {
      readPhoto: async () => Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]),
    });
    expect(await readFile(join(root, ".open-next/assets/media/asset_old.jpg"))).toHaveLength(4);
    await writeFile(join(root, ".open-next/assets/media/client-photo.jpg"), "client-owned");
    await writeFile(join(root, ".open-next/assets/media/asset_client.jpg"), "also client-owned");
    await writeFile(join(root, "foundry/published-site.json"), JSON.stringify({
      site: { id: "site_fixture", canonicalOrigin: "https://example.org" },
      pages: [{ slug: "", sections: [] }],
      blog: { posts: [] },
    }));
    await publishPhotos(root, []);

    await expect(copyStaticPublicPages(root, { staticFileLimit: 7, environment: {} })).resolves.toEqual([
      "index.html", "blog.html", "404.html", "sitemap.xml", "robots.txt",
    ]);
    await expect(asset(root, "media/asset_old.jpg")).rejects.toThrow();
    expect(await asset(root, "media/client-photo.jpg")).toBe("client-owned");
    expect(await asset(root, "media/asset_client.jpg")).toBe("also client-owned");
  });

  it("copies a published photo and rewrites both HTML and embedded RSC URLs", async () => {
    const root = await fixture({
      pages: [{ slug: "" }, { slug: "about", sections: [{ imageSrc: "/api/media/asset_hero" }] }, { slug: "contact" }],
      html: {
        "about.html": '<img src="/api/media/asset_hero"><meta property="og:image" content="https://example.org/api/media/asset_hero">' + flightScripts('0:["$","img",null,{"src":"/api/media/asset_hero"}]\n'),
      },
      photos: ["asset_hero"],
    });
    const bytes = Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]);
    const reads = [];

    await copyStaticPublicPages(root, { readPhoto: async (id) => { reads.push(id); return bytes; } });

    expect(reads).toEqual(["asset_hero"]);
    expect(await asset(root, "about.html")).toContain('<img src="/media/asset_hero.jpg"><meta property="og:image" content="https://example.org/media/asset_hero.jpg">');
    expect(embeddedFlight(await asset(root, "about.html"))).toContain('"src":"/media/asset_hero.jpg"');
    expect(await readFile(join(root, ".open-next/assets/media/asset_hero.jpg"))).toEqual(Buffer.from(bytes));
  });

  it("preserves external URLs, links, and prose containing a gallery path", async () => {
    const root = await fixture({
      pages: [{ slug: "", sections: [{ imageSrc: "/api/media/asset_hero" }] }],
      html: { "index.html": '<img src="/api/media/asset_hero"><img src="https://other.example/api/media/asset_hero"><a href="/api/media/asset_hero">photo link</a><p>See /api/media/asset_hero here.</p>' + flightScripts('0:["$","div",null,{"src":"/api/media/asset_hero","href":"/api/media/asset_hero","children":"See /api/media/asset_hero here.","external":{"src":"https://other.example/api/media/asset_hero"}}]\n') },
      photos: ["asset_hero"],
    });
    await copyStaticPublicPages(root, { readPhoto: async () => Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]) });
    const html = await asset(root, "index.html");
    expect(html).toContain('<img src="/media/asset_hero.jpg">');
    expect(html).toContain('<img src="https://other.example/api/media/asset_hero">');
    expect(html).toContain('<a href="/api/media/asset_hero">');
    expect(html).toContain('<p>See /api/media/asset_hero here.</p>');
    const flight = embeddedFlight(html);
    expect(flight).toContain('"src":"/media/asset_hero.jpg"');
    expect(flight).toContain('"href":"/api/media/asset_hero"');
    expect(flight).toContain('"children":"See /api/media/asset_hero here."');
    expect(flight).toContain('"src":"https://other.example/api/media/asset_hero"');
  });

  it("requires no R2 credential when published HTML has no photos", async () => {
    const root = await fixture();
    await expect(copyStaticPublicPages(root)).resolves.toContain("404.html");
  });

  it("clearly fails before writing assets when a published photo has no credential", async () => {
    const root = await fixture({ pages: [{ slug: "", media: [{ asset: { assetId: "asset_hero", contentType: "image/jpeg" } }] }], html: { "index.html": '<img src="/api/media/asset_hero">' }, photos: ["asset_hero"] });
    await expect(copyStaticPublicPages(root, { environment: {} })).rejects.toThrow(/R2.*credential/i);
    await expect(asset(root, "index.html")).rejects.toThrow();
  });

  it("reads only the published source object with the configured R2 credential", async () => {
    const root = await fixture({ pages: [{ slug: "", sections: [{ imageSrc: "/api/media/asset_hero" }] }], photos: ["asset_hero"] });
    await writeFile(join(root, "wrangler.jsonc"), '{ "r2_buckets": [{ "binding": "FOUNDRY_MEDIA", "bucket_name": "site-photos" }] }');
    const fetchPhoto = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(
      Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]),
      { headers: { "content-type": "image/jpeg" } },
    ));

    await copyStaticPublicPages(root, { environment: {
      CLOUDFLARE_ACCOUNT_ID: "account123",
      FOUNDRY_R2_ACCESS_KEY_ID: "read-key",
      FOUNDRY_R2_SECRET_ACCESS_KEY: "read-secret",
    } });

    expect(fetchPhoto).toHaveBeenCalledOnce();
    expect(fetchPhoto.mock.calls[0][0]).toBe("https://account123.r2.cloudflarestorage.com/site-photos/media/site_fixture/asset_hero/source");
    expect(fetchPhoto.mock.calls[0][1].headers.authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=read-key\//u);
    expect(await asset(root, "index.html")).toBe("<html>index.html</html>");
  });

  it("does not copy an unpublished post's photo", async () => {
    const root = await fixture({
      posts: [{ slug: "draft-post", targetVisibility: "unpublished", mainImage: { url: "/api/media/asset_draft" } }],
      files: builtFiles.filter((path) => path !== "blog/first-post.html"),
      html: { "blog/draft-post.html": '<img src="/api/media/asset_draft">' },
    });
    await expect(copyStaticPublicPages(root)).resolves.toContain("404.html");
    await expect(asset(root, "blog/draft-post.html")).rejects.toThrow();
  });

  it("copies every photo in the published photo list, even one absent from HTML", async () => {
    const root = await fixture({ pages: [{ slug: "", sections: [{ imageSrc: "/api/media/asset_card" }] }], photos: ["asset_card"] });
    const reads = [];
    await copyStaticPublicPages(root, { readPhoto: async (id) => { reads.push(id); return Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]); } });
    expect(reads).toEqual(["asset_card"]);
    expect(await readFile(join(root, ".open-next/assets/media/asset_card.jpg"))).toHaveLength(4);
  });

  it("copies no photo that the published photo list leaves out", async () => {
    const root = await fixture({
      pages: [{ slug: "", seo: { shareImage: { url: "/api/media/asset_home_seo" } } }],
      html: { "index.html": '<img src="/api/media/asset_home_seo">' },
    });
    await expect(copyStaticPublicPages(root, { environment: {} })).resolves.toContain("404.html");
    await expect(asset(root, "media/asset_home_seo.jpg")).rejects.toThrow();
  });

  it("copies a public post photo and leaves unpublished post photos out", async () => {
    const root = await fixture({
      posts: [
        { slug: "first-post", targetVisibility: "public", mainImage: { url: "/api/media/asset_post" } },
        { slug: "draft-post", targetVisibility: "unpublished", mainImage: { url: "/api/media/asset_draft" } },
      ],
      html: { "blog/first-post.html": '<img src="/api/media/asset_post">' },
      photos: ["asset_post"],
    });
    const reads = [];
    await copyStaticPublicPages(root, { readPhoto: async (id) => { reads.push(id); return Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]); } });
    expect(reads).toEqual(["asset_post"]);
    expect(await asset(root, "blog/first-post.html")).toContain('src="/media/asset_post.jpg"');
  });

  it("fails before copying HTML when a published photo exceeds 25 MiB", async () => {
    const root = await fixture({ pages: [{ slug: "", sections: [{ imageSrc: "/api/media/asset_large" }] }], photos: ["asset_large"] });
    const bytes = new Uint8Array(25 * 1024 * 1024 + 1);
    bytes.set([0xff, 0xd8, 0xff]);
    await expect(copyStaticPublicPages(root, { readPhoto: async () => bytes })).rejects.toThrow(/asset_large.*25 MiB/u);
    await expect(asset(root, "index.html")).rejects.toThrow();
  });

  it("fails when R2 metadata disagrees with the source photo format", async () => {
    const root = await fixture({ pages: [{ slug: "", sections: [{ imageSrc: "/api/media/asset_wrong_type" }] }], photos: ["asset_wrong_type"] });
    await expect(copyStaticPublicPages(root, {
      readPhoto: async () => ({ bytes: Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]), contentType: "image/png" }),
    })).rejects.toThrow(/asset_wrong_type.*content type/u);
    await expect(asset(root, "index.html")).rejects.toThrow();
  });

  it("does not let a shorter asset id change a longer id, including embedded RSC", async () => {
    const root = await fixture({
      pages: [{ slug: "", sections: [{ first: "/api/media/asset_a", second: "/api/media/asset_ab" }] }],
      html: { "index.html": '<img src="/api/media/asset_ab">' + flightScripts('0:["$","img",null,{"src":"/api/me', 'dia/asset_a"}]\n'),
        "_not-found.html": '<img src="/api/media/asset_a">' },
      photos: ["asset_a", "asset_ab"],
    });
    await copyStaticPublicPages(root, { readPhoto: async () => Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]) });
    expect(await asset(root, "index.html")).toContain('src="/media/asset_ab.jpg"');
    expect(embeddedFlight(await asset(root, "index.html"))).toContain('"src":"/media/asset_a.jpg"');
    expect(await asset(root, "404.html")).toContain('src="/media/asset_a.jpg"');
  });

  it("updates Flight text-row byte lengths after rewriting a photo URL", async () => {
    const original = "/api/media/asset_photo";
    const row = `0:T${Buffer.byteLength(original).toString(16)},${original}1:["done"]\n`;
    const root = await fixture({
      pages: [{ slug: "", sections: [{ imageSrc: original }] }],
      html: { "index.html": flightScripts(row.slice(0, 12), row.slice(12)) },
      photos: ["asset_photo"],
    });
    await copyStaticPublicPages(root, { readPhoto: async () => Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]) });
    const result = embeddedFlight(await asset(root, "index.html"));
    expect(result).toBe(`0:T${Buffer.byteLength("/media/asset_photo.jpg").toString(16)},/media/asset_photo.jpg1:["done"]\n`);
  });

  it("rewrites a URI-encoded asset id on a site with a legacy home", async () => {
    const root = await fixture({ pages: [], html: { "index.html": '<img src="/api/media/asset_%61">' }, photos: ["asset_a"] });
    await writeFile(join(root, "foundry/published-site.json"), JSON.stringify({
      site: { id: "site_fixture" },
      home: { sections: [{ imageSrc: "/api/media/asset_%61" }] },
      blog: { posts: [] },
    }));
    const reads = [];
    await copyStaticPublicPages(root, { readPhoto: async (id) => { reads.push(id); return Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]); } });
    expect(reads).toEqual(["asset_a"]);
    expect(await asset(root, "index.html")).toContain('src="/media/asset_a.jpg"');
  });

  it("copies every published page and public post to its public path", async () => {
    const root = await fixture();

    await expect(copyStaticPublicPages(root)).resolves.toEqual([
      "index.html",
      "blog.html",
      "about.html",
      "contact.html",
      "blog/first-post.html",
      "404.html",
      "sitemap.xml",
      "robots.txt",
    ]);

    expect(await asset(root, "index.html")).toBe("<html>index.html</html>");
    expect(await asset(root, "about.html")).toBe("<html>about.html</html>");
    expect(await asset(root, "blog.html")).toBe("<html>blog.html</html>");
    expect(await asset(root, "blog/first-post.html")).toBe(
      "<html>blog/first-post.html</html>",
    );
    await expect(asset(root, "blog/draft-post.html")).rejects.toThrow();
  });

  it("writes the site's not-found page as 404.html", async () => {
    const root = await fixture();
    await copyStaticPublicPages(root);
    expect(await asset(root, "404.html")).toBe("<html>_not-found.html</html>");
  });

  it("fails when a published page has no HTML file", async () => {
    const root = await fixture({
      files: builtFiles.filter((path) => path !== "contact.html"),
    });
    await expect(copyStaticPublicPages(root)).rejects.toThrow("contact.html");
    await expect(asset(root, "index.html")).rejects.toThrow();
  });

  it("fails when the not-found page has no HTML file", async () => {
    const root = await fixture({
      files: builtFiles.filter((path) => path !== "_not-found.html"),
    });
    await expect(copyStaticPublicPages(root)).rejects.toThrow("_not-found.html");
  });

  it("fails and names the page when a page uses the slug index", async () => {
    const root = await fixture({
      pages: [{ slug: "" }, { slug: "index" }],
      files: [...builtFiles, "index/index.html"],
    });
    await expect(copyStaticPublicPages(root)).rejects.toThrow(
      /page "index".*redirects \/index to \//su,
    );
  });

  it("fails and names the page when a page uses the slug 404", async () => {
    const root = await fixture({
      pages: [{ slug: "" }, { slug: "404" }],
      files: [...builtFiles, "404.html"],
    });
    await expect(copyStaticPublicPages(root)).rejects.toThrow(
      /page "404".*not-found page/su,
    );
  });

  it("fails and names the post when a public post uses the slug index", async () => {
    const root = await fixture({
      posts: [{ slug: "index", targetVisibility: "public" }],
      files: [...builtFiles, "blog/index.html"],
    });
    await expect(copyStaticPublicPages(root)).rejects.toThrow(
      /post "index".*redirects \/blog\/index to \/blog\//su,
    );
  });

  it("copies each language home page to /<lang>/index.html and each page to /<lang>/<slug> in prefixed mode", async () => {
    const root = await fixture({
      pages: [
        { slug: "" },
        {
          id: "page_about",
          slug: "about",
          translations: { fr: { "page_about.slug": { value: "a-propos", basis: "about" } } },
        },
        { id: "page_team", slug: "team", languages: ["en"] },
      ],
      files: [
        "index.html",
        "blog.html",
        "blog/first-post.html",
        "_not-found.html",
        "en.html",
        "en/about.html",
        "en/team.html",
        "en/blog.html",
        "en/blog/first-post.html",
        "fr.html",
        "fr/a-propos.html",
        "fr/blog.html",
        "fr/blog/first-post.html",
      ],
    });
    const prefixed = { default: "en", available: ["en", "fr"], addressMode: "prefixed" };

    await expect(copyStaticPublicPages(root, prefixed)).resolves.toEqual([
      "index.html",
      "en/index.html",
      "en/about.html",
      "en/team.html",
      "en/blog.html",
      "en/blog/first-post.html",
      "fr/index.html",
      "fr/a-propos.html",
      "fr/blog.html",
      "fr/blog/first-post.html",
      "404.html",
      "sitemap.xml",
      "robots.txt",
    ]);
    expect(await asset(root, "en/index.html")).toBe("<html>en.html</html>");
    expect(await asset(root, "fr/index.html")).toBe("<html>fr.html</html>");
    expect(await asset(root, "fr/a-propos.html")).toBe("<html>fr/a-propos.html</html>");
    await expect(asset(root, "about.html")).rejects.toThrow();
    await expect(asset(root, "fr/team.html")).rejects.toThrow();
    // A prefixed site has no /blog (#302), even when Next.js wrote the file.
    await expect(asset(root, "blog.html")).rejects.toThrow();
    await expect(asset(root, "blog/first-post.html")).rejects.toThrow();
  });

  it("fails and writes nothing when a published language page has no HTML file", async () => {
    const root = await fixture({
      pages: [{ slug: "" }, { id: "page_about", slug: "about" }],
      files: ["index.html", "_not-found.html", "en.html", "en/about.html", "en/blog.html", "en/blog/first-post.html", "fr.html"],
    });
    const prefixed = { default: "en", available: ["en", "fr"], addressMode: "prefixed" };
    await expect(copyStaticPublicPages(root, prefixed)).rejects.toThrow(
      "Missing prerendered public HTML: fr/about.html",
    );
    await expect(asset(root, "en/about.html")).rejects.toThrow();
  });

  it("rewrites a published photo in each prefixed language home page", async () => {
    const root = await fixture({
      pages: [{ slug: "", sections: [{ imageSrc: "/api/media/asset_shared" }] }],
      posts: [],
      files: ["index.html", "en.html", "en/blog.html", "fr.html", "fr/blog.html", "_not-found.html"],
      html: {
        "en.html": '<img src="/api/media/asset_shared">',
        "fr.html": '<img src="/api/media/asset_shared">',
      },
      photos: ["asset_shared"],
    });
    const languages = { default: "en", available: ["en", "fr"], addressMode: "prefixed" };
    const readPhoto = vi.fn(async () => Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]));

    await expect(copyStaticPublicPages(root, { languages, readPhoto })).resolves.toContain("fr/index.html");

    expect(readPhoto).toHaveBeenCalledOnce();
    expect(await asset(root, "en/index.html")).toContain('src="/media/asset_shared.jpg"');
    expect(await asset(root, "fr/index.html")).toContain('src="/media/asset_shared.jpg"');
    expect(await readFile(join(root, ".open-next/assets/media/asset_shared.jpg"))).toHaveLength(4);
  });

  it("fails and writes nothing when a language home page has no HTML file", async () => {
    const root = await fixture({
      pages: [{ slug: "" }],
      files: [...builtFiles, "en.html", "en/blog.html", "en/blog/first-post.html"],
    });
    const prefixed = { default: "en", available: ["en", "fr"], addressMode: "prefixed" };
    await expect(copyStaticPublicPages(root, prefixed)).rejects.toThrow("fr.html");
    await expect(asset(root, "en/index.html")).rejects.toThrow();
  });

  it("fails and names the post when its web address in a language is index", async () => {
    const root = await fixture({
      posts: [
        {
          id: "post_one",
          slug: "first-post",
          targetVisibility: "public",
          translations: { fr: { "post_one.slug": { value: "index", basis: "first-post" } } },
        },
      ],
      files: ["index.html", "_not-found.html", "en.html", "en/blog.html", "en/blog/first-post.html", "fr.html", "fr/blog.html", "fr/blog/index.html"],
    });
    const prefixed = { default: "en", available: ["en", "fr"], addressMode: "prefixed" };
    await expect(copyStaticPublicPages(root, prefixed)).rejects.toThrow(
      /post "index".*redirects \/fr\/blog\/index to \/fr\/blog\//su,
    );
  });

  it("allows an unpublished post with the slug index", async () => {
    const root = await fixture({
      posts: [{ slug: "index", targetVisibility: "unpublished" }],
      files: builtFiles.filter((path) => path !== "blog/first-post.html"),
    });
    await expect(copyStaticPublicPages(root)).resolves.toContain("404.html");
  });
});

describe("responsive photo copies", () => {
  function photo(width, height, { format = "png", orientation } = {}) {
    let image = sharp({ create: { width, height, channels: 3, background: { r: 30, g: 90, b: 160 } } });
    image = format === "jpeg" ? image.jpeg() : image.png();
    if (orientation !== undefined) image = image.withMetadata({ orientation });
    return image.toBuffer().then((buffer) => new Uint8Array(buffer));
  }

  function sourceHash(bytes) {
    return createHash("sha256").update(bytes).digest("hex").slice(0, 16);
  }

  /** The address of a copy: the source hash, the width and the copy's own hash. */
  function copyName(id, source, width, copy) {
    return `${id}-${sourceHash(source)}-${width}-${createHash("sha256").update(copy).digest("hex").slice(0, 8)}.webp`;
  }

  /** The copies written for one photo, as `{ width, name }`, in width order. */
  async function writtenCopies(root, id, source) {
    const prefix = `${id}-${sourceHash(source)}-`;
    const copies = [];
    for (const name of await mediaFiles(root)) {
      if (!name.startsWith(prefix)) continue;
      const width = Number(name.slice(prefix.length).split("-")[0]);
      const copy = await readFile(join(root, ".open-next/assets/media/copies", name));
      expect(name).toBe(copyName(id, source, width, copy));
      copies.push({ width, name });
    }
    return copies.sort((a, b) => a.width - b.width);
  }

  const pictureHtml =
    '<picture style="display:contents"><source srcSet="/api/media/asset_hero" sizes="100vw"/>' +
    '<img src="/api/media/asset_hero" alt="" loading="lazy" decoding="async"/></picture>';
  const pictureFlight =
    '0:["$","picture",null,{"style":{"display":"contents"},"children":[["$","source",null,{"srcSet":"/api/media/asset_hero","sizes":"100vw"}],' +
    '["$","img",null,{"src":"/api/media/asset_hero","alt":"","loading":"lazy","decoding":"async"}]]}]\n';

  async function heroFixture() {
    return fixture({
      pages: [{ slug: "", sections: [{ imageSrc: "/api/media/asset_hero" }] }],
      html: { "index.html": pictureHtml + flightScripts(pictureFlight) },
      photos: ["asset_hero"],
    });
  }

  async function mediaFiles(root, directory = "media/copies") {
    try {
      return (await readdir(join(root, ".open-next/assets", directory))).sort();
    } catch (error) {
      if (error?.code === "ENOENT") return [];
      throw error;
    }
  }

  it("writes WebP copies at fixed widths below the source width, named by the source and copy hashes", async () => {
    const root = await heroFixture();
    const bytes = await photo(2000, 1000);

    const written = await copyStaticPublicPages(root, { readPhoto: async () => bytes });

    const copies = await writtenCopies(root, "asset_hero", bytes);
    expect(copies.map((copy) => copy.width)).toEqual([480, 960, 1440, 1920]);
    const names = copies.map((copy) => copy.name);
    expect(await mediaFiles(root)).toEqual([...names].sort());
    expect(written).toEqual(expect.arrayContaining(names.map((name) => `media/copies/${name}`)));
    for (const [index, width] of [480, 960, 1440, 1920].entries()) {
      const copy = await sharp(await readFile(join(root, ".open-next/assets/media/copies", names[index]))).metadata();
      expect(copy).toMatchObject({ format: "webp", width, height: width / 2 });
    }
    expect(await readFile(join(root, ".open-next/assets/media/asset_hero.png"))).toEqual(Buffer.from(bytes));
  });

  it("lists the copies in the picture source and gives the photo its real width and height", async () => {
    const root = await heroFixture();
    const bytes = await photo(2000, 1000);

    await copyStaticPublicPages(root, { readPhoto: async () => bytes });

    const srcset = (await writtenCopies(root, "asset_hero", bytes))
      .map(({ width, name }) => `/media/copies/${name} ${width}w`)
      .join(", ");

    const html = await asset(root, "index.html");
    expect(html).toContain(`<source srcSet="${srcset}" sizes="100vw" type="image/webp"/>`);
    expect(html).toContain('<img src="/media/asset_hero.png" alt="" loading="lazy" decoding="async" width="2000" height="1000"/>');
    const flight = embeddedFlight(html);
    expect(flight).toContain(`{"srcSet":"${srcset}","sizes":"100vw","type":"image/webp"}`);
    expect(flight).toContain('{"src":"/media/asset_hero.png","alt":"","loading":"lazy","decoding":"async","width":2000,"height":1000}');
  });

  it("makes one full-size copy of a photo narrower than the smallest width", async () => {
    const root = await heroFixture();
    const bytes = await photo(300, 200);

    await copyStaticPublicPages(root, { readPhoto: async () => bytes });

    const copies = await writtenCopies(root, "asset_hero", bytes);
    expect(copies.map((copy) => copy.width)).toEqual([300]);
    expect(await mediaFiles(root)).toEqual([copies[0].name]);
    expect(embeddedFlight(await asset(root, "index.html"))).toContain('"width":300,"height":200');
  });

  it("uses the displayed size of a photo the camera stored turned on its side", async () => {
    const root = await heroFixture();
    const bytes = await photo(600, 300, { format: "jpeg", orientation: 6 });

    await copyStaticPublicPages(root, { readPhoto: async () => bytes });

    expect(await asset(root, "index.html")).toContain('width="300" height="600"');
    const [copy] = await mediaFiles(root);
    expect((await writtenCopies(root, "asset_hero", bytes)).map((written) => written.name)).toEqual([copy]);
    expect(copy).toMatch(/-300-[0-9a-f]{8}\.webp$/u);
    expect(await sharp(await readFile(join(root, ".open-next/assets/media/copies", copy))).metadata())
      .toMatchObject({ width: 300, height: 600 });
  });

  it("falls back to the original when no copy can be made", async () => {
    const root = await heroFixture();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    await copyStaticPublicPages(root, { readPhoto: async () => Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]) });

    expect(await mediaFiles(root)).toEqual([]);
    const html = await asset(root, "index.html");
    expect(html).toContain('<source srcSet="/media/asset_hero.jpg" sizes="100vw"/>');
    expect(html).toContain('<img src="/media/asset_hero.jpg" alt="" loading="lazy" decoding="async"/>');
    const flight = embeddedFlight(html);
    expect(flight).toContain('{"srcSet":"/media/asset_hero.jpg","sizes":"100vw"}');
    expect(flight).not.toContain("image/webp");
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/asset_hero.*original/u));
  });

  it("keeps the real size of a photo whose copies cannot be made", async () => {
    const root = await heroFixture();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const whole = await photo(1000, 700, { format: "jpeg" });
    const cut = whole.subarray(0, Math.floor(whole.length * 0.8));

    await copyStaticPublicPages(root, { readPhoto: async () => cut });

    expect(await mediaFiles(root)).toEqual([]);
    const html = await asset(root, "index.html");
    expect(html).toContain('<source srcSet="/media/asset_hero.jpg" sizes="100vw"/>');
    expect(html).toContain('width="1000" height="700"');
    expect(embeddedFlight(html)).toContain('"width":1000,"height":700');
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/asset_hero.*original/u));
  });

  it("gives new addresses when the source changes and removes the old copies", async () => {
    const root = await heroFixture();
    const first = await photo(800, 400);
    await copyStaticPublicPages(root, { readPhoto: async () => first });
    const second = await photo(900, 400);
    await writeFile(join(root, ".next/server/app/index.html"), pictureHtml + flightScripts(pictureFlight));

    await copyStaticPublicPages(root, { readPhoto: async () => second });

    expect(sourceHash(first)).not.toBe(sourceHash(second));
    const copies = await writtenCopies(root, "asset_hero", second);
    expect(copies.map((copy) => copy.width)).toEqual([480, 900]);
    expect(await mediaFiles(root)).toEqual(copies.map((copy) => copy.name).sort());
    expect(await asset(root, "index.html")).not.toContain(sourceHash(first));
  });

  it("removes copies of a photo that is no longer published", async () => {
    const root = await heroFixture();
    await copyStaticPublicPages(root, { readPhoto: async () => photo(800, 400) });
    expect(await mediaFiles(root)).toHaveLength(2);
    await writeFile(join(root, "foundry/published-site.json"), JSON.stringify({
      site: { id: "site_fixture", canonicalOrigin: "https://example.org" },
      pages: [{ slug: "" }, { slug: "about" }, { slug: "contact" }],
      blog: { posts: [] },
    }));
    await publishPhotos(root, []);

    await copyStaticPublicPages(root, { environment: {} });

    expect(await mediaFiles(root)).toEqual([]);
  });

  it("makes no copy of a photo that is only on an unpublished post", async () => {
    const root = await fixture({
      posts: [
        { slug: "first-post", targetVisibility: "public", mainImage: { url: "/api/media/asset_post" } },
        { slug: "draft-post", targetVisibility: "unpublished", mainImage: { url: "/api/media/asset_draft" } },
      ],
      photos: ["asset_post"],
    });
    const reads = [];
    const bytes = await photo(600, 300);

    await copyStaticPublicPages(root, { readPhoto: async (id) => { reads.push(id); return bytes; } });

    expect(reads).toEqual(["asset_post"]);
    const copies = await writtenCopies(root, "asset_post", bytes);
    expect(copies.map((copy) => copy.width)).toEqual([480, 600]);
    expect(await mediaFiles(root)).toEqual(copies.map((copy) => copy.name).sort());
  });

  it("reuses a copy from the build cache, and gives other copy bytes a new address", async () => {
    const root = await heroFixture();
    const bytes = await photo(300, 200);
    await copyStaticPublicPages(root, { readPhoto: async () => bytes });
    const [firstCopy] = await writtenCopies(root, "asset_hero", bytes);
    const cache = join(root, ".next/cache/foundry-photo-copies");
    const [cachedName] = await readdir(cache);
    expect(cachedName).toMatch(new RegExp(`^${createHash("sha256").update(bytes).digest("hex")}-300-q80-sharp`, "u"));
    const cachedWebp = await sharp(await photo(300, 200)).webp({ quality: 10 }).toBuffer();
    await writeFile(join(cache, cachedName), cachedWebp);
    await writeFile(join(root, ".next/server/app/index.html"), pictureHtml + flightScripts(pictureFlight));

    await copyStaticPublicPages(root, { readPhoto: async () => bytes });

    // The same source with other copy bytes (as after a new quality or a new
    // encoder) is published at a new address, never at the old one.
    const secondName = copyName("asset_hero", bytes, 300, cachedWebp);
    expect(secondName).not.toBe(firstCopy.name);
    expect(await mediaFiles(root)).toEqual([secondName]);
    expect(await readFile(join(root, `.open-next/assets/media/copies/${secondName}`))).toEqual(cachedWebp);
  });

  it("counts every copy toward the static file limit", async () => {
    const root = await fixture({
      pages: [{ slug: "", sections: [{ imageSrc: "/api/media/asset_hero" }] }],
      posts: [],
      files: ["index.html", "blog.html", "_not-found.html"],
      photos: ["asset_hero"],
    });
    // 3 HTML files + 2 search files + the original + 2 copies = 8 files.
    await expect(copyStaticPublicPages(root, { staticFileLimit: 5, readPhoto: async () => photo(800, 400) }))
      .rejects.toThrow(/static asset count.*5 files/iu);
    await expect(asset(root, "index.html")).rejects.toThrow();
  });

  it("removes the file of a translated photo once no language uses it", async () => {
    // Each list here is what the route builds: siteDefinitionMediaAssetIds of
    // the published site. media-references.test.ts checks that function
    // against hand-written lists.
    const document = (...children) => ({ version: RICH_TEXT_VERSION, type: "document", children });
    const twoLanguages = {
      ...referenceSiteDefinition,
      site: {
        ...referenceSiteDefinition.site,
        languages: { default: "en", available: ["en", "fr"], addressMode: "prefixed" },
      },
      pages: [homePage(referenceSiteDefinition)],
    };
    const withPhoto = setTranslation(twoLanguages, "fr", "section_contact.body", document(
      { type: "image", src: "/api/media/asset_fr", alt: "Photo" },
    ));
    const withoutPhoto = setTranslation(withPhoto, "fr", "section_contact.body", document(
      { type: "paragraph", children: [{ type: "text", text: "Bonjour", marks: [] }] },
    ));
    const readPhoto = async () => Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]);
    const root = await fixture({ photos: [...siteDefinitionMediaAssetIds(withPhoto)].sort() });
    await copyStaticPublicPages(root, { readPhoto });
    expect(await readFile(join(root, ".open-next/assets/media/asset_fr.jpg"))).toHaveLength(4);

    await publishPhotos(root, [...siteDefinitionMediaAssetIds(withoutPhoto)].sort());
    await copyStaticPublicPages(root, { readPhoto });

    await expect(asset(root, "media/asset_fr.jpg")).rejects.toThrow();
  });

  it("stops the build when the published photo list is missing, and removes no photo", async () => {
    const root = await fixture({ photos: ["asset_kept"] });
    await copyStaticPublicPages(root, { readPhoto: async () => Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]) });
    await rm(join(root, ".next/server/app", builtPublishedPhotoList));

    await expect(copyStaticPublicPages(root, { environment: {} })).rejects.toThrow(
      /Missing prerendered published photo list.*published-photos\.json/u,
    );
    expect(await readFile(join(root, ".open-next/assets/media/asset_kept.jpg"))).toHaveLength(4);
  });

  it.each([
    ["not JSON", "[", /not valid JSON/u],
    ["not a list", '{"ids":[]}', /not a list of photo ids/u],
    ["holding a bad id", '["asset_ok","../secret"]', /published-photos\.json\.body has an invalid asset id: \.\.\/secret/u],
  ])("stops the build when the published photo list is %s, and removes no photo", async (_, body, message) => {
    const root = await fixture({ photos: ["asset_kept"] });
    await copyStaticPublicPages(root, { readPhoto: async () => Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]) });
    await writeFile(join(root, ".next/server/app", builtPublishedPhotoList), body);

    await expect(copyStaticPublicPages(root, { environment: {} })).rejects.toThrow(message);
    expect(await readFile(join(root, ".open-next/assets/media/asset_kept.jpg"))).toHaveLength(4);
  });

  it("does not put the published photo list in the static assets", async () => {
    const root = await fixture({ photos: ["asset_hero"] });
    const written = await copyStaticPublicPages(root, { readPhoto: async () => Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]) });

    expect(written.filter((path) => path.includes("__foundry"))).toEqual([]);
    await expect(readdir(join(root, ".open-next/assets/__foundry"))).rejects.toThrow();
  });

  it("serves copies with a long cache time and leaves the original on the default", async () => {
    const headers = await readFile(new URL("../public/_headers", import.meta.url), "utf8");
    expect(headers).toMatch(/^\/media\/copies\/\*\n {2}Cache-Control: public,max-age=31536000,immutable$/mu);
    expect(headers).not.toMatch(/^\/media\/\*$/mu);
  });
});

describe("build scripts", () => {
  const workerBuild =
    "opennextjs-cloudflare build && node scripts/copy-static-public-pages.mjs";

  it("runs the static copy step right after every Worker build", async () => {
    const packageJson = JSON.parse(
      await readFile(new URL("../package.json", import.meta.url), "utf8"),
    );
    const workerBuilds = Object.entries(packageJson.scripts).filter(([, script]) =>
      script.includes("opennextjs-cloudflare build"),
    );
    expect(workerBuilds.map(([name]) => name).sort()).toEqual([
      "cloudflare:build",
      "deploy",
      "preview",
      "provision:deployment-baseline",
    ]);
    for (const [, script] of workerBuilds) {
      expect(script.split("opennextjs-cloudflare build").length).toBe(2);
      expect(script).toContain(workerBuild);
    }
  });
});

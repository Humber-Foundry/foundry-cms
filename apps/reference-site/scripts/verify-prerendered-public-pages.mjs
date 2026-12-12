import { readFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const appRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
// Node runs this file without the TypeScript loader. Match ADR-0016's root slug.
const homePageSlug = "";

export async function readPublishedDefinition(root) {
  return JSON.parse(
    await readFile(join(root, "foundry/published-site.json"), "utf8"),
  );
}

/**
 * The HTML file Next.js writes under `.next/server/app` for each published
 * page and public post, with the home page and the post list first.
 */
export function prerenderedPublicPagePaths(definition) {
  const paths = ["index.html", "blog.html"];
  for (const page of definition.pages ?? []) {
    if (page.slug !== homePageSlug) {
      paths.push(page.slug === "index" ? "index/index.html" : `${page.slug}.html`);
    }
  }
  for (const post of definition.blog?.posts ?? []) {
    if (post.targetVisibility === "public") {
      paths.push(`blog/${post.slug}.html`);
    }
  }
  return paths;
}

export async function verifyPrerenderedPublicPages(root) {
  const paths = prerenderedPublicPagePaths(await readPublishedDefinition(root));
  for (const path of paths) {
    try {
      const html = await stat(join(root, ".next/server/app", path));
      if (!html.isFile() || html.size === 0) {
        throw new Error("empty or not a file");
      }
    } catch {
      throw new Error(`Missing prerendered public HTML: ${path}`);
    }
  }
  return paths.length;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const count = await verifyPrerenderedPublicPages(appRoot);
  console.log(`Verified ${count} prerendered public HTML files.`);
}

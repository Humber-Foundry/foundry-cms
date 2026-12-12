import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { verifyPrerenderedPublicPages } from "./verify-prerendered-public-pages.mjs";

const roots = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "foundry-prerender-"));
  roots.push(root);
  await mkdir(join(root, "foundry"));
  await mkdir(join(root, ".next/server/app/blog"), { recursive: true });
  await writeFile(join(root, "foundry/published-site.json"), JSON.stringify({
    pages: [
      { slug: "" },
      { slug: "about" },
      { slug: "contact" },
      { slug: "index" },
    ],
    blog: { posts: [
      { slug: "first-post", targetVisibility: "public" },
      { slug: "draft-post", targetVisibility: "unpublished" },
    ] },
  }));
  await mkdir(join(root, ".next/server/app/index"));
  for (const path of ["index.html", "about.html", "contact.html", "index/index.html", "blog.html", "blog/first-post.html"]) {
    await writeFile(join(root, ".next/server/app", path), "<html></html>");
  }
  return root;
}

describe("published public HTML", () => {
  it("accepts every published page and post", async () => {
    await expect(verifyPrerenderedPublicPages(await fixture())).resolves.toBe(6);
  });

  it("fails when a published page has no HTML file", async () => {
    const root = await fixture();
    await rm(join(root, ".next/server/app/contact.html"));
    await expect(verifyPrerenderedPublicPages(root)).rejects.toThrow("contact.html");
  });

  it("fails when a public post has no HTML file", async () => {
    const root = await fixture();
    await rm(join(root, ".next/server/app/blog/first-post.html"));
    await expect(verifyPrerenderedPublicPages(root)).rejects.toThrow("blog/first-post.html");
  });

  it("fails when the page at /index has no HTML file", async () => {
    const root = await fixture();
    await rm(join(root, ".next/server/app/index/index.html"));
    await expect(verifyPrerenderedPublicPages(root)).rejects.toThrow("index/index.html");
  });
});

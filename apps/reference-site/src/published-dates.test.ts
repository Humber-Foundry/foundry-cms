import { describe, expect, it, vi } from "vitest";
import type { ContentRevision, ContentPublishedRevisionReader } from "@humber-foundry/application";
import { datesForPublication } from "./published-dates";

const head = "a".repeat(40);

function revision(pages: Array<{ id: string; slug: string }>, posts: Array<{ id: string; revision: number; targetVisibility: string }>): ContentRevision {
  return {
    createdAt: "2026-12-13T12:00:00.000Z",
    inputs: { productionBase: `git:${head}@content:${"b".repeat(64)}` },
    definition: { site: { id: "site_fixture" }, pages, blog: { posts } },
  } as unknown as ContentRevision;
}

function reader(site: unknown, dates: unknown): ContentPublishedRevisionReader {
  return { readPublishedArtifact: vi.fn(async ({ path }) =>
    path === "foundry/published-site.json" ? JSON.stringify(site) :
      path === "foundry/published-dates.json" ? JSON.stringify(dates) : null) };
}

describe("published revision dates", () => {
  it("keeps unchanged item dates and uses selected D1 revision dates for changes", async () => {
    const oldPage = { id: "page_home", slug: "" };
    const changedPage = { id: "page_about", slug: "about" };
    const oldPost = { id: "post_old", revision: 2, targetVisibility: "public" };
    const dates = await datesForPublication({
      revision: revision([oldPage, { ...changedPage, slug: "about-us" }], [
        oldPost,
        { id: "post_new", revision: 3, targetVisibility: "public" },
        { id: "post_draft", revision: 1, targetVisibility: "unpublished" },
      ]),
      reader: reader(
        { pages: [oldPage, changedPage], blog: { posts: [oldPost] } },
        { version: 1, pages: { page_home: "2026-10-01", page_about: "2026-10-02" }, posts: { post_old: "2026-10-03" } },
      ),
      contentRevisionHistory: async () => [
        { createdAt: "2026-12-10T00:00:00.000Z", pages: [oldPage, changedPage] },
        { createdAt: "2026-12-11T00:00:00.000Z", pages: [oldPage, { ...changedPage, slug: "about-us" }] },
        { createdAt: "2026-12-13T12:00:00.000Z", pages: [oldPage, { ...changedPage, slug: "about-us" }] },
      ],
      postRevisionCreatedAt: async (id) => id === "post_new" ? "2026-12-12T09:30:00.000Z" : null,
    });
    expect(dates).toEqual({
      version: 1,
      pages: { page_home: "2026-10-01", page_about: "2026-12-11" },
      posts: { post_old: "2026-10-03", post_new: "2026-12-12" },
    });
  });

  it("starts dates for a publication whose base has no dates file", async () => {
    const result = await datesForPublication({
      revision: revision([{ id: "page_home", slug: "" }], [{ id: "post_one", revision: 1, targetVisibility: "public" }]),
      reader: { readPublishedArtifact: async ({ path }) => path === "foundry/published-site.json"
        ? JSON.stringify({ pages: [{ id: "page_home", slug: "" }], blog: { posts: [] } }) : null },
      contentRevisionHistory: async () => [
        { createdAt: "2026-12-13T12:00:00.000Z", pages: [{ id: "page_home", slug: "" }] },
      ],
      postRevisionCreatedAt: async () => "2026-11-20T00:00:00.000Z",
    });
    expect(result).toEqual({
      version: 1,
      pages: { page_home: "2026-12-13" },
      posts: { post_one: "2026-11-20" },
    });
  });
});

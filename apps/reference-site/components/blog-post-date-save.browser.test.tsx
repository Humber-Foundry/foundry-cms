import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import {
  createContentActorId,
  createContentRevisionApplication,
  createContentWorkspaceId,
  createInMemoryContentRevisionStore,
} from "@humber-foundry/application";
import {
  createBlogPostId,
  createRichTextDocumentFromPlainText,
  type BlogPost,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import { installedPageComponentRegistry } from "../foundry/page-components";
import { installedSiteDefinition } from "../foundry/site-definition";
import { parseBlogMutation, saveBlogMutation } from "../src/blog-mutation-request";
import { BlogPostScreen } from "./blog-post-screen";

/**
 * Issue #271, ADR-0077: a dashboard save of a post keeps the date shown on
 * the post. Each step is the real code: the real composer makes the
 * request, and the route's own reader (`parseBlogMutation`) and command
 * switch (`saveBlogMutation`) store the post through the real revision
 * application.
 */

const workspaceId = createContentWorkspaceId("workspace_post_date_save");
const actorId = createContentActorId("membership-editor");

const post: BlogPost = {
  id: createBlogPostId("00000000-0000-4000-8000-000000000271"),
  revision: 1,
  collectionState: "active",
  targetVisibility: "public",
  slug: "tide-notes",
  title: "Tide notes",
  excerpt: "What the tides taught us.",
  seo: { title: "", description: "", keywords: [], shareImage: null },
  mainImage: null,
  body: createRichTextDocumentFromPlainText("What the tides taught us."),
  publishedOn: "2026-03-01",
};

const site: SiteDefinition = {
  ...installedSiteDefinition,
  blog: { ...installedSiteDefinition.blog, posts: [post] },
};

/** Waits for `read` to return a truthy value, so no test depends on a fixed delay. */
async function waitFor(read: () => boolean): Promise<void> {
  const deadline = Date.now() + 5_000;
  for (;;) {
    if (read()) return;
    if (Date.now() > deadline) throw new Error("condition_not_reached");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe("the date of a post saved on the dashboard (#271)", () => {
  let root: ReturnType<typeof createRoot> | undefined;

  afterEach(() => {
    vi.unstubAllGlobals();
    if (root !== undefined) flushSync(() => root!.unmount());
    root = undefined;
    document.body.replaceChildren();
  });

  // Guard: the date field does not change this. A post opened with a date
  // still saves the same date.
  it("is kept when the owner changes another field (guard)", async () => {
    const revisions = createContentRevisionApplication({
      siteDefinition: site,
      store: createInMemoryContentRevisionStore(),
      workspaceId,
      actorId,
      rendererVersion: "renderer-v1",
      productionBase: `git:${"a".repeat(40)}@content:${"b".repeat(64)}`,
      now: () => "2026-12-25T10:00:00.000Z",
      pageComponents: installedPageComponentRegistry,
    });
    await revisions.commands.create({
      actorId,
      workspaceId,
      idempotencyKey: "create-post-date-save-1",
    });
    const draft = await revisions.queries.getCurrent();

    // 1. The owner changes the title in the real composer and saves.
    const submitted: string[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === "/api/foundry-cms/publishing-readiness") {
        return Response.json({
          publishing: {
            state: "connected",
            missingSettings: [],
            setupGuide: "docs/operations/github-publishing-readiness.md",
          },
        });
      }
      submitted.push(String(init?.body));
      return Response.json({}, { status: 409 });
    });
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    flushSync(() =>
      root!.render(
        createElement(BlogPostScreen, {
          revision: draft,
          post: draft.definition.blog.posts[0]!,
          csrfToken: "csrf-token",
          siteImages: [],
          verifiedPublicPostIds: [],
          summary: undefined,
          pendingScheduleRequestAgentName: null,
        }),
      ),
    );
    const title = page.getByRole("textbox", { name: "Title" });
    await userEvent.clear(title);
    await userEvent.type(title, "Tide notes, spring");
    await userEvent.click(page.getByRole("button", { name: "Save changes" }));
    await waitFor(() => submitted.some((body) => body.includes('"edit_blog_post"')));
    const body: unknown = JSON.parse(
      submitted.find((candidate) => candidate.includes('"edit_blog_post"'))!,
    );

    // 2. The route's own reader and command switch store it.
    const mutation = parseBlogMutation(body);
    if (mutation === null) throw new Error("not_a_blog_command");
    const saved = await saveBlogMutation(revisions, mutation, {
      actorId,
      workspaceId: mutation.workspaceId,
      siteId: draft.definition.site.id,
      schemaVersion: mutation.schemaVersion,
      baseRevision: mutation.baseRevision,
      idempotencyKey: "edit-post-date-save-1",
    });

    const stored = saved.definition.blog.posts.find(({ id }) => id === post.id);
    expect(stored?.title).toBe("Tide notes, spring");
    expect(stored?.publishedOn).toBe("2026-03-01");
  });
});

import { createElement, type ReactElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import {
  createContentActorId,
  createContentRevisionApplication,
  createContentWorkspaceId,
  createInMemoryContentRevisionStore,
  createInMemoryPublishedSiteRepository,
  createPublishedSiteBundle,
  createSiteApplication,
  serializeContentPublicationArtifacts,
  type ContentRevision,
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
 * Issue #398, acceptance: the owner writes the French main image
 * description in the composer, and the public French post page shows it as
 * the photo's `alt`, with no `lang` mark.
 *
 * This is a Vitest browser file, not a whole-path script. The public routes
 * draw the committed `foundry/published-site.json`, and a publish from the
 * dashboard goes to the publisher, not to that file. So no running server
 * can show a post the test just wrote. Each step here is the real code
 * instead: the real composer makes the request, the route's own reader
 * (`parseBlogMutation`) and command switch (`saveBlogMutation`) turn it
 * into the application command, the real publication writes the published
 * site, and the real public route draws the French post from it.
 */

// The public route reads the installed site from this server-only module.
// It is replaced by a site built with the same application functions
// (`createSiteInstallation`), around the definition this test publishes.
const published = vi.hoisted(() => ({ site: null as unknown }));
vi.mock("@/foundry/site-definition.server", () => ({
  installedSite: {
    application: {
      queries: {
        getPublishedSite: async () => {
          const site = published.site as {
            queries: { getPublishedSite(): Promise<unknown> };
          } | null;
          if (site === null) throw new Error("nothing_published");
          return site.queries.getPublishedSite();
        },
      },
    },
  },
}));

const LanguageBlogPostRoute = (await import("../app/[slug]/[page]/[post]/page"))
  .default;

const workspaceId = createContentWorkspaceId("workspace_post_public_alt");
const actorId = createContentActorId("membership-editor");
const postId = createBlogPostId("00000000-0000-4000-8000-00000000a398");

const post: BlogPost = {
  id: postId,
  revision: 1,
  collectionState: "active",
  targetVisibility: "public",
  slug: "tide-notes",
  title: "Tide notes",
  excerpt: "What the tides taught us.",
  seo: { title: "", description: "", keywords: [], shareImage: null },
  mainImage: { url: "/api/media/asset_tide", alt: "The harbour wall" },
  body: createRichTextDocumentFromPlainText("What the tides taught us."),
};

/** The installed site in English and French, with one public post. */
const twoLanguages: SiteDefinition = {
  ...installedSiteDefinition,
  site: {
    ...installedSiteDefinition.site,
    languages: { default: "en", available: ["en", "fr"], addressMode: "prefixed" },
  },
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

describe("the French main image description, from the composer to the public page (#398)", () => {
  let root: ReturnType<typeof createRoot> | undefined;

  afterEach(() => {
    vi.unstubAllGlobals();
    if (root !== undefined) flushSync(() => root!.unmount());
    root = undefined;
    document.body.replaceChildren();
    published.site = null;
  });

  function mount(element: ReactElement): HTMLElement {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    flushSync(() => root!.render(element));
    return host;
  }

  it("is the photo's alt on the public French post, with no lang mark", async () => {
    // The draft, through the real revision application.
    const revisions = createContentRevisionApplication({
      siteDefinition: twoLanguages,
      store: createInMemoryContentRevisionStore(),
      workspaceId,
      actorId,
      rendererVersion: "renderer-v1",
      productionBase: `git:${"a".repeat(40)}@content:${"b".repeat(64)}`,
      now: () => "2026-12-15T10:00:00.000Z",
      pageComponents: installedPageComponentRegistry,
    });
    await revisions.commands.create({
      actorId,
      workspaceId,
      idempotencyKey: "create-post-public-alt-1",
    });
    const draft: ContentRevision = await revisions.queries.getCurrent();

    // 1. The owner writes the French description in the real composer.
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
    mount(
      createElement(BlogPostScreen, {
        revision: draft,
        post: draft.definition.blog.posts[0]!,
        csrfToken: "csrf-token",
        siteImages: [],
        verifiedPublicPostIds: [],
        summary: undefined,
        pendingScheduleRequestAgentName: null,
      }),
    );
    await userEvent.click(page.getByRole("button", { name: "French", exact: true }));
    const description = page.getByRole("textbox", { name: "Main image description" });
    await userEvent.clear(description);
    await userEvent.type(description, " Le mur du port à marée basse ");
    await userEvent.click(page.getByRole("button", { name: "Save changes" }));
    await waitFor(() => submitted.some((body) => body.includes('"edit_blog_post"')));
    const body: unknown = JSON.parse(
      submitted.find((candidate) => candidate.includes('"edit_blog_post"'))!,
    );
    flushSync(() => root!.unmount());
    root = undefined;
    document.body.replaceChildren();

    // 2. The route's own reader and command switch save it.
    const mutation = parseBlogMutation(body);
    if (mutation === null) throw new Error("not_a_blog_command");
    const saved = await saveBlogMutation(revisions, mutation, {
      actorId,
      workspaceId: mutation.workspaceId,
      siteId: draft.definition.site.id,
      schemaVersion: mutation.schemaVersion,
      baseRevision: mutation.baseRevision,
      idempotencyKey: "edit-post-public-alt-1",
    });

    // 3. The publication writes the published site.
    const file = serializeContentPublicationArtifacts(saved.definition).find(
      ({ path }) => path === "foundry/published-site.json",
    );
    if (file === undefined) throw new Error("no_published_site");
    const publishedDefinition = JSON.parse(file.bytes) as SiteDefinition;
    published.site = createSiteApplication({
      siteId: publishedDefinition.site.id,
      publishedSites: createInMemoryPublishedSiteRepository([
        createPublishedSiteBundle(publishedDefinition, installedPageComponentRegistry),
      ]),
    });

    // 4. The real public route draws the French post. The route is a
    // server part: its page-view beacon reads `process.env`, which a
    // browser does not have. With no settings it draws the default beacon.
    vi.stubGlobal("process", { env: {} });
    const element = await LanguageBlogPostRoute({
      params: Promise.resolve({ slug: "fr", page: "blog", post: "tide-notes" }),
    });
    const host = mount(element);

    const article = host.querySelector("article");
    expect(article).not.toBeNull();
    const photo = article!.querySelector("img");
    expect(photo).not.toBeNull();
    expect(photo!.getAttribute("alt")).toBe("Le mur du port à marée basse");
    // The text is French on a French page, so nothing from the photo up to
    // the article marks a language.
    for (
      let element: Element | null = photo;
      element !== null && element !== article!.parentElement;
      element = element.parentElement
    ) {
      expect(element.hasAttribute("lang"), element.tagName).toBe(false);
    }
  });
});

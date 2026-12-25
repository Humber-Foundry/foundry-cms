import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import {
  createContentActorId,
  createContentWorkspaceId,
  type ContentRevision,
} from "@humber-foundry/application";
import {
  createBlogPostId,
  createRichTextDocumentFromPlainText,
  referenceSiteDefinition,
  setTranslation,
  type BlogPost,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import { BlogPostComposer } from "./blog-post-composer";
import { BlogPostScreen } from "./blog-post-screen";
import { NewBlogPostScreen } from "./new-blog-post-screen";

/**
 * Issue #398: the post composer has the page editor's EN | FR switch, its
 * out-of-date marks and a "This post in" setting.
 */

const workspaceId = createContentWorkspaceId("workspace_post_languages");
const postId = createBlogPostId("00000000-0000-4000-8000-00000000f398");

function post(): BlogPost {
  return {
    id: postId,
    revision: 1,
    collectionState: "active",
    targetVisibility: "unpublished",
    slug: "tide-notes",
    title: "Tide notes",
    excerpt: "What the tides taught us.",
    seo: { title: "", description: "", keywords: [], shareImage: null },
    mainImage: { url: "/api/media/asset_tide", alt: "The harbour wall" },
    body: createRichTextDocumentFromPlainText("What the tides taught us."),
  };
}

function site(
  available: ReadonlyArray<string>,
  shownPost: BlogPost = post(),
): SiteDefinition {
  return {
    ...referenceSiteDefinition,
    site: {
      ...referenceSiteDefinition.site,
      languages: { default: "en", available: [...available], addressMode: "prefixed" },
    },
    blog: { ...referenceSiteDefinition.blog, posts: [shownPost] },
  };
}

function revisionOf(definition: SiteDefinition): ContentRevision {
  return {
    workspaceId,
    revision: 4,
    definition,
    inputs: {
      contentHash: "a".repeat(64),
      schemaVersion: referenceSiteDefinition.schemaVersion,
      rendererVersion: "1".repeat(40),
      productionBase: "published:site_reference@1.0.0",
    },
    createdAt: "2026-12-15T00:00:00.000Z",
    createdBy: createContentActorId("membership-editor"),
  };
}

/** Waits for `read` to return a truthy value, so no test depends on a fixed delay. */
async function waitFor(read: () => boolean): Promise<void> {
  const deadline = Date.now() + 5_000;
  for (;;) {
    if (read()) return;
    if (Date.now() > deadline) throw new Error("condition_not_reached");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

type SavedBody = Readonly<{
  postId: string;
  post: Partial<BlogPost>;
  translations?: Readonly<{
    edits: ReadonlyArray<Readonly<{ path: string; value: string; language?: string; basis?: string }>>;
    cleared: ReadonlyArray<Readonly<{ path: string; language: string }>>;
  }>;
}>;

describe("the post composer in each language (#398)", () => {
  let root: ReturnType<typeof createRoot> | undefined;

  afterEach(() => {
    vi.unstubAllGlobals();
    if (root !== undefined) flushSync(() => root!.unmount());
    document.body.replaceChildren();
  });

  /** Renders the post screen and records each request the save sends. */
  function render(definition: SiteDefinition) {
    const submitted: string[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/foundry-cms/publishing-readiness") {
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
    flushSync(() => {
      root!.render(
        createElement(BlogPostScreen, {
          revision: revisionOf(definition),
          post: definition.blog.posts[0]!,
          csrfToken: "csrf-token",
          siteImages: [],
          verifiedPublicPostIds: [],
          summary: undefined,
          pendingScheduleRequestAgentName: null,
        }),
      );
    });
    const saved = async (): Promise<SavedBody> => {
      await waitFor(() => submitted.some((body) => body.includes('"edit_blog_post"')));
      return JSON.parse(submitted.find((body) => body.includes('"edit_blog_post"'))!) as SavedBody;
    };
    return { host, saved };
  }

  it("opens the new-post screen in the default language, and creates the post with its French text", async () => {
    const submitted: string[] = [];
    vi.stubGlobal("fetch", async (_input: RequestInfo | URL, init?: RequestInit) => {
      submitted.push(String(init?.body));
      return Response.json({}, { status: 409 });
    });
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    flushSync(() => {
      root!.render(
        createElement(NewBlogPostScreen, {
          revision: revisionOf(site(["en", "fr"])),
          csrfToken: "csrf-token",
          siteImages: [],
          today: "2026-12-25",
        }),
      );
    });

    // The screen opens in English, the default language, with the switch
    // of the site's languages.
    await expect
      .element(page.getByRole("button", { name: "English", exact: true }))
      .toHaveAttribute("aria-pressed", "true");
    await expect
      .element(page.getByRole("button", { name: "French", exact: true }))
      .toHaveAttribute("aria-pressed", "false");
    await userEvent.type(page.getByRole("textbox", { name: "Title" }), "Harbour walk");
    // The form refuses a post with no body text on Save (#521).
    await userEvent.fill(page.getByRole("textbox", { name: "Post body" }), "A walk by the harbour.");

    // French written before the first save.
    await userEvent.click(page.getByRole("button", { name: "French", exact: true }));
    const title = page.getByRole("textbox", { name: "Title" });
    await expect.element(title).toHaveValue("Harbour walk");
    await userEvent.clear(title);
    await userEvent.type(title, "Promenade au port");

    await userEvent.click(page.getByRole("button", { name: "Save draft" }));
    await waitFor(() => submitted.some((body) => body.includes('"create_blog_post"')));
    const created = JSON.parse(
      submitted.find((body) => body.includes('"create_blog_post"'))!,
    ) as SavedBody & { post: { id: string } };

    expect(created.post).toMatchObject({ title: "Harbour walk", slug: "harbour-walk" });
    // Every language is ticked, and a new post with no list is shown in
    // every language, so the create sends no list.
    expect("languages" in created.post).toBe(false);
    expect(created.translations?.edits).toEqual([
      {
        path: `${created.post.id}.title`,
        format: "plainText",
        value: "Promenade au port",
        language: "fr",
      },
    ]);
  });

  it("writes the default language only when it has no draft", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    const saves: unknown[] = [];
    flushSync(() => {
      root!.render(
        createElement(BlogPostComposer, {
          editorId: "post-body",
          media: { csrfToken: "csrf-token", workspaceId, siteImages: [] },
          busy: false,
          saveLabel: "Save draft",
          onSave: (post, translations) => saves.push({ post, translations }),
          onCancel: () => undefined,
        }),
      );
    });

    await userEvent.type(page.getByRole("textbox", { name: "Title" }), "Harbour walk");
    // The form refuses a post with no body text on Save (#521).
    await userEvent.fill(page.getByRole("textbox", { name: "Post body" }), "A walk by the harbour.");
    expect(host.querySelector(".language-switch")).toBeNull();
    expect(host.textContent).not.toContain("This post in");
    await userEvent.click(page.getByRole("button", { name: "Save draft" }));
    await waitFor(() => saves.length > 0);
    expect(saves[0]).toMatchObject({ post: { title: "Harbour walk" }, translations: undefined });
    expect("languages" in (saves[0] as { post: object }).post).toBe(false);
  });

  it("has no language switch and no language setting on a one-language site", async () => {
    const { host, saved } = render(site(["en"]));

    expect(host.querySelector(".language-switch")).toBeNull();
    expect(host.textContent).not.toContain("This post in");

    await userEvent.click(page.getByRole("button", { name: "Save changes" }));
    const body = await saved();
    expect(body.translations).toBeUndefined();
  });

  it("writes the French title, main image description and text, and saves them with the post", async () => {
    const { saved } = render(site(["en", "fr"]));

    await userEvent.click(page.getByRole("button", { name: "French", exact: true }));
    await expect
      .element(page.getByRole("button", { name: "French", exact: true }))
      .toHaveAttribute("aria-pressed", "true");

    const title = page.getByRole("textbox", { name: "Title" });
    // A text with no French shows the English text, marked "needs French".
    await expect.element(title).toHaveValue("Tide notes");
    await expect.element(page.getByText("needs French").first()).toBeInTheDocument();
    await userEvent.clear(title);
    await userEvent.type(title, "Notes de marée");

    const description = page.getByRole("textbox", { name: "Main image description" });
    await userEvent.clear(description);
    await userEvent.type(description, "Le mur du port");

    const body = page.getByRole("textbox", { name: "Post body" });
    await userEvent.fill(body, "Ce que les marées nous ont appris.");

    // The photo is shared by every language, so French cannot change it.
    expect(document.body.textContent).toContain("Photos are shared by English and French.");

    await userEvent.click(page.getByRole("button", { name: "Save changes" }));
    const savedBody = await saved();

    // The English post is sent as it was.
    expect(savedBody.post).toMatchObject({
      title: "Tide notes",
      mainImage: { url: "/api/media/asset_tide", alt: "The harbour wall" },
    });
    const edits = savedBody.translations?.edits ?? [];
    expect(edits).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: `${postId}.title`, value: "Notes de marée", language: "fr" }),
        expect.objectContaining({
          path: `${postId}.mainImage.alt`,
          value: "Le mur du port",
          language: "fr",
        }),
        expect.objectContaining({ path: `${postId}.body`, language: "fr" }),
      ]),
    );
    const french = edits.find(({ path }) => path === `${postId}.body`)!;
    expect(french.value).toContain("Ce que les marées nous ont appris.");
  });

  it("keeps the spaces the owner types in a French text, and saves the text trimmed", async () => {
    const { saved } = render(site(["en", "fr"]));
    await userEvent.click(page.getByRole("button", { name: "French", exact: true }));

    const description = page.getByRole("textbox", { name: "Main image description" });
    await userEvent.clear(description);
    await userEvent.type(description, " a b ");
    await expect.element(description).toHaveValue(" a b ");
    const title = page.getByRole("textbox", { name: "Title" });
    await userEvent.clear(title);
    await userEvent.type(title, "Notes ");
    await expect.element(title).toHaveValue("Notes ");

    await userEvent.click(page.getByRole("button", { name: "Save changes" }));
    const savedBody = await saved();
    expect(savedBody.translations?.edits).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: `${postId}.mainImage.alt`, value: "a b" }),
        expect.objectContaining({ path: `${postId}.title`, value: "Notes" }),
      ]),
    );
  });

  it("marks a French text whose English changed, and shows the old and the new English side by side", async () => {
    const translated = setTranslation(site(["en", "fr"]), "fr", `${postId}.title`, "Notes de marée");
    // The English title changed after the French was written.
    const definition: SiteDefinition = {
      ...translated,
      blog: {
        ...translated.blog,
        posts: translated.blog.posts.map((candidate) => ({
          ...candidate,
          title: "Tide notes, part one",
        })),
      },
    };
    const { saved } = render(definition);

    // In English, the field says that French exists.
    await expect
      .element(page.getByText("French exists for this text. It will be marked for checking."))
      .toBeInTheDocument();

    await userEvent.click(page.getByRole("button", { name: "French", exact: true }));
    await expect
      .element(page.getByRole("textbox", { name: "Title" }))
      .toHaveValue("Notes de marée");
    const mark = page.getByRole("button", { name: "English changed — check this" });
    await userEvent.click(mark);
    const check = page.getByRole("group", { name: "What changed in the English text" });
    await expect.element(check.getByText("Old English")).toBeInTheDocument();
    await expect.element(check.getByText("Tide notes", { exact: true })).toBeInTheDocument();
    await expect.element(check.getByText("New English")).toBeInTheDocument();
    await expect.element(check.getByText("Tide notes, part one")).toBeInTheDocument();

    await userEvent.click(page.getByRole("button", { name: "Still correct" }));
    await expect
      .element(page.getByRole("button", { name: "English changed — check this" }))
      .not.toBeInTheDocument();

    await userEvent.click(page.getByRole("button", { name: "Save changes" }));
    const savedBody = await saved();
    // "Still correct" stores the current English as the basis: the server
    // sets it, so the edit carries no basis of its own.
    expect(savedBody.translations?.edits).toEqual([
      { path: `${postId}.title`, format: "plainText", value: "Notes de marée", language: "fr" },
    ]);
  });

  it("marks a French text with no basis Not checked yet, and a save of another field does not send it (#391)", async () => {
    const translated = setTranslation(site(["en", "fr"]), "fr", `${postId}.title`, "Notes de marée");
    // The French title was not checked against any English text.
    const definition: SiteDefinition = {
      ...translated,
      blog: {
        ...translated.blog,
        posts: translated.blog.posts.map((candidate) => ({
          ...candidate,
          translations: {
            ...candidate.translations,
            fr: {
              ...candidate.translations?.fr,
              [`${postId}.title`]: { value: "Notes de marée" },
            },
          },
        })),
      },
    };
    const { saved } = render(definition);

    await userEvent.click(page.getByRole("button", { name: "French", exact: true }));
    await expect
      .element(page.getByRole("textbox", { name: "Title" }))
      .toHaveValue("Notes de marée");
    await expect
      .element(page.getByRole("button", { name: "Not checked yet — check this" }))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "English changed — check this" }))
      .not.toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/up to date/iu);

    // The owner changes another French text and saves.
    const description = page.getByRole("textbox", { name: "Main image description" });
    await userEvent.clear(description);
    await userEvent.type(description, "Le mur du port");
    await userEvent.click(page.getByRole("button", { name: "Save changes" }));
    const savedBody = await saved();

    // Only the changed text is sent. The French title is not sent, so the
    // server keeps it as it is stored: with no basis.
    expect(savedBody.translations?.edits).toEqual([
      {
        path: `${postId}.mainImage.alt`,
        format: "plainText",
        value: "Le mur du port",
        language: "fr",
      },
    ]);
    await expect
      .element(page.getByRole("button", { name: "Not checked yet — check this" }))
      .toBeInTheDocument();
  });

  it("turns French off for the post with This post in", async () => {
    const { saved } = render(site(["en", "fr"]));
    await userEvent.click(page.getByText("Post settings — summary and languages"));

    const english = page.getByRole("checkbox", { name: "English", exact: true });
    const french = page.getByRole("checkbox", { name: "French", exact: true });
    // The default-language text is the base of every language, so the composer
    // cannot turn English off.
    await expect.element(english).toBeChecked();
    await expect.element(english).toBeDisabled();
    await expect.element(french).toBeChecked();
    await userEvent.click(french);

    await userEvent.click(page.getByRole("button", { name: "Save changes" }));
    const savedBody = await saved();
    expect(savedBody.post.languages).toEqual(["en"]);
  });

  it("sends every language when every box is ticked, so French can be turned on again", async () => {
    const { saved } = render(site(["en", "fr"], { ...post(), languages: ["en"] }));
    await userEvent.click(page.getByText("Post settings — summary and languages"));

    const french = page.getByRole("checkbox", { name: "French", exact: true });
    await expect.element(french).not.toBeChecked();
    await userEvent.click(french);

    await userEvent.click(page.getByRole("button", { name: "Save changes" }));
    const savedBody = await saved();
    expect(savedBody.post.languages).toEqual(["en", "fr"]);
  });

  it("lets the owner turn English on for a French-only post (#398 review)", async () => {
    // An MCP client can store a post that is shown in French only. The
    // composer cannot turn English off, but it must let the owner turn it on.
    const { saved } = render(site(["en", "fr"], { ...post(), languages: ["fr"] }));
    await userEvent.click(page.getByText("Post settings — summary and languages"));

    const english = page.getByRole("checkbox", { name: "English", exact: true });
    await expect.element(english).not.toBeChecked();
    await expect.element(english).toBeEnabled();
    await expect.element(page.getByText("English cannot be turned off here.")).toBeVisible();
    await userEvent.click(english);
    await expect.element(english).toBeChecked();
    await expect.element(english).toBeDisabled();

    await userEvent.click(page.getByRole("button", { name: "Save changes" }));
    const savedBody = await saved();
    expect(savedBody.post.languages).toEqual(["en", "fr"]);
  });
});

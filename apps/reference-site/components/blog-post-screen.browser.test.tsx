import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import {
  createContentActorId,
  createContentWorkspaceId,
  type BlogPostOperationalSummary,
  type ContentRevision,
} from "@humber-foundry/application";
import {
  createBlogPostId,
  createRichTextDocumentFromPlainText,
  listEditableSiteFields,
  referenceSiteDefinition,
  type BlogPost,
  type BlogPostId,
} from "@humber-foundry/site-definition";

import { BlogPostScreen } from "./blog-post-screen";
import { blogPostHref } from "./blog-links";
import {
  leaveIsWarned,
  nextNavigation,
} from "../src/test-support/leave-warning";
import { twoLanguageSite } from "../src/test-support/two-language-site";
import { waitFor as waitForCheck } from "../src/test-support/wait-for";

const workspaceId = createContentWorkspaceId("workspace_blog_post_screen");

const postId = createBlogPostId("00000000-0000-4000-8000-00000000f002");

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
    mainImage: null,
    body: createRichTextDocumentFromPlainText("What the tides taught us."),
  };
}

const revision: ContentRevision = {
  workspaceId,
  revision: 4,
  definition: {
    ...referenceSiteDefinition,
    blog: { ...referenceSiteDefinition.blog, posts: [post()] },
  },
  inputs: {
    contentHash: "a".repeat(64),
    schemaVersion: referenceSiteDefinition.schemaVersion,
    rendererVersion: "1".repeat(40),
    productionBase: "published:site_reference@1.0.0",
  },
  createdAt: "2026-09-01T00:00:00.000Z",
  createdBy: createContentActorId("membership-editor"),
};

function summary(): BlogPostOperationalSummary {
  return {
    siteId: referenceSiteDefinition.site.id,
    postId,
    workspaceId,
    contentRevision: 4,
    postRevision: 1,
    postRevisionId: "post-revision-1",
    collectionState: "active",
    workflowState: "editing",
    liveRevisionId: null,
    version: 1,
    archiveRequestId: null,
    activeSchedule: null,
    latestExecution: null,
    pendingScheduleProposal: null,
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

const resultUnknown =
  "The result is not yet known. Retrying sends the exact same change, so nothing is duplicated.";

const scheduleNeedsPreview =
  "Scheduling needs a preview of this exact version. Preview this post, " +
  "then schedule it. Editing the post after that clears its schedule, so " +
  "schedule it again after any later edit.";

describe("one blog post's own screen", () => {
  let root: ReturnType<typeof createRoot> | undefined;

  afterEach(() => {
    vi.unstubAllGlobals();
    if (root !== undefined) flushSync(() => root!.unmount());
    document.body.replaceChildren();
  });

  function render(
    postSummary: BlogPostOperationalSummary = summary(),
    pendingScheduleRequestAgentName: string | null = null,
    shownPost: BlogPost = post(),
    verifiedPublicPostIds: ReadonlyArray<BlogPostId> = [],
    shownRevision: ContentRevision = revision,
  ) {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    flushSync(() => {
      root!.render(
        createElement(BlogPostScreen, {
          revision: shownRevision,
          post: shownPost,
          csrfToken: "csrf-token",
          siteImages: [],
          verifiedPublicPostIds,
          summary: postSummary,
          pendingScheduleRequestAgentName,
        }),
      );
    });
    return host;
  }

  function stubPublishingReadiness(
    onRequest?: (
      url: string,
      init?: RequestInit,
    ) => Response | Promise<Response> | null,
  ) {
    vi.stubGlobal(
      "fetch",
      async (input: RequestInfo | URL, init?: RequestInit) => {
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
        return onRequest?.(url, init) ?? Response.json({});
      },
    );
  }

  it("shows where the post stands, its preview control and its writing box", async () => {
    stubPublishingReadiness();

    render();

    await expect
      .element(page.getByText("Draft — not on your site"))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Preview ↗" }))
      .toBeInTheDocument();
    // The screen says the owner can publish from here, so the control is here.
    await expect
      .element(page.getByRole("button", { name: "Publish" }))
      .toBeInTheDocument();
    const title = document.querySelector<HTMLInputElement>(
      'input[name="title"]',
    );
    expect(title?.value).toBe("Tide notes");
  });

  it("names the app's publish request and declines it from this screen", async () => {
    const submitted: Array<{ url: string; body: string }> = [];
    stubPublishingReadiness((url, init) => {
      submitted.push({ url, body: String(init?.body) });
      // A non-2xx result is enough to check the request the button sent
      // without the success path's page load, which this test cannot follow.
      return Response.json(
        { error: "schedule_proposal_not_found" },
        { status: 422 },
      );
    });

    render(
      {
        ...summary(),
        pendingScheduleProposal: {
          id: "proposal-0001",
          siteId: referenceSiteDefinition.site.id,
          postId,
          workspaceId,
          contentRevision: 4,
          postRevisionId: "post-revision-1",
          authorityVersion: 1,
          localDateTime: "2026-10-01T09:00",
          ianaTimeZone: "America/Vancouver",
          utcOffsetChoice: "-07:00",
          executeAtUtc: "2026-10-01T16:00:00.000Z",
          timeZoneDatabaseVersion: "2026a",
          createdBy: createContentActorId("mcp-connection-agent"),
          proposalAuditId: "audit-0001",
          createdAt: "2026-09-20T00:00:00.000Z",
        },
      },
      "Draft Assistant",
    );

    await expect
      .element(page.getByText(/Draft Assistant asked to publish this at/u))
      .toBeInTheDocument();

    await userEvent.click(
      page.getByRole("button", { name: "Decline the app's publish request" }),
    );

    await waitFor(() => submitted.length > 0);
    expect(submitted[0]!.url).toBe("/api/foundry-cms/blog-operations");
    expect(JSON.parse(submitted[0]!.body)).toMatchObject({
      operation: "decline_schedule_proposal",
      postId,
      proposalId: "proposal-0001",
    });
  });

  it("offers the schedule only after a preview was opened in this session", async () => {
    const submitted: Array<{ url: string; body: string }> = [];
    vi.stubGlobal("open", vi.fn(() => null));
    stubPublishingReadiness((url, init) => {
      submitted.push({ url, body: String(init?.body) });
      return Response.json({
        previewUrl: "/__foundry/preview/workspace_blog_post_screen/4?capability=x",
      });
    });

    render();

    await expect
      .element(page.getByText(scheduleNeedsPreview))
      .toBeInTheDocument();
    expect(
      Array.from(document.querySelectorAll("summary")).map(
        (element) => element.textContent,
      ),
    ).not.toContain("Schedule this post");

    await userEvent.click(page.getByRole("button", { name: "Preview ↗" }));

    await waitFor(() => submitted.length > 0);
    expect(submitted[0]!.url).toBe("/api/foundry-cms/revisions");
    expect(JSON.parse(submitted[0]!.body)).toMatchObject({
      operation: "open_preview",
      workspaceId,
      revision: 4,
    });
    await expect
      .element(page.getByText("Schedule this post"))
      .toBeInTheDocument();
  });
  /** Waits until the post body's editor is shown and takes typing. */
  async function bodyEditorShown(): Promise<void> {
    await waitForCheck(
      () => document.querySelector('[contenteditable="true"]') !== null,
      "the post body editor to be shown",
    );
  }

  /** Puts `title` in the title box, as the Owner types it. */
  async function typeTitle(title: string): Promise<void> {
    const box = page.getByRole("textbox", { name: "Title", exact: true });
    await userEvent.clear(box);
    await userEvent.type(box, title);
  }

  function titleInput(): HTMLInputElement {
    return document.querySelector<HTMLInputElement>('input[name="title"]')!;
  }

  /** True when the form field named `name` is turned off. */
  function fieldIsOff(name: string): boolean {
    return document.querySelector(`[name="${name}"]`)!.matches(":disabled");
  }

  function retryButton(): HTMLButtonElement | undefined {
    return Array.from(document.querySelectorAll("button")).find(
      (button) => button.textContent === "Retry the last change",
    );
  }

  /** Waits for the sentence of a save whose result is not known. */
  async function resultUnknownShown(): Promise<void> {
    await waitForCheck(
      () =>
        Array.from(document.querySelectorAll('[role="alert"]')).some(
          (alert) => alert.textContent === resultUnknown,
        ),
      "the sentence for a save whose result is not known",
    );
  }

  /** While the result is not known, the fields are off and Retry is on. */
  function expectFieldsOffAndRetryOn(): void {
    expect(fieldIsOff("title"), "the title is off").toBe(true);
    expect(fieldIsOff("seoTitle"), "the SEO title is off").toBe(true);
    expect(retryButton()?.matches(":disabled"), "Retry can be pressed").toBe(
      false,
    );
  }

  it("warns before the page is left only while the form holds unsaved text", async () => {
    stubPublishingReadiness();

    render();
    await bodyEditorShown();

    expect(leaveIsWarned(), "no warning before the Owner types").toBe(false);

    await typeTitle("Tide notes at dawn");

    expect(titleInput().value).toBe("Tide notes at dawn");
    expect(leaveIsWarned(), "a warning while the title is not saved").toBe(true);
  });

  it("gives no warning when the page reloads after a save is accepted", async () => {
    stubPublishingReadiness((url) =>
      url === "/api/foundry-cms/revisions"
        ? Response.json({ workspaceId, revision: 5, postId }, { status: 201 })
        : null,
    );

    render();
    await bodyEditorShown();
    await typeTitle("Tide notes at dawn");
    expect(leaveIsWarned(), "a warning before the save").toBe(true);

    // The accepted save loads this screen again. The load is stopped, so the
    // screen stays mounted, and its listener on the window is still there
    // when the next check sends the event.
    const reloaded = nextNavigation();
    await userEvent.click(page.getByRole("button", { name: "Save changes" }));
    const address = new URL(await reloaded);

    expect(`${address.pathname}${address.search}`).toBe(
      blogPostHref(postId, workspaceId),
    );
    expect(leaveIsWarned(), "no warning after the save is accepted").toBe(
      false,
    );
  });

  it("keeps the text and says the draft changed or the post was removed when a save is refused", async () => {
    stubPublishingReadiness((url) =>
      url === "/api/foundry-cms/revisions"
        ? Response.json(
            { error: "revision_conflict", currentRevision: 5 },
            { status: 409 },
          )
        : null,
    );
    const sentence =
      "Your text is not saved. The draft was changed somewhere else, or " +
      "this post was removed. Copy your text before you refresh.";

    render();
    await bodyEditorShown();
    await typeTitle("Tide notes at dawn");
    await userEvent.click(page.getByRole("button", { name: "Save changes" }));

    await waitForCheck(
      () =>
        Array.from(document.querySelectorAll('[role="alert"]')).some(
          (alert) => alert.textContent === sentence,
        ),
      "the sentence for a draft changed elsewhere or a removed post",
    );
    expect(titleInput().value).toBe("Tide notes at dawn");
    expect(document.body.textContent).not.toContain("Refresh and try again");
    expect(leaveIsWarned(), "a warning after the refused save").toBe(true);
  });

  it("keeps the warning while the result of a save is not known", async () => {
    stubPublishingReadiness((url) => {
      if (url === "/api/foundry-cms/revisions") {
        throw new TypeError("Failed to fetch");
      }
      return null;
    });

    render();
    await bodyEditorShown();
    await typeTitle("Tide notes at dawn");
    await userEvent.click(page.getByRole("button", { name: "Save changes" }));

    await resultUnknownShown();
    // The form waits for the answer: no field can be edited, and Save is
    // off, until the same change is sent again.
    expectFieldsOffAndRetryOn();
    expect(document.querySelector('[contenteditable="true"]')).toBeNull();
    expect(titleInput().value).toBe("Tide notes at dawn");
    expect(
      leaveIsWarned(),
      "a warning while the result of the save is not known",
    ).toBe(true);
  });

  it("sends the same change under the same key again after a 503", async () => {
    const saves: Array<{ key: string; body: string }> = [];
    let answerFirstSave: (() => void) | undefined;
    stubPublishingReadiness((url, init) => {
      if (url !== "/api/foundry-cms/revisions") return null;
      saves.push({
        key: (init?.headers as Record<string, string>)["idempotency-key"]!,
        body: String(init?.body),
      });
      // The first answer waits for the test, and can come after the save
      // was written.
      return saves.length === 1
        ? new Promise<Response>((resolve) => {
            answerFirstSave = () =>
              resolve(
                Response.json(
                  { error: "request_check_unavailable" },
                  { status: 503 },
                ),
              );
          })
        : Response.json(
            { error: "revision_conflict", currentRevision: 5 },
            { status: 409 },
          );
    });

    render();
    await bodyEditorShown();
    await typeTitle("Tide notes at dawn");
    await userEvent.click(page.getByRole("button", { name: "Save changes" }));

    await waitForCheck(
      () => answerFirstSave !== undefined,
      "the first send of the save",
    );
    expect(
      fieldIsOff("title"),
      "the title is off while the first save waits for its answer",
    ).toBe(true);
    answerFirstSave!();

    await resultUnknownShown();
    expectFieldsOffAndRetryOn();
    expect(leaveIsWarned(), "a warning after the 503").toBe(true);

    await userEvent.click(
      page.getByRole("button", { name: "Retry the last change" }),
    );
    await waitForCheck(() => saves.length === 2, "the second send of the save");

    expect(saves[1]!.key).toBe(saves[0]!.key);
    expect(saves[1]!.body).toBe(saves[0]!.body);
    // The second answer is known: its own sentence replaces the unknown
    // one, and the form opens again.
    await waitForCheck(
      () =>
        Array.from(document.querySelectorAll('[role="alert"]')).some((alert) =>
          alert.textContent?.startsWith("Your text is not saved. The draft was changed"),
        ),
      "the sentence for the retried save's answer",
    );
    expect(document.body.textContent).not.toContain(resultUnknown);
    expect(document.querySelector('[contenteditable="true"]')).not.toBeNull();
    expect(fieldIsOff("title"), "the title is on again").toBe(false);
    expect(titleInput().value).toBe("Tide notes at dawn");
    expect(retryButton()).toBeUndefined();
  });

  it("keeps the language switch on while the result of a save is not known", async () => {
    stubPublishingReadiness((url) => {
      if (url === "/api/foundry-cms/revisions") {
        throw new TypeError("Failed to fetch");
      }
      return null;
    });
    const site = twoLanguageSite();
    const twoLanguageRevision: ContentRevision = {
      ...revision,
      definition: { ...site, blog: { ...site.blog, posts: [post()] } },
    };

    render(summary(), null, post(), [], twoLanguageRevision);
    await bodyEditorShown();
    await userEvent.click(page.getByRole("button", { name: "Save changes" }));

    await resultUnknownShown();
    expectFieldsOffAndRetryOn();
    const languageButtons = Array.from(
      document.querySelectorAll<HTMLButtonElement>(
        '[role="group"][aria-label="Language"] button',
      ),
    );
    expect(languageButtons.length, "a button for each language").toBe(2);
    await userEvent.click(languageButtons[1]!);
    await waitForCheck(
      () => languageButtons[1]!.getAttribute("aria-pressed") === "true",
      "the second language to be shown",
    );
  });

  it("keeps the text and gives no advice to refresh when another change is refused", async () => {
    stubPublishingReadiness((url) =>
      url === "/api/foundry-cms/revisions"
        ? Response.json(
            { error: "revision_conflict", currentRevision: 5 },
            { status: 409 },
          )
        : null,
    );
    const sentence =
      "The change was not accepted. Your text is not saved. Copy your text " +
      "before you refresh.";

    render(summary(), null, { ...post(), targetVisibility: "public" }, [postId]);
    await bodyEditorShown();
    await typeTitle("Tide notes at dawn");
    await userEvent.click(page.getByRole("button", { name: "Unpublish" }));

    await waitForCheck(
      () =>
        Array.from(document.querySelectorAll('[role="alert"]')).some(
          (alert) => alert.textContent === sentence,
        ),
      "the sentence for a refused change while the text is not saved",
    );
    expect(titleInput().value).toBe("Tide notes at dawn");
    expect(document.body.textContent).not.toContain("Refresh");
    expect(leaveIsWarned(), "a warning after the refused change").toBe(true);
  });

  it("saves the main image description to the post's main image description field", async () => {
    const submitted: Array<{ url: string; body: string }> = [];
    stubPublishingReadiness((url, init) => {
      submitted.push({ url, body: String(init?.body) });
      return Response.json({}, { status: 409 });
    });
    const withImage: BlogPost = {
      ...post(),
      mainImage: { url: "/api/media/asset_tide", alt: "The harbour wall" },
    };

    render(summary(), null, withImage);

    const description = page.getByRole("textbox", {
      name: "Main image description",
    });
    await expect.element(description).toHaveValue("The harbour wall");
    await userEvent.clear(description);
    await userEvent.type(description, "The harbour wall at low tide");
    await userEvent.click(page.getByRole("button", { name: "Save changes" }));

    await waitFor(() =>
      submitted.some(({ body }) => body.includes('"edit_blog_post"')),
    );
    const saved = JSON.parse(
      submitted.find(({ body }) => body.includes('"edit_blog_post"'))!.body,
    ) as { postId: string; post: Pick<BlogPost, "mainImage"> };
    expect(saved.postId).toBe(postId);
    expect(saved.post.mainImage).toEqual({
      url: "/api/media/asset_tide",
      alt: "The harbour wall at low tide",
    });
    // The saved post's description is the value of its editable field, the
    // path the review summary and a translation use (#374).
    const definition = {
      ...referenceSiteDefinition,
      blog: {
        ...referenceSiteDefinition.blog,
        posts: [{ ...withImage, mainImage: saved.post.mainImage }],
      },
    };
    expect(
      listEditableSiteFields(definition).find(
        ({ path }) => path === `${postId}.mainImage.alt`,
      ),
    ).toMatchObject({
      label: "Post main image description",
      value: "The harbour wall at low tide",
    });
  });
});

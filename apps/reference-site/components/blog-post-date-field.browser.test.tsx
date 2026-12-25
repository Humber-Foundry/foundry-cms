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

import { leaveIsWarned } from "../src/test-support/leave-warning";
import { waitFor } from "../src/test-support/wait-for";
import { slugTakenMessage } from "./blog-operations";
import { BlogPostComposer, type BlogPostDraft } from "./blog-post-composer";
import { NewBlogPostScreen } from "./new-blog-post-screen";

/**
 * Issue #271, ADR-0077: the post screen's date field. Day, Month and Year;
 * the day may stay empty. A new post starts with today's date in the site
 * time zone. Another language shows the date and does not change it.
 *
 * The form before this change has no date field, so each test that needs
 * the field fails at once there, when it looks for the field. The guard
 * test checks behaviour that stays the same, and passes on both.
 */

const workspaceId = createContentWorkspaceId("workspace_post_date_field");
const postId = createBlogPostId("00000000-0000-4000-8000-000000000272");

function site(publishedOn?: string): SiteDefinition {
  const post: BlogPost = {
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
    ...(publishedOn === undefined ? {} : { publishedOn }),
  };
  return {
    ...referenceSiteDefinition,
    site: {
      ...referenceSiteDefinition.site,
      languages: { default: "en", available: ["en", "fr"], addressMode: "prefixed" },
    },
    blog: { ...referenceSiteDefinition.blog, posts: [post] },
  };
}

const newPostRevision: ContentRevision = {
  workspaceId,
  revision: 4,
  definition: referenceSiteDefinition,
  inputs: {
    contentHash: "a".repeat(64),
    schemaVersion: referenceSiteDefinition.schemaVersion,
    rendererVersion: "1".repeat(40),
    productionBase: "published:site_reference@1.0.0",
  },
  createdAt: "2026-09-01T00:00:00.000Z",
  createdBy: createContentActorId("membership-editor"),
};

describe("the date field of a blog post (#271)", () => {
  let root: ReturnType<typeof createRoot> | undefined;

  afterEach(() => {
    vi.unstubAllGlobals();
    if (root !== undefined) flushSync(() => root!.unmount());
    root = undefined;
    document.body.replaceChildren();
  });

  /** Renders the form of a saved post, or of a new post, and records saves. */
  function render(
    options: Readonly<{ definition?: SiteDefinition; newPostDate?: string }> = {},
  ) {
    const saves: BlogPostDraft[] = [];
    const definition = options.definition;
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    flushSync(() => {
      root!.render(
        createElement(BlogPostComposer, {
          editorId: "post-body",
          ...(definition === undefined
            ? { newPostDate: options.newPostDate }
            : {
                initialPost: definition.blog.posts[0]!,
                draft: { definition, postId },
              }),
          media: { csrfToken: "csrf-token", workspaceId, siteImages: [] },
          busy: false,
          saveLabel: "Save changes",
          onSave: (post) => saves.push(post),
          onCancel: () => undefined,
        }),
      );
    });
    return saves;
  }

  const dateGroup = () => page.getByRole("group", { name: "Date shown on the post" });
  const input = (id: string) => document.getElementById(id) as HTMLInputElement;
  const day = () => input("post-body-date-day");
  const month = () => document.getElementById("post-body-date-month") as HTMLSelectElement;
  const year = () => input("post-body-date-year");
  const save = () => userEvent.click(page.getByRole("button", { name: "Save changes" }));
  const typedDate = () => [day().value, month().value, year().value];

  /** The text of the messages that describe a field. */
  function describedText(element: Element): string {
    return (element.getAttribute("aria-describedby") ?? "")
      .split(" ")
      .map((id) => document.getElementById(id)?.textContent ?? "")
      .join(" ");
  }

  /**
   * No date sentence, and no error sentence anywhere on the form. The form
   * keeps an empty `.composer-error` line for the keywords, so only a line
   * with text counts.
   */
  function noErrorSentence() {
    expect(document.getElementById("post-body-date-refusal"), "no date sentence").toBeNull();
    expect(
      [...document.querySelectorAll(".composer-error")]
        .map((element) => element.textContent?.trim())
        .filter(Boolean),
      "no error sentence on the form",
    ).toEqual([]);
  }

  async function focusIsOn(id: string) {
    await waitFor(() => document.activeElement?.id === id, `the focus in #${id}`);
  }

  it("shows a full date in its three fields, and saves it", async () => {
    const saves = render({ definition: site("2026-03-01") });
    await expect.element(dateGroup()).toBeVisible();
    expect(typedDate()).toEqual(["1", "3", "2026"]);
    expect(month().selectedOptions[0]?.textContent).toBe("March");

    await save();

    expect(saves.map((post) => post.publishedOn)).toEqual(["2026-03-01"]);
  });

  it("starts a new post with today's date, and saves it", async () => {
    const saves = render({ newPostDate: "2026-12-25" });
    await expect.element(dateGroup()).toBeVisible();
    expect(typedDate()).toEqual(["25", "12", "2026"]);
    // An untouched date is no reason for a sentence (#521).
    noErrorSentence();

    await userEvent.type(page.getByRole("textbox", { name: "Title" }), "Harbour walk");
    await userEvent.fill(page.getByRole("textbox", { name: "Post body" }), "A walk by the harbour.");
    await save();

    expect(saves.map((post) => post.publishedOn)).toEqual(["2026-12-25"]);
  });

  // Guard: the form before this change also sends no date for this post.
  it("keeps an undated post undated when the Owner saves it (guard)", async () => {
    const saves = render({ definition: site() });
    await userEvent.fill(page.getByRole("textbox", { name: "Title" }), "Tide notes, spring");

    await save();

    expect(saves).toHaveLength(1);
    expect("publishedOn" in saves[0]!).toBe(false);
  });

  it("opens a month-only date with an empty day, and saves it", async () => {
    const saves = render({ definition: site("2025-11") });
    await expect.element(dateGroup()).toBeVisible();
    expect(typedDate()).toEqual(["", "11", "2025"]);

    await save();

    expect(saves.map((post) => post.publishedOn)).toEqual(["2025-11"]);
  });

  it("removes the date with Remove the date", async () => {
    const saves = render({ definition: site("2026-03-01") });
    await expect.element(dateGroup()).toBeVisible();

    await userEvent.click(page.getByRole("button", { name: "Remove the date" }));

    expect(typedDate()).toEqual(["", "", ""]);
    // The button takes itself away, so the focus must go to Day, not to
    // the page body.
    await focusIsOn("post-body-date-day");
    expect(document.activeElement?.id, "the focus is on Day").toBe("post-body-date-day");
    expect(document.querySelector(".composer-date-remove")).toBeNull();
    await save();
    expect(saves).toHaveLength(1);
    expect("publishedOn" in saves[0]!).toBe(false);
  });

  it("refuses 31 February on Save, says why at the field, and keeps the typed values", async () => {
    const saves = render({ definition: site("2026-03-01") });
    await expect.element(dateGroup()).toBeVisible();
    await userEvent.fill(page.getByRole("textbox", { name: "Day" }), "31");
    await userEvent.selectOptions(page.getByRole("combobox", { name: "Month" }), "2");
    // No sentence before the Save (#521).
    noErrorSentence();

    await save();

    expect(saves, "the save sent nothing").toEqual([]);
    await focusIsOn("post-body-date-day");
    expect(typedDate()).toEqual(["31", "2", "2026"]);
    expect(day().getAttribute("aria-invalid")).toBe("true");
    expect(describedText(day())).toContain("February 2026 has no day 31.");
  });

  it("refuses a month with no year, then saves once the year is typed", async () => {
    const saves = render({ definition: site() });
    await expect.element(dateGroup()).toBeVisible();
    // An undated post opens with empty fields.
    expect(typedDate()).toEqual(["", "", ""]);
    await userEvent.selectOptions(page.getByRole("combobox", { name: "Month" }), "4");

    await save();

    expect(saves, "the save sent nothing").toEqual([]);
    await focusIsOn("post-body-date-year");
    expect(describedText(year())).toContain(
      "Give the month and the year, or leave all three fields empty.",
    );

    // After a Save, the sentence follows the typing.
    await userEvent.fill(page.getByRole("textbox", { name: "Year" }), "2025");
    noErrorSentence();
    await save();
    expect(saves.map((post) => post.publishedOn)).toEqual(["2025-04"]);
  });

  it("shows the date in French as a visitor reads it, with no field to change it", async () => {
    render({ definition: site("2026-03-01") });
    await expect.element(dateGroup()).toBeVisible();

    await userEvent.click(page.getByRole("button", { name: "French", exact: true }));

    await expect.element(page.getByText(/^Shown as/u)).toHaveTextContent(
      "Shown as “1er mars 2026”. The date is shared by English and French. Change it in English.",
    );
    expect(document.querySelector('[lang="fr"] time')?.textContent).toBe("1er mars 2026");
    expect(document.getElementById("post-body-date-day")).toBeNull();
  });

  it("goes back to English and to the field when a date typed there is refused", async () => {
    const saves = render({ definition: site("2026-03-01") });
    await expect.element(dateGroup()).toBeVisible();
    await userEvent.fill(page.getByRole("textbox", { name: "Day" }), "32");
    await userEvent.click(page.getByRole("button", { name: "French", exact: true }));

    await save();

    expect(saves, "the save sent nothing").toEqual([]);
    await focusIsOn("post-body-date-day");
    await expect
      .element(page.getByRole("button", { name: "English", exact: true }))
      .toHaveAttribute("aria-pressed", "true");
    expect(describedText(day())).toContain("Write the day as a number from 1 to 31.");
  });

  it("keeps the language shown first, and puts the date after the title", async () => {
    // A French summary the draft has, so a blank one is refused (#521).
    const saves = render({
      definition: setTranslation(site("2026-03-01"), "fr", `${postId}.excerpt`, "Les marées."),
    });
    await expect.element(dateGroup()).toBeVisible();
    await userEvent.fill(page.getByRole("textbox", { name: "Title" }), "   ");
    await userEvent.fill(page.getByRole("textbox", { name: "Day" }), "31");
    await userEvent.selectOptions(page.getByRole("combobox", { name: "Month" }), "2");
    await userEvent.click(page.getByRole("button", { name: "French", exact: true }));
    const summary = page.getByText(/^Post settings/u);
    if (!summary.element().closest("details")!.open) await userEvent.click(summary);
    await userEvent.fill(input("post-body-excerpt"), "");

    await save();

    expect(saves, "the save sent nothing").toEqual([]);
    await waitFor(
      () => document.activeElement?.id === "post-body-excerpt",
      "the focus is on the French summary first",
    );

    // Then the English title, and only then the date.
    await userEvent.fill(input("post-body-excerpt"), "Les marées hautes.");
    await save();
    await focusIsOn("post-body-title");
    await userEvent.fill(page.getByRole("textbox", { name: "Title" }), "Tide notes");
    await save();
    await focusIsOn("post-body-date-day");
    expect(describedText(day())).toContain("February 2026 has no day 31.");
    expect(saves, "nothing was sent").toEqual([]);
  });

  it("shows a refused date from French in English, as it shows a refused English title", async () => {
    render({ definition: site("2026-03-01") });
    await expect.element(dateGroup()).toBeVisible();
    const french = () => userEvent.click(page.getByRole("button", { name: "French", exact: true }));
    const english = page.getByRole("button", { name: "English", exact: true });

    // A refused English title, saved from French.
    await userEvent.fill(page.getByRole("textbox", { name: "Title" }), "   ");
    await french();
    await save();
    await expect.element(english).toHaveAttribute("aria-pressed", "true");
    await focusIsOn("post-body-title");
    expect(describedText(input("post-body-title"))).toContain("Enter at least one visible character.");

    // Only a refused date, saved from French: the same way.
    await userEvent.fill(page.getByRole("textbox", { name: "Title" }), "Tide notes");
    await userEvent.fill(page.getByRole("textbox", { name: "Day" }), "31");
    await userEvent.selectOptions(page.getByRole("combobox", { name: "Month" }), "2");
    await french();
    await save();
    await expect.element(english).toHaveAttribute("aria-pressed", "true");
    await focusIsOn("post-body-date-day");
    expect(describedText(day())).toContain("February 2026 has no day 31.");
  });

  it("says in French that an undated post has no date, and where to set it", async () => {
    render({ definition: site() });
    await expect.element(dateGroup()).toBeVisible();

    await userEvent.click(page.getByRole("button", { name: "French", exact: true }));

    await expect.element(page.getByText(/^This post has no date/u)).toHaveTextContent(
      "This post has no date. The date is shared by English and French. Set it in English.",
    );
    expect(document.getElementById("post-body-date-day")).toBeNull();
  });
});

describe("the date field on the new post screen (#271)", () => {
  let root: ReturnType<typeof createRoot> | undefined;

  afterEach(() => {
    vi.unstubAllGlobals();
    if (root !== undefined) flushSync(() => root!.unmount());
    root = undefined;
    document.body.replaceChildren();
  });

  function render() {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    flushSync(() => {
      root!.render(
        createElement(NewBlogPostScreen, {
          revision: newPostRevision,
          csrfToken: "csrf-token",
          siteImages: [],
          today: "2026-12-25",
        }),
      );
    });
  }

  it("does not count today's date as unsaved text on a new post", async () => {
    vi.stubGlobal("fetch", async () => Response.json({}));
    render();
    await expect
      .element(page.getByRole("group", { name: "Date shown on the post" }))
      .toBeVisible();

    expect(leaveIsWarned(), "no warning for a post the Owner did not touch").toBe(false);
  });

  it("keeps the typed date when the server refuses the post for its web address", async () => {
    vi.stubGlobal("fetch", async (requested: RequestInfo | URL) =>
      String(requested) === "/api/foundry-cms/revisions"
        ? Response.json(
            { error: "validation_failed", fields: { blog: "slug_already_exists" } },
            { status: 422 },
          )
        : Response.json({}),
    );
    render();
    await expect
      .element(page.getByRole("group", { name: "Date shown on the post" }))
      .toBeVisible();
    await userEvent.type(page.getByRole("textbox", { name: "Title", exact: true }), "Spring tides");
    await userEvent.fill(page.getByRole("textbox", { name: "Post body" }), "High water at six.");
    await userEvent.fill(page.getByRole("textbox", { name: "Day" }), "4");
    await userEvent.selectOptions(page.getByRole("combobox", { name: "Month" }), "4");
    await userEvent.fill(page.getByRole("textbox", { name: "Year" }), "2025");

    await userEvent.click(page.getByRole("button", { name: "Save draft" }));

    await waitFor(
      () =>
        Array.from(document.querySelectorAll('[role="alert"]')).some(
          (alert) => alert.textContent === slugTakenMessage,
        ),
      "the sentence for a web address another post uses",
    );
    const value = (id: string) =>
      (document.getElementById(id) as HTMLInputElement | HTMLSelectElement).value;
    expect(["day", "month", "year"].map((part) => value(`post-body-date-${part}`))).toEqual([
      "4",
      "4",
      "2025",
    ]);
  });
});

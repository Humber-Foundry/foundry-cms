import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { createContentWorkspaceId } from "@humber-foundry/application";
import {
  createBlogPostId,
  createRichTextDocumentFromPlainText,
  referenceSiteDefinition,
  setTranslation,
  type BlogPost,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import { waitFor } from "../src/test-support/wait-for";
import { BlogPostComposer } from "./blog-post-composer";

/**
 * Issue #521: the blog form checks its texts in every language when the
 * Owner presses Save. A refused text sends nothing. The form shows each
 * reason at its field, switches to the language of the first refused
 * field, opens its section, and puts the focus in it. All typed text stays.
 *
 * Each test's first check after Save fails at once on the form before
 * #521, never at a wait. Most tests check first that nothing was sent,
 * because that form sent these saves. The web address test checks first
 * that the address is marked refused: there the browser's own pattern
 * check stopped the save, and showed no mark at the field.
 */

const workspaceId = createContentWorkspaceId("workspace_post_field_checks");
const postId = createBlogPostId("00000000-0000-4000-8000-000000000521");
const blank = "Enter at least one visible character.";
const tooManyKeywords = "Use at most 12 keywords, separated by commas.";

function site(): SiteDefinition {
  const post: BlogPost = {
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
  return {
    ...referenceSiteDefinition,
    site: {
      ...referenceSiteDefinition.site,
      languages: { default: "en", available: ["en", "fr"], addressMode: "prefixed" },
    },
    blog: { ...referenceSiteDefinition.blog, posts: [post] },
  };
}

describe("the blog form's checks on Save (#521)", () => {
  let root: ReturnType<typeof createRoot> | undefined;

  afterEach(() => {
    if (root !== undefined) flushSync(() => root!.unmount());
    root = undefined;
    document.body.replaceChildren();
  });

  /** Renders the form of a saved post, and records each save it sends. */
  function render(saved: boolean = true, definition: SiteDefinition = site()) {
    const saves: unknown[] = [];
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    flushSync(() => {
      root!.render(
        createElement(BlogPostComposer, {
          editorId: "post-body",
          ...(saved
            ? {
                initialPost: definition.blog.posts[0]!,
                draft: { definition, postId },
              }
            : {}),
          media: { csrfToken: "csrf-token", workspaceId, siteImages: [] },
          busy: false,
          saveLabel: "Save changes",
          onSave: (post, translations) => saves.push({ post, translations }),
          onCancel: () => undefined,
        }),
      );
    });
    return { host, saves };
  }

  const field = (id: string) => document.getElementById(id) as HTMLInputElement;
  const body = () => page.getByRole("textbox", { name: "Post body" });
  const save = () => userEvent.click(page.getByRole("button", { name: "Save changes" }));

  /** Opens one closed section of the form by its summary. */
  async function openSection(name: RegExp) {
    const summary = page.getByText(name);
    const details = summary.element().closest("details")!;
    if (!details.open) await userEvent.click(summary);
  }

  /** The text of the message that describes a field. */
  function describedText(element: Element): string {
    return (element.getAttribute("aria-describedby") ?? "")
      .split(" ")
      .map((id) => document.getElementById(id)?.textContent ?? "")
      .join(" ");
  }

  async function focusIsOn(id: string) {
    await waitFor(() => document.activeElement?.id === id, `the focus in #${id}`);
  }

  it("refuses an empty body on Save, says why at the field, and keeps every typed text", async () => {
    const { saves } = render();
    await userEvent.fill(page.getByRole("textbox", { name: "Title" }), "Tide notes, revised");
    await userEvent.fill(
      page.getByRole("textbox", { name: "Main image description" }),
      "The wall at low water",
    );
    await openSection(/^Post settings/u);
    await openSection(/^SEO and sharing/u);
    const typed: ReadonlyArray<readonly [string, string]> = [
      ["post-body-excerpt", "A summary typed by the Owner."],
      ["post-body-slug", "tide-notes-revised"],
      ["post-body-seo-title", "Tides, an SEO title"],
      ["post-body-seo-description", "An SEO description."],
      ["post-body-seo-keywords", "tides, harbour"],
      ["post-body-share-image-alt", "A thumbnail description"],
    ];
    for (const [id, text] of typed) await userEvent.fill(field(id), text);
    await userEvent.fill(body(), "");

    await save();

    expect(saves, "the save sent nothing").toEqual([]);
    const editor = body().element();
    await waitFor(
      () => editor.getAttribute("aria-invalid") === "true" && describedText(editor).includes(blank),
      "the body to be marked refused, with its sentence",
    );
    await focusIsOn("post-body");
    expect(field("post-body-title").value).toBe("Tide notes, revised");
    expect(field("post-body-main-image-alt").value).toBe("The wall at low water");
    for (const [id, text] of typed) expect(field(id).value, id).toBe(text);

    // The sentence stays until the body has visible text.
    await userEvent.fill(body(), "Low water at noon.");
    await waitFor(() => !describedText(body().element()).includes(blank), "the sentence to go");
    await save();
    expect(saves).toHaveLength(1);
  });

  it("refuses an empty French body and summary the draft has, with the same sentence", async () => {
    // A French body and summary the draft has. A blank French text the
    // draft never had counts as no translation, and is not refused.
    const withFrenchBody = setTranslation(
      site(),
      "fr",
      `${postId}.body`,
      createRichTextDocumentFromPlainText("Ce que les marées nous ont appris."),
    );
    const { saves } = render(
      true,
      setTranslation(withFrenchBody, "fr", `${postId}.excerpt`, "Les marées."),
    );
    await userEvent.click(page.getByRole("button", { name: "French", exact: true }));
    await openSection(/^Post settings/u);
    await userEvent.fill(field("post-body-excerpt"), "");
    await userEvent.click(page.getByText(/^Post settings/u));
    expect(field("post-body-excerpt").closest("details")!.open, "Post settings is closed").toBe(false);
    await userEvent.fill(body(), "");

    await save();

    expect(saves, "the save sent nothing").toEqual([]);
    const editor = body().element();
    await waitFor(
      () => editor.getAttribute("aria-invalid") === "true" && describedText(editor).includes(blank),
      "the French body to be marked refused, with its sentence",
    );
    await focusIsOn("post-body");

    // With the body written, the blank French summary is the first refused
    // text. Its closed section opens, and the focus goes to it.
    await userEvent.fill(body(), "Les marées hautes.");
    await save();

    expect(saves, "the second save sent nothing").toEqual([]);
    await focusIsOn("post-body-excerpt");
    const summary = field("post-body-excerpt");
    expect(summary.closest("details")!.open).toBe(true);
    expect(summary.getAttribute("aria-invalid")).toBe("true");
    expect(describedText(summary)).toContain(blank);
  });

  it("shows a refused French text in a closed section, from English, with the focus in it", async () => {
    const { saves } = render();
    await userEvent.click(page.getByRole("button", { name: "French", exact: true }));
    await openSection(/^SEO and sharing/u);
    const thirteen = Array.from({ length: 13 }, (_, index) => `mot${index + 1}`).join(", ");
    await userEvent.fill(field("post-body-seo-keywords"), thirteen);
    // Close the section, and go back to English.
    await userEvent.click(page.getByText(/^SEO and sharing/u));
    await userEvent.click(page.getByRole("button", { name: "English", exact: true }));
    await expect
      .element(page.getByRole("button", { name: "English", exact: true }))
      .toHaveAttribute("aria-pressed", "true");

    await save();

    expect(saves, "the save sent nothing").toEqual([]);
    await expect
      .element(page.getByRole("button", { name: "French", exact: true }))
      .toHaveAttribute("aria-pressed", "true");
    await focusIsOn("post-body-seo-keywords");
    const keywords = field("post-body-seo-keywords");
    expect(keywords.closest("details")!.open).toBe(true);
    expect(keywords.value).toBe(thirteen);
    expect(keywords.getAttribute("aria-invalid")).toBe("true");
    expect(describedText(keywords)).toContain(tooManyKeywords);
  });

  it("sends the post with no French title when the Owner erases a French title the draft never had", async () => {
    const { saves } = render();
    await userEvent.click(page.getByRole("button", { name: "French", exact: true }));
    const title = page.getByRole("textbox", { name: "Title" });
    await userEvent.fill(title, "Notes de marées");
    await userEvent.fill(title, "");

    await save();

    expect(saves, "the save was sent").toHaveLength(1);
    const { translations } = saves[0] as {
      translations?: { edits: ReadonlyArray<{ path: string }> };
    };
    expect((translations?.edits ?? []).map(({ path }) => path)).not.toContain(`${postId}.title`);
    // The field still shows what the Owner left in it.
    expect(field("post-body-title").value).toBe("");
  });

  it("refuses a badly formed web address in a closed section, and opens it at the field", async () => {
    const slugSentence = "Use at most 120 lowercase letters, numbers, and single hyphens.";
    const { saves } = render();
    await openSection(/^SEO and sharing/u);
    await userEvent.fill(field("post-body-slug"), "Tide Notes");
    await userEvent.click(page.getByText(/^SEO and sharing/u));

    await save();

    const slug = field("post-body-slug");
    expect(slug.getAttribute("aria-invalid"), "the address is marked refused").toBe("true");
    expect(saves, "the save sent nothing").toEqual([]);
    await focusIsOn("post-body-slug");
    expect(slug.closest("details")!.open).toBe(true);
    expect(slug.value).toBe("Tide Notes");
    expect(describedText(slug)).toContain(slugSentence);

    // After the Save, the sentence follows the typing: it goes as soon as
    // the address is right.
    await userEvent.fill(slug, "tide-notes-revised");
    await waitFor(
      () => slug.getAttribute("aria-invalid") !== "true" && !describedText(slug).includes(slugSentence),
      "the address sentence to go once the address is right",
    );
  });

  it("refuses a title of only spaces on Save, and says why under the title", async () => {
    const { saves } = render();
    const title = page.getByRole("textbox", { name: "Title" });
    await userEvent.fill(title, "   ");

    await save();

    expect(saves, "the save sent nothing").toEqual([]);
    await focusIsOn("post-body-title");
    expect(field("post-body-title").value).toBe("   ");
    expect(field("post-body-title").getAttribute("aria-invalid")).toBe("true");
    expect(describedText(field("post-body-title"))).toContain(blank);
  });

  it("shows no sentence on a new post the Owner has not touched", async () => {
    const { host } = render(false);
    await waitFor(
      () => document.querySelector('[contenteditable="true"]') !== null,
      "the post body editor to be shown",
    );
    expect(host.textContent).not.toContain(blank);
    expect(host.querySelector('[aria-invalid="true"]')).toBeNull();
  });
});

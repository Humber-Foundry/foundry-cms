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
import { referenceSiteDefinition } from "@humber-foundry/site-definition";

import { NewBlogPostScreen } from "./new-blog-post-screen";
import { leaveIsWarned } from "../src/test-support/leave-warning";
import { waitFor } from "../src/test-support/wait-for";

const workspaceId = createContentWorkspaceId("workspace_new_blog_post_screen");

const revision: ContentRevision = {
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

describe("the screen for a new blog post", () => {
  let root: ReturnType<typeof createRoot> | undefined;

  afterEach(() => {
    vi.unstubAllGlobals();
    if (root !== undefined) flushSync(() => root!.unmount());
    document.body.replaceChildren();
  });

  function render() {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    flushSync(() => {
      root!.render(
        createElement(NewBlogPostScreen, {
          revision,
          csrfToken: "csrf-token",
          siteImages: [],
          today: "2026-12-25",
        }),
      );
    });
  }

  it("warns before the page is left and keeps the text when the first save is refused", async () => {
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) =>
      String(input) === "/api/foundry-cms/revisions"
        ? Response.json(
            { error: "revision_conflict", currentRevision: 5 },
            { status: 409 },
          )
        : Response.json({}),
    );
    const sentence =
      "Your text is not saved, because the draft was changed somewhere " +
      "else. Copy your text before you refresh.";

    render();
    await waitFor(
      () => document.querySelector('[contenteditable="true"]') !== null,
      "the post body editor to be shown",
    );
    expect(leaveIsWarned(), "no warning before the Owner types").toBe(false);

    await userEvent.type(
      page.getByRole("textbox", { name: "Title", exact: true }),
      "Spring tides",
    );
    // A new post has no saved copy, so all of its text is lost on a reload.
    expect(leaveIsWarned(), "a warning while the new post is not saved").toBe(
      true,
    );

    // The form refuses a post with no body text on Save (#521).
    await userEvent.fill(
      page.getByRole("textbox", { name: "Post body" }),
      "High water at six.",
    );
    await userEvent.click(page.getByRole("button", { name: "Save draft" }));

    await waitFor(
      () =>
        Array.from(document.querySelectorAll('[role="alert"]')).some(
          (alert) => alert.textContent === sentence,
        ),
      "the sentence for a draft changed elsewhere before the first save",
    );
    expect(
      document.querySelector<HTMLInputElement>('input[name="title"]')!.value,
    ).toBe("Spring tides");
    expect(document.body.textContent).not.toContain("Refresh and try again");
    expect(leaveIsWarned(), "a warning after the refused save").toBe(true);
  });
});

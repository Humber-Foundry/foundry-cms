import { afterEach, describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";

import {
  blankTextRefusal,
  createRichTextDocumentFromPlainText,
  parseSerializedRichTextDocument,
  richTextDocumentHasVisibleText,
  serializeRichTextDocument,
  type SerializedRichTextDocument,
} from "@humber-foundry/site-definition";

import type { PageFieldEditResult } from "./page-field-changed-elsewhere";
import { RichTextEditor, type RichTextRefusal } from "./rich-text-editor";

/**
 * A lock of the rich-text editor is not a change the Owner made (#516). It
 * sends no text, and it keeps the "Not saved" state of a refused text.
 */

const mounted: { root: Root; host: HTMLElement }[] = [];

afterEach(() => {
  while (mounted.length > 0) {
    const entry = mounted.pop()!;
    flushSync(() => entry.root.unmount());
    entry.host.remove();
  }
});

async function waitFor(check: () => boolean, what: string): Promise<void> {
  for (let index = 0; index < 250; index += 1) {
    if (check()) return;
    await new Promise((resolve) => window.setTimeout(resolve, 20));
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function selectAll(): Promise<void> {
  await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}");
}

/**
 * Draws the editor with `value`. The caller's `onChange` refuses a text with
 * no visible text, as a page field does, and stores every other text. The
 * value it gets back does not change, so after a stored key the editor's
 * text is not the value it was given.
 */
function mountEditor(value: SerializedRichTextDocument) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  mounted.push({ root, host });
  const changes: SerializedRichTextDocument[] = [];
  const refusals: (RichTextRefusal | null)[] = [];
  const onChange = (next: SerializedRichTextDocument): PageFieldEditResult => {
    changes.push(next);
    return richTextDocumentHasVisibleText(parseSerializedRichTextDocument(next))
      ? { stored: next }
      : { refused: blankTextRefusal };
  };
  const draw = (disabled: boolean) =>
    flushSync(() =>
      root.render(
        createElement(RichTextEditor, {
          id: "body-editor",
          value,
          disabled,
          describedBy: "body-error",
          invalid: false,
          label: "Body",
          onChange,
          onRefusalChange: (refusal: RichTextRefusal | null) => {
            refusals.push(refusal);
          },
        }),
      ),
    );
  draw(false);
  const field = () => host.querySelector<HTMLElement>("[contenteditable]");
  return { changes, refusals, draw, field };
}

describe("a lock of the rich-text editor (#516)", () => {
  const value = serializeRichTextDocument(createRichTextDocumentFromPlainText("Bring your notes"));

  it("keeps the not-saved state of an emptied text through a lock and after it, until the Owner types", async () => {
    const { refusals, draw, field } = mountEditor(value);
    await waitFor(() => field() !== null, "the editor");
    await userEvent.click(field()!);
    await selectAll();
    await userEvent.keyboard("{Backspace}");
    await waitFor(() => refusals.at(-1)?.state === "typing", "the refused empty text");
    const emptied = refusals.length;

    draw(true);
    await waitFor(() => field()!.getAttribute("contenteditable") === "false", "the locked editor");
    draw(false);
    await waitFor(() => field()!.getAttribute("contenteditable") === "true", "the unlocked editor");

    // Checks with no wait: a lost state must fail here, not at a time limit.
    expect(
      refusals.slice(emptied),
      "the refusals the editor said during the lock and after it",
    ).not.toContain(null);
    expect(refusals.at(-1)?.state, "the refusal state after the lock").toBe("left");
    expect(field()!.textContent, "the draft's text in the editor").toBe("Bring your notes");

    await userEvent.click(field()!);
    await userEvent.keyboard("!");
    await waitFor(() => refusals.at(-1) === null, "the end of the not-saved state when the Owner types");
  });

  it("sends no text at the first draw, at a lock or at an unlock", async () => {
    const { changes, draw, field } = mountEditor(value);
    await waitFor(() => field() !== null, "the editor");
    expect(changes, "the texts sent at the first draw").toEqual([]);

    // A stored key: the editor's text is now not the value it was given.
    await userEvent.click(field()!);
    await selectAll();
    await userEvent.keyboard("{ArrowRight}");
    await userEvent.keyboard("!");
    await waitFor(() => changes.length === 1, "the text of the Owner's key");

    draw(true);
    await waitFor(() => field()!.getAttribute("contenteditable") === "false", "the locked editor");
    expect(changes, "the texts sent at the lock").toHaveLength(1);
    draw(false);
    await waitFor(() => field()!.getAttribute("contenteditable") === "true", "the unlocked editor");
    expect(changes, "the texts sent at the unlock").toHaveLength(1);
  });
});

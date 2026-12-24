import { describe, expect, it } from "vitest";

import { siteFieldEditRefusal } from "@humber-foundry/site-definition";

import { installedPageComponentRegistry } from "../foundry/page-components";
import { installedSiteDefinition } from "../foundry/site-definition";
import {
  canvasCannotStoreTextMessage,
  canvasRefusedAfterLeavingMessage,
  canvasRefusedWhileTypingMessage,
  fieldCannotStoreTextMessage,
  refusedAfterLeavingMessage,
  refusedInFieldStatusMessage,
  refusedWhileTypingMessage,
} from "./refused-text-messages";

/**
 * The approved sentences for a refused text (#485, #488). A page field
 * beside the canvas uses the field sentences. A canvas text uses the canvas
 * sentences, because the Owner sees it as text on the page, not as a field.
 * Each sentence has one row, with its exact words.
 */

const reason = "Enter at least one visible character.";

describe("the messages for a refused text", () => {
  it.each([
    {
      name: "page field, while typing (#485)",
      message: refusedWhileTypingMessage(reason),
      expected:
        "Enter at least one visible character. Not saved yet. If you leave this field now, it shows your draft's text again.",
    },
    {
      name: "page field, after leaving an empty text (#485)",
      message: refusedAfterLeavingMessage({ text: "", reason }),
      expected: "Not saved: an empty field. Enter at least one visible character.",
    },
    {
      name: "page field, after leaving a text (#485)",
      message: refusedAfterLeavingMessage({ text: "about-", reason }),
      expected: "Not saved: “about-”. Enter at least one visible character.",
    },
    {
      name: "side-panel field, the reason that names no other sentence (#506)",
      message: fieldCannotStoreTextMessage,
      expected: "This text cannot be stored in this field.",
    },
    {
      name: "status line, a side-panel field left with an empty text (#506)",
      message: refusedInFieldStatusMessage("Title", { text: "", reason }),
      expected: "Not saved in Title: the field was empty. Enter at least one visible character.",
    },
    {
      name: "status line, a side-panel field left with a text (#506)",
      message: refusedInFieldStatusMessage("Action URL", {
        text: "mailto:",
        reason: "Use a safe page, email, or HTTPS URL.",
      }),
      expected: "Not saved in Action URL: “mailto:”. Use a safe page, email, or HTTPS URL.",
    },
    {
      name: "canvas text, the reason that names no other sentence (#488)",
      message: canvasCannotStoreTextMessage,
      expected: "This text cannot be stored here.",
    },
    {
      name: "canvas text, while typing (#488)",
      message: canvasRefusedWhileTypingMessage(reason),
      expected:
        "Enter at least one visible character. Not saved yet. If you leave this text now, it shows your draft's text again.",
    },
    {
      name: "canvas text, after leaving an empty text (#488)",
      message: canvasRefusedAfterLeavingMessage({ text: "", reason }),
      expected: "Not saved: the text was empty. Enter at least one visible character.",
    },
    {
      name: "canvas text, after leaving a text of only spaces (#488)",
      message: canvasRefusedAfterLeavingMessage({ text: "   ", reason }),
      expected: "Not saved: “   ”. Enter at least one visible character.",
    },
  ])("$name", ({ message, expected }) => {
    expect(message).toBe(expected);
  });
});

// The side panel keeps an app-local copy of #485's sentence (the
// orchestrator's ruling on #506, Q2). The site definition package gives that
// sentence for a field path that does not exist, so the two stay equal.
describe("the side panel's reason that names no other sentence (#506)", () => {
  it("is the sentence the site definition gives for a field path that does not exist", () => {
    expect(
      siteFieldEditRefusal(
        installedSiteDefinition,
        { path: "section_does_not_exist.title", value: "A text" },
        installedPageComponentRegistry,
      ),
    ).toBe(fieldCannotStoreTextMessage);
  });
});

/**
 * The approved sentences for a text the draft does not take. A page field
 * beside the canvas (#485) and a canvas text (#488) each have their own
 * words: the Owner sees a canvas text as text on the page, not as a field.
 * A side-panel field of a section (#506) is a field, so it uses the page
 * field sentences. All are here, so each sentence has one source.
 */

/** A text that was not saved, and why. */
export type RefusedText = Readonly<{ text: string; reason: string }>;

/** The words after the reason while a page field shows a refused text (#485). */
export const notSavedYetMessage =
  "Not saved yet. If you leave this field now, it shows your draft's text again.";

/** The message while a page field shows a text the draft refused (#485). */
export function refusedWhileTypingMessage(reason: string): string {
  return `${reason} ${notSavedYetMessage}`;
}

/** The message after the Owner left a page field with a refused text (#485). */
export function refusedAfterLeavingMessage({ text, reason }: RefusedText): string {
  return text === ""
    ? `Not saved: an empty field. ${reason}`
    : `Not saved: “${text}”. ${reason}`;
}

/**
 * The reason at a side-panel field when the section's check refuses it for
 * a reason that names no other sentence (#506). It is #485's sentence. The
 * site definition package keeps its own copy, and a unit test keeps the two
 * equal (the orchestrator's ruling on #506, Q2).
 */
export const fieldCannotStoreTextMessage = "This text cannot be stored in this field.";

/**
 * The status line's message when a side-panel field with a refused text is
 * gone from view: the Owner selected another section, or closed the phone
 * sheet (#506). Far from the field, the message names the field by the
 * label the side panel shows for it.
 */
export function refusedInFieldStatusMessage(label: string, { text, reason }: RefusedText): string {
  return text === ""
    ? `Not saved in ${label}: the field was empty. ${reason}`
    : `Not saved in ${label}: “${text}”. ${reason}`;
}

/**
 * The reason on a canvas text when the section's check refuses it for a
 * reason that names no other sentence (#488). The page field sentence
 * says "field"; a canvas text is not a field.
 */
export const canvasCannotStoreTextMessage = "This text cannot be stored here.";

/** The words after the reason while a canvas text shows a refused text (#488). */
export const canvasNotSavedYetMessage =
  "Not saved yet. If you leave this text now, it shows your draft's text again.";

/** The message while a canvas text shows a text the check refused (#488). */
export function canvasRefusedWhileTypingMessage(reason: string): string {
  return `${reason} ${canvasNotSavedYetMessage}`;
}

/**
 * The message after the Owner left a canvas text with a refused text
 * (#488). The text then shows the draft's text again, so the empty case is
 * in the past tense.
 */
export function canvasRefusedAfterLeavingMessage({ text, reason }: RefusedText): string {
  return text === ""
    ? `Not saved: the text was empty. ${reason}`
    : `Not saved: “${text}”. ${reason}`;
}

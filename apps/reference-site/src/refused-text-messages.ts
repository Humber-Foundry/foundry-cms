/**
 * The approved sentences for a text the draft does not take. A page field
 * beside the canvas (#485) and a canvas text (#488) each have their own
 * words: the Owner sees a canvas text as text on the page, not as a field.
 * Both sets are here, so each sentence has one source.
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

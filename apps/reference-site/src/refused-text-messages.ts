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
 * A rich text the draft did not take (#516): its words, whether it holds a
 * picture, and the reason. A rich text is not quoted as markup, so the
 * message reads its words only.
 */
export type RefusedRichText = Readonly<{
  words: string;
  hasPicture: boolean;
  reason: string;
}>;

/**
 * The words and pictures of a serialized rich text, and the reason the
 * draft did not take it. A text that does not parse reads as no words and
 * no picture.
 */
export function refusedRichText(value: string, reason: string): RefusedRichText {
  const words: string[] = [];
  let hasPicture = false;
  const visit = (node: unknown): void => {
    if (typeof node !== "object" || node === null) return;
    const { type, text, children } = node as Record<string, unknown>;
    if (type === "image") hasPicture = true;
    if (type === "text" && typeof text === "string") words.push(text);
    if (Array.isArray(children)) {
      children.forEach(visit);
      // A space after each block, so two paragraphs do not run together.
      words.push(" ");
    }
  };
  try {
    visit(JSON.parse(value));
  } catch {
    // No words and no picture.
  }
  return { words: words.join("").replace(/\s+/gu, " ").trim(), hasPicture, reason };
}

/**
 * The message after the Owner left a page rich-text field with a text the
 * draft refused (#516). A text with no words is an empty field, also when
 * it holds only spaces or empty paragraphs. A text with a picture and no
 * words has its own sentence, because "an empty field" would be false.
 */
export function refusedRichTextAfterLeavingMessage(left: RefusedRichText): string {
  if (left.words === "" && left.hasPicture) {
    return `Not saved: the text had a picture but no words. ${left.reason}`;
  }
  return refusedAfterLeavingMessage({ text: left.words, reason: left.reason });
}

/**
 * The reason at a side-panel field when the section's check refuses it for
 * a reason that names no other sentence (#506). It is #485's sentence. The
 * site definition package keeps its own copy for a page field, and a unit
 * test keeps the two equal.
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
 * The status line's message when a side-panel rich text with a refused text
 * is gone from view (#516). A text with a picture and no words has its own
 * sentence, as at the field.
 */
export function refusedRichTextInFieldStatusMessage(label: string, left: RefusedRichText): string {
  if (left.words === "" && left.hasPicture) {
    return `Not saved in ${label}: the field had a picture but no words. ${left.reason}`;
  }
  return refusedInFieldStatusMessage(label, { text: left.words, reason: left.reason });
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

/**
 * The message after the Owner left a canvas rich text with a text the check
 * refused (#516). A text with a picture and no words has its own sentence,
 * because "the text was empty" would be false.
 */
export function canvasRefusedRichTextAfterLeavingMessage(left: RefusedRichText): string {
  if (left.words === "" && left.hasPicture) {
    return `Not saved: the text had a picture but no words. ${left.reason}`;
  }
  return canvasRefusedAfterLeavingMessage({ text: left.words, reason: left.reason });
}

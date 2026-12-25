/**
 * The approved sentences for a text the draft does not take. A page field
 * beside the canvas (#485) and a canvas text (#488) each have their own
 * words: the Owner sees a canvas text as text on the page, not as a field.
 * A side-panel field of a section (#506) is a field, so it uses the page
 * field sentences. All are here, so each sentence has one source.
 */

import {
  parseSerializedRichTextDocument,
  visitRichTextBlock,
  type RichTextDocument,
  type RichTextParagraph,
  type RichTextText,
} from "@humber-foundry/site-definition";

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
 * draft did not take it. The package's parser reads the text. Every text
 * here comes from the editor's serializer, which checks it, or is a
 * recovered blank text that parsed, so it parses. A text that does not
 * parse reads as no words and no picture.
 */
export function refusedRichText(value: string, reason: string): RefusedRichText {
  let parsed: RichTextDocument;
  try {
    parsed = parseSerializedRichTextDocument(value);
  } catch {
    return { words: "", hasPicture: false, reason };
  }
  const inline = (children: ReadonlyArray<RichTextText>): string =>
    children.map(({ text }) => text).join("");
  // A space between blocks, so two paragraphs do not run together.
  const paragraphs = (children: ReadonlyArray<RichTextParagraph>): string =>
    children.map((paragraph) => inline(paragraph.children)).join(" ");
  const blocks = parsed.children.map((block) =>
    visitRichTextBlock(block, {
      paragraph: (paragraph) => inline(paragraph.children),
      heading: (heading) => inline(heading.children),
      blockquote: (blockquote) => paragraphs(blockquote.children),
      bulletList: (list) => list.children.map((item) => paragraphs(item.children)).join(" "),
      orderedList: (list) => list.children.map((item) => paragraphs(item.children)).join(" "),
      image: () => "",
    }),
  );
  return {
    words: blocks.join(" ").replace(/\s+/gu, " ").trim(),
    hasPicture: parsed.children.some((block) => block.type === "image"),
    reason,
  };
}

/**
 * The first words after a rich text with a picture and no words was not
 * saved (#516). The message after leaving a page field or a side-panel
 * field, and the message after leaving a canvas text, use it, because
 * "an empty field" and "the text was empty" would be false. The status
 * line has its own sentence.
 */
const notSavedPictureWithNoWords = "Not saved: the text had a picture but no words.";

/**
 * The load message's sentence when recovered rich texts with no visible
 * text were not saved (#516). `languages` names every language that has
 * such a text, such as "French" or "English and French", or is empty when
 * all of them are in the site's default language.
 */
export function recoveredBlankTextMessage(languages: string): string {
  return languages === ""
    ? "Not saved: recovered text with no visible characters. It replaced nothing in your draft."
    : `Not saved: recovered text in ${languages} with no visible characters. It replaced nothing in your draft.`;
}

/**
 * The message after the Owner left a page rich-text field with a text the
 * draft refused (#516). A text with no words is an empty field, also when
 * it holds only spaces or empty paragraphs. A text with a picture and no
 * words has its own sentence, because "an empty field" would be false.
 */
export function refusedRichTextAfterLeavingMessage(left: RefusedRichText): string {
  if (left.words === "" && left.hasPicture) {
    return `${notSavedPictureWithNoWords} ${left.reason}`;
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

/** "“{text}”." or, for an empty text, "the field was empty." (#525). */
function notSavedText(text: string): string {
  return text === "" ? "the field was empty." : `“${text}”.`;
}

/**
 * The status line's message for a value that a merge of another tab's save
 * left out, when its field is on a page that is not open (#525). The other
 * place sentences are below. When neither the page nor the language is
 * named, the message is `refusedInFieldStatusMessage`.
 */
export function refusedOnPageStatusMessage(
  label: string,
  pageName: string,
  { text, reason }: RefusedText,
): string {
  return `Not saved in ${label} on the page “${pageName}”: ${notSavedText(text)} ${reason}`;
}

/** As `refusedOnPageStatusMessage`, for a language that is not shown (#525). */
export function refusedInLanguageStatusMessage(
  label: string,
  language: string,
  { text, reason }: RefusedText,
): string {
  return `Not saved in ${label} in ${language}: ${notSavedText(text)} ${reason}`;
}

/** As `refusedOnPageStatusMessage`, for another page and another language (#525). */
export function refusedOnPageInLanguageStatusMessage(
  label: string,
  pageName: string,
  language: string,
  { text, reason }: RefusedText,
): string {
  return `Not saved in ${label} on the page “${pageName}” in ${language}: ${notSavedText(text)} ${reason}`;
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
    return `${notSavedPictureWithNoWords} ${left.reason}`;
  }
  return canvasRefusedAfterLeavingMessage({ text: left.words, reason: left.reason });
}

/**
 * The sentence for a recovered choice that the site no longer offers
 * (#576). `pageName` names a page that is not open. `kept` is the label of
 * the option that the field keeps. With no label, that sentence is left
 * out.
 */
export function choiceNotOfferedMessage(
  label: string,
  pageName: string | undefined,
  kept: string | undefined,
): string {
  const field = pageName === undefined ? label : `${label} on the page “${pageName}”`;
  const keeps = kept === undefined ? "" : ` The field keeps “${kept}”.`;
  return `Not saved in ${field}. This site no longer offers the option you chose.${keeps}`;
}

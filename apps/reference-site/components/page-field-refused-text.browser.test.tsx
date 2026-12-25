import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import {
  createRichTextDocumentFromPlainText,
  editorLanguageView,
  homePage,
  listEditableSiteFields,
  pageFieldPath,
  setTranslation,
  type RichTextDocument,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import { clearContentEditorOutbox } from "../src/content-editor-outbox";
import { installedPageComponentRegistry } from "../foundry/page-components";
import {
  editorStatus,
  enterEditMode,
  fakeRevisionsRoute,
  fieldText,
  hasCaret,
  inField,
  mount,
  savesOfPathSince,
  unmountAll,
  waitFor,
  withDefaultValue,
  withFieldText,
  withFrench,
  type FakeRevisionsRoute,
  type Language,
  type MountedEditor,
} from "../src/test-support/page-field-harness";
import { afterRichTextClick, clickRichText } from "../src/test-support/rich-text-focus";
import { secondPageId, secondPageSectionId, withSecondPage } from "../src/test-support/two-page-site-definition";

/**
 * Issue #485 in a real browser: a page field beside the canvas never undoes
 * a keystroke.
 *
 * - While the field has the caret, it shows what the Owner typed.
 * - A text the draft refuses is not saved. The field says why at once, in
 *   its error slot, with `aria-invalid`, and a polite status region reads
 *   it once.
 * - A tidied text (a trimmed name, tidied keywords) is saved tidied, and
 *   shows no message. After the Owner leaves, the field shows the stored
 *   text.
 * - When the Owner leaves with a refused text, or the editor locks, the
 *   field shows the draft's text, and a message quotes the text that was
 *   not saved.
 *
 * Each case runs in English and in French page content. The dashboard's
 * own text is English (spec #291, decision 10), so every message is English.
 */

const notSavedYet = "Not saved yet. If you leave this field now, it shows your draft's text again.";
const blankText = "Enter at least one visible character.";
const blankAddress =
  "Only the home page can sit at the top of the site. Give this page a web address.";
const addressShape = "Use lowercase letters, numbers and single hyphens, like about-us.";
const homeAddress =
  "The home page always sits at the top of the site, so its web address cannot change.";
const tooManyKeywords = "Use at most 12 keywords, separated by commas.";
const shareImageFirst = "Add the share image address first.";

/** P1: the reason, then what happens on leaving. */
function whileTyping(reason: string): string {
  return `${reason} ${notSavedYet}`;
}

/** P2: the text that was not saved, then the reason. */
function afterLeaving(typed: string, reason: string): string {
  return typed === ""
    ? `Not saved: an empty field. ${reason}`
    : `Not saved: “${typed}”. ${reason}`;
}

const title = `${secondPageId}.title`;
const slug = `${secondPageId}.slug`;
const keywords = `${secondPageId}.seo.keywords`;
const shareImageAlt = `${secondPageId}.seo.shareImage.alt`;
const navLabel = "nav_work.label";
const footer = "site_foundry_reference.footer";
const siteName = "site_foundry_reference.name";
const proofQuote = `${secondPageId}.${secondPageSectionId}.quote`;
const siteAddress = "site_foundry_reference.canonicalOrigin";
const twelve = Array.from({ length: 12 }, (_, index) => `keyword ${index + 1}`).join(", ");

/** Each content language's start texts. */
const texts = {
  en: { title: "About", slug: "about", newSlug: "about-us", name: "About us" },
  fr: { title: "À propos", slug: "a-propos", newSlug: "a-propos-de-nous", name: "À propos de nous" },
} as const;

/**
 * The site with a second page, "About". In French, the site is in English
 * and French, and the second page's name and web address, a navigation
 * label, the site name, the footer and the proof quote of the second
 * page's section have French text.
 */
function startSite(language: Language): SiteDefinition {
  let site = withDefaultValue(withSecondPage(), keywords, twelve);
  if (language === "fr") {
    site = withFrench(site);
    site = withFieldText(site, title, "fr", texts.fr.title);
    site = withFieldText(site, slug, "fr", texts.fr.slug);
    site = withFieldText(site, navLabel, "fr", "Nos projets");
    site = withFieldText(site, footer, "fr", "Fait avec soin");
    site = withFieldText(site, siteName, "fr", "Référence Foundry");
    site = withFieldText(site, proofQuote, "fr", "Cette page prouve le banc d’essai.");
    site = withFieldText(site, keywords, "fr", twelve);
  }
  return site;
}

/**
 * The text the field list shows for `path` in a draft, in one language. A
 * translation is stored as typed, and the field list shows it tidied by the
 * field's write step, so this reads the language view, as the editor does.
 */
function shownInDraft(definition: SiteDefinition, path: string, language: Language): string | undefined {
  const view = editorLanguageView(definition, language, installedPageComponentRegistry).definition;
  return listEditableSiteFields(view, installedPageComponentRegistry).find(
    (field) => field.path === path,
  )?.value;
}

/**
 * The selector of a page field's input or text area. `:is()` keeps both
 * inside the field: a plain list ("input, textarea") would match any text
 * area on the page.
 */
const textControl = ":is(input, textarea)";

/** The input or text area of a page field. */
function control(host: HTMLElement, path: string): HTMLInputElement | HTMLTextAreaElement {
  const found = inField<HTMLInputElement | HTMLTextAreaElement>(host, path, textControl);
  if (found === null) throw new Error(`no control for ${path}`);
  return found;
}

/** The text in a field's error slot. */
function errorText(path: string): string {
  return document.getElementById(`${path}-error`)?.textContent ?? "";
}

/** The polite status regions in the page field list that say `text`. */
function announcements(host: HTMLElement, text: string): HTMLElement[] {
  return [
    ...host.querySelectorAll<HTMLElement>('.editor-side-page [role="status"][aria-live="polite"]'),
  ].filter((element) => element.textContent === text);
}

/** Checks that the field shows `message` and that one status region reads it. */
async function expectMessage(
  host: HTMLElement,
  path: string,
  message: string,
): Promise<void> {
  await waitFor(() => errorText(path) === message, `"${message}" at ${path}`);
  expect(control(host, path).getAttribute("aria-invalid")).toBe("true");
  expect(announcements(host, message)).toHaveLength(1);
}

/** Checks that the field shows no message of its own. */
function expectNoMessage(host: HTMLElement, path: string): void {
  expect(errorText(path)).toBe("");
  expect(control(host, path).getAttribute("aria-invalid")).toBe("false");
}

/** The values of every save of `path`, in order. */
function savedValues(route: FakeRevisionsRoute, path: string): string[] {
  return route
    .bodies()
    .flatMap((edits) => edits.filter((edit) => edit.path === path).map((edit) => edit.value));
}

/** Types `text` one key at a time, 50 ms apart, as a person types. */
async function typeKeyByKey(text: string, afterEachKey?: (sofar: string) => void) {
  let sofar = "";
  for (const key of text) {
    await userEvent.keyboard(key);
    sofar += key;
    afterEachKey?.(sofar);
    await new Promise((resolve) => window.setTimeout(resolve, 50));
  }
}

/** Selects all the text of the field that has the caret. */
async function selectAll(): Promise<void> {
  // ControlOrMeta is Meta on macOS and Control elsewhere.
  await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}");
}

beforeEach(async () => {
  await page.viewport(1440, 900);
});

afterEach(async () => {
  try {
    await unmountAll();
  } finally {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }
});

describe.each([
  { name: "English", language: "en" as const },
  { name: "French", language: "fr" as const },
])("a page field with a text the draft refuses or tidies, in $name (#485)", ({ language }) => {
  const text = texts[language];

  /** Opens the editor on the second page with the caret at the end of `path`. */
  async function openAt(
    name: string,
    path: string,
    start: SiteDefinition = startSite(language),
    pageId: string = secondPageId,
  ): Promise<{ route: FakeRevisionsRoute; editor: MountedEditor; field: HTMLInputElement | HTMLTextAreaElement; workspaceId: string }> {
    const workspaceId = `workspace_page_field_refused_${name}_${language}`;
    await clearContentEditorOutbox(workspaceId);
    const route = fakeRevisionsRoute(start);
    const editor = mount(workspaceId, start, language, pageId);
    await enterEditMode(editor.host);
    await waitFor(() => inField(editor.host, path, textControl) !== null, `the field ${path}`);
    const field = control(editor.host, path);
    await userEvent.click(field);
    field.setSelectionRange(field.value.length, field.value.length);
    expect(hasCaret(field)).toBe(true);
    return { route, editor, field, workspaceId };
  }

  it("lets the Owner empty the web address and type a new one key by key, and says why the empty and unfinished texts are not saved", async () => {
    const { route, editor, field, workspaceId } = await openAt("address_retype", slug);
    expect(field.value).toBe(text.slug);

    await selectAll();
    await userEvent.keyboard("{Backspace}");
    expect(field.value).toBe("");
    await expectMessage(editor.host, slug, whileTyping(blankAddress));

    const seen: string[] = [];
    const messages: string[] = [];
    await typeKeyByKey(text.newSlug, (sofar) => {
      seen.push(field.value === sofar ? "ok" : `shown "${field.value}" after "${sofar}"`);
      if (sofar.endsWith("-")) messages.push(errorText(slug));
    });
    expect(seen.every((entry) => entry === "ok")).toBe(true);
    // At each hyphen the text is not a web address yet.
    expect(messages.length).toBeGreaterThan(0);
    expect(messages.every((message) => message === whileTyping(addressShape))).toBe(true);
    expectNoMessage(editor.host, slug);
    expect(hasCaret(field)).toBe(true);

    await waitFor(() => fieldText(route.stored(), slug, language) === text.newSlug, "the new web address to be saved");
    // No save carried a refused text, and the route refused no save.
    expect(savedValues(route, slug).every((value) => value !== "" && !value.endsWith("-"))).toBe(true);
    expect(route.fieldRefusals()).toBe(0);
    await clearContentEditorOutbox(workspaceId);
  });

  it("shows the draft's web address and quotes the text not saved when the Owner leaves with a hyphen at the end, and makes zero saves", async () => {
    const { route, editor, field, workspaceId } = await openAt("address_leave", slug);
    const mark = route.bodies().length;

    await userEvent.keyboard("-");
    expect(field.value).toBe(`${text.slug}-`);
    await expectMessage(editor.host, slug, whileTyping(addressShape));

    field.blur();
    await waitFor(() => field.value === text.slug, "the draft's web address in the field");
    await expectMessage(editor.host, slug, afterLeaving(`${text.slug}-`, addressShape));
    expect(await savesOfPathSince(editor.host, route, language, mark, slug)).toBe(0);
    expect(fieldText(route.stored(), slug, language)).toBe(text.slug);
    await clearContentEditorOutbox(workspaceId);
  });

  it("says why the home page's web address cannot change, and makes zero saves", async () => {
    const start = startSite(language);
    const home = homePage(start).id;
    const homeSlug = `${home}.slug`;
    const { route, editor, field, workspaceId } = await openAt("home_address", homeSlug, start, home);
    const mark = route.bodies().length;

    await userEvent.keyboard("x");
    expect(field.value).toBe("x");
    await expectMessage(editor.host, homeSlug, whileTyping(homeAddress));

    field.blur();
    await waitFor(() => field.value === "", "the home page's empty web address in the field");
    await expectMessage(editor.host, homeSlug, afterLeaving("x", homeAddress));
    expect(await savesOfPathSince(editor.host, route, language, mark, homeSlug)).toBe(0);
    await clearContentEditorOutbox(workspaceId);
  });

  it("keeps a comma typed into empty keywords with no message, and saves the next keyword", async () => {
    const start = withFieldText(startSite(language), keywords, language, "");
    const { route, editor, field, workspaceId } = await openAt("keywords_comma", keywords, start);

    const messages: string[] = [];
    await typeKeyByKey(",x", (sofar) => {
      expect(field.value).toBe(sofar);
      messages.push(errorText(keywords));
    });
    expect(messages).toEqual(["", ""]);
    expectNoMessage(editor.host, keywords);
    await waitFor(() => shownInDraft(route.stored(), keywords, language) === "x", "the keyword to be saved");

    field.blur();
    await waitFor(() => field.value === "x", "the stored keyword in the field");
    expectNoMessage(editor.host, keywords);
    await clearContentEditorOutbox(workspaceId);
  });

  it("says why a 13th keyword is not saved, shows the 12 keywords after the Owner leaves, and makes zero saves", async () => {
    const { route, editor, field, workspaceId } = await openAt("keywords_thirteen", keywords);
    expect(field.value).toBe(twelve);

    // ", " is accepted. English stores the keywords tidied, so the draft does
    // not change. French stores a translation as typed, so ", " is a real
    // edit and is saved. The count starts once that text is stored, so it
    // counts only the refused key.
    await typeKeyByKey(", ");
    expectNoMessage(editor.host, keywords);
    const acceptedText = language === "fr" ? `${twelve}, ` : twelve;
    await waitFor(
      () => fieldText(route.stored(), keywords, language) === acceptedText,
      "the accepted keywords to be stored",
    );
    const mark = route.bodies().length;

    await typeKeyByKey("k");
    expect(field.value).toBe(`${twelve}, k`);
    await expectMessage(editor.host, keywords, whileTyping(tooManyKeywords));

    field.blur();
    await waitFor(() => field.value === twelve, "the 12 keywords in the field");
    await expectMessage(editor.host, keywords, afterLeaving(`${twelve}, k`, tooManyKeywords));
    expect(await savesOfPathSince(editor.host, route, language, mark, keywords)).toBe(0);
    expect(shownInDraft(route.stored(), keywords, language)).toBe(twelve);
    await clearContentEditorOutbox(workspaceId);
  });

  it("keeps the space when the Owner types a page name of two words key by key, and stores and shows both words after the Owner leaves", async () => {
    const { route, editor, field, workspaceId } = await openAt("page_name_words", title);
    await selectAll();

    const seen: string[] = [];
    await typeKeyByKey(text.name, (sofar) => {
      seen.push(field.value === sofar ? "ok" : `shown "${field.value}" after "${sofar}"`);
    });
    expect(seen.every((entry) => entry === "ok")).toBe(true);
    expectNoMessage(editor.host, title);
    await waitFor(() => shownInDraft(route.stored(), title, language) === text.name, "the page name to be saved");

    field.blur();
    await waitFor(() => field.value === text.name, "the stored page name in the field");
    expect(shownInDraft(route.stored(), title, language)).toBe(text.name);
    expectNoMessage(editor.host, title);
    await clearContentEditorOutbox(workspaceId);
  });

  it("keeps a slash at the end of the site address while the Owner types, and shows the stored address after the Owner leaves", async () => {
    const { route, editor, field, workspaceId } = await openAt("site_address", siteAddress);
    await selectAll();

    await typeKeyByKey("https://a.ca/", (sofar) => {
      expect(field.value).toBe(sofar);
    });
    expectNoMessage(editor.host, siteAddress);
    await waitFor(() => fieldText(route.stored(), siteAddress, "en") === "https://a.ca", "the site address to be saved");

    field.blur();
    await waitFor(() => field.value === "https://a.ca", "the stored site address in the field");
    expectNoMessage(editor.host, siteAddress);
    await clearContentEditorOutbox(workspaceId);
  });

  it("keeps a slash alone in the site address with no message, and stores an empty address", async () => {
    const start = withDefaultValue(startSite(language), siteAddress, "https://example.com");
    const { route, editor, field, workspaceId } = await openAt("site_address_slash", siteAddress, start);
    await selectAll();

    await userEvent.keyboard("/");
    expect(field.value).toBe("/");
    expectNoMessage(editor.host, siteAddress);
    await waitFor(() => fieldText(route.stored(), siteAddress, "en") === "", "the empty site address to be saved");

    field.blur();
    await waitFor(() => field.value === "", "the empty site address in the field");
    expectNoMessage(editor.host, siteAddress);
    await clearContentEditorOutbox(workspaceId);
  });

  it("says to add the share image address first when the Owner types a share image description, and makes zero saves", async () => {
    const { route, editor, field, workspaceId } = await openAt("share_image_alt", shareImageAlt);
    expect(field.value).toBe("");
    const mark = route.bodies().length;

    await typeKeyByKey("Boat", (sofar) => {
      expect(field.value).toBe(sofar);
    });
    await expectMessage(editor.host, shareImageAlt, whileTyping(shareImageFirst));

    field.blur();
    await waitFor(() => field.value === "", "the empty share image description in the field");
    await expectMessage(editor.host, shareImageAlt, afterLeaving("Boat", shareImageFirst));
    expect(await savesOfPathSince(editor.host, route, language, mark, shareImageAlt)).toBe(0);
    await clearContentEditorOutbox(workspaceId);
  });

  it("keeps the other tab's message and the refused text together, and the button loads the other tab's web address", async () => {
    const { route, editor, field, workspaceId } = await openAt("address_merge_load", slug);
    const mark = route.bodies().length;
    await userEvent.keyboard("-");
    await expectMessage(editor.host, slug, whileTyping(addressShape));

    const elsewhere = withFieldText(route.stored(), slug, language, "elsewhere");
    editor.receive(elsewhere, route.saveElsewhere(elsewhere));
    const button = await waitForOtherTabButton(editor.host);
    expect(field.value).toBe(`${text.slug}-`);
    expect(errorText(slug)).toBe(whileTyping(addressShape));

    await userEvent.click(button);
    await waitFor(() => field.value === "elsewhere", "the other tab's web address in the field");
    await waitFor(() => hasCaret(field), "the caret back in the field");
    expectNoMessage(editor.host, slug);
    expect(await savesOfPathSince(editor.host, route, language, mark, slug)).toBe(0);
    await clearContentEditorOutbox(workspaceId);
  });

  it("shows the other tab's web address and quotes the refused text when the Owner leaves after the other tab's message, and makes zero saves", async () => {
    const { route, editor, field, workspaceId } = await openAt("address_merge_leave", slug);
    const mark = route.bodies().length;
    await userEvent.keyboard("-");
    await expectMessage(editor.host, slug, whileTyping(addressShape));

    const elsewhere = withFieldText(route.stored(), slug, language, "elsewhere");
    editor.receive(elsewhere, route.saveElsewhere(elsewhere));
    await waitForOtherTabButton(editor.host);

    field.blur();
    await waitFor(() => field.value === "elsewhere", "the other tab's web address in the field");
    await expectMessage(editor.host, slug, afterLeaving(`${text.slug}-`, addressShape));
    expect(await savesOfPathSince(editor.host, route, language, mark, slug)).toBe(0);
    await clearContentEditorOutbox(workspaceId);
  });

  it("shows the draft's web address and quotes the refused text when a conflict locks the editor, and sends no save with the refused text", async () => {
    const { route, editor, field, workspaceId } = await openAt("address_conflict", slug);
    route.holdAnswers();
    route.refuseNextWithConflict();

    // An accepted key starts a save. Its answer, a conflict, waits.
    const bodiesBefore = route.bodies().length;
    await userEvent.keyboard("x");
    await waitFor(() => route.bodies().length > bodiesBefore, "the save of the accepted key");
    await userEvent.keyboard("-");
    await expectMessage(editor.host, slug, whileTyping(addressShape));

    route.release();
    await waitFor(() => editorStatus(editor.host) === "conflict", "the conflict");
    await waitFor(() => field.disabled, "the locked web address field");
    await waitFor(() => field.value === `${text.slug}x`, "the draft's web address in the field");
    await expectMessage(editor.host, slug, afterLeaving(`${text.slug}x-`, addressShape));
    expect(savedValues(route, slug)).not.toContain(`${text.slug}x-`);
    await clearContentEditorOutbox(workspaceId);
  });
});

/**
 * A required text made blank (#485, #487). The rule is the same in every
 * language: the draft never takes a blank required text, so a blank field
 * never makes every save fail. The field says why at once, and shows the
 * draft's text again when the Owner leaves.
 */
describe.each([
  { languageName: "English", language: "en" as const },
  { languageName: "French", language: "fr" as const },
])("a required text made blank, in $languageName (#485, #487)", ({ language }) => {
  const fields = [
    { name: "the page name", path: title, retype: { en: "Who we are", fr: "Qui sommes-nous" } },
    { name: "a navigation label", path: navLabel, retype: { en: "Projects", fr: "Projets" } },
    { name: "the site name", path: siteName, retype: { en: "The Studio", fr: "Le Studio" } },
    { name: "the footer", path: footer, retype: { en: "Made by hand", fr: "Fait main" } },
    // A section text in the field list (#487).
    { name: "a section's quote", path: proofQuote, retype: { en: "Good work", fr: "Du bon travail" } },
  ];

  describe.each(fields)("in $name", ({ name, path, retype }) => {
    const id = `${language}_${name.replace(/\W/g, "_")}`;

    async function open(suffix: string) {
      const workspaceId = `workspace_page_field_refused_blank_${suffix}_${id}`;
      await clearContentEditorOutbox(workspaceId);
      const start = startSite(language);
      const shown = shownInDraft(start, path, language);
      expect(shown, `the start text of ${path}`).toBeTruthy();
      const route = fakeRevisionsRoute(start);
      const editor = mount(workspaceId, start, language, secondPageId);
      await enterEditMode(editor.host);
      await waitFor(() => inField(editor.host, path, textControl) !== null, `the field ${path}`);
      const field = control(editor.host, path);
      await userEvent.click(field);
      expect(field.value).toBe(shown);
      return { route, editor, field, workspaceId, shown: shown! };
    }

    it("lets the Owner empty the text and type a new one, and says why the empty text is not saved", async () => {
      const { route, editor, field, workspaceId } = await open("retype");
      await selectAll();
      await userEvent.keyboard("{Backspace}");
      expect(field.value).toBe("");
      await expectMessage(editor.host, path, whileTyping(blankText));

      await typeKeyByKey(retype[language], (sofar) => {
        expect(field.value).toBe(sofar);
      });
      expectNoMessage(editor.host, path);
      await waitFor(
        () => fieldText(route.stored(), path, language) === retype[language],
        "the new text to be saved",
      );
      expect(savedValues(route, path)).not.toContain("");
      expect(route.fieldRefusals()).toBe(0);
      await clearContentEditorOutbox(workspaceId);
    });

    it("shows the draft's text again and says an empty field was not saved when the Owner leaves it empty, and makes zero saves", async () => {
      const { route, editor, field, workspaceId, shown } = await open("leave");
      const mark = route.bodies().length;
      await selectAll();
      await userEvent.keyboard("{Backspace}");
      await expectMessage(editor.host, path, whileTyping(blankText));

      field.blur();
      await waitFor(() => field.value === shown, "the draft's text in the field");
      await expectMessage(editor.host, path, afterLeaving("", blankText));
      expect(await savesOfPathSince(editor.host, route, language, mark, path)).toBe(0);
      expect(shownInDraft(route.stored(), path, language)).toBe(shown);
      expect(route.fieldRefusals()).toBe(0);
      await clearContentEditorOutbox(workspaceId);
    });
  });

  it("saves another field after the Owner empties the page name, with no refused save", async () => {
    const workspaceId = `workspace_page_field_refused_blank_other_field_${language}`;
    await clearContentEditorOutbox(workspaceId);
    const start = startSite(language);
    const shown = shownInDraft(start, title, language);
    const route = fakeRevisionsRoute(start);
    const editor = mount(workspaceId, start, language, secondPageId);
    await enterEditMode(editor.host);
    await waitFor(() => inField(editor.host, title, "input") !== null, "the page name field");
    const field = control(editor.host, title);
    await userEvent.click(field);
    await selectAll();
    await userEvent.keyboard("{Backspace}");
    await expectMessage(editor.host, title, whileTyping(blankText));

    // `savesOfPathSince` makes a control save in another field. Before
    // #487, in English, the draft held the empty page name, so that save
    // carried it, and the route refused the save.
    const mark = route.bodies().length;
    expect(await savesOfPathSince(editor.host, route, language, mark, title)).toBe(0);
    expect(route.fieldRefusals()).toBe(0);
    expect(shownInDraft(route.stored(), title, language)).toBe(shown);
    await clearContentEditorOutbox(workspaceId);
  });
});

/**
 * Issue #516: a required rich text made blank, in the page field list. The
 * rule is the one of #485 and #487: the draft never takes a rich text with
 * no visible text, the field says why at once, and the Owner's other
 * changes keep saving. Before #516 the draft took the blank body, the page
 * could not draw the call to action section, and the whole editor stopped
 * with "This page couldn't load".
 */
describe.each([
  { languageName: "English", language: "en" as const },
  { languageName: "French", language: "fr" as const },
])("the call to action body made blank, in $languageName (#516)", ({ language }) => {
  const home = homePage(withSecondPage());
  const callToAction = home.sections.find((section) => section.type === "callToAction");
  if (callToAction === undefined) throw new Error("no call to action section on the home page");
  const body = pageFieldPath(home, `${callToAction.id}.body`);
  const newWords = { en: "Write to us", fr: "Écrivez-nous" }[language];

  // The errors that reach the window uncaught during one test. Before #516
  // the page threw one when the body became empty. `firstUncaught` resolves
  // at the first of them.
  let uncaught: unknown[] = [];
  let firstUncaught: Promise<void> = Promise.resolve();
  let resolveFirstUncaught: () => void = () => undefined;
  const recordUncaught = (event: ErrorEvent) => {
    uncaught.push(event.error ?? event.message);
    resolveFirstUncaught();
  };
  beforeEach(() => {
    uncaught = [];
    firstUncaught = new Promise<void>((resolve) => {
      resolveFirstUncaught = () => resolve();
    });
    window.addEventListener("error", recordUncaught);
  });
  afterEach(() => {
    window.removeEventListener("error", recordUncaught);
  });

  /**
   * Does `action`, and then checks that no error reached the window
   * uncaught. Before #516 the key that made the body empty could stop the
   * page and not return. An uncaught error ends the wait at once, so the
   * test fails at this check.
   */
  async function actOrCrash(name: string, action: () => Promise<unknown>): Promise<void> {
    await Promise.race([action(), firstUncaught]);
    expect(uncaught, `uncaught errors after ${name}`).toEqual([]);
  }

  /** The site, with the call to action body set to `document` in the content language. */
  function siteWithBody(document?: RichTextDocument): SiteDefinition {
    let site = withSecondPage();
    if (language === "fr") {
      site = withFrench(site);
      site = setTranslation(
        site,
        "fr",
        body,
        document ?? createRichTextDocumentFromPlainText("Apportez vos notes."),
        installedPageComponentRegistry,
      );
    } else if (document !== undefined) {
      site = {
        ...site,
        pages: site.pages.map((page) =>
          page.id !== home.id
            ? page
            : {
                ...page,
                sections: page.sections.map((section) =>
                  section.id === callToAction!.id && section.type === "callToAction"
                    ? { ...section, body: document }
                    : section,
                ),
              },
        ),
      };
    }
    return site;
  }

  /** The body's editable text in the page field list. */
  function bodyEditor(host: HTMLElement): HTMLElement {
    const found = inField<HTMLElement>(host, body, '[contenteditable]');
    if (found === null) throw new Error("no call to action body editor");
    return found;
  }

  /** Checks that the body shows `message` and that one status region reads it. */
  async function expectBodyMessage(host: HTMLElement, message: string): Promise<void> {
    await waitFor(() => errorText(body) === message, `"${message}" at the call to action body`);
    expect(bodyEditor(host).getAttribute("aria-invalid")).toBe("true");
    expect(announcements(host, message)).toHaveLength(1);
  }

  async function open(suffix: string, document?: RichTextDocument) {
    const workspaceId = `workspace_page_field_blank_body_${suffix}_${language}`;
    await clearContentEditorOutbox(workspaceId);
    const start = siteWithBody(document);
    const shown = shownInDraft(start, body, language);
    expect(shown, "the start text of the call to action body").toBeTruthy();
    const route = fakeRevisionsRoute(start);
    const editor = mount(workspaceId, start, language);
    await enterEditMode(editor.host);
    await waitFor(() => inField(editor.host, body, "[contenteditable]") !== null, "the call to action body");
    const field = bodyEditor(editor.host);
    const shownText = field.textContent ?? "";
    expect(shownText, "the words of the call to action body").not.toBe("");
    await clickRichText(field);
    return { route, editor, field, workspaceId, shown: shown!, shownText };
  }

  /** Empties the body that has the caret, as the Owner does. */
  async function emptyBody(): Promise<void> {
    await selectAll();
    await userEvent.keyboard("{Backspace}");
  }

  /**
   * Checks at once that the body editor is still on the page, as the same
   * element. Before #516 the editor stopped when the body became empty, so
   * a test that then waited for a message waited until the test time limit.
   */
  function expectBodyEditorStays(field: HTMLElement): void {
    expect(field.isConnected, "the call to action body editor after the body is emptied").toBe(true);
  }

  it("saves another field after the Owner empties the body, with no refused save", async () => {
    const { route, editor, workspaceId, shown } = await open("other_field");
    await emptyBody();

    // `savesOfPathSince` makes a control save in another field. Before #516
    // the draft took the empty body, and the editor stopped, so that save
    // never came.
    const mark = route.bodies().length;
    expect(await savesOfPathSince(editor.host, route, language, mark, body)).toBe(0);
    expect(route.fieldRefusals()).toBe(0);
    expect(shownInDraft(route.stored(), body, language)).toBe(shown);
    await clearContentEditorOutbox(workspaceId);
  });

  it("lets the Owner empty the body and type new words, keeps the caret, and says why the empty body is not saved", async () => {
    const { route, editor, field, workspaceId } = await open("retype");
    await actOrCrash("the Owner empties the body", emptyBody);
    expectBodyEditorStays(field);
    await expectBodyMessage(editor.host, whileTyping(blankText));

    // The refusal does not draw the editor again: the caret stays, and each
    // key shows (#490).
    await typeKeyByKey(newWords, (sofar) => {
      expect(field.textContent).toBe(sofar);
      expect(hasCaret(field)).toBe(true);
    });
    await waitFor(() => errorText(body) === "", "the message to clear");
    expect(field.getAttribute("aria-invalid")).toBe("false");
    await waitFor(
      () => (shownInDraft(route.stored(), body, language) ?? "").includes(newWords),
      "the new words to be saved",
    );
    expect(route.fieldRefusals()).toBe(0);
    await clearContentEditorOutbox(workspaceId);
  });

  it("shows the draft's body again and says an empty field was not saved when the Owner leaves it empty, and makes zero saves of the body", async () => {
    const { route, editor, field, workspaceId, shown, shownText } = await open("leave");
    const mark = route.bodies().length;
    await actOrCrash("the Owner empties the body", emptyBody);
    expectBodyEditorStays(field);
    await expectBodyMessage(editor.host, whileTyping(blankText));

    field.blur();
    await waitFor(() => field.textContent === shownText, "the draft's body in the field");
    await expectBodyMessage(editor.host, afterLeaving("", blankText));
    expect(await savesOfPathSince(editor.host, route, language, mark, body)).toBe(0);
    expect(shownInDraft(route.stored(), body, language)).toBe(shown);
    expect(route.fieldRefusals()).toBe(0);
    await clearContentEditorOutbox(workspaceId);
  });

  it("says the text had a picture but no words when the Owner leaves a body with a picture and no words", async () => {
    const withPicture: RichTextDocument = {
      ...createRichTextDocumentFromPlainText("x"),
      children: [
        { type: "image", src: "/api/media/asset_516_picture", alt: "A boat" },
        { type: "paragraph", children: [{ type: "text", text: "x", marks: [] }] },
      ],
    };
    const { route, editor, field, workspaceId, shown } = await open("picture", withPicture);
    // The Owner clicks the words, puts the caret after the "x" with keys,
    // and deletes it: a picture and no words are left. The keys put the
    // caret, so the editor has it before the Backspace. The "x" is the end
    // of the body: select all, then the right arrow, puts the caret there
    // on every platform (End does not move the caret on macOS).
    const words = [...field.querySelectorAll("p")].find((paragraph) => paragraph.textContent === "x");
    expect(words, "the paragraph of the body").toBeDefined();
    const picture = field.querySelector("img");
    expect(picture, "the picture of the body").not.toBeNull();
    await userEvent.click(words!);
    await afterRichTextClick(field);
    await selectAll();
    await userEvent.keyboard("{ArrowRight}");
    await actOrCrash("the Owner removes the last word next to the picture", () =>
      userEvent.keyboard("{Backspace}"),
    );
    expectBodyEditorStays(field);
    expect(field.textContent, "the words of the body after the Owner removes the last one").toBe("");
    expect(picture!.isConnected, "the picture of the body after the Owner removes the last word").toBe(true);
    await expectBodyMessage(editor.host, whileTyping(blankText));

    field.blur();
    await waitFor(() => field.textContent === "x", "the draft's body in the field");
    await expectBodyMessage(
      editor.host,
      "Not saved: the text had a picture but no words. Enter at least one visible character.",
    );
    expect(shownInDraft(route.stored(), body, language)).toBe(shown);
    expect(route.fieldRefusals()).toBe(0);
    await clearContentEditorOutbox(workspaceId);
  });

  it("shows the draft's body and says an empty field was not saved when a conflict locks the editor", async () => {
    const { route, editor, field, workspaceId, shownText } = await open("conflict");
    route.holdAnswers();
    route.refuseNextWithConflict();

    // An accepted key at the end of the body starts a save. Its answer, a
    // conflict, waits.
    const bodiesBefore = route.bodies().length;
    // The caret goes to the end of the body's last words, with keys: select
    // all, then the right arrow.
    await selectAll();
    await userEvent.keyboard("{ArrowRight}");
    await userEvent.keyboard("!");
    await waitFor(() => route.bodies().length > bodiesBefore, "the save of the accepted key");
    const accepted = field.textContent ?? "";
    expect(accepted).not.toBe(shownText);
    await actOrCrash("the Owner empties the body", emptyBody);
    expectBodyEditorStays(field);
    await expectBodyMessage(editor.host, whileTyping(blankText));

    route.release();
    await waitFor(() => editorStatus(editor.host) === "conflict", "the conflict");
    await waitFor(() => field.getAttribute("contenteditable") === "false", "the locked body");
    await waitFor(() => field.textContent === accepted, "the draft's body in the field");
    await expectBodyMessage(editor.host, afterLeaving("", blankText));
    expect(route.fieldRefusals()).toBe(0);
    await clearContentEditorOutbox(workspaceId);
  });
});

/** Waits for the "Another tab changed this text." message and returns its button. */
async function waitForOtherTabButton(host: HTMLElement): Promise<HTMLButtonElement> {
  let button: HTMLButtonElement | undefined;
  await waitFor(() => {
    button = [...host.querySelectorAll<HTMLButtonElement>(".editor-side-page [data-changed-elsewhere] button")].find(
      (candidate) => candidate.textContent?.trim() === "Use the other tab's text",
    );
    return button !== undefined;
  }, "the other tab's message");
  return button!;
}

describe.each([
  { name: "English", language: "en" as const },
  { name: "French", language: "fr" as const },
])("the email address of a site link, in $name (#485)", ({ language }) => {
  const navHref = "nav_work.href";

  /** The email input of the site link, with the caret, after the Owner selects all its text. */
  async function openEmail(name: string): Promise<{
    route: FakeRevisionsRoute;
    editor: MountedEditor;
    field: HTMLInputElement;
    workspaceId: string;
  }> {
    const workspaceId = `workspace_page_field_email_${name}_${language}`;
    await clearContentEditorOutbox(workspaceId);
    const start = withDefaultValue(startSite(language), navHref, "mailto:hello@example.com");
    const route = fakeRevisionsRoute(start);
    const editor = mount(workspaceId, start, language);
    await enterEditMode(editor.host);
    await waitFor(
      () => inField(editor.host, navHref, 'input[type="email"]') !== null,
      "the site link's email input",
    );
    const field = inField<HTMLInputElement>(editor.host, navHref, 'input[type="email"]')!;
    expect(field.value).toBe("hello@example.com");
    await userEvent.click(field);
    expect(hasCaret(field)).toBe(true);
    await selectAll();
    return { route, editor, field, workspaceId };
  }

  /** The editor's own messages that have text, such as "Review the highlighted fields.". */
  function editorMessages(host: HTMLElement): string[] {
    return [...host.querySelectorAll<HTMLElement>(".editor-message")]
      .map((element) => element.textContent?.trim() ?? "")
      .filter((text) => text !== "");
  }

  /** The stored link of the site link. */
  function storedHref(route: FakeRevisionsRoute): string | undefined {
    return fieldText(route.stored(), navHref, "en");
  }

  // An email input's value never has a space at its start or end: the
  // browser removes ASCII spaces there when it reads the value. So the test
  // types one more letter after the space. The space shows in the value
  // only if the field kept it under the caret. React sees no change when
  // only such a space is added, so this test also passes without the fix:
  // it guards the fix, and the pasted non-breaking space test proves the
  // fault.
  it("keeps a space typed after the address while the Owner types, stores the address without it, and ends with no message after a Backspace and leaving", async () => {
    const { route, editor, field, workspaceId } = await openEmail("space");

    await typeKeyByKey("owner@example.com ", (sofar) => {
      expect(field.value).toBe(sofar.trimEnd());
    });
    await waitFor(() => storedHref(route) === "mailto:owner@example.com", "the address to be saved");
    expectNoMessage(editor.host, navHref);

    // The space was kept: the letter comes after it.
    await userEvent.keyboard("x");
    expect(field.value).toBe("owner@example.com x");
    await expectMessage(
      editor.host,
      navHref,
      `Enter a complete email address, for example name@example.com. ${notSavedYet}`,
    );

    // "owner@example.com x" is not an email address, so the field refuses
    // it, as the save does, and says why while the Owner types (#525).
    // Backspace makes the address whole again, and every message goes.
    await userEvent.keyboard("{Backspace}");
    expect(field.value).toBe("owner@example.com");

    field.blur();
    await waitFor(
      () =>
        storedHref(route) === "mailto:owner@example.com" &&
        field.value === "owner@example.com" &&
        editorMessages(editor.host).length === 0 &&
        errorText(navHref) === "" &&
        field.getAttribute("aria-invalid") === "false",
      "the stored address in the field, with no message",
    );
    expectNoMessage(editor.host, navHref);
    expect(editorMessages(editor.host)).toEqual([]);
    const fieldElement = editor.host.querySelector(`.editor-side-page [data-field-path="${navHref}"]`);
    expect(fieldElement?.classList.contains("editor-field-highlight")).toBe(false);
    expect(fieldElement?.classList.contains("editor-field-missing")).toBe(false);
    await clearContentEditorOutbox(workspaceId);
  });

  it("keeps a pasted non-breaking space after the address while the Owner is in the field, stores the address without it, and shows the stored address after the Owner leaves", async () => {
    const { route, editor, field, workspaceId } = await openEmail("nbsp");

    await typeKeyByKey("owner@example.com", (sofar) => {
      expect(field.value).toBe(sofar);
    });
    await waitFor(() => storedHref(route) === "mailto:owner@example.com", "the address to be saved");

    // execCommand("insertText") puts text in the field with a real input
    // event, as a paste does.
    expect(document.execCommand("insertText", false, " ")).toBe(true);
    await new Promise((resolve) => window.setTimeout(resolve, 50));
    expect(field.value).toBe("owner@example.com ");
    expect(hasCaret(field)).toBe(true);
    expectNoMessage(editor.host, navHref);
    await waitFor(() => storedHref(route) === "mailto:owner@example.com", "the stored address without the space");

    field.blur();
    await waitFor(() => field.value === "owner@example.com", "the stored address in the field");
    expect(storedHref(route)).toBe("mailto:owner@example.com");
    expectNoMessage(editor.host, navHref);
    await clearContentEditorOutbox(workspaceId);
  });
});

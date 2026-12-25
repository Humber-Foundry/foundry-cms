import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commands, page, userEvent } from "vitest/browser";

import {
  findTranslation,
  homePage,
  listEditableSiteFields,
  setTranslation,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import "../app/globals.css";
import "../app/dash/dashboard.css";
import "@puckeditor/core/no-external.css";

import { clearContentEditorOutbox } from "../src/content-editor-outbox";
import {
  attentionStoryComponent,
  connectorCardsComponent,
  installedPageComponentRegistry,
} from "../foundry/page-components";
import { installedSiteDefinition } from "../foundry/site-definition";
import {
  backButton,
  backWhileFocused,
  editorStatus,
  fakeRevisionsRoute,
  fieldText,
  mount,
  pageFieldList,
  savesOfPathDetails,
  savesOfPathSince,
  savesOfPathSoFar,
  selectSectionByClick,
  sidePanelTextControl,
  unmountAll,
  waitFor,
  withDefaultValue,
  withFieldText,
  withFrench,
  type FakeRevisionsRoute,
  type Language,
  type MountedEditor,
} from "../src/test-support/page-field-harness";
import {
  isBlank,
  observeRecoveryWrites,
  recoveryHolds,
  recoveryHoldsBlank,
} from "../src/test-support/recovery-writes";

/**
 * Issue #506 in a real browser: a side-panel text of a section that the
 * section's check refuses is never put back with no message.
 *
 * - While the Owner types a refused text, a message at the field says why,
 *   the field has `aria-invalid`, and a polite status region reads the
 *   message once. Nothing is sent: the text never goes into the draft, a
 *   save or the recovery record.
 * - When the Owner leaves the field, or the editor locks, the field shows
 *   the draft's text, and a message at the field says what was not saved.
 *   It stays until the Owner's next keystroke in the field, also across a
 *   language switch.
 * - When the field goes away (the Owner selects another section, or closes
 *   the phone sheet), the editor's status line says which field did not
 *   save what.
 * - A refused text in the side panel does not stop a later valid change on
 *   the same page.
 * - The status line never says "Reload the page and try again." for a
 *   reason the Owner can fix by typing.
 * - A new list item starts with example text, so the Owner can change its
 *   texts one at a time, and the rest of the page still saves.
 *
 * Each case runs in English and in French page content. The dashboard's own
 * text is English (spec #291, decision 10), so every message is English.
 */

declare module "vitest/browser" {
  interface BrowserCommands {
    dragByMouse(selector: string, fromIndex: number, toIndex: number): Promise<void>;
  }
}

const blankText = "Enter at least one visible character.";
const badAddress = "Use a safe page, email, or HTTPS URL.";
const changedElsewhere = "Another tab changed this text.";
const useOtherTabText = "Use the other tab's text";
const reloadSentence = "Reload the page and try again.";

/** The message at the field while typing (#485's field sentence). */
function whileTyping(reason: string): string {
  return `${reason} Not saved yet. If you leave this field now, it shows your draft's text again.`;
}

/** The message at the field after leaving (#485's field sentence). */
function afterLeaving(typed: string, reason: string): string {
  return typed === ""
    ? `Not saved: an empty field. ${reason}`
    : `Not saved: “${typed}”. ${reason}`;
}

/** The status line's message when the field is gone from view (#506). */
function inStatusLine(label: string, typed: string, reason: string): string {
  return typed === ""
    ? `Not saved in ${label}: the field was empty. ${reason}`
    : `Not saved in ${label}: “${typed}”. ${reason}`;
}

// A registered section that the canvas does not edit in place: every text
// is a side-panel field (foundry/page-components.tsx, inlineEditedTextFields).
const invitationId = "section_invitation";
const invitationTitle = "section_invitation.props.title";
const invitationNote = "section_invitation.props.note";
const invitationHref = "section_invitation.props.actionHref";
// A typed section. Its quote is also a canvas text; its attribution is a
// side-panel field only.
const proofId = "section_proof";
const proofQuote = "section_proof.quote";
const proofAttribution = "section_proof.attribution";
const heroId = "section_hero";
const heroTitle = "section_hero.title";
// A registered section with a list: the Owner adds a card with "Add item".
const cardsId = "section_cards";
const cardsTitle = "section_cards.props.title";
/** The path of a card's text, by the card's id. */
function cardPath(cardId: string, key: "title" | "body"): string {
  return `${cardsId}.props.cards.${cardId}.${key}`;
}
const firstCardId = `${cardsId}_item_1`;
const thirdCardId = `${cardsId}_item_3`;
const thirdCardFrenchTitle = "Une troisième carte";
const exampleCard = {
  title: "A thoughtful connection",
  body: "Name who should meet and why the conversation matters.",
};

/** The installed site with a connector cards section at the end of the home page. */
function withCards(site: SiteDefinition): SiteDefinition {
  const home = homePage(site);
  return {
    ...site,
    pages: site.pages.map((candidate) =>
      candidate.id === home.id
        ? { ...candidate, sections: [...candidate.sections, connectorCardsComponent.createDefault(cardsId)] }
        : candidate,
    ),
  };
}

/** The cards of the stored connector cards section. */
function storedCards(
  site: SiteDefinition,
): ReadonlyArray<Readonly<{ id: string; title: string; body: string }>> {
  const section = homePage(site).sections.find(({ id }) => id === cardsId) as
    | { props: { cards: ReadonlyArray<Readonly<{ id: string; title: string; body: string }>> } }
    | undefined;
  return section?.props.cards ?? [];
}

/** The installed site with a registered invitation section after the hero. */
function withInvitation(site: SiteDefinition): SiteDefinition {
  const invitation = {
    id: invitationId,
    type: "registered",
    component: "invitationNewsletter",
    props: {
      eyebrow: "An invitation",
      title: "Stay close to the useful questions",
      body: "Occasional notes about gathering people.",
      actionLabel: "Join the list",
      actionHref: "mailto:hello@example.com",
      note: "A thoughtful note now and then.",
    },
  } as unknown as SiteDefinition["pages"][number]["sections"][number];
  const home = homePage(site);
  return {
    ...site,
    pages: site.pages.map((candidate) =>
      candidate.id === home.id
        ? {
            ...candidate,
            sections: [candidate.sections[0]!, invitation, ...candidate.sections.slice(1)],
          }
        : candidate,
    ),
  };
}

/**
 * The installed site with the invitation section, and with `cards`, a
 * connector cards section at the end. In French, or when `bilingual` is
 * true, the site is in English and French, and every text a test edits has
 * French text. The cards have no French text, except with `thirdCardFrench`:
 * then the site is in English and French, and the third card's title has
 * the French text `thirdCardFrenchTitle`.
 */
function startSite(
  language: Language,
  { bilingual = false, cards = false, thirdCardFrench = false } = {},
): SiteDefinition {
  const withSections = withInvitation(installedSiteDefinition);
  const site = cards ? withCards(withSections) : withSections;
  if (language === "en" && !bilingual && !thirdCardFrench) return site;
  const french: ReadonlyArray<readonly [string, string]> = [
    [heroTitle, "Un site qui évolue avec vous"],
    [invitationTitle, "Restez près des bonnes questions"],
    [invitationNote, "Un mot de temps en temps."],
    [proofQuote, "Le meilleur relais est un système que l'on comprend."],
    [proofAttribution, "Le principe de la fonderie"],
  ];
  const bilingualSite = french.reduce(
    (draft, [path, text]) => withFieldText(draft, path, "fr", text),
    withFrench(site),
  );
  return thirdCardFrench
    ? withFieldText(bilingualSite, cardPath(thirdCardId, "title"), "fr", thirdCardFrenchTitle)
    : bilingualSite;
}

/**
 * Writes one step of the test to the console, with the test's name and the
 * time since the page loaded, as evidence. Browser mode shows the console
 * only for a failed test, so a test that times out shows the last step it
 * reached.
 */
function step(name: string, detail: Readonly<Record<string, unknown>> = {}): void {
  console.log(
    `#506 step ${JSON.stringify({
      test: expect.getState().currentTestName,
      step: name,
      ms: Math.round(performance.now()),
      ...detail,
    })}`,
  );
}

function canvasOf(host: HTMLElement): Document | null | undefined {
  return host.querySelector("iframe")?.contentDocument;
}

function canvasText(host: HTMLElement, fieldPath: string): HTMLElement | null {
  return (
    canvasOf(host)?.querySelector<HTMLElement>(
      `[data-field-path="${fieldPath}"][data-inline-edit]`,
    ) ?? null
  );
}

/** The text a section shows on the canvas, or "" when the canvas does not show it. */
function canvasSectionText(host: HTMLElement, sectionId: string): string {
  return (
    canvasOf(host)?.querySelector<HTMLElement>(`[data-puck-component="${sectionId}"]`)?.textContent ?? ""
  );
}

/** The side-panel field, or null when the panel does not show it. */
function panelField(host: HTMLElement, path: string): HTMLInputElement | HTMLTextAreaElement | null {
  try {
    return sidePanelTextControl(host, path);
  } catch {
    return null;
  }
}

/** The text the side-panel field shows. */
function shown(host: HTMLElement, path: string): string | undefined {
  return panelField(host, path)?.value;
}

/** The message that describes a side-panel field, read through `aria-describedby`. */
function describedBy(host: HTMLElement, path: string): string {
  const field = panelField(host, path);
  const ids = field?.getAttribute("aria-describedby")?.split(/\s+/u) ?? [];
  return ids
    .map((id) => (id === "" ? "" : (field!.ownerDocument.getElementById(id)?.textContent ?? "")))
    .filter((text) => text !== "")
    .join(" ");
}

/** The polite status regions in the dashboard that say `text`. */
function announcements(text: string): HTMLElement[] {
  return [
    ...document.querySelectorAll<HTMLElement>('[role="status"][aria-live="polite"]'),
  ].filter((element) => element.textContent === text);
}

/** The editor's status line: every message above the canvas that shows. */
function statusLine(host: HTMLElement): string[] {
  return [
    ...host.querySelectorAll<HTMLElement>(".visual-component-editor > .editor-message"),
  ].map((element) => element.textContent ?? "");
}

/** Checks that the status line does not tell the Owner to reload. */
function expectNoReload(host: HTMLElement): void {
  expect(statusLine(host).some((text) => text.includes(reloadSentence))).toBe(false);
}

/** Checks that the field shows `message` and that one status region reads it. */
async function expectMessage(host: HTMLElement, path: string, message: string): Promise<void> {
  step("message wait starts", { path, message, describedBy: describedBy(host, path) });
  await waitFor(() => describedBy(host, path) === message, `"${message}" at ${path}`);
  expect(panelField(host, path)!.getAttribute("aria-invalid")).toBe("true");
  expect(announcements(message)).toHaveLength(1);
  expectNoReload(host);
}

/** Checks that the field shows no message about a refused text. */
function expectNoMessage(host: HTMLElement, path: string): void {
  expect(describedBy(host, path)).toBe("");
  expect(panelField(host, path)!.getAttribute("aria-invalid")).not.toBe("true");
}

/** The "changed in another tab" message on a side-panel field, if it shows. */
function changedMessage(host: HTMLElement, path: string): HTMLElement | null {
  return (
    [
      ...host.querySelectorAll<HTMLElement>(
        `.editor-side [data-field-path="${path}"] [data-changed-elsewhere]`,
      ),
    ].find((element) => element.textContent?.includes(changedElsewhere) === true) ?? null
  );
}

/** Puts the caret at the end of a side-panel field, with a real click. */
async function clickInto(host: HTMLElement, path: string): Promise<HTMLInputElement | HTMLTextAreaElement> {
  const field = sidePanelTextControl(host, path);
  field.scrollIntoView({ block: "center" });
  await userEvent.click(field);
  field.setSelectionRange(field.value.length, field.value.length);
  expect(document.activeElement).toBe(field);
  step("clicked", { path });
  return field;
}

/** Selects all of the text in the field with the caret, and deletes it. */
async function emptyText(): Promise<void> {
  // ControlOrMeta is Meta on macOS and Control elsewhere.
  await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}");
  await userEvent.keyboard("{Backspace}");
  step("emptied", { value: (document.activeElement as HTMLInputElement | null)?.value ?? null });
}

/**
 * Types `text` one key at a time, 50 ms apart, as a person types. Each key
 * is a step with its time, so a failed test shows the gaps between keys.
 */
/** What `typeKeyByKey` saw, in milliseconds since the page loaded. */
type TypingTimes = Readonly<{
  /** When each key's command came back from the browser driver. */
  commands: ReadonlyArray<Readonly<{ key: string; ms: number }>>;
  /** Each `input` event of the field with the caret, and the field's value then. */
  inputs: ReadonlyArray<Readonly<{ ms: number; value: string }>>;
  /** Each `blur` of the window or of the canvas window. A blur starts a save at once. */
  blurs: ReadonlyArray<Readonly<{ ms: number; target: "window" | "canvas" }>>;
}>;

/**
 * Types `text` one key at a time into the field with the caret. While it
 * types, it only listens: to the field's `input` events, and to a `blur` of
 * the window and of the canvas window. It removes the listeners when the
 * typing ends.
 */
async function typeKeyByKey(text: string): Promise<TypingTimes> {
  const commands: Array<{ key: string; ms: number }> = [];
  const inputs: Array<{ ms: number; value: string }> = [];
  const blurs: Array<{ ms: number; target: "window" | "canvas" }> = [];
  const field = document.activeElement;
  const onInput = () => {
    inputs.push({
      ms: Math.round(performance.now()),
      value: field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement ? field.value : "",
    });
  };
  const onWindowBlur = () => blurs.push({ ms: Math.round(performance.now()), target: "window" });
  const onCanvasBlur = () => blurs.push({ ms: Math.round(performance.now()), target: "canvas" });
  const canvasWindow = document.querySelector("iframe")?.contentWindow ?? null;
  field?.addEventListener("input", onInput);
  window.addEventListener("blur", onWindowBlur);
  canvasWindow?.addEventListener("blur", onCanvasBlur);
  try {
    for (const key of text) {
      await userEvent.keyboard(key);
      commands.push({ key, ms: Math.round(performance.now()) });
      step("key", { key });
      await new Promise((resolve) => window.setTimeout(resolve, 50));
    }
  } finally {
    field?.removeEventListener("input", onInput);
    window.removeEventListener("blur", onWindowBlur);
    canvasWindow?.removeEventListener("blur", onCanvasBlur);
  }
  return { commands, inputs, blurs };
}

/** Puts the caret at the end of a canvas text, with a real click. */
async function clickIntoCanvasText(host: HTMLElement, fieldPath: string): Promise<HTMLElement> {
  const target = canvasText(host, fieldPath);
  if (target === null) throw new Error(`no canvas text ${fieldPath}`);
  target.scrollIntoView({ block: "center" });
  await userEvent.click(target);
  // A click in the canvas frame does not always leave the focus on the
  // text, so the text takes it here, as the #427 and #488 tests do.
  if (target.ownerDocument.activeElement !== target) target.focus();
  const selection = target.ownerDocument.getSelection();
  selection?.selectAllChildren(target);
  selection?.collapseToEnd();
  expect(target.ownerDocument.activeElement).toBe(target);
  return target;
}

/** The values of every save of `path` as a field edit, in order. */
function savedValues(route: FakeRevisionsRoute, path: string): string[] {
  return route
    .bodies()
    .flatMap((edits) => edits.filter((edit) => edit.path === path).map((edit) => edit.value));
}

function undoButton(host: HTMLElement): HTMLButtonElement {
  const button = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (candidate) => candidate.textContent?.trim() === "Undo",
  );
  if (button === undefined) throw new Error("no Undo button");
  return button;
}

function languageButton(host: HTMLElement, name: string): HTMLButtonElement {
  const button = host.querySelector<HTMLButtonElement>(
    `.language-switch button[aria-label="${name}"]`,
  );
  if (button === null) throw new Error(`no ${name} button`);
  return button;
}

beforeEach(async () => {
  await page.viewport(1440, 900);
  observeRecoveryWrites();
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
])("a side-panel text the check refuses, in $name (#506)", ({ language }) => {
  /** Opens the editor on the home page, in edit mode, with the canvas drawn. */
  async function open(
    name: string,
    {
      bilingual = false,
      cards = false,
      thirdCardFrench = false,
      site,
      openIn = language,
    }: {
      bilingual?: boolean;
      cards?: boolean;
      thirdCardFrench?: boolean;
      /** The start site, in place of the one `startSite` makes. */
      site?: SiteDefinition;
      /** The language the editor opens in. */
      openIn?: Language;
    } = {},
  ): Promise<{
    route: FakeRevisionsRoute;
    editor: MountedEditor;
    workspaceId: string;
  }> {
    const workspaceId = `workspace_panel_text_refused_${name}_${language}`;
    await clearContentEditorOutbox(workspaceId);
    const start = site ?? startSite(language, { bilingual, cards, thirdCardFrench });
    const route = fakeRevisionsRoute(start);
    const editor = mount(workspaceId, start, openIn);
    const edit = [...editor.host.querySelectorAll<HTMLButtonElement>(".mode-toggle button")].find(
      (button) => button.textContent === "Edit",
    );
    expect(edit).toBeDefined();
    await userEvent.click(edit!);
    await waitFor(() => canvasText(editor.host, heroTitle) !== null, "the hero title on the canvas");
    step("opened", { workspaceId });
    return { route, editor, workspaceId };
  }

  /** Selects the invitation section, so the side panel shows its texts. */
  async function selectInvitation(host: HTMLElement): Promise<void> {
    await selectSectionByClick(host, invitationId, invitationTitle);
  }

  /** Selects the proof section, so the side panel shows its texts. */
  async function selectProof(host: HTMLElement): Promise<void> {
    await selectSectionByClick(host, proofId, proofAttribution);
  }

  /** Another tab saves a new invitation title, and the editor gets the new head. */
  function otherTabSaves(
    route: FakeRevisionsRoute,
    editor: MountedEditor,
    path: string,
    text: string,
  ): void {
    const next = withFieldText(route.stored(), path, language, text);
    editor.receive(next, route.saveElsewhere(next));
  }

  const otherTitle = language === "en" ? "Another tab's title" : "Le titre d'un autre onglet";

  it("says why an empty text is not saved while the Owner types, and saves the new text the Owner then types", async () => {
    const { route, editor, workspaceId } = await open("retype");
    await selectInvitation(editor.host);
    const mark = route.bodies().length;
    const field = await clickInto(editor.host, invitationTitle);
    await emptyText();
    expect(field.value).toBe("");
    await expectMessage(editor.host, invitationTitle, whileTyping(blankText));

    const typing = await typeKeyByKey("Join us");
    expect(field.value).toBe("Join us");
    expectNoMessage(editor.host, invitationTitle);
    await waitFor(
      () => fieldText(route.stored(), invitationTitle, language) === "Join us",
      "the new title to be saved",
    );
    expectNoReload(editor.host);
    // The control save sends any change of the title that was not sent yet.
    await savesOfPathSince(editor.host, route, language, mark, invitationTitle, invitationNote);
    // The number of saves depends on the gaps between keys: a gap longer
    // than the autosave delay saves the text typed so far (#531). So the
    // test checks the saved values, not their number.
    // A save of the title is a request that changes the title. A request that
    // repeats an earlier save of the title exactly is a save of the title
    // too. The route does not count it, because it changes nothing, but the
    // title is saved again. A request that carries the same title because
    // another field changed is not a repeat: what it carries is different.
    const changedTitle = savesOfPathDetails(route, mark, invitationTitle);
    const sent = route.sentBodies().map((body) => JSON.stringify(body));
    const titleSaves: Array<(typeof changedTitle)[number] & { repeats?: number }> = [];
    for (let index = mark; index < sent.length; index += 1) {
      const changed = changedTitle.find(({ save }) => save === index);
      const repeated = titleSaves.find(({ save }) => sent[save] === sent[index]);
      if (changed !== undefined) titleSaves.push(changed);
      else if (repeated !== undefined)
        titleSaves.push({ ...repeated, save: index, ms: route.arrivedAt()[index], repeats: repeated.save });
    }
    const saves = titleSaves.map((save) => ({
      ...save,
      msAfterEachInput: typing.inputs.map(({ ms }) => (save.ms === undefined ? null : save.ms - ms)),
    }));
    // A default-language title is saved in a composition. A translation is
    // saved as a field edit in its language.
    const titles = saves.map(
      ({ edits, compositionText }) =>
        (edits as Array<{ language: string; value: unknown }>).find((edit) => edit.language === language)
          ?.value ?? compositionText,
    );
    // A failed check shows each saved title, each save (when it came, its
    // texts, and the time from each input event to it), and, as separate
    // lists, the input events, the blur events and the times the key
    // commands came back.
    const details =
      `the saved titles: ${JSON.stringify(titles)}; ` +
      `the saves of the title: ${JSON.stringify(saves)}; ` +
      `the input events: ${JSON.stringify(typing.inputs)}; ` +
      `the blur events: ${JSON.stringify(typing.blurs)}; ` +
      `the key commands came back: ${JSON.stringify(typing.commands)}`;
    expect(titles.length, `at least one save of the title; ${details}`).toBeGreaterThan(0);
    expect(
      titles.every((title) => typeof title === "string" && title !== "" && "Join us".startsWith(title)),
      `each saved title is a non-empty beginning of "Join us"; ${details}`,
    ).toBe(true);
    expect(
      titles.every((title, index) => index === 0 || String(title).length > String(titles[index - 1]).length),
      `each saved title is longer than the one before it; ${details}`,
    ).toBe(true);
    expect(titles.at(-1), `the last saved title; ${details}`).toBe("Join us");
    expect(await recoveryHoldsBlank(workspaceId, invitationTitle)).toBe(false);
    await clearContentEditorOutbox(workspaceId);
  });

  describe.each([
    { kind: "a registered section's text", select: "invitation" as const, path: invitationTitle, control: invitationNote },
    { kind: "a typed section's text", select: "proof" as const, path: proofAttribution, control: proofQuote },
  ])("in $kind", ({ select, path, control }) => {
    it("shows the draft's text and says the empty text was not saved when the Owner leaves the field, keeps that message until the next keystroke, and makes zero saves", async () => {
      const { route, editor, workspaceId } = await open(`leave_${path.replace(/\W/gu, "_")}`);
      if (select === "invitation") await selectInvitation(editor.host);
      else await selectProof(editor.host);
      const before = shown(editor.host, path)!;
      expect(before).not.toBe("");
      const mark = route.bodies().length;

      await clickInto(editor.host, path);
      await emptyText();
      await expectMessage(editor.host, path, whileTyping(blankText));

      // The Owner leaves for the next field of the same section.
      await clickInto(editor.host, control);
      await waitFor(() => shown(editor.host, path) === before, "the draft's text in the field");
      await expectMessage(editor.host, path, afterLeaving("", blankText));

      // Back in the field with no keystroke: the message stays.
      await clickInto(editor.host, path);
      await new Promise((resolve) => window.setTimeout(resolve, 100));
      expect(describedBy(editor.host, path)).toBe(afterLeaving("", blankText));

      // The next keystroke ends it. The text it makes is valid.
      await userEvent.keyboard("!");
      await waitFor(() => describedBy(editor.host, path) === "", "the message to go");
      expectNoMessage(editor.host, path);
      await waitFor(
        () => fieldText(route.stored(), path, language) === `${before}!`,
        "the text with the keystroke to be saved",
      );

      // One save: the keystroke. The empty text made none.
      expect(await savesOfPathSince(editor.host, route, language, mark, path, control)).toBe(1);
      expect(route.fieldRefusals()).toBe(0);
      expect(await recoveryHoldsBlank(workspaceId, path)).toBe(false);
      await clearContentEditorOutbox(workspaceId);
    });
  });

  it("quotes a text of only spaces when the Owner leaves the field, and makes zero saves", async () => {
    const { route, editor, workspaceId } = await open("spaces");
    await selectInvitation(editor.host);
    const before = shown(editor.host, invitationTitle)!;
    const mark = route.bodies().length;
    await clickInto(editor.host, invitationTitle);
    await emptyText();
    await userEvent.keyboard("   ");
    expect(shown(editor.host, invitationTitle)).toBe("   ");
    await expectMessage(editor.host, invitationTitle, whileTyping(blankText));

    await userEvent.keyboard("{Tab}");
    await waitFor(() => shown(editor.host, invitationTitle) === before, "the draft's text in the field");
    await expectMessage(editor.host, invitationTitle, afterLeaving("   ", blankText));
    expect(
      await savesOfPathSince(editor.host, route, language, mark, invitationTitle, invitationNote),
    ).toBe(0);
    expect(fieldText(route.stored(), invitationTitle, language)).toBe(before);
    expect(await recoveryHoldsBlank(workspaceId, invitationTitle)).toBe(false);
    await clearContentEditorOutbox(workspaceId);
  });

  // The core of #506: on main, a refused side-panel text stays in the
  // canvas's data, and the editor refuses every later change on the page.
  it("saves a valid change in another side-panel field of the same section while the Owner's last text there was refused", async () => {
    const { route, editor, workspaceId } = await open("later_panel_change");
    await selectInvitation(editor.host);
    const before = shown(editor.host, invitationTitle)!;
    const noteBefore = shown(editor.host, invitationNote)!;
    const mark = route.bodies().length;
    await clickInto(editor.host, invitationTitle);
    await emptyText();
    await expectMessage(editor.host, invitationTitle, whileTyping(blankText));

    await clickInto(editor.host, invitationNote);
    await userEvent.keyboard("!");
    await waitFor(
      () => fieldText(route.stored(), invitationNote, language) === `${noteBefore}!`,
      "the note to be saved",
    );
    expectNoReload(editor.host);
    expect(route.fieldRefusals()).toBe(0);
    expect(fieldText(route.stored(), invitationTitle, language)).toBe(before);
    expect(
      await savesOfPathSince(editor.host, route, language, mark, invitationTitle, invitationNote),
    ).toBe(0);
    expect(await recoveryHoldsBlank(workspaceId, invitationTitle)).toBe(false);
    await clearContentEditorOutbox(workspaceId);
  });

  it("saves a valid canvas text of the same section while the Owner's last text in its side panel was refused", async () => {
    const { route, editor, workspaceId } = await open("later_canvas_change");
    await selectProof(editor.host);
    const before = shown(editor.host, proofAttribution)!;
    await clickInto(editor.host, proofAttribution);
    await emptyText();
    await expectMessage(editor.host, proofAttribution, whileTyping(blankText));

    const quote = await clickIntoCanvasText(editor.host, proofQuote);
    await userEvent.keyboard("!");
    const typed = quote.textContent ?? "";
    expect(typed.endsWith("!")).toBe(true);
    quote.blur();
    await waitFor(
      () => fieldText(route.stored(), proofQuote, language) === typed,
      "the canvas quote to be saved",
    );
    expectNoReload(editor.host);
    expect(route.fieldRefusals()).toBe(0);
    expect(fieldText(route.stored(), proofAttribution, language)).toBe(before);
    expect(savedValues(route, proofAttribution).some(isBlank)).toBe(false);
    expect(await recoveryHoldsBlank(workspaceId, proofAttribution)).toBe(false);
    await clearContentEditorOutbox(workspaceId);
  });

  it("saves a valid canvas text of another section after the Owner leaves a refused side-panel text", async () => {
    const { route, editor, workspaceId } = await open("later_other_section");
    await selectInvitation(editor.host);
    const before = shown(editor.host, invitationTitle)!;
    const mark = route.bodies().length;
    await clickInto(editor.host, invitationTitle);
    await emptyText();
    await expectMessage(editor.host, invitationTitle, whileTyping(blankText));

    const hero = await clickIntoCanvasText(editor.host, heroTitle);
    await userEvent.keyboard("!");
    const typed = hero.textContent ?? "";
    expect(typed.endsWith("!")).toBe(true);
    hero.blur();
    await waitFor(
      () => fieldText(route.stored(), heroTitle, language) === typed,
      "the hero title to be saved",
    );
    expectNoReload(editor.host);
    expect(route.fieldRefusals()).toBe(0);
    expect(fieldText(route.stored(), invitationTitle, language)).toBe(before);
    expect(savesOfPathSoFar(route, mark, invitationTitle)).toBe(0);
    expect(await recoveryHoldsBlank(workspaceId, invitationTitle)).toBe(false);
    await clearContentEditorOutbox(workspaceId);
  });

  it("keeps the refused text and the message while typing when another tab changes another text", async () => {
    const { route, editor, workspaceId } = await open("other_tab_other_text");
    await selectInvitation(editor.host);
    const otherNote = language === "en" ? "Another tab's note" : "La note d'un autre onglet";
    const mark = route.bodies().length;
    const field = await clickInto(editor.host, invitationTitle);
    await emptyText();
    await expectMessage(editor.host, invitationTitle, whileTyping(blankText));

    otherTabSaves(route, editor, invitationNote, otherNote);
    await waitFor(() => shown(editor.host, invitationNote) === otherNote, "the other tab's note");
    expect(field.value).toBe("");
    expect(document.activeElement).toBe(field);
    expect(changedMessage(editor.host, invitationTitle)).toBeNull();
    await expectMessage(editor.host, invitationTitle, whileTyping(blankText));
    expect(
      await savesOfPathSince(editor.host, route, language, mark, invitationTitle, invitationNote),
    ).toBe(0);
    expect(await recoveryHoldsBlank(workspaceId, invitationTitle)).toBe(false);
    await clearContentEditorOutbox(workspaceId);
  });

  it("keeps both messages when another tab changes the field that shows a refused text, and the button loads the other tab's text with no message about the refused text", async () => {
    const { route, editor, workspaceId } = await open("other_tab_button");
    await selectInvitation(editor.host);
    const mark = route.bodies().length;
    await clickInto(editor.host, invitationTitle);
    await emptyText();
    await expectMessage(editor.host, invitationTitle, whileTyping(blankText));

    otherTabSaves(route, editor, invitationTitle, otherTitle);
    await waitFor(() => changedMessage(editor.host, invitationTitle) !== null, "the other tab's message");
    expect(shown(editor.host, invitationTitle)).toBe("");
    await expectMessage(editor.host, invitationTitle, whileTyping(blankText));

    const button = [...changedMessage(editor.host, invitationTitle)!.querySelectorAll("button")].find(
      (candidate) => candidate.textContent === useOtherTabText,
    );
    expect(button).toBeDefined();
    await userEvent.click(button!);
    await waitFor(() => shown(editor.host, invitationTitle) === otherTitle, "the other tab's title");
    expect(changedMessage(editor.host, invitationTitle)).toBeNull();
    expectNoMessage(editor.host, invitationTitle);
    expect(announcements(afterLeaving("", blankText))).toHaveLength(0);
    expect(statusLine(editor.host)).toEqual([]);

    expect(
      await savesOfPathSince(editor.host, route, language, mark, invitationTitle, invitationNote),
    ).toBe(0);
    expect(fieldText(route.stored(), invitationTitle, language)).toBe(otherTitle);
    expect(await recoveryHoldsBlank(workspaceId, invitationTitle)).toBe(false);
    await clearContentEditorOutbox(workspaceId);
  });

  it("shows the other tab's text and quotes the refused text when the Owner leaves after the other tab's message, and makes zero saves", async () => {
    const { route, editor, workspaceId } = await open("other_tab_leave");
    await selectInvitation(editor.host);
    const mark = route.bodies().length;
    await clickInto(editor.host, invitationTitle);
    await emptyText();
    await expectMessage(editor.host, invitationTitle, whileTyping(blankText));

    otherTabSaves(route, editor, invitationTitle, otherTitle);
    await waitFor(() => changedMessage(editor.host, invitationTitle) !== null, "the other tab's message");

    await clickInto(editor.host, invitationNote);
    await waitFor(() => shown(editor.host, invitationTitle) === otherTitle, "the other tab's title");
    await expectMessage(editor.host, invitationTitle, afterLeaving("", blankText));
    expect(changedMessage(editor.host, invitationTitle)).toBeNull();

    expect(
      await savesOfPathSince(editor.host, route, language, mark, invitationTitle, invitationNote),
    ).toBe(0);
    expect(fieldText(route.stored(), invitationTitle, language)).toBe(otherTitle);
    expect(await recoveryHoldsBlank(workspaceId, invitationTitle)).toBe(false);
    await clearContentEditorOutbox(workspaceId);
  });

  it("shows the draft's text and quotes the refused text when a conflict locks the editor, and sends no save with the refused text", async () => {
    const { route, editor, workspaceId } = await open("conflict");
    await selectInvitation(editor.host);
    const before = shown(editor.host, invitationTitle)!;
    const mark = route.bodies().length;
    route.holdAnswers();
    route.refuseNextWithConflict();
    try {
      // An accepted edit of the note starts a save. Its answer, a conflict,
      // waits.
      const bodiesBefore = route.bodies().length;
      await clickInto(editor.host, invitationNote);
      await userEvent.keyboard("!");
      await waitFor(() => route.bodies().length > bodiesBefore, "the save of the note");

      await clickInto(editor.host, invitationTitle);
      await emptyText();
      await expectMessage(editor.host, invitationTitle, whileTyping(blankText));

      route.release();
      await waitFor(() => editorStatus(editor.host) === "conflict", "the conflict");
      await waitFor(() => shown(editor.host, invitationTitle) === before, "the draft's title in the locked field");
      await expectMessage(editor.host, invitationTitle, afterLeaving("", blankText));
      // The locked field has given up the focus, so a key does not go into
      // it, and Puck shows the draft's text there.
      expect(document.activeElement).not.toBe(panelField(editor.host, invitationTitle));
      await userEvent.keyboard("x");
      await new Promise((resolve) => window.setTimeout(resolve, 100));
      expect(shown(editor.host, invitationTitle)).toBe(before);
      // A locked editor sends no save, so this count is sure.
      expect(savesOfPathSoFar(route, mark, invitationTitle, { when: "arrived" })).toBe(0);
      expect(route.fieldRefusals()).toBe(0);
      expect(fieldText(route.stored(), invitationTitle, language)).toBe(before);
      expect(await recoveryHoldsBlank(workspaceId, invitationTitle)).toBe(false);
    } finally {
      route.release();
    }
    await clearContentEditorOutbox(workspaceId);
  });

  it("keeps another tab's message beside the message after leaving when a conflict locks the field", async () => {
    const { route, editor, workspaceId } = await open("conflict_other_tab");
    await selectInvitation(editor.host);
    // The answer of every save waits until the end of the test. So the
    // Owner's note is not saved when the other tab's note arrives.
    const mark = route.bodies().length;
    route.holdAnswers();
    try {
      const bodiesBefore = route.bodies().length;
      await clickInto(editor.host, invitationNote);
      await userEvent.keyboard("!");
      await waitFor(() => route.bodies().length > bodiesBefore, "the save of the note");
      step("note save sent");

      await clickInto(editor.host, invitationTitle);
      await emptyText();
      await expectMessage(editor.host, invitationTitle, whileTyping(blankText));

      // Another tab changes the title: its message shows (#427). The title
      // has no edit of the Owner's, so this is no conflict.
      otherTabSaves(route, editor, invitationTitle, otherTitle);
      await waitFor(() => changedMessage(editor.host, invitationTitle) !== null, "the other tab's message");
      expect(editorStatus(editor.host)).not.toBe("conflict");

      // Another tab then changes the note too. The Owner's note is not saved
      // yet, so this is a conflict, and the editor locks (#462).
      const otherNote = language === "en" ? "Another tab's note" : "La note d'un autre onglet";
      otherTabSaves(route, editor, invitationNote, otherNote);
      await waitFor(() => editorStatus(editor.host) === "conflict", "the conflict");
      step("conflict");
      await waitFor(() => shown(editor.host, invitationTitle) === otherTitle, "the draft's title in the locked field");
      await expectMessage(editor.host, invitationTitle, afterLeaving("", blankText));
      expect(changedMessage(editor.host, invitationTitle)?.textContent).toContain(changedElsewhere);
      expect(savesOfPathSoFar(route, mark, invitationTitle, { when: "arrived" })).toBe(0);
      expect(route.fieldRefusals()).toBe(0);
      expect(await recoveryHoldsBlank(workspaceId, invitationTitle)).toBe(false);
    } finally {
      route.release();
    }
    await clearContentEditorOutbox(workspaceId);
  });

  // A conflict lock ends only with "Reload latest", which loads the page
  // again. A publish attempt locks the editor and then unlocks it in place,
  // so it shows what a panel field does after a lock (#462).
  it("shows the draft's text after a publish attempt locks and unlocks the editor, and a key goes into the field only after the Owner clicks it", async () => {
    const { route, editor, workspaceId } = await open("publish_attempt");
    await selectInvitation(editor.host);
    const before = shown(editor.host, invitationTitle)!;
    const mark = route.bodies().length;
    const routeFetch = globalThis.fetch;
    let approvals = 0;
    let answerApproval: () => void = () => undefined;
    const approvalAnswered = new Promise<void>((resolve) => {
      answerApproval = resolve;
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const body =
          typeof init?.body === "string"
            ? (JSON.parse(init.body) as Record<string, unknown>)
            : {};
        if (url.endsWith("/api/foundry-cms/revisions") && body.operation === "open_preview") {
          return Response.json({ previewUrl: "/preview/panel-text-refused" });
        }
        if (url.endsWith("/api/foundry-cms/publications") && body.operation === "approve") {
          approvals += 1;
          // The answer waits, so the test sees the lock. A refused approval
          // then ends the publish attempt.
          await approvalAnswered;
          return Response.json({ error: "approval_failed" }, { status: 500 });
        }
        return routeFetch(input, init);
      }),
    );
    vi.stubGlobal(
      "open",
      vi.fn().mockReturnValue({ opener: null, location: { href: "" }, close: vi.fn() }),
    );

    await clickInto(editor.host, invitationTitle);
    await emptyText();
    await expectMessage(editor.host, invitationTitle, whileTyping(blankText));

    // The click on Preview is the leave.
    const buttons = () => [...editor.host.querySelectorAll<HTMLButtonElement>("button")];
    await userEvent.click(buttons().find((button) => button.textContent === "Preview ↗")!);
    await waitFor(
      () => editor.host.textContent?.includes("Previewed. Ready to publish.") === true,
      "the preview",
    );
    await expectMessage(editor.host, invitationTitle, afterLeaving("", blankText));
    await userEvent.click(editor.host.querySelector<HTMLElement>(".publish-menu > summary")!);
    const publish = buttons().find((button) => button.textContent === "Publish now")!;
    await waitFor(() => !publish.disabled, "Publish now to turn on");
    await userEvent.click(publish);
    await waitFor(() => approvals === 1, "the publish attempt");
    answerApproval();
    await waitFor(
      () => buttons().find((button) => button.textContent === "Publish now")?.disabled === false,
      "the publish attempt to end",
    );
    await userEvent.click(editor.host.querySelector<HTMLElement>(".publish-menu > summary")!);
    step("lock ended");

    // After the lock: the draft's text and the message, and a key the
    // Owner types without a click does not go into the field.
    expect(shown(editor.host, invitationTitle)).toBe(before);
    expect(describedBy(editor.host, invitationTitle)).toBe(afterLeaving("", blankText));
    expect(document.activeElement).not.toBe(panelField(editor.host, invitationTitle));
    await userEvent.keyboard("x");
    await new Promise((resolve) => window.setTimeout(resolve, 100));
    expect(shown(editor.host, invitationTitle)).toBe(before);

    // After a click, the key goes into the field, and it is saved.
    await clickInto(editor.host, invitationTitle);
    await userEvent.keyboard("!");
    await waitFor(
      () => fieldText(route.stored(), invitationTitle, language) === `${before}!`,
      "the title with the keystroke to be saved",
    );
    expectNoMessage(editor.host, invitationTitle);
    expect(savesOfPathSoFar(route, mark, invitationTitle)).toBe(1);
    expect(route.fieldRefusals()).toBe(0);
    expect(await recoveryHoldsBlank(workspaceId, invitationTitle)).toBe(false);
    await clearContentEditorOutbox(workspaceId);
  });

  // #462's rule holds for every side-panel field: another tab's message
  // stays for as long as a lock lasts, also on a field with no refused
  // text. This is a behaviour change for the side panel.
  it("keeps another tab's message on a side-panel field with no refused text when a conflict locks the editor", async () => {
    const { route, editor, workspaceId } = await open("conflict_other_tab_no_refusal");
    await selectInvitation(editor.host);
    const mark = route.bodies().length;
    route.holdAnswers();
    try {
      const bodiesBefore = route.bodies().length;
      await clickInto(editor.host, invitationNote);
      await userEvent.keyboard("!");
      await waitFor(() => route.bodies().length > bodiesBefore, "the save of the note");

      // The Owner is in the title and types nothing.
      await clickInto(editor.host, invitationTitle);
      otherTabSaves(route, editor, invitationTitle, otherTitle);
      await waitFor(() => changedMessage(editor.host, invitationTitle) !== null, "the other tab's message");
      expect(editorStatus(editor.host)).not.toBe("conflict");

      const otherNote = language === "en" ? "Another tab's note" : "La note d'un autre onglet";
      otherTabSaves(route, editor, invitationNote, otherNote);
      await waitFor(() => editorStatus(editor.host) === "conflict", "the conflict");
      await new Promise((resolve) => window.setTimeout(resolve, 100));
      // The lock takes the caret out of the field. So the next steps test
      // the field with no focus, which is where the message stays only
      // because of the lock.
      expect(document.activeElement).not.toBe(panelField(editor.host, invitationTitle));
      expect(changedMessage(editor.host, invitationTitle)?.textContent).toContain(changedElsewhere);
      expectNoMessage(editor.host, invitationTitle);

      // Another tab changes the title again while the editor is locked. The
      // canvas and the field's value take the new text, and the message
      // stays (#462). The locked field's input keeps the older text: Puck
      // still holds the title as focused, because a field that becomes
      // disabled gets no blur event. So the test waits for the canvas.
      const thirdTitle = language === "en" ? "A third tab's title" : "Le titre d'un troisième onglet";
      otherTabSaves(route, editor, invitationTitle, thirdTitle);
      await waitFor(
        () => canvasSectionText(editor.host, invitationId).includes(thirdTitle),
        "the newer title on the canvas",
      );
      step("newer title on the canvas", { shown: shown(editor.host, invitationTitle) });
      expect(editorStatus(editor.host)).toBe("conflict");
      expect(changedMessage(editor.host, invitationTitle)?.textContent).toContain(changedElsewhere);
      expectNoMessage(editor.host, invitationTitle);
      expect(savesOfPathSoFar(route, mark, invitationTitle, { when: "arrived" })).toBe(0);
      expect(route.fieldRefusals()).toBe(0);
    } finally {
      route.release();
    }
    await clearContentEditorOutbox(workspaceId);
  });

  it("keeps the message after leaving across a language switch, until the Owner's next keystroke in the field, and makes zero saves", async () => {
    // The site is in English and French in both cases, so the Owner can
    // switch to the other language.
    const { route, editor, workspaceId } = await open("language_switch", { bilingual: true });
    await selectInvitation(editor.host);
    const before = shown(editor.host, invitationTitle)!;
    const mark = route.bodies().length;
    await clickInto(editor.host, invitationTitle);
    await emptyText();
    await expectMessage(editor.host, invitationTitle, whileTyping(blankText));

    // The click on the other language is the leave.
    const otherLanguage = language === "en" ? "French" : "English";
    await userEvent.click(languageButton(editor.host, otherLanguage));
    const otherLanguageTitle =
      language === "en" ? "Restez près des bonnes questions" : "Stay close to the useful questions";
    step("language switched", { otherLanguage });
    await waitFor(
      () => shown(editor.host, invitationTitle) === otherLanguageTitle,
      "the other language's title in the field",
    );
    await expectMessage(editor.host, invitationTitle, afterLeaving("", blankText));
    expect(fieldText(route.stored(), invitationTitle, language)).toBe(before);
    // The control save types in the note, in the language shown now.
    const shownLanguage: Language = language === "en" ? "fr" : "en";
    expect(
      await savesOfPathSince(editor.host, route, shownLanguage, mark, invitationTitle, invitationNote),
    ).toBe(0);
    expect(describedBy(editor.host, invitationTitle)).toBe(afterLeaving("", blankText));

    // The next keystroke in the field ends it.
    await clickInto(editor.host, invitationTitle);
    await userEvent.keyboard("!");
    await waitFor(() => describedBy(editor.host, invitationTitle) === "", "the message to go");
    expectNoMessage(editor.host, invitationTitle);

    expect(route.fieldRefusals()).toBe(0);
    expect(await recoveryHoldsBlank(workspaceId, invitationTitle)).toBe(false);
    await clearContentEditorOutbox(workspaceId);
  });

  // A fail-first test: on main, the refused text is put back with no
  // message, so the messages this test waits for never show. After Undo,
  // the editor is built again, and the messages end. This is a known limit:
  // Undo, Redo and a recovery end the messages.
  it("undoes the Owner's last accepted edit with Undo after a refused text, and leaves the refused text out", async () => {
    const { route, editor, workspaceId } = await open("undo");
    await selectInvitation(editor.host);
    const before = shown(editor.host, invitationTitle)!;
    const mark = route.bodies().length;

    await clickInto(editor.host, invitationTitle);
    await userEvent.keyboard("!");
    await waitFor(
      () => fieldText(route.stored(), invitationTitle, language) === `${before}!`,
      "the title with the keystroke to be saved",
    );
    await emptyText();
    await expectMessage(editor.host, invitationTitle, whileTyping(blankText));
    await clickInto(editor.host, invitationNote);
    await expectMessage(editor.host, invitationTitle, afterLeaving("", blankText));

    await userEvent.click(undoButton(editor.host));
    await waitFor(
      () => fieldText(route.stored(), invitationTitle, language) === before,
      "the title after Undo to be saved",
    );
    expectNoReload(editor.host);
    // Two saves: the keystroke, and Undo. The empty text made none. After
    // Undo the editor is built again with no section selected, so the page
    // field list shows the default control field (#490).
    expect(await savesOfPathSince(editor.host, route, language, mark, invitationTitle)).toBe(2);
    expect(route.fieldRefusals()).toBe(0);
    await selectInvitation(editor.host);
    expect(shown(editor.host, invitationTitle)).toBe(before);
    // The field's message and the status line's message have ended.
    expectNoMessage(editor.host, invitationTitle);
    expect(editor.host.querySelector("[data-panel-not-saved]")).toBeNull();
    expect(await recoveryHoldsBlank(workspaceId, invitationTitle)).toBe(false);
    await clearContentEditorOutbox(workspaceId);
  });

  it("keeps the refused text and the message while typing when the Owner presses Escape", async () => {
    const { route, editor, workspaceId } = await open("escape");
    await selectInvitation(editor.host);
    const mark = route.bodies().length;
    const field = await clickInto(editor.host, invitationTitle);
    await emptyText();
    await expectMessage(editor.host, invitationTitle, whileTyping(blankText));

    await userEvent.keyboard("{Escape}");
    await new Promise((resolve) => window.setTimeout(resolve, 100));
    expect(field.value).toBe("");
    expect(describedBy(editor.host, invitationTitle)).toBe(whileTyping(blankText));
    expect(
      await savesOfPathSince(editor.host, route, language, mark, invitationTitle, invitationNote),
    ).toBe(0);
    expect(await recoveryHoldsBlank(workspaceId, invitationTitle)).toBe(false);
    await clearContentEditorOutbox(workspaceId);
  });

  it("says in the status line which field did not save what when the Owner selects another section, and keeps it when the Owner selects again", async () => {
    const { route, editor, workspaceId } = await open("select_other_section");
    await selectInvitation(editor.host);
    const before = shown(editor.host, invitationTitle)!;
    const mark = route.bodies().length;
    await clickInto(editor.host, invitationTitle);
    await emptyText();
    await expectMessage(editor.host, invitationTitle, whileTyping(blankText));

    await selectProof(editor.host);
    expect(panelField(editor.host, invitationTitle)).toBeNull();
    const message = inStatusLine("Title", "", blankText);
    await waitFor(() => statusLine(editor.host).includes(message), "the status line message");
    expect(announcements(message)).toHaveLength(1);
    expectNoReload(editor.host);

    // Selecting a section, by itself, does not clear it.
    await selectInvitation(editor.host);
    await new Promise((resolve) => window.setTimeout(resolve, 100));
    expect(statusLine(editor.host)).toContain(message);
    expect(shown(editor.host, invitationTitle)).toBe(before);
    // A keystroke in another field does not clear it either.
    expect(
      await savesOfPathSince(editor.host, route, language, mark, invitationTitle, invitationNote),
    ).toBe(0);
    expect(statusLine(editor.host)).toContain(message);

    // The next keystroke in that field ends it.
    await clickInto(editor.host, invitationTitle);
    await userEvent.keyboard("!");
    await waitFor(() => !statusLine(editor.host).includes(message), "the status line message to go");
    expect(route.fieldRefusals()).toBe(0);
    expect(await recoveryHoldsBlank(workspaceId, invitationTitle)).toBe(false);
    await clearContentEditorOutbox(workspaceId);
  });

  it("names the field and quotes the text in the status line when the Owner leaves a refused text of only spaces by selecting another section", async () => {
    const { route, editor, workspaceId } = await open("select_other_section_text");
    await selectProof(editor.host);
    const mark = route.bodies().length;
    await clickInto(editor.host, proofAttribution);
    await emptyText();
    await userEvent.keyboard("  ");
    await expectMessage(editor.host, proofAttribution, whileTyping(blankText));

    await selectInvitation(editor.host);
    const message = inStatusLine("Attribution", "  ", blankText);
    await waitFor(() => statusLine(editor.host).includes(message), "the status line message");
    expectNoReload(editor.host);
    expect(
      await savesOfPathSince(editor.host, route, language, mark, proofAttribution, invitationNote),
    ).toBe(0);
    expect(await recoveryHoldsBlank(workspaceId, proofAttribution)).toBe(false);
    await clearContentEditorOutbox(workspaceId);
  });

  it("says in the status line which field did not save what when the back action runs while the field has the focus", async () => {
    const { route, editor, workspaceId } = await open("back_refused");
    await selectInvitation(editor.host);
    const mark = route.bodies().length;
    const field = await clickInto(editor.host, invitationTitle);
    await emptyText();
    await expectMessage(editor.host, invitationTitle, whileTyping(blankText));

    await backWhileFocused(editor.host, field);
    expect(panelField(editor.host, invitationTitle)).toBeNull();
    const message = inStatusLine("Title", "", blankText);
    await waitFor(() => statusLine(editor.host).includes(message), "the status line message");
    expect(statusLine(editor.host).filter((text) => text.includes(message))).toHaveLength(1);
    expect(announcements(message)).toHaveLength(1);
    expectNoReload(editor.host);
    expect(await savesOfPathSince(editor.host, route, language, mark, invitationTitle)).toBe(0);
    expect(await recoveryHoldsBlank(workspaceId, invitationTitle)).toBe(false);
    await clearContentEditorOutbox(workspaceId);
  });

  it("names the field and quotes the text in the status line when the Owner leaves a refused text of only spaces with the back button", async () => {
    const { route, editor, workspaceId } = await open("back_refused_spaces");
    await selectProof(editor.host);
    const mark = route.bodies().length;
    await clickInto(editor.host, proofAttribution);
    await emptyText();
    await userEvent.keyboard("  ");
    await expectMessage(editor.host, proofAttribution, whileTyping(blankText));

    const back = backButton(editor.host);
    expect(back).not.toBeNull();
    await userEvent.click(back!);
    await waitFor(() => pageFieldList(editor.host) !== null, "the page field list");
    const message = inStatusLine("Attribution", "  ", blankText);
    await waitFor(() => statusLine(editor.host).includes(message), "the status line message");
    expectNoReload(editor.host);
    expect(await savesOfPathSince(editor.host, route, language, mark, proofAttribution)).toBe(0);
    expect(await recoveryHoldsBlank(workspaceId, proofAttribution)).toBe(false);
    await clearContentEditorOutbox(workspaceId);
  });

  it("saves a valid side-panel text once when the back action runs while the field has the focus", async () => {
    const { route, editor, workspaceId } = await open("back_valid");
    await selectInvitation(editor.host);
    const mark = route.bodies().length;
    const field = await clickInto(editor.host, invitationTitle);
    const typed = `${field.value}!`;
    await userEvent.keyboard("!");
    expect(field.value).toBe(typed);

    await backWhileFocused(editor.host, field);
    expect(await savesOfPathSince(editor.host, route, language, mark, invitationTitle)).toBe(1);
    expect(fieldText(route.stored(), invitationTitle, language)).toBe(typed);
    expect(editor.host.querySelector("[data-panel-not-saved]")).toBeNull();
    expect(statusLine(editor.host).some((text) => text.includes("Not saved"))).toBe(false);
    await clearContentEditorOutbox(workspaceId);
  });

  it("says nothing in the status line when the Owner removes the section that holds a refused text", async () => {
    const { route, editor, workspaceId } = await open("remove_section");
    await selectInvitation(editor.host);
    await clickInto(editor.host, invitationTitle);
    await emptyText();
    await expectMessage(editor.host, invitationTitle, whileTyping(blankText));

    await userEvent.click(page.getByRole("button", { name: "Remove section" }));
    await waitFor(
      () => !homePage(route.stored()).sections.some(({ id }) => id === invitationId),
      "the page without the invitation section to be saved",
    );
    await new Promise((resolve) => window.setTimeout(resolve, 100));
    expect(statusLine(editor.host)).toEqual([]);
    expect(announcements(inStatusLine("Title", "", blankText))).toHaveLength(0);
    expectNoReload(editor.host);
    expect(route.fieldRefusals()).toBe(0);
    expect(await recoveryHoldsBlank(workspaceId, invitationTitle)).toBe(false);
    await clearContentEditorOutbox(workspaceId);
  });

  /** The summary buttons of the cards in the side panel, in order. */
  function cardSummaries(host: HTMLElement): HTMLElement[] {
    return [...host.querySelectorAll<HTMLElement>('.editor-side [class*="ArrayFieldItem-summary"]')];
  }

  /** Clicks "Add item" under the cards in the side panel. */
  async function addCard(host: HTMLElement): Promise<void> {
    const add = host.querySelector<HTMLButtonElement>('.editor-side [class*="ArrayField-addButton"]');
    if (add === null) throw new Error("no Add item button");
    add.scrollIntoView({ block: "center" });
    await userEvent.click(add);
    step("added a card");
  }

  /** Opens a card in the side panel, so its texts show, and waits for `path`. */
  async function openCard(host: HTMLElement, index: number, path: string): Promise<void> {
    if (panelField(host, path) !== null) return;
    const summary = cardSummaries(host)[index];
    if (summary === undefined) throw new Error(`no card ${index} in the side panel`);
    summary.scrollIntoView({ block: "center" });
    await userEvent.click(summary);
    await waitFor(() => panelField(host, path) !== null, `the field ${path}`);
  }

  /** Selects the cards section, adds a card, and waits until it is saved. */
  async function addSavedCard(
    editor: MountedEditor,
    route: FakeRevisionsRoute,
  ): Promise<string> {
    await selectSectionByClick(editor.host, cardsId, cardsTitle);
    await waitFor(() => cardSummaries(editor.host).length === 3, "the three cards in the side panel");
    await addCard(editor.host);
    await waitFor(() => storedCards(route.stored()).length === 4, "the new card to be saved");
    const card = storedCards(route.stored())[3]!;
    step("new card saved", { card });
    return card.id;
  }

  /** Checks that the status line says no page change failed. */
  function expectNoCompositionFailure(host: HTMLElement): void {
    expect(statusLine(host).some((text) => text.includes("could not be saved"))).toBe(false);
    expectNoReload(host);
  }

  // "Add item" must make a card that the check takes. An empty card would
  // make the check refuse the page, so every change on the page would fail.
  // This test checks that the new card has the example text, is saved, and
  // that each of its texts then saves by itself.
  it("starts a new card with example text, saves it, and then saves each change of its texts by itself", async () => {
    const { route, editor, workspaceId } = await open("add_card", { cards: true });
    const mark = route.bodies().length;
    const cardId = await addSavedCard(editor, route);
    expect(storedCards(route.stored())[3]).toEqual({ id: cardId, ...exampleCard });
    // The new card came in a page composition.
    expect(
      route
        .arrivedCounts()
        .slice(mark)
        .some((count) => count.paths.has(cardPath(cardId, "title"))),
    ).toBe(true);
    expectNoCompositionFailure(editor.host);

    await openCard(editor.host, 3, cardPath(cardId, "title"));
    expect(shown(editor.host, cardPath(cardId, "title"))).toBe(exampleCard.title);
    expect(shown(editor.host, cardPath(cardId, "body"))).toBe(exampleCard.body);

    await clickInto(editor.host, cardPath(cardId, "title"));
    await userEvent.keyboard("!");
    await waitFor(
      () => fieldText(route.stored(), cardPath(cardId, "title"), language) === `${exampleCard.title}!`,
      "the card title to be saved",
    );
    const bodyNow = fieldText(route.stored(), cardPath(cardId, "body"), language);
    step("title saved", { body: bodyNow });
    expect(bodyNow).toBe(language === "en" ? exampleCard.body : undefined);

    await clickInto(editor.host, cardPath(cardId, "body"));
    await userEvent.keyboard("!");
    await waitFor(
      () => fieldText(route.stored(), cardPath(cardId, "body"), language) === `${exampleCard.body}!`,
      "the card body to be saved",
    );
    expect(fieldText(route.stored(), cardPath(cardId, "title"), language)).toBe(`${exampleCard.title}!`);
    if (language === "fr") {
      // Layout changes in another language apply to every language (spec
      // #291 section 4.5). So the typed texts are French translations, and
      // the English page keeps the example text. #518 adds a message for
      // the Owner. The first assert repeats the wait above on purpose, so
      // the French text and the English text are checked side by side.
      expect(fieldText(route.stored(), cardPath(cardId, "body"), "fr")).toBe(`${exampleCard.body}!`);
      expect(storedCards(route.stored())[3]).toEqual({ id: cardId, ...exampleCard });
    }
    expectNoMessage(editor.host, cardPath(cardId, "title"));
    expectNoMessage(editor.host, cardPath(cardId, "body"));
    expectNoCompositionFailure(editor.host);
    expect(route.fieldRefusals()).toBe(0);
    await clearContentEditorOutbox(workspaceId);
  });

  it("refuses an emptied text of a new card with the field's own sentence, and shows the draft's text again on leaving", async () => {
    const { route, editor, workspaceId } = await open("add_card_empty", { cards: true });
    const cardId = await addSavedCard(editor, route);
    const mark = route.bodies().length;
    await openCard(editor.host, 3, cardPath(cardId, "title"));

    await clickInto(editor.host, cardPath(cardId, "title"));
    await emptyText();
    await expectMessage(editor.host, cardPath(cardId, "title"), whileTyping(blankText));

    await clickInto(editor.host, cardPath(cardId, "body"));
    await waitFor(
      () => shown(editor.host, cardPath(cardId, "title")) === exampleCard.title,
      "the draft's title in the field",
    );
    await expectMessage(editor.host, cardPath(cardId, "title"), afterLeaving("", blankText));
    expect(
      await savesOfPathSince(editor.host, route, language, mark, cardPath(cardId, "title"), cardsTitle),
    ).toBe(0);
    expect(storedCards(route.stored())[3]).toEqual({ id: cardId, ...exampleCard });
    expectNoCompositionFailure(editor.host);
    expect(route.fieldRefusals()).toBe(0);
    expect(await recoveryHoldsBlank(workspaceId, cardPath(cardId, "title"))).toBe(false);
    await clearContentEditorOutbox(workspaceId);
  });

  it("saves a change to another section after the Owner adds a card", async () => {
    const { route, editor, workspaceId } = await open("add_card_other_section", { cards: true });
    await addSavedCard(editor, route);
    await selectInvitation(editor.host);
    const before = shown(editor.host, invitationNote)!;
    await clickInto(editor.host, invitationNote);
    await userEvent.keyboard("!");
    await waitFor(
      () => fieldText(route.stored(), invitationNote, language) === `${before}!`,
      "the note to be saved",
    );
    expectNoCompositionFailure(editor.host);
    expect(route.fieldRefusals()).toBe(0);
    await clearContentEditorOutbox(workspaceId);
  });

  it("still refuses an emptied text of a card the page already had", async () => {
    const { route, editor, workspaceId } = await open("existing_card", { cards: true });
    await selectSectionByClick(editor.host, cardsId, cardsTitle);
    await waitFor(() => cardSummaries(editor.host).length === 3, "the three cards in the side panel");
    await openCard(editor.host, 0, cardPath(firstCardId, "title"));
    const before = shown(editor.host, cardPath(firstCardId, "title"))!;
    const mark = route.bodies().length;

    await clickInto(editor.host, cardPath(firstCardId, "title"));
    await emptyText();
    await expectMessage(editor.host, cardPath(firstCardId, "title"), whileTyping(blankText));
    await clickInto(editor.host, cardPath(firstCardId, "body"));
    await waitFor(
      () => shown(editor.host, cardPath(firstCardId, "title")) === before,
      "the draft's title in the field",
    );
    await expectMessage(editor.host, cardPath(firstCardId, "title"), afterLeaving("", blankText));
    expect(
      await savesOfPathSince(editor.host, route, language, mark, cardPath(firstCardId, "title"), cardsTitle),
    ).toBe(0);
    expect(route.fieldRefusals()).toBe(0);
    expect(await recoveryHoldsBlank(workspaceId, cardPath(firstCardId, "title"))).toBe(false);
    await clearContentEditorOutbox(workspaceId);
  });

  // A list item gets its own id when the Owner makes it in the side panel,
  // before the editor holds it. An id never comes back, so a new card never
  // gets the French text of a card the Owner deleted. The canvas does not
  // show a card's id: connector cards draw their texts as plain text. So the
  // tests read the ids from the stored draft, and check that the canvas
  // draws the stored cards' titles in the stored order.

  /** The id the side panel gives a new card. The save alone gives `_item_<n>`. */
  const newCardIdPattern = /^section_cards_item_r[0-9a-f]{16}$/u;

  /** The card titles the canvas draws, in order, without the marks beside them. */
  function canvasCardTitles(host: HTMLElement): string[] {
    const titles =
      canvasOf(host)?.querySelectorAll<HTMLElement>(
        `[data-puck-component="${cardsId}"] .connector-grid li h3`,
      ) ?? [];
    return [...titles].map((title) => {
      const text = title.cloneNode(true) as HTMLElement;
      for (const mark of text.querySelectorAll(":scope > :not(.inline-text-missing)")) mark.remove();
      return text.textContent?.trim() ?? "";
    });
  }

  /**
   * The stored cards' titles as the canvas shows them, in the stored order:
   * the default-language title, or in French the French title when the card
   * has one.
   */
  function storedTitlesShown(route: FakeRevisionsRoute): string[] {
    const stored = route.stored();
    return storedCards(stored).map(
      (card) =>
        (language === "fr" ? fieldText(stored, cardPath(card.id, "title"), "fr") : undefined) ??
        card.title,
    );
  }

  /** Checks that the canvas draws the stored cards' titles, in the stored order. */
  function expectCanvasMatchesStored(host: HTMLElement, route: FakeRevisionsRoute): void {
    expect(canvasCardTitles(host), "the canvas titles, in the stored order").toEqual(
      storedTitlesShown(route),
    );
  }

  /** The card ids of the stored draft, in order. */
  function storedCardIds(route: FakeRevisionsRoute): string[] {
    return storedCards(route.stored()).map(({ id }) => id);
  }

  /** Selects the cards section and waits for its three cards in the side panel. */
  async function selectCards(host: HTMLElement): Promise<void> {
    await selectSectionByClick(host, cardsId, cardsTitle);
    await waitFor(() => cardSummaries(host).length === 3, "the three cards in the side panel");
  }

  /** Clicks a card's "Duplicate" or "Delete" button in the side panel. */
  async function cardAction(host: HTMLElement, index: number, action: "Duplicate" | "Delete"): Promise<void> {
    const button = cardSummaries(host)[index]?.querySelector<HTMLButtonElement>(
      `button[aria-label="${action}"]`,
    );
    if (button === null || button === undefined) throw new Error(`no ${action} button on card ${index}`);
    button.scrollIntoView({ block: "center" });
    await userEvent.click(button);
    step(`${action} card`, { index });
  }

  describe("the id of a list item the Owner makes", () => {
    // A crash of the canvas is an uncaught error. Each test checks for one
    // right after each action that can crash it, and in each round of each
    // wait after it, so a crash fails at a named check and not at the
    // test's time limit. A crash can also stop the action's own await from
    // returning, so each action races `firstUncaught`.
    const uncaught: unknown[] = [];
    const listening: Array<Readonly<{ target: Window; listener: (event: ErrorEvent) => void }>> = [];
    let firstUncaught: Promise<void> = Promise.resolve();
    let crashed: () => void = () => undefined;

    /** Records each uncaught error of `target`, until the test ends. */
    function listen(target: Window): void {
      const listener = (event: ErrorEvent) => {
        uncaught.push(event.error ?? event.message);
        crashed();
      };
      target.addEventListener("error", listener);
      listening.push({ target, listener });
    }

    /** Records the uncaught errors of the canvas window too. Call it after `open`. */
    function watchCanvasErrors(host: HTMLElement): void {
      const canvasWindow = host.querySelector("iframe")?.contentWindow;
      if (canvasWindow === null || canvasWindow === undefined) throw new Error("no canvas window");
      listen(canvasWindow);
    }

    /** Checks that no uncaught error came since the test started. */
    function expectNoUncaught(action: string): void {
      expect(uncaught, `uncaught errors after ${action}`).toEqual([]);
    }

    /**
     * Runs an action that can crash the canvas. It ends when the action
     * ends, or at the first uncaught error, and then checks for one.
     */
    async function actOrCrash(name: string, action: () => Promise<unknown>): Promise<void> {
      await Promise.race([action(), firstUncaught]);
      expectNoUncaught(name);
    }

    /**
     * `waitFor`, with a check for uncaught errors at the start of each round.
     * A crash can come in a later task than the action, so a wait fails at
     * once, with a name, when one comes.
     */
    async function waitWithNoCrash(check: () => boolean, what: string): Promise<void> {
      const failIfCrashed = () => {
        if (uncaught.length > 0) {
          throw new Error(
            `uncaught errors while waiting for ${what}: ${uncaught.map(String).join("; ")}`,
          );
        }
      };
      await Promise.race([
        waitFor(() => {
          failIfCrashed();
          return check();
        }, what),
        firstUncaught,
      ]);
      failIfCrashed();
    }

    /** Waits until the canvas draws `count` cards. */
    async function canvasCardsOfCount(host: HTMLElement, count: number): Promise<void> {
      await waitWithNoCrash(
        () => canvasCardTitles(host).length === count,
        `${count} cards on the canvas`,
      );
      step("cards on the canvas", { titles: canvasCardTitles(host) });
    }

    /** Waits until the stored draft has `count` cards, and returns their ids. */
    async function storedCardsOfCount(route: FakeRevisionsRoute, count: number): Promise<string[]> {
      await waitWithNoCrash(() => storedCardIds(route).length === count, `${count} stored cards`);
      const ids = storedCardIds(route);
      step("stored card ids", { ids });
      return ids;
    }

    /** Waits until the stored draft has the cards `ids`, in this order. */
    async function storedIdsBecome(route: FakeRevisionsRoute, ids: readonly string[]): Promise<void> {
      await waitWithNoCrash(
        () => JSON.stringify(storedCardIds(route)) === JSON.stringify(ids),
        `the stored card ids ${ids.join(", ")}`,
      );
    }

    beforeEach(() => {
      uncaught.length = 0;
      firstUncaught = new Promise<void>((resolve) => {
        crashed = resolve;
      });
      listen(window);
    });

    afterEach(() => {
      for (const { target, listener } of listening.splice(0)) {
        target.removeEventListener("error", listener);
      }
    });

    /** The ids the three cards of the start site have. */
    const startIds = [firstCardId, `${cardsId}_item_2`, thirdCardId];

    it("gives a new card its own id that the canvas draws and the save stores", async () => {
      const { route, editor, workspaceId } = await open("add_card_id", { cards: true });
      watchCanvasErrors(editor.host);
      await selectCards(editor.host);
      await actOrCrash("Add item", () => addCard(editor.host));
      await canvasCardsOfCount(editor.host, 4);
      const ids = await storedCardsOfCount(route, 4);
      expect(ids.slice(0, 3)).toEqual(startIds);
      expect(ids[3]).toMatch(newCardIdPattern);
      expect(storedCards(route.stored())[3]).toEqual({ id: ids[3], ...exampleCard });
      expectCanvasMatchesStored(editor.host, route);
      expectNoCompositionFailure(editor.host);
      expect(route.fieldRefusals()).toBe(0);
      await clearContentEditorOutbox(workspaceId);
    });

    // "Duplicate" puts the copy before the card it copies, with the same id.
    // The first of the two keeps the stored id and its French text; the
    // second gets a new id. This test does not check the second card's French
    // text: #518 gives a duplicate every translation of the card it copies.
    it("gives the second of two duplicated cards a new id, and the first keeps the stored id and its French text", async () => {
      const { route, editor, workspaceId } = await open("duplicate_card", { cards: true, thirdCardFrench: true });
      watchCanvasErrors(editor.host);
      await selectCards(editor.host);
      const thirdTitle = storedCards(route.stored())[2]!.title;
      await actOrCrash("Duplicate", () => cardAction(editor.host, 2, "Duplicate"));
      await canvasCardsOfCount(editor.host, 4);
      const ids = await storedCardsOfCount(route, 4);
      expect(ids.slice(0, 3)).toEqual(startIds);
      expect(ids[3]).toMatch(newCardIdPattern);
      const titles = storedCards(route.stored()).map(({ title }) => title);
      expect(titles.slice(2)).toEqual([thirdTitle, thirdTitle]);
      expect(fieldText(route.stored(), cardPath(thirdCardId, "title"), "fr")).toBe(thirdCardFrenchTitle);
      expectCanvasMatchesStored(editor.host, route);
      expectNoCompositionFailure(editor.host);
      expect(route.fieldRefusals()).toBe(0);
      await clearContentEditorOutbox(workspaceId);
    });

    it("keeps a new card's id when the Owner deletes a card before it, so it never gets that card's French text", async () => {
      const { route, editor, workspaceId } = await open("add_then_delete", { cards: true, thirdCardFrench: true });
      expect(fieldText(route.stored(), cardPath(thirdCardId, "title"), "fr")).toBe(thirdCardFrenchTitle);
      watchCanvasErrors(editor.host);
      await selectCards(editor.host);
      await actOrCrash("Add item", () => addCard(editor.host));
      await canvasCardsOfCount(editor.host, 4);
      const newId = (await storedCardsOfCount(route, 4))[3]!;
      expect(newId).toMatch(newCardIdPattern);

      await actOrCrash("Delete", () => cardAction(editor.host, 2, "Delete"));
      await canvasCardsOfCount(editor.host, 3);
      await storedIdsBecome(route, [firstCardId, `${cardsId}_item_2`, newId]);
      expect(fieldText(route.stored(), cardPath(newId, "title"), "fr")).toBeUndefined();
      expect(fieldText(route.stored(), cardPath(newId, "title"), "en")).toBe(exampleCard.title);
      expectCanvasMatchesStored(editor.host, route);
      expectNoCompositionFailure(editor.host);
      expect(route.fieldRefusals()).toBe(0);
      await clearContentEditorOutbox(workspaceId);
    });

    it("gives a new card a new id after the Owner deletes the last card, with no French text of the deleted card", async () => {
      const { route, editor, workspaceId } = await open("delete_then_add", { cards: true, thirdCardFrench: true });
      watchCanvasErrors(editor.host);
      await selectCards(editor.host);
      await actOrCrash("Delete", () => cardAction(editor.host, 2, "Delete"));
      await canvasCardsOfCount(editor.host, 2);
      await storedIdsBecome(route, startIds.slice(0, 2));

      await actOrCrash("Add item", () => addCard(editor.host));
      await canvasCardsOfCount(editor.host, 3);
      const newId = (await storedCardsOfCount(route, 3))[2]!;
      expect(newId).toMatch(newCardIdPattern);
      expect(fieldText(route.stored(), cardPath(newId, "title"), "fr")).toBeUndefined();
      expect(fieldText(route.stored(), cardPath(newId, "title"), "en")).toBe(exampleCard.title);
      expectCanvasMatchesStored(editor.host, route);
      expectNoCompositionFailure(editor.host);
      expect(route.fieldRefusals()).toBe(0);
      await clearContentEditorOutbox(workspaceId);
    });

    it("keeps each new card's id when the Owner reorders two new cards", async () => {
      const { route, editor, workspaceId } = await open("reorder_new_cards", { cards: true });
      watchCanvasErrors(editor.host);
      await selectCards(editor.host);
      await actOrCrash("the first Add item", () => addCard(editor.host));
      await actOrCrash("the second Add item", () => addCard(editor.host));
      await canvasCardsOfCount(editor.host, 5);
      const added = await storedCardsOfCount(route, 5);
      const [first, second] = [added[3]!, added[4]!];
      expect(first).toMatch(newCardIdPattern);
      expect(second).toMatch(newCardIdPattern);
      expect(first).not.toBe(second);

      // The two new cards have the same example title. A "!" on the second
      // card's title lets the canvas order show which card is which.
      const secondTitle = cardPath(second, "title");
      await openCard(editor.host, 4, secondTitle);
      await clickInto(editor.host, secondTitle);
      await userEvent.keyboard("!");
      await waitWithNoCrash(
        () => fieldText(route.stored(), secondTitle, language) === `${exampleCard.title}!`,
        "the second new card's title to be saved",
      );
      // Close the card again, so both new cards are drawn the same way.
      await userEvent.click(cardSummaries(editor.host)[4]!);
      await waitWithNoCrash(() => panelField(editor.host, secondTitle) === null, "the second new card to close");
      expectCanvasMatchesStored(editor.host, route);

      // Drag the first new card below the second, by its handle, with the mouse.
      await actOrCrash("the drag", () =>
        commands.dragByMouse('[class*="ArrayFieldItem-summary"]', 3, 4),
      );
      await storedIdsBecome(route, [...startIds, second, first]);
      await waitWithNoCrash(
        () =>
          JSON.stringify(canvasCardTitles(editor.host).slice(3)) ===
          JSON.stringify([`${exampleCard.title}!`, exampleCard.title]),
        "the two new cards in their new order on the canvas",
      );
      expectCanvasMatchesStored(editor.host, route);
      expectNoCompositionFailure(editor.host);
      expect(route.fieldRefusals()).toBe(0);
      await clearContentEditorOutbox(workspaceId);
    });

    // "Duplicate" in the view of a language that is not the site's default
    // language. The copy takes the default-language texts of the card it
    // copies, from the working draft, so the texts of the language shown
    // never become its default-language texts. Each case opens a site whose
    // default language is the other language: English with French open, and
    // French with English open. The last case opens the default language.
    describe("a copy that Duplicate makes", () => {
      const other: Language = language === "en" ? "fr" : "en";
      const languageName = { en: "English", fr: "French" } as const;
      const attentionId = "section_attention";
      const secondNoteId = `${attentionId}_item_2`;
      const secondNoteBody = `${attentionId}.props.notes.${secondNoteId}.body`;
      const thirdTitles = { en: "A third card", fr: "Une troisième carte" } as const;
      const secondNoteBodies = {
        en: "the words we use",
        fr: "les mots que nous employons",
      } as const;
      const third = cardPath(thirdCardId, "title");

      /**
       * The installed site with the invitation, the cards and an attention
       * story, in `defaultLanguage` and the other language. The third card's
       * title and the second note's text have a text in each language.
       */
      function languageSite(defaultLanguage: Language): SiteDefinition {
        const second: Language = defaultLanguage === "en" ? "fr" : "en";
        const base = withCards(withInvitation(installedSiteDefinition));
        const home = homePage(base);
        const site: SiteDefinition = {
          ...base,
          site: {
            ...base.site,
            languages: {
              default: defaultLanguage,
              available: [defaultLanguage, second],
              addressMode: "single",
            },
          },
          pages: base.pages.map((candidate) =>
            candidate.id === home.id
              ? {
                  ...candidate,
                  sections: [...candidate.sections, attentionStoryComponent.createDefault(attentionId)],
                }
              : candidate,
          ),
        };
        const withDefaults = withDefaultValue(
          withDefaultValue(site, third, thirdTitles[defaultLanguage]),
          secondNoteBody,
          secondNoteBodies[defaultLanguage],
        );
        return setTranslation(
          setTranslation(withDefaults, second, third, thirdTitles[second], installedPageComponentRegistry),
          second,
          secondNoteBody,
          secondNoteBodies[second],
          installedPageComponentRegistry,
        );
      }

      /** A text's default-language text. */
      function defaultText(site: SiteDefinition, path: string): string | undefined {
        return listEditableSiteFields(site, installedPageComponentRegistry).find(
          (field) => field.path === path,
        )?.value;
      }

      /** A text's translation in `tag`, or `undefined` when it has none. */
      function translation(site: SiteDefinition, path: string, tag: Language): string | undefined {
        const value = findTranslation(site, tag, path, installedPageComponentRegistry)?.value;
        return typeof value === "string" ? value : undefined;
      }

      /** The stored notes of the attention story. */
      function storedNotes(
        site: SiteDefinition,
      ): ReadonlyArray<Readonly<{ id: string; body: string; tone: string }>> {
        const section = homePage(site).sections.find(({ id }) => id === attentionId) as
          | { props: { notes: ReadonlyArray<Readonly<{ id: string; body: string; tone: string }>> } }
          | undefined;
        return section?.props.notes ?? [];
      }

      /** Each stored card's title as the view of `tag` shows it, in order. */
      function titlesShownIn(route: FakeRevisionsRoute, tag: Language, defaultLanguage: Language): string[] {
        const stored = route.stored();
        return storedCards(stored).map(
          (card) =>
            (tag === defaultLanguage ? undefined : translation(stored, cardPath(card.id, "title"), tag)) ??
            card.title,
        );
      }

      it("takes the original's default-language title with an edit that is not saved yet", async () => {
        const { route, editor, workspaceId } = await open("duplicate_unsaved_edit", {
          site: languageSite(other),
          openIn: other,
        });
        watchCanvasErrors(editor.host);
        await selectCards(editor.host);
        await openCard(editor.host, 2, third);
        // The edit's save gets no answer until the end, so the edit is in
        // the working draft and not in the last save.
        route.holdAnswers();
        const mark = route.bodies().length;
        await clickInto(editor.host, third);
        await userEvent.keyboard("!");
        const edited = `${thirdTitles[other]}!`;
        await waitWithNoCrash(() => route.bodies().length > mark, "the save of the edited title to be sent");
        expect(defaultText(route.stored(), third), "the stored title before the answer").toBe(thirdTitles[other]);

        await userEvent.click(languageButton(editor.host, languageName[language]));
        await waitWithNoCrash(
          () => canvasCardTitles(editor.host)[2] === thirdTitles[language],
          "the third card's title on the canvas in the language shown",
        );
        await actOrCrash("Duplicate", () => cardAction(editor.host, 2, "Duplicate"));
        await canvasCardsOfCount(editor.host, 4);
        route.release();
        const ids = await storedCardsOfCount(route, 4);
        await waitWithNoCrash(
          () => defaultText(route.stored(), third) === edited,
          "the edited title to be saved",
        );
        expect(ids.slice(0, 3)).toEqual(startIds);
        expect(ids[3]).toMatch(newCardIdPattern);
        const titles = storedCards(route.stored()).map(({ title }) => title);
        expect(titles.slice(2), "the default-language titles of the third card and its copy").toEqual([
          edited,
          edited,
        ]);
        expect(translation(route.stored(), third, language)).toBe(thirdTitles[language]);
        expect(canvasCardTitles(editor.host), "the canvas titles, in the stored order").toEqual(
          titlesShownIn(route, language, other),
        );
        expectNoCompositionFailure(editor.host);
        expect(route.fieldRefusals()).toBe(0);
        await clearContentEditorOutbox(workspaceId);
      });

      it("stores the Owner's typing in the copy as a translation of the copy only", async () => {
        const { route, editor, workspaceId } = await open("duplicate_then_type", {
          site: languageSite(other),
        });
        watchCanvasErrors(editor.host);
        await selectCards(editor.host);
        const before = route.stored();
        const defaultTitles = storedCards(before).map(({ title }) => title);
        await actOrCrash("Duplicate", () => cardAction(editor.host, 2, "Duplicate"));
        const ids = await storedCardsOfCount(route, 4);
        const copyTitle = cardPath(ids[3]!, "title");
        expect(defaultText(route.stored(), copyTitle), "the copy's default-language title").toBe(
          thirdTitles[other],
        );

        await openCard(editor.host, 3, copyTitle);
        expect(shown(editor.host, copyTitle), "the copy's title in the side panel").toBe(thirdTitles[other]);
        await clickInto(editor.host, copyTitle);
        await userEvent.keyboard("?");
        const typed = `${thirdTitles[other]}?`;
        await waitWithNoCrash(
          () => translation(route.stored(), copyTitle, language) === typed,
          "the copy's title to be saved as a translation",
        );
        const after = route.stored();
        expect(storedCards(after).map(({ title }) => title)).toEqual([...defaultTitles, thirdTitles[other]]);
        for (const id of startIds) {
          const path = cardPath(id, "title");
          expect(translation(after, path, language), `the translation of ${path}`).toBe(
            translation(before, path, language),
          );
        }
        expect(translation(after, third, language)).toBe(thirdTitles[language]);
        expectNoCompositionFailure(editor.host);
        expect(route.fieldRefusals()).toBe(0);
        await clearContentEditorOutbox(workspaceId);
      });

      it("copies a note's paper colour as it was, and takes the note's default-language text", async () => {
        const { route, editor, workspaceId } = await open("duplicate_note", {
          site: languageSite(other),
        });
        watchCanvasErrors(editor.host);
        // Each text of the attention story is edited on the canvas, so the
        // side panel shows only its notes.
        await selectSectionByClick(
          editor.host,
          attentionId,
          "the four notes",
          () => cardSummaries(editor.host).length === 4,
        );
        const startNotes = storedNotes(route.stored());
        expect(startNotes[1]).toEqual({ id: secondNoteId, body: secondNoteBodies[other], tone: "periwinkle" });
        await actOrCrash("Duplicate", () => cardAction(editor.host, 1, "Duplicate"));
        await waitWithNoCrash(() => storedNotes(route.stored()).length === 5, "five stored notes");
        const notes = storedNotes(route.stored());
        expect(notes.map(({ id }) => id).filter((id) => id !== notes[2]!.id)).toEqual(
          startNotes.map(({ id }) => id),
        );
        expect(notes[2]!.id).toMatch(/^section_attention_item_r[0-9a-f]{16}$/u);
        expect(notes[2]!.tone, "the copy's paper colour").toBe("periwinkle");
        expect(notes[2]!.body, "the copy's default-language text").toBe(secondNoteBodies[other]);
        expect(translation(route.stored(), secondNoteBody, language)).toBe(secondNoteBodies[language]);
        expectNoCompositionFailure(editor.host);
        expect(route.fieldRefusals()).toBe(0);
        await clearContentEditorOutbox(workspaceId);
      });

      it("keeps the copy's texts as they are shown in the default language", async () => {
        const { route, editor, workspaceId } = await open("duplicate_in_default", {
          site: languageSite(language),
        });
        watchCanvasErrors(editor.host);
        await selectCards(editor.host);
        await actOrCrash("Duplicate", () => cardAction(editor.host, 2, "Duplicate"));
        await canvasCardsOfCount(editor.host, 4);
        const ids = await storedCardsOfCount(route, 4);
        expect(ids.slice(0, 3)).toEqual(startIds);
        expect(ids[3]).toMatch(newCardIdPattern);
        const titles = storedCards(route.stored()).map(({ title }) => title);
        expect(titles.slice(2)).toEqual([thirdTitles[language], thirdTitles[language]]);
        expect(translation(route.stored(), third, other)).toBe(thirdTitles[other]);
        expect(canvasCardTitles(editor.host), "the canvas titles, in the stored order").toEqual(
          titlesShownIn(route, language, language),
        );
        expectNoCompositionFailure(editor.host);
        expect(route.fieldRefusals()).toBe(0);
        await clearContentEditorOutbox(workspaceId);
      });
    });
  });
});

// A web address field has no text in another language: it is the same in
// every language. So this case runs in English only.
describe("a side-panel web address the check refuses (#506)", () => {
  it("says why an address is not saved while the Owner types, and saves the valid address the Owner then types", async () => {
    const workspaceId = "workspace_panel_text_refused_address_en";
    await clearContentEditorOutbox(workspaceId);
    const start = startSite("en");
    const route = fakeRevisionsRoute(start);
    const editor = mount(workspaceId, start, "en");
    const edit = [...editor.host.querySelectorAll<HTMLButtonElement>(".mode-toggle button")].find(
      (button) => button.textContent === "Edit",
    );
    await userEvent.click(edit!);
    await waitFor(() => canvasText(editor.host, heroTitle) !== null, "the hero title on the canvas");
    await selectSectionByClick(editor.host, invitationId, invitationHref);
    const mark = route.bodies().length;

    const field = await clickInto(editor.host, invitationHref);
    await emptyText();
    await userEvent.keyboard("mailto:");
    expect(field.value).toBe("mailto:");
    await expectMessage(editor.host, invitationHref, whileTyping(badAddress));

    await typeKeyByKey("team@example.org");
    // The editable field list leaves out a registered web address, so the
    // test reads the stored section itself.
    const storedAddress = () =>
      (
        homePage(route.stored()).sections.find((section) => section.id === invitationId) as
          | { props?: { actionHref?: unknown } }
          | undefined
      )?.props?.actionHref;
    await waitFor(() => storedAddress() === "mailto:team@example.org", "the new address to be saved");
    expectNoMessage(editor.host, invitationHref);
    const refusedAddress = (value: unknown) =>
      typeof value === "string" && !/^mailto:[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(value);
    // The route checks each save when it arrives. A refused address in a
    // composition would show as a refused count, and in a field edit as a
    // field refusal.
    const arrived = route.arrivedCounts().slice(mark);
    step("address saves", { saves: arrived.length });
    expect(arrived.length).toBeGreaterThan(0);
    expect(arrived.every((count) => count.refused === null)).toBe(true);
    expect(route.fieldRefusals()).toBe(0);
    expect(await recoveryHolds(workspaceId, invitationHref, refusedAddress)).toBe(false);
    await clearContentEditorOutbox(workspaceId);
  });
});

// On a phone the side panel is a sheet. Closing it hides the field, so the
// status line says what was not saved (#506).
describe.each([
  { name: "English", language: "en" as const },
  { name: "French", language: "fr" as const },
])("a refused side-panel text when the Owner closes the phone sheet, in $name (#506)", ({ language }) => {
  async function openOnPhone(name: string): Promise<{
    route: FakeRevisionsRoute;
    editor: MountedEditor;
    workspaceId: string;
  }> {
    await page.viewport(390, 844);
    const workspaceId = `workspace_panel_text_refused_phone_${name}_${language}`;
    await clearContentEditorOutbox(workspaceId);
    const start = startSite(language);
    const route = fakeRevisionsRoute(start);
    const editor = mount(workspaceId, start, language);
    const edit = [...editor.host.querySelectorAll<HTMLButtonElement>(".mode-toggle button")].find(
      (button) => button.textContent === "Edit",
    );
    edit!.click();
    await waitFor(() => canvasText(editor.host, heroTitle) !== null, "the hero title on the canvas");
    await openSheetOnInvitation(editor);
    return { route, editor, workspaceId };
  }

  /** Selects the invitation section and opens the sheet with its fields. */
  async function openSheetOnInvitation(editor: MountedEditor): Promise<void> {
    // A tap on the section selects it. The sheet stays closed.
    await selectSectionByClick(editor.host, invitationId, invitationTitle);
    // Menu, then Page options, opens the sheet with the section's fields.
    await userEvent.click(page.getByRole("button", { name: "Menu" }));
    const options = [...editor.host.querySelectorAll<HTMLButtonElement>(".editor-menu-page-options")][0];
    if (options === undefined) throw new Error("no Page options button");
    await userEvent.click(options);
    await waitFor(
      () =>
        editor.host.querySelector('.visual-component-editor[data-panel-open="true"]') !== null,
      "the open sheet",
    );
  }

  /**
   * Opens the sheet again and makes a control save in the note. When the
   * note is saved, every earlier save has reached the route. Returns the
   * saves of the title since `mark`.
   */
  async function titleSavesAfterControlSave(
    editor: MountedEditor,
    route: FakeRevisionsRoute,
    mark: number,
  ): Promise<number> {
    await openSheetOnInvitation(editor);
    return savesOfPathSince(editor.host, route, language, mark, invitationTitle, invitationNote);
  }

  it("says in the status line which field did not save an empty text when the Owner taps outside the sheet", async () => {
    const { route, editor, workspaceId } = await openOnPhone("scrim");
    const mark = route.bodies().length;
    await clickInto(editor.host, invitationTitle);
    await emptyText();
    await expectMessage(editor.host, invitationTitle, whileTyping(blankText));

    const scrim = editor.host.querySelector<HTMLElement>(".editor-side-scrim");
    if (scrim === null) throw new Error("no sheet backdrop");
    await userEvent.click(scrim, { position: { x: 20, y: 20 } });
    await waitFor(
      () => editor.host.querySelector('.visual-component-editor[data-panel-open="false"]') !== null,
      "the closed sheet",
    );
    const message = inStatusLine("Title", "", blankText);
    await waitFor(() => statusLine(editor.host).includes(message), "the status line message");
    expectNoReload(editor.host);
    expect(await titleSavesAfterControlSave(editor, route, mark)).toBe(0);
    expect(route.fieldRefusals()).toBe(0);
    expect(await recoveryHoldsBlank(workspaceId, invitationTitle)).toBe(false);
    await clearContentEditorOutbox(workspaceId);
  });

  it("names the field and quotes the text in the status line when the Owner closes the sheet with Done", async () => {
    const { route, editor, workspaceId } = await openOnPhone("done");
    const mark = route.bodies().length;
    await clickInto(editor.host, invitationTitle);
    await emptyText();
    await userEvent.keyboard(" ");
    await expectMessage(editor.host, invitationTitle, whileTyping(blankText));

    const done = editor.host.querySelector<HTMLButtonElement>(".editor-side-done");
    if (done === null) throw new Error("no Done button");
    await userEvent.click(done);
    const message = inStatusLine("Title", " ", blankText);
    await waitFor(() => statusLine(editor.host).includes(message), "the status line message");
    expectNoReload(editor.host);
    expect(await titleSavesAfterControlSave(editor, route, mark)).toBe(0);
    expect(route.fieldRefusals()).toBe(0);
    expect(await recoveryHoldsBlank(workspaceId, invitationTitle)).toBe(false);
    await clearContentEditorOutbox(workspaceId);
  });

  it("shows the status line message below the Menu button on a 375 px phone (#581)", async () => {
    const { editor, workspaceId } = await openOnPhone("below_menu");
    await page.viewport(375, 812);
    await clickInto(editor.host, invitationTitle);
    await emptyText();
    await userEvent.keyboard(" ");
    await expectMessage(editor.host, invitationTitle, whileTyping(blankText));

    const done = editor.host.querySelector<HTMLButtonElement>(".editor-side-done");
    if (done === null) throw new Error("no Done button");
    await userEvent.click(done);
    const message = inStatusLine("Title", " ", blankText);
    await waitFor(() => statusLine(editor.host).includes(message), "the status line message");
    const line = [
      ...editor.host.querySelectorAll<HTMLElement>(".visual-component-editor > .editor-message"),
    ].find((element) => element.textContent === message)!;
    const menu = editor.host.querySelector<HTMLElement>(".editor-mobile-menu");
    expect(menu, "the Menu button").not.toBeNull();
    const box = line.getBoundingClientRect();
    expect(box.bottom, "the status line message ends on the screen").toBeLessThanOrEqual(window.innerHeight);
    expect(box.top, "the status line message is below the Menu button").toBeGreaterThanOrEqual(
      menu!.getBoundingClientRect().bottom,
    );
    await clearContentEditorOutbox(workspaceId);
  });
});

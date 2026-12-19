import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import {
  applySiteDefinitionEdits,
  createRichTextDocumentFromPlainText,
  findTranslation,
  homePage,
  isSiteDefinitionWithPageComponents,
  listEditableSiteFields,
  setTranslation,
  updateEditableSiteField,
  type SiteDefinition,
  type SiteDefinitionEdit,
} from "@humber-foundry/site-definition";

import { ContentEditor } from "./content-editor";
import { clearContentEditorOutbox } from "../src/content-editor-outbox";
import { listEditorPages } from "../src/editor-page-selection";
import { installedPageComponentRegistry } from "../foundry/page-components";
import { installedSiteDefinition } from "../foundry/site-definition";
import { waitForSavesInFlight } from "../src/test-support/wait-for-saves-in-flight";

/**
 * Issue #441 in a real browser: the page fields beside the canvas get the
 * same rule as the canvas in #427. Another tab's save merges without a
 * conflict. A page field that has the caret is never changed under the
 * caret. When the other tab changed that field, a message says so, with a
 * button that loads the other tab's text.
 *
 * Each case runs for each kind of page field (a plain text field, a
 * multi-line text field, a site link and a rich-text field), in English,
 * the default language, and in French. A link is the same in every
 * language, so in French the site link edits the shared value.
 *
 * Another tab's save reaches the editor as a newer revision head, the way
 * the dashboard passes it in. The save route is a small fake in this file.
 * It applies a save body with the same site-definition function the real
 * save command uses.
 */

const registry = installedPageComponentRegistry;

// The dashboard's own text is English (spec #291, decision 10), so the
// message shows in English in both content languages.
const changedElsewhere = "Another tab changed this text.";
const useOtherTabText = "Use the other tab's text";

type Language = "en" | "fr";

/** A text field's text in one language. */
function fieldText(
  definition: SiteDefinition,
  path: string,
  language: Language,
): string | undefined {
  if (language === "fr") {
    const value = findTranslation(definition, "fr", path, registry)?.value;
    return typeof value === "string" ? value : undefined;
  }
  return listEditableSiteFields(definition, registry).find(
    (candidate) => candidate.path === path,
  )?.value;
}

/** The draft with a text field's text changed in one language. */
function withFieldText(
  definition: SiteDefinition,
  path: string,
  language: Language,
  value: string,
): SiteDefinition {
  if (language === "fr") {
    return setTranslation(definition, "fr", path, value, registry);
  }
  return withDefaultValue(definition, path, value);
}

/** The draft with a field's default value changed. */
function withDefaultValue(
  definition: SiteDefinition,
  path: string,
  value: string,
): SiteDefinition {
  const changed = updateEditableSiteField(definition, { path, value }, registry);
  if (changed === null) throw new Error(`cannot change ${path}`);
  return changed;
}

const contact = "section_contact";

/** The draft with the contact section's rich-text body set to one paragraph. */
function withBody(
  definition: SiteDefinition,
  language: Language,
  paragraph: string,
): SiteDefinition {
  const body = createRichTextDocumentFromPlainText(paragraph);
  if (language === "fr") {
    return setTranslation(definition, "fr", `${contact}.body`, body as never, registry);
  }
  return {
    ...definition,
    pages: definition.pages.map((candidate) => ({
      ...candidate,
      sections: candidate.sections.map((section) =>
        section.id === contact && section.type === "callToAction"
          ? { ...section, body }
          : section,
      ),
    })),
  };
}

/** The contact section's body text in one language, as plain text. */
function bodyText(definition: SiteDefinition, language: Language): string | undefined {
  const body =
    language === "fr"
      ? findTranslation(definition, "fr", `${contact}.body`, registry)?.value
      : (
          homePage(definition).sections.find((section) => section.id === contact) as
            | { body?: unknown }
            | undefined
        )?.body;
  if (body === undefined || typeof body === "string") return body;
  return plainText(body);
}

function plainText(node: unknown): string {
  if (typeof node !== "object" || node === null) return "";
  const record = node as { text?: unknown; children?: unknown };
  if (typeof record.text === "string") return record.text;
  return Array.isArray(record.children) ? record.children.map(plainText).join("") : "";
}

const navLabel = "nav_work.label";
const navHref = "nav_work.href";
const footer = "site_foundry_reference.footer";

/**
 * One kind of page field beside the canvas: where its text control is, how
 * to read and change its text in a draft, and its text at the start.
 */
type FieldKind = Readonly<{
  name: string;
  path: string;
  /** The control that takes the caret: an input, a text area or the rich-text body. */
  control(host: HTMLElement): HTMLElement | null;
  read(definition: SiteDefinition, language: Language): string | undefined;
  write(definition: SiteDefinition, language: Language, text: string): SiteDefinition;
  start: Readonly<Record<Language, string>>;
  other: string;
}>;

function inField<T extends HTMLElement>(host: HTMLElement, path: string, selector: string): T | null {
  return host.querySelector<T>(`.editor-side-page [data-field-path="${path}"] ${selector}`);
}

const kinds: ReadonlyArray<FieldKind> = [
  {
    name: "a plain text field",
    path: navLabel,
    control: (host) => inField(host, navLabel, "input"),
    read: (definition, language) => fieldText(definition, navLabel, language),
    write: (definition, language, text) => withFieldText(definition, navLabel, language, text),
    start: { en: "Selected work", fr: "Nos projets" },
    other: "Work from another tab",
  },
  {
    name: "a multi-line text field",
    path: footer,
    control: (host) => inField(host, footer, "textarea"),
    read: (definition, language) => fieldText(definition, footer, language),
    write: (definition, language, text) => withFieldText(definition, footer, language, text),
    start: { en: "Made with care", fr: "Fait avec soin" },
    other: "Footer from another tab",
  },
  {
    name: "a site link",
    path: navHref,
    control: (host) => inField(host, navHref, 'input[type="email"]'),
    read: (definition) => fieldText(definition, navHref, "en")?.replace(/^mailto:/, ""),
    write: (definition, _language, text) => withDefaultValue(definition, navHref, `mailto:${text}`),
    start: { en: "hello@example.com", fr: "hello@example.com" },
    other: "team@example.com",
  },
  {
    name: "a rich-text field",
    path: `${contact}.body`,
    control: (host) => inField(host, `${contact}.body`, ".ProseMirror"),
    read: bodyText,
    write: withBody,
    start: { en: "Bring your notes.", fr: "Apportez vos notes." },
    other: "Body from another tab.",
  },
];

/**
 * The installed site, with each field's start text. In French, the site is
 * in English and French, and each text field has French text.
 */
function startSite(language: Language): SiteDefinition {
  let site: SiteDefinition = installedSiteDefinition;
  if (language === "fr") {
    site = {
      ...site,
      site: {
        ...site.site,
        languages: { default: "en", available: ["en", "fr"], addressMode: "single" },
      },
    };
  }
  for (const kind of kinds) {
    if (language === "fr" && kind.path !== navHref) {
      // The default text stays as installed; the French text is set.
      site = kind.write(site, "fr", kind.start.fr);
    } else {
      site = kind.write(site, "en", kind.start.en);
    }
  }
  return site;
}

function revisionOf(workspaceId: string, definition: SiteDefinition, revision: number) {
  return {
    workspaceId,
    revision,
    definition,
    inputs: {
      contentHash: `page-field-merge-hash-${revision}`,
      schemaVersion: "1.8.0",
      rendererVersion: "renderer-page-field-merge",
      productionBase: "published-page-field-merge",
    },
    createdAt: "2026-12-19T00:00:00.000Z",
    createdBy: "membership-page-field-merge",
  };
}

/** A fake save route. It keeps one stored draft and applies each save's field edits. */
function fakeRevisionsRoute(initial: SiteDefinition) {
  let stored = initial;
  let revision = 2;
  // The body of every save that reached the route, in order.
  const bodies: Array<ReadonlyArray<SiteDefinitionEdit>> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/foundry-cms/publications")) {
        return Response.json({ publication: null });
      }
      if (
        url.endsWith("/api/foundry-cms/revisions") &&
        init?.method === "POST" &&
        typeof init.body === "string"
      ) {
        const body = JSON.parse(init.body) as {
          workspaceId: string;
          operation?: string;
          edits: ReadonlyArray<SiteDefinitionEdit>;
        };
        if (body.operation !== undefined) {
          return new Promise<Response>(() => undefined);
        }
        bodies.push(body.edits);
        const edited = applySiteDefinitionEdits(
          stored,
          body.edits,
          (value): value is SiteDefinition =>
            isSiteDefinitionWithPageComponents(value, registry),
          registry,
        );
        if (!edited.ok) {
          return Response.json({ fields: edited.errors }, { status: 422 });
        }
        stored = edited.definition;
        revision += 1;
        return Response.json({
          ...revisionOf(body.workspaceId, stored, revision),
          previewUrl: "/preview/page-field-merge",
        });
      }
      return new Promise<Response>(() => undefined);
    }),
  );
  return {
    stored: () => stored,
    /** The edits of every save that reached the route, in order. */
    bodies: () => bodies,
    /** Another tab saves: the stored draft moves on by one revision. */
    saveElsewhere(next: SiteDefinition): number {
      stored = next;
      revision += 1;
      return revision;
    },
  };
}

const mounted: Array<{ host: HTMLElement; root: ReturnType<typeof createRoot> }> = [];

/**
 * Mounts the editor in one language. `receive` passes in a newer revision
 * head, as the dashboard does when another tab saves.
 */
function mount(workspaceId: string, definition: SiteDefinition, language: Language) {
  const host = document.createElement("div");
  host.className = "dashboard";
  document.body.append(host);
  const root = createRoot(host);
  const props = {
    csrfToken: "csrf-page-field-merge-test",
    initialRevision: revisionOf(workspaceId, definition, 2) as never,
    initialPreviewUrl: "/preview/page-field-merge",
    activeWorkspaceUrl: `/dash/pages?workspace=${workspaceId}`,
    heading: "Pages",
    fieldGroups: ["Page", "Navigation", "Footer", "SEO"] as const,
    showComposition: true,
    selectedPageId: homePage(definition).id,
    pages: listEditorPages(definition),
    initialStale: false,
    ...(language === "fr" ? { selectedLanguage: "fr" } : {}),
  };
  flushSync(() => root.render(createElement(ContentEditor, props)));
  mounted.push({ host, root });
  return {
    host,
    receive(next: SiteDefinition, revision: number) {
      flushSync(() =>
        root.render(
          createElement(ContentEditor, {
            ...props,
            revisionHead: revisionOf(workspaceId, next, revision) as never,
          }),
        ),
      );
    },
    /**
     * Passes in a newer revision head without forcing it on screen at once,
     * so a test can pass it in from inside a browser event. The editor
     * merges the revision in a later step (an effect after the head is on
     * screen), not in the same step as that event.
     */
    receiveInSameEvent(next: SiteDefinition, revision: number) {
      root.render(
        createElement(ContentEditor, {
          ...props,
          revisionHead: revisionOf(workspaceId, next, revision) as never,
        }),
      );
    },
  };
}

async function waitFor(check: () => boolean, what: string): Promise<void> {
  for (let index = 0; index < 250; index += 1) {
    if (check()) return;
    await new Promise((resolve) => window.setTimeout(resolve, 20));
  }
  throw new Error(`timed out waiting for ${what}`);
}

function undoButton(host: HTMLElement): HTMLButtonElement {
  const button = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (candidate) => candidate.textContent?.trim() === "Undo",
  );
  if (button === undefined) throw new Error("no Undo button");
  return button;
}

function editorStatus(host: HTMLElement): string | null {
  return host.querySelector("[data-status]")?.getAttribute("data-status") ?? null;
}

/** The text a control shows. */
function shownText(control: HTMLElement): string {
  return control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement
    ? control.value
    : (control.textContent ?? "");
}

/** Whether the control has the caret. */
function hasCaret(control: HTMLElement): boolean {
  const active = control.ownerDocument.activeElement;
  return active !== null && (active === control || control.contains(active));
}

/**
 * Whether the control has a caret offset that a test can set and read. An
 * email input has none: the browser gives it no text selection.
 */
function hasCaretOffset(control: HTMLElement): boolean {
  return !(control instanceof HTMLInputElement && control.type === "email");
}

/**
 * Where the caret is in a control: its offset, or null when it is not
 * there. For an email input, which has no offset, it is 0 while the input
 * has the caret.
 */
function caretIn(control: HTMLElement): number | null {
  if (!hasCaretOffset(control)) return hasCaret(control) ? 0 : null;
  if (control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement) {
    return hasCaret(control) ? control.selectionStart : null;
  }
  const selection = control.ownerDocument.getSelection();
  if (selection === null || selection.anchorNode === null) return null;
  if (!control.contains(selection.anchorNode)) return null;
  return selection.anchorOffset;
}

/**
 * Puts the caret in a control, two characters into its text. An input or a
 * text area takes it at once. In the rich-text body the keyboard moves it,
 * so the editor reads the move the way it reads the owner's keys: select
 * all, a left arrow to the start, and two right arrows. An email input has
 * no caret offset to read, so it only takes the click.
 */
async function putCaret(control: HTMLElement): Promise<void> {
  await userEvent.click(control);
  if (!hasCaretOffset(control)) return;
  if (control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement) {
    control.setSelectionRange(2, 2);
    return;
  }
  // ControlOrMeta is Meta on macOS and Control elsewhere.
  await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}{ArrowLeft}{ArrowRight}{ArrowRight}");
  await waitFor(() => caretIn(control) === 2, "the caret two characters into the field");
}

/** The caret offset that `putCaret` gives, as `caretIn` reads it. */
function caretAt(control: HTMLElement): number {
  return hasCaretOffset(control) ? 2 : 0;
}

/** The "changed in another tab" messages in the page field list. */
function notices(host: HTMLElement): HTMLElement[] {
  return [...host.querySelectorAll<HTMLElement>(".editor-side-page [data-changed-elsewhere]")].filter(
    (element) => element.textContent?.includes(changedElsewhere) === true,
  );
}

function loadButton(host: HTMLElement): HTMLButtonElement | undefined {
  return [...(notices(host)[0]?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find(
    (button) => button.textContent?.trim() === useOtherTabText,
  );
}

/** The polite status regions in the page field list that say the message. */
function announcements(host: HTMLElement): HTMLElement[] {
  return [
    ...host.querySelectorAll<HTMLElement>('.editor-side-page [role="status"][aria-live="polite"]'),
  ].filter((element) => element.textContent === changedElsewhere);
}

/**
 * Another page field, for a merge the test can see and for the save count.
 * No case below changes it, except where a step says so.
 */
const otherNavLabel = "nav_approach.label";

function otherNavLabelInput(host: HTMLElement): HTMLInputElement {
  const input = inField<HTMLInputElement>(host, otherNavLabel, "input");
  if (input === null) throw new Error("no second navigation label field");
  return input;
}

/**
 * Counts the saves of `path` since `mark` (an index into the route's save
 * bodies). Autosave sends every unsaved change of the draft in one save, so
 * a count is only sure when no save can still come. So this first makes one
 * save that the test can see: it types "?" in the second navigation label
 * and waits until the route stores it. Any change to `path` that was not
 * sent yet goes in that same save, and is counted.
 */
async function savesOfPathSince(
  host: HTMLElement,
  route: ReturnType<typeof fakeRevisionsRoute>,
  language: Language,
  mark: number,
  path: string,
): Promise<number> {
  const input = otherNavLabelInput(host);
  await userEvent.click(input);
  input.setSelectionRange(input.value.length, input.value.length);
  await userEvent.keyboard("?");
  const typed = input.value;
  expect(typed.endsWith("?")).toBe(true);
  await waitFor(
    () => fieldText(route.stored(), otherNavLabel, language) === typed,
    "the control save of the second navigation label",
  );
  return route
    .bodies()
    .slice(mark)
    .filter((edits) => edits.some((edit) => edit.path === path)).length;
}

async function enterEditMode(host: HTMLElement): Promise<void> {
  const edit = [...host.querySelectorAll<HTMLButtonElement>(".mode-toggle button")].find(
    (button) => button.textContent === "Edit",
  );
  expect(edit).toBeDefined();
  await userEvent.click(edit!);
}

beforeEach(async () => {
  await page.viewport(1440, 900);
});

afterEach(async () => {
  try {
    while (mounted.length > 0) {
      const entry = mounted.pop()!;
      flushSync(() => entry.root.unmount());
      entry.host.remove();
    }
    await waitForSavesInFlight();
  } finally {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }
});

describe.each([
  { name: "English", language: "en" as const },
  { name: "French", language: "fr" as const },
])("a page field beside the canvas after another tab's save, in $name (#441)", ({ language }) => {
  describe.each(kinds.map((kind) => ({ ...kind, kindName: kind.name })))("in $kindName", (kind) => {
    /**
     * Opens the editor with the caret two characters into the field's
     * text. Nothing is typed, so nothing is saved yet.
     */
    async function caretInField(workspaceId: string) {
      await clearContentEditorOutbox(workspaceId);
      const start = startSite(language);
      const route = fakeRevisionsRoute(start);
      const editor = mount(workspaceId, start, language);
      await enterEditMode(editor.host);
      await waitFor(() => kind.control(editor.host) !== null, `the ${kind.name}`);
      const control = kind.control(editor.host)!;
      expect(shownText(control)).toBe(kind.start[language]);
      await putCaret(control);
      expect(caretIn(control)).toBe(caretAt(control));
      return { route, editor, control };
    }

    /**
     * Another tab saves the field with `text`, and the second navigation
     * label with `otherLabel` when it is given.
     */
    function otherTabSaves(
      route: ReturnType<typeof fakeRevisionsRoute>,
      editor: ReturnType<typeof mount>,
      text: string,
      otherLabel?: string,
    ) {
      let elsewhere = kind.write(route.stored(), language, text);
      if (otherLabel !== undefined) {
        elsewhere = withFieldText(elsewhere, otherNavLabel, language, otherLabel);
      }
      editor.receive(elsewhere, route.saveElsewhere(elsewhere));
    }

    function workspace(name: string): string {
      return `workspace_page_field_merge_${name}_${kind.path.replace(/\W/g, "_")}_${language}`;
    }

    it("leaves the field with the caret and its caret alone when another tab changes another field", async () => {
      const workspaceId = workspace("other_field");
      const { route, editor, control } = await caretInField(workspaceId);

      otherTabSaves(route, editor, kind.start[language], "Approach from another tab");
      // The merge is in: the other field shows the other tab's text.
      await waitFor(
        () => otherNavLabelInput(editor.host).value === "Approach from another tab",
        "the other tab's text in the other field",
      );

      expect(shownText(control)).toBe(kind.start[language]);
      expect(hasCaret(control)).toBe(true);
      expect(caretIn(control)).toBe(caretAt(control));
      expect(notices(editor.host)).toHaveLength(0);
      await clearContentEditorOutbox(workspaceId);
    });

    it("keeps the text and the caret when another tab changes the field, shows the message, and the button loads the other tab's text", async () => {
      const workspaceId = workspace("load");
      const { route, editor, control } = await caretInField(workspaceId);
      const mark = route.bodies().length;

      otherTabSaves(route, editor, kind.other);
      await waitFor(() => notices(editor.host).length === 1, "the message on the field");
      expect(shownText(control)).toBe(kind.start[language]);
      expect(hasCaret(control)).toBe(true);
      expect(caretIn(control)).toBe(caretAt(control));
      expect(announcements(editor.host)).toHaveLength(1);

      await userEvent.click(loadButton(editor.host)!);
      await waitFor(() => shownText(control) === kind.other, "the other tab's text in the field");
      await waitFor(() => hasCaret(control), "the caret back in the field");
      expect(notices(editor.host)).toHaveLength(0);
      // The draft already holds the other tab's text: nothing to save.
      expect(await savesOfPathSince(editor.host, route, language, mark, kind.path)).toBe(0);
      expect(kind.read(route.stored(), language)).toBe(kind.other);
      await clearContentEditorOutbox(workspaceId);
    });

    it("saves typing after the message as one undo step, and Undo brings back the other tab's text", async () => {
      const workspaceId = workspace("undo");
      const { route, editor, control } = await caretInField(workspaceId);
      otherTabSaves(route, editor, kind.other);
      await waitFor(() => notices(editor.host).length === 1, "the message on the field");

      await userEvent.keyboard("!");
      const typed = shownText(control);
      expect(typed).not.toBe(kind.start[language]);
      await waitFor(() => kind.read(route.stored(), language) === typed, "the Owner's text to be saved");
      // The message stays until the Owner leaves the field.
      expect(notices(editor.host)).toHaveLength(1);
      control.blur();
      await waitFor(() => notices(editor.host).length === 0, "the message to go on leaving");
      // The Owner's text stands.
      expect(shownText(control)).toBe(typed);
      await waitFor(() => editorStatus(editor.host) === "saved", "the saved status");

      await userEvent.click(undoButton(editor.host));
      // Undo builds the canvas and its side panel again (#490), so the field
      // is found again after it. The field found again does not have the
      // caret.
      const fieldAfterUndo = () => kind.control(editor.host);
      await waitFor(
        () => fieldAfterUndo() !== null && shownText(fieldAfterUndo()!) === kind.other,
        "the other tab's text after one Undo",
      );
      expect(hasCaret(fieldAfterUndo()!)).toBe(false);
      await waitFor(
        () => kind.read(route.stored(), language) === kind.other,
        "the other tab's text to be saved after one Undo",
      );
      await clearContentEditorOutbox(workspaceId);
    });

    it("with the keyboard, Tab to the button and Enter loads the other tab's text", async () => {
      const workspaceId = workspace("key_load");
      const { route, editor, control } = await caretInField(workspaceId);
      const mark = route.bodies().length;
      otherTabSaves(route, editor, kind.other);
      await waitFor(() => notices(editor.host).length === 1, "the message on the field");

      await userEvent.keyboard("{Tab}");
      await waitFor(
        () => control.ownerDocument.activeElement === loadButton(editor.host),
        "the focus on the button",
      );
      // Moving to the button is not leaving the field: nothing changes.
      expect(shownText(control)).toBe(kind.start[language]);
      expect(notices(editor.host)).toHaveLength(1);

      await userEvent.keyboard("{Enter}");
      await waitFor(() => shownText(control) === kind.other, "the other tab's text in the field");
      await waitFor(() => hasCaret(control), "the caret back in the field");
      expect(notices(editor.host)).toHaveLength(0);
      expect(await savesOfPathSince(editor.host, route, language, mark, kind.path)).toBe(0);
      expect(kind.read(route.stored(), language)).toBe(kind.other);
      await clearContentEditorOutbox(workspaceId);
    });

    it("with the keyboard, Tab past the button keeps the Owner's text after a keystroke following the message", async () => {
      const workspaceId = workspace("key_past");
      const { route, editor, control } = await caretInField(workspaceId);
      otherTabSaves(route, editor, kind.other);
      await waitFor(() => notices(editor.host).length === 1, "the message on the field");
      await userEvent.keyboard("!");
      const typed = shownText(control);
      await waitFor(() => kind.read(route.stored(), language) === typed, "the Owner's text to be saved");
      const mark = route.bodies().length;

      await userEvent.keyboard("{Tab}");
      await waitFor(
        () => control.ownerDocument.activeElement === loadButton(editor.host),
        "the focus on the button",
      );
      await userEvent.keyboard("{Tab}");
      await waitFor(() => notices(editor.host).length === 0, "the message to go on leaving");
      expect(hasCaret(control)).toBe(false);
      expect(shownText(control)).toBe(typed);
      // Leaving saves nothing more: the Owner's text, saved at the
      // keystroke, stands.
      expect(await savesOfPathSince(editor.host, route, language, mark, kind.path)).toBe(0);
      expect(kind.read(route.stored(), language)).toBe(typed);
      expect(shownText(control)).toBe(typed);
      await clearContentEditorOutbox(workspaceId);
    });

    // The #427 option A rule, which the orchestrator accepted for every
    // field that sends each keystroke: nothing is unsent, so with no
    // keystroke after the message, the other tab's text stands, and
    // leaving makes zero saves.
    it("shows the other tab's text and makes zero saves when the Owner leaves with no keystroke after the message", async () => {
      const workspaceId = workspace("leave");
      const { route, editor, control } = await caretInField(workspaceId);
      const mark = route.bodies().length;
      otherTabSaves(route, editor, kind.other);
      await waitFor(() => notices(editor.host).length === 1, "the message on the field");

      control.blur();
      await waitFor(() => notices(editor.host).length === 0, "the message to go on leaving");
      await waitFor(() => shownText(control) === kind.other, "the other tab's text in the field");
      expect(await savesOfPathSince(editor.host, route, language, mark, kind.path)).toBe(0);
      expect(kind.read(route.stored(), language)).toBe(kind.other);
      expect(shownText(control)).toBe(kind.other);
      await clearContentEditorOutbox(workspaceId);
    });

    it("never shows the message when another tab saves the same text in the field", async () => {
      const workspaceId = workspace("same");
      const { route, editor, control } = await caretInField(workspaceId);

      otherTabSaves(route, editor, kind.start[language], "Approach from another tab");
      // The merge is in: the other field shows the other tab's text.
      await waitFor(
        () => otherNavLabelInput(editor.host).value === "Approach from another tab",
        "the other tab's text in the other field",
      );

      expect(notices(editor.host)).toHaveLength(0);
      expect(announcements(editor.host)).toHaveLength(0);
      expect(shownText(control)).toBe(kind.start[language]);
      expect(hasCaret(control)).toBe(true);
      expect(caretIn(control)).toBe(caretAt(control));
      await clearContentEditorOutbox(workspaceId);
    });
  });
});

describe("a page field beside the canvas with an edit the draft refuses (#441)", () => {
  // The rule today: a text the draft refuses is not shown. The field keeps
  // the text the draft holds, and no message says why. #441 keeps this rule
  // on purpose. #485 is the ticket that changes it; this test then changes
  // with it.
  const keywords = "page_home.seo.keywords";
  const twelve = Array.from({ length: 12 }, (_, index) => `keyword ${index + 1}`).join(", ");

  it("keeps the SEO keywords the draft holds when the Owner enters a 13th keyword, and makes zero saves", async () => {
    const workspaceId = "workspace_page_field_merge_refused_keywords";
    await clearContentEditorOutbox(workspaceId);
    const start = withDefaultValue(startSite("en"), keywords, twelve);
    const route = fakeRevisionsRoute(start);
    const editor = mount(workspaceId, start, "en");
    await enterEditMode(editor.host);
    await waitFor(() => inField(editor.host, keywords, "input") !== null, "the SEO keywords field");
    const control = inField<HTMLInputElement>(editor.host, keywords, "input")!;
    expect(control.value).toBe(twelve);

    // The whole text in one input, as a paste gives it. The draft refuses
    // a 13th keyword ("Use at most 12 keywords, separated by commas.").
    await userEvent.fill(control, `${twelve}, thirteen`);
    await waitFor(() => control.value === twelve, "the keywords the draft holds in the field");

    expect(await savesOfPathSince(editor.host, route, "en", 0, keywords)).toBe(0);
    expect(fieldText(route.stored(), keywords, "en")).toBe(twelve);
    await clearContentEditorOutbox(workspaceId);
  });
});

describe("a page field that stores a tidied copy of the text sent (#441)", () => {
  // The SEO keywords and a page's name store a tidied copy of the text the
  // field sends: the keywords are split and joined again with ", ", and a
  // name is trimmed. The owner's own edit is known by the text the draft
  // stored, so a tidied copy is never taken for another tab's change. The
  // field shows the stored text at once, as before #441.
  const keywords = "page_home.seo.keywords";
  const title = "page_home.title";
  const twoKeywords = "keyword 1, keyword 2";

  async function openWithFocus(workspaceId: string, path: string, start: SiteDefinition) {
    await clearContentEditorOutbox(workspaceId);
    const route = fakeRevisionsRoute(start);
    const editor = mount(workspaceId, start, "en");
    await enterEditMode(editor.host);
    await waitFor(() => inField(editor.host, path, "input") !== null, `the ${path} field`);
    const control = inField<HTMLInputElement>(editor.host, path, "input")!;
    await userEvent.click(control);
    expect(hasCaret(control)).toBe(true);
    return { route, editor, control };
  }

  it("shows no message when the keywords the owner enters are stored tidied, and shows the stored keywords", async () => {
    const workspaceId = "workspace_page_field_merge_tidied_keywords";
    const { route, editor, control } = await openWithFocus(
      workspaceId,
      keywords,
      withDefaultValue(startSite("en"), keywords, twoKeywords),
    );

    // The whole text in one input, as a paste gives it. The draft stores
    // "keyword 1, keyword 2,x" as "keyword 1, keyword 2, x".
    await userEvent.fill(control, `${twoKeywords},x`);
    await waitFor(
      () => fieldText(route.stored(), keywords, "en") === `${twoKeywords}, x`,
      "the tidied keywords to be saved",
    );

    expect(hasCaret(control)).toBe(true);
    expect(control.value).toBe(`${twoKeywords}, x`);
    expect(notices(editor.host)).toHaveLength(0);
    expect(announcements(editor.host)).toHaveLength(0);
    await clearContentEditorOutbox(workspaceId);
  });

  // What this test proves: after a keystroke that leaves the draft's field
  // unchanged, another tab's change to that field must show the message.
  // A "," at the end of the keywords is accepted and stored as the same
  // keywords, so the field's value does not change. The other tab's text
  // is then the next changed value. A rule that takes the next changed
  // value after the owner's own edit as the owner's own would hide that
  // change. (A keystroke that changes the field, against another tab's
  // change to that field, is a conflict, and the #462 lock handles it.)
  // The other tab's head is passed in from the keystroke's input event,
  // but the editor merges it in a later step, not in the same React commit.
  it("shows the message when another tab's change to the keywords follows a keystroke that leaves them unchanged", async () => {
    const workspaceId = "workspace_page_field_merge_tidied_same_event";
    const { route, editor, control } = await openWithFocus(
      workspaceId,
      keywords,
      withDefaultValue(startSite("en"), keywords, twoKeywords),
    );
    control.setSelectionRange(control.value.length, control.value.length);
    const mark = route.bodies().length;
    const otherTab = `${twoKeywords}, other tab`;
    control.addEventListener(
      "input",
      () => {
        const elsewhere = withDefaultValue(route.stored(), keywords, otherTab);
        editor.receiveInSameEvent(elsewhere, route.saveElsewhere(elsewhere));
      },
      { capture: true, once: true },
    );

    await userEvent.keyboard(",");
    await waitFor(() => notices(editor.host).length === 1, "the message on the keywords");
    expect(control.value).toBe(twoKeywords);
    expect(hasCaret(control)).toBe(true);
    expect(fieldText(route.stored(), keywords, "en")).toBe(otherTab);

    // The draft holds the other tab's keywords: leaving shows them, and the
    // owner's "," made no save.
    control.blur();
    await waitFor(() => control.value === otherTab, "the other tab's keywords in the field");
    expect(await savesOfPathSince(editor.host, route, "en", mark, keywords)).toBe(0);
    expect(fieldText(route.stored(), keywords, "en")).toBe(otherTab);
    await clearContentEditorOutbox(workspaceId);
  });

  it("shows no message when the page name the owner types is stored trimmed", async () => {
    const workspaceId = "workspace_page_field_merge_tidied_title";
    const { route, editor, control } = await openWithFocus(workspaceId, title, startSite("en"));

    // ControlOrMeta is Meta on macOS and Control elsewhere. The space alone
    // is stored as an empty name, then "A" as "A".
    await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta} A");
    await waitFor(() => fieldText(route.stored(), title, "en") === "A", "the page name to be saved");

    expect(hasCaret(control)).toBe(true);
    expect(control.value).toBe("A");
    expect(notices(editor.host)).toHaveLength(0);
    expect(announcements(editor.host)).toHaveLength(0);
    await clearContentEditorOutbox(workspaceId);
  });
});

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
import { clickRichText } from "../src/test-support/rich-text-focus";
import { waitForSavesInFlight } from "../src/test-support/wait-for-saves-in-flight";

/**
 * Issue #490 in a real browser: in edit mode, the Owner types in a page
 * field beside the canvas one key at a time. The field keeps the caret after
 * every key, and the whole text is stored. The canvas shows text typed in
 * the field list. Undo and Redo still draw the canvas again, and give one
 * step for each key, as before.
 *
 * Each typing case runs in English, the default language, and in French.
 * A link is the same in every language, so in French the site link edits
 * the shared value.
 *
 * The save route is a small fake in this file. It applies a save body with
 * the same site-definition function the real save command uses.
 */

const registry = installedPageComponentRegistry;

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

const pageName = "page_home.title";
const footer = "site_foundry_reference.footer";
const navHref = "nav_work.href";
const otherNavLabel = "nav_approach.label";

function inField<T extends HTMLElement>(host: HTMLElement, path: string, selector: string): T | null {
  return host.querySelector<T>(`.editor-side-page [data-field-path="${path}"] ${selector}`);
}

/**
 * One kind of page field beside the canvas: where its text control is, how
 * to read and change its text in a draft, its text at the start, and the two
 * words the Owner types at the end of it.
 */
type FieldKind = Readonly<{
  name: string;
  path: string;
  control(host: HTMLElement): HTMLElement | null;
  read(definition: SiteDefinition, language: Language): string | undefined;
  write(definition: SiteDefinition, language: Language, text: string): SiteDefinition;
  start: Readonly<Record<Language, string>>;
  typed: string;
}>;

const navLabel = "nav_work.label";

const navLabelKind: FieldKind = {
  name: "a plain text field",
  path: navLabel,
  control: (host) => inField(host, navLabel, "input"),
  read: (definition, language) => fieldText(definition, navLabel, language),
  write: (definition, language, text) => withFieldText(definition, navLabel, language, text),
  start: { en: "Selected work", fr: "Nos projets" },
  typed: " and more",
};

/**
 * The page name. The draft stores it trimmed, and the field shows the stored
 * text, so a space typed at its end does not show until the next key. That
 * is #485's case, not this one, so the Owner types a word with no space here.
 */
const pageNameKind: FieldKind = {
  name: "the page name",
  path: pageName,
  control: (host) => inField(host, pageName, "input"),
  read: (definition, language) => fieldText(definition, pageName, language),
  write: (definition, language, text) => withFieldText(definition, pageName, language, text),
  start: { en: "Studio", fr: "Atelier" },
  typed: "Works",
};

const footerKind: FieldKind = {
  name: "a multi-line text field",
  path: footer,
  control: (host) => inField(host, footer, "textarea"),
  read: (definition, language) => fieldText(definition, footer, language),
  write: (definition, language, text) => withFieldText(definition, footer, language, text),
  start: { en: "Made with care", fr: "Fait avec soin" },
  typed: " every day",
};

const kinds: ReadonlyArray<FieldKind> = [
  navLabelKind,
  pageNameKind,
  footerKind,
  {
    name: "a site link",
    path: navHref,
    control: (host) => inField(host, navHref, 'input[type="email"]'),
    read: (definition) => fieldText(definition, navHref, "en")?.replace(/^mailto:/, ""),
    write: (definition, _language, text) => withDefaultValue(definition, navHref, `mailto:${text}`),
    start: { en: "hello@example.com", fr: "hello@example.com" },
    typed: ".co.uk",
  },
  {
    name: "a rich-text field",
    path: `${contact}.body`,
    control: (host) => inField(host, `${contact}.body`, ".ProseMirror"),
    read: bodyText,
    write: withBody,
    start: { en: "Bring your notes.", fr: "Apportez vos notes." },
    typed: " See you soon.",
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
      contentHash: `page-field-typing-hash-${revision}`,
      schemaVersion: "1.8.0",
      rendererVersion: "renderer-page-field-typing",
      productionBase: "published-page-field-typing",
    },
    createdAt: "2026-12-19T00:00:00.000Z",
    createdBy: "membership-page-field-typing",
  };
}

/** A fake save route. It keeps one stored draft and applies each save's field edits. */
function fakeRevisionsRoute(initial: SiteDefinition) {
  let stored = initial;
  let revision = 2;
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
          previewUrl: "/preview/page-field-typing",
        });
      }
      return new Promise<Response>(() => undefined);
    }),
  );
  return {
    stored: () => stored,
    /** The edits of every save that reached the route, in order. */
    bodies: () => bodies,
  };
}

const mounted: Array<{ host: HTMLElement; root: ReturnType<typeof createRoot> }> = [];

function mount(workspaceId: string, definition: SiteDefinition, language: Language) {
  const host = document.createElement("div");
  host.className = "dashboard";
  document.body.append(host);
  const root = createRoot(host);
  flushSync(() =>
    root.render(
      createElement(ContentEditor, {
        csrfToken: "csrf-page-field-typing-test",
        initialRevision: revisionOf(workspaceId, definition, 2) as never,
        initialPreviewUrl: "/preview/page-field-typing",
        activeWorkspaceUrl: `/dash/pages?workspace=${workspaceId}`,
        heading: "Pages",
        fieldGroups: ["Page", "Navigation", "Footer", "SEO"] as const,
        showComposition: true,
        selectedPageId: homePage(definition).id,
        pages: listEditorPages(definition),
        initialStale: false,
        ...(language === "fr" ? { selectedLanguage: "fr" } : {}),
      }),
    ),
  );
  mounted.push({ host, root });
  return host;
}

async function waitFor(check: () => boolean, what: string): Promise<void> {
  for (let index = 0; index < 250; index += 1) {
    if (check()) return;
    await new Promise((resolve) => window.setTimeout(resolve, 20));
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function enterEditMode(host: HTMLElement): Promise<void> {
  const edit = [...host.querySelectorAll<HTMLButtonElement>(".mode-toggle button")].find(
    (button) => button.textContent === "Edit",
  );
  expect(edit).toBeDefined();
  await userEvent.click(edit!);
}

function toolbarButton(host: HTMLElement, label: "Undo" | "Redo"): HTMLButtonElement {
  const button = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (candidate) => candidate.textContent?.trim() === label,
  );
  if (button === undefined) throw new Error(`no ${label} button`);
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

/** Whether the control is still in the page and has the caret. */
function hasCaret(control: HTMLElement): boolean {
  const active = control.ownerDocument.activeElement;
  return (
    control.isConnected &&
    active !== null &&
    (active === control || control.contains(active))
  );
}

/** The contact section's rich-text body on the canvas. */
function canvasBody(host: HTMLElement): HTMLElement | null {
  return (
    host
      .querySelector("iframe")
      ?.contentDocument?.querySelector<HTMLElement>(
        `[data-rendered-rich-text-editor="${contact}"] .ProseMirror`,
      ) ?? null
  );
}

const heroTitle = "section_hero.title";

/** The hero title's text on the canvas. */
function canvasHeroTitle(host: HTMLElement): HTMLElement | null {
  return (
    host
      .querySelector("iframe")
      ?.contentDocument?.querySelector<HTMLElement>(
        `[data-field-path="${heroTitle}"][data-inline-edit]`,
      ) ?? null
  );
}

/**
 * Puts the caret at the end of a control's text, the same way for every
 * control: select all, then a right arrow, which leaves the caret at the
 * end. (The End key is not used: on macOS it did not move the caret to the
 * end in these runs.) In the rich-text body the keys wait until the editor
 * has taken the click (#505).
 */
async function caretAtEnd(control: HTMLElement): Promise<void> {
  if (control.classList.contains("ProseMirror")) await clickRichText(control);
  else await userEvent.click(control);
  await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}{ArrowRight}");
  await waitFor(() => caretIsAtEnd(control), "the caret at the end of the field, before the first key");
}

/**
 * Whether the control has the caret at the end of its text. An input or a
 * text area says where its caret is. An email input gives no caret offset,
 * so for it only the focus is checked; the whole text stored after typing
 * shows where the keys went. In the rich-text body the selection is
 * collapsed at the end of its last text.
 */
function caretIsAtEnd(control: HTMLElement): boolean {
  if (!hasCaret(control)) return false;
  if (control instanceof HTMLInputElement && control.type === "email") return true;
  if (control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement) {
    const end = control.value.length;
    return control.selectionStart === end && control.selectionEnd === end;
  }
  const selection = control.ownerDocument.getSelection();
  if (selection === null || !selection.isCollapsed || selection.anchorNode === null) return false;
  const walker = control.ownerDocument.createTreeWalker(control, NodeFilter.SHOW_TEXT);
  let last: Node | null = null;
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) last = node;
  return (
    last !== null &&
    selection.anchorNode === last &&
    selection.anchorOffset === (last.textContent ?? "").length
  );
}

/**
 * Types `text` one key at a time, the way the Owner types. After each key,
 * the same control must still be in the page with the caret, and must show
 * the text typed so far at its end.
 */
async function typeKeyByKey(control: HTMLElement, start: string, text: string): Promise<void> {
  let typed = "";
  for (const key of text) {
    await userEvent.keyboard(key);
    typed += key;
    expect(hasCaret(control), `the caret after "${start}${typed}"`).toBe(true);
    expect(shownText(control)).toBe(`${start}${typed}`);
  }
}

/** Opens the editor in edit mode with the caret at the end of one field. */
async function openWithCaretAtEnd(workspaceId: string, kind: FieldKind, language: Language) {
  await clearContentEditorOutbox(workspaceId);
  const start = startSite(language);
  const route = fakeRevisionsRoute(start);
  const host = mount(workspaceId, start, language);
  await enterEditMode(host);
  await waitFor(() => kind.control(host) !== null, `the ${kind.name}`);
  const control = kind.control(host)!;
  expect(shownText(control)).toBe(kind.start[language]);
  await caretAtEnd(control);
  return { route, host, control };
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
  mark: number,
  path: string,
): Promise<number> {
  const input = inField<HTMLInputElement>(host, otherNavLabel, "input");
  if (input === null) throw new Error("no second navigation label field");
  await userEvent.click(input);
  input.setSelectionRange(input.value.length, input.value.length);
  await userEvent.keyboard("?");
  const typed = input.value;
  expect(typed.endsWith("?")).toBe(true);
  await waitFor(
    () => fieldText(route.stored(), otherNavLabel, "en") === typed,
    "the control save of the second navigation label",
  );
  return route
    .bodies()
    .slice(mark)
    .filter((edits) => edits.some((edit) => edit.path === path)).length;
}

const workspaceIds = new Map<string, number>();

function workspace(name: string): string {
  const count = (workspaceIds.get(name) ?? 0) + 1;
  workspaceIds.set(name, count);
  return `workspace_page_field_typing_${name}_${count}`;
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
])("typing one key at a time in a page field beside the canvas, in $name (#490)", ({ language }) => {
  it.each(kinds.map((kind) => ({ ...kind, kindName: kind.name })))(
    "keeps the caret in $kindName after every key, and stores the whole text",
    async (kind) => {
      const workspaceId = workspace(`${language}_${kind.path.replace(/\W/g, "_")}`);
      const { route, control } = await openWithCaretAtEnd(workspaceId, kind, language);

      await typeKeyByKey(control, kind.start[language], kind.typed);

      const whole = `${kind.start[language]}${kind.typed}`;
      await waitFor(() => kind.read(route.stored(), language) === whole, "the whole text to be saved");
      expect(hasCaret(control)).toBe(true);
      expect(shownText(control)).toBe(whole);
      await clearContentEditorOutbox(workspaceId);
    },
  );

  it("shows on the canvas the section text typed in the field list", async () => {
    const kind = kinds.find(({ path }) => path === `${contact}.body`)!;
    const workspaceId = workspace(`${language}_canvas_shows`);
    const { host, control } = await openWithCaretAtEnd(workspaceId, kind, language);
    await waitFor(() => canvasBody(host) !== null, "the contact body on the canvas");

    await typeKeyByKey(control, kind.start[language], kind.typed);

    const whole = `${kind.start[language]}${kind.typed}`;
    await waitFor(() => canvasBody(host)?.textContent === whole, "the typed text on the canvas");
    expect(hasCaret(control)).toBe(true);
    await clearContentEditorOutbox(workspaceId);
  });
});

describe("Undo and Redo after typing in a page field beside the canvas (#490)", () => {
  it("makes one Undo step for each key and no other step, and saves the word once it is typed", async () => {
    const workspaceId = workspace("undo_steps");
    const { route, host, control } = await openWithCaretAtEnd(workspaceId, footerKind, "en");
    // Nothing is typed yet, so there is nothing to undo.
    expect(toolbarButton(host, "Undo").disabled).toBe(true);
    const mark = route.bodies().length;

    const start = footerKind.start.en;
    await typeKeyByKey(control, start, " today");
    await waitFor(
      () => fieldText(route.stored(), footer, "en") === `${start} today`,
      "the typed word to be saved",
    );
    await waitFor(() => editorStatus(host) === "saved", "the saved status");
    // Every save of the footer carried text the Owner typed: the start text
    // and the first keys of the word. The last one carried the whole word.
    const footerSaves = route
      .bodies()
      .slice(mark)
      .map((edits) => edits.find((edit) => edit.path === footer)?.value)
      .filter((value) => value !== undefined);
    expect(footerSaves.length).toBeGreaterThan(0);
    const typedSoFar = [1, 2, 3, 4, 5, 6].map((keys) => `${start}${" today".slice(0, keys)}`);
    for (const value of footerSaves) {
      expect(typedSoFar).toContain(value);
    }
    expect(footerSaves.at(-1)).toBe(`${start} today`);
    const savesBefore = footerSaves.length;
    // No later save of the footer comes from drawing the canvas again.
    expect(await savesOfPathSince(host, route, mark, footer)).toBe(savesBefore);

    // One Undo step for each of the six keys, and the "?" of the control
    // save above is one more step, undone first.
    await userEvent.click(toolbarButton(host, "Undo"));
    const steps = " today";
    for (let undone = 1; undone <= steps.length; undone += 1) {
      await userEvent.click(toolbarButton(host, "Undo"));
      const expected = `${start}${steps.slice(0, steps.length - undone)}`;
      await waitFor(
        () => shownText(footerKind.control(host)!) === expected,
        `"${expected}" in the field after ${undone} Undo steps`,
      );
    }
    // No other step: Undo has nothing more to undo.
    await waitFor(() => toolbarButton(host, "Undo").disabled, "Undo to have no more steps");
    await clearContentEditorOutbox(workspaceId);
  });

  it("draws the canvas again on Undo and Redo, and the field shows the undone text", async () => {
    const kind = kinds.find(({ path }) => path === `${contact}.body`)!;
    const workspaceId = workspace("undo_redo_canvas");
    const { host, control } = await openWithCaretAtEnd(workspaceId, kind, "en");
    await waitFor(() => canvasBody(host) !== null, "the contact body on the canvas");
    const start = kind.start.en;

    await typeKeyByKey(control, start, " Hi");
    await waitFor(() => canvasBody(host)?.textContent === `${start} Hi`, "the typed text on the canvas");

    // Undo and Redo keep the rebuild: the canvas is drawn again.
    const canvasBefore = canvasBody(host);
    await userEvent.click(toolbarButton(host, "Undo"));
    await waitFor(
      () => shownText(kind.control(host)!) === `${start} H`,
      "the undone text in the field",
    );
    await waitFor(() => canvasBody(host)?.textContent === `${start} H`, "the undone text on the canvas");
    expect(canvasBody(host)).not.toBe(canvasBefore);

    await userEvent.click(toolbarButton(host, "Redo"));
    await waitFor(
      () => shownText(kind.control(host)!) === `${start} Hi`,
      "the redone text in the field",
    );
    await waitFor(() => canvasBody(host)?.textContent === `${start} Hi`, "the redone text on the canvas");
    await clearContentEditorOutbox(workspaceId);
  });
});

describe("typing one key at a time on the canvas (a guard for #490)", () => {
  it("keeps the caret in the canvas text after every key, and stores the whole text", async () => {
    const workspaceId = workspace("canvas_text");
    await clearContentEditorOutbox(workspaceId);
    const start = startSite("en");
    const route = fakeRevisionsRoute(start);
    const host = mount(workspaceId, start, "en");
    await enterEditMode(host);
    await waitFor(() => canvasHeroTitle(host) !== null, "the hero title on the canvas");
    const title = canvasHeroTitle(host)!;
    const before = (title.textContent ?? "").replace(/\u00a0/g, " ");
    title.focus();
    const selection = title.ownerDocument.getSelection()!;
    selection.selectAllChildren(title);
    selection.collapseToEnd();

    // A browser may show a space at the end of editable text as a no-break
    // space, so the text is compared with those read as spaces.
    const text = (element: HTMLElement) => (element.textContent ?? "").replace(/\u00a0/g, " ");
    let typed = "";
    for (const key of " for you") {
      await userEvent.keyboard(key);
      typed += key;
      expect(title.isConnected, `the canvas text after "${typed}"`).toBe(true);
      expect(title.ownerDocument.activeElement, `the caret after "${typed}"`).toBe(title);
      expect(text(title)).toBe(`${before}${typed}`);
    }
    title.blur();
    await waitFor(
      () => fieldText(route.stored(), heroTitle, "en")?.replace(/\u00a0/g, " ") === `${before} for you`,
      "the canvas text to be saved",
    );
    await clearContentEditorOutbox(workspaceId);
  });
});

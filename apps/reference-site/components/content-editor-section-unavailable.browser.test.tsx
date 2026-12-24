import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import {
  applyPageComposition,
  applySiteDefinitionEdits,
  findPageByCompositionSlotId,
  homePage,
  isSiteDefinitionWithPageComponents,
  pruneTranslations,
  type PageComposition,
  type PageSection,
  type RichTextDocument,
  type SiteDefinition,
  type SiteDefinitionEdit,
} from "@humber-foundry/site-definition";

import "../app/globals.css";
import "../app/dash/dashboard.css";
import "../app/public.css";
import "@puckeditor/core/no-external.css";

import { ContentEditor } from "./content-editor";
import {
  clearContentEditorOutbox,
  readContentEditorOutbox,
} from "../src/content-editor-outbox";
import { listEditorPages } from "../src/editor-page-selection";
import { installedPageComponentRegistry } from "../foundry/page-components";
import { installedSiteDefinition } from "../foundry/site-definition";

/**
 * Issue #522 in a real browser: one section that fails its check does not
 * take down the page editor.
 *
 * The draft the editor opens already holds a section that fails its check.
 * A stored draft can hold one: a draft in the installed schema version is
 * loaded with no section check (`readStoredDraft`), so a section that was
 * valid when it was saved fails after a developer changes its component's
 * registration. The test builds that draft by hand to stand for that case.
 * The fake save route keeps that draft and applies each save body with the
 * same site-definition functions the real save command uses.
 *
 * Before #522 the section threw, React removed the whole editor, and the
 * root recorded the error. Each test records the root's uncaught errors, so
 * that crash fails the test at `expect(uncaught).toEqual([])`.
 */

const registry = installedPageComponentRegistry;
const unavailable =
  "This section cannot be shown. Something in it is missing or not allowed. The rest of the page still works.";
const heroTitlePath = "section_hero.title";
const repairedTitle = "A title the owner typed again";

function withSection(
  definition: SiteDefinition,
  id: string,
  change: (section: PageSection) => PageSection,
): SiteDefinition {
  return {
    ...definition,
    pages: definition.pages.map((candidate) => ({
      ...candidate,
      sections: candidate.sections.map((section) =>
        section.id === id ? change(section) : section,
      ),
    })),
  };
}

/** The installed site with a blank hero title, which the section check refuses. */
function blankHeroSite(french = false): SiteDefinition {
  const site = withSection(installedSiteDefinition, "section_hero", (section) =>
    ({ ...section, title: "   " }) as PageSection,
  );
  return french
    ? {
        ...site,
        site: {
          ...site.site,
          languages: { default: "en", available: ["en", "fr"], addressMode: "single" },
        },
      }
    : site;
}

/** A rich-text body with no visible text, which the section check refuses. */
const blankBody: RichTextDocument = {
  version: "1.0.0",
  type: "document",
  children: [
    { type: "paragraph", children: [{ type: "text", text: " ", marks: [] }] },
  ],
} as RichTextDocument;

/**
 * The installed site with a blank call-to-action body, built by hand. #516
 * found this case. Since #516 the editor and the save refuse a blank body,
 * so this draft cannot be saved.
 */
function blankBodySite(): SiteDefinition {
  return withSection(installedSiteDefinition, "section_contact", (section) =>
    ({ ...section, body: blankBody }) as PageSection,
  );
}

type SaveBody = Readonly<{
  workspaceId: string;
  baseRevision: number;
  edits: ReadonlyArray<SiteDefinitionEdit>;
  compositions?: ReadonlyArray<PageComposition>;
}>;

/** A fake save route that records every save and its answer status. */
function fakeRevisionsRoute(initial: SiteDefinition, revision: number) {
  let stored = initial;
  let current = revision;
  const saves: Array<SaveBody & { status: number }> = [];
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
        const body = JSON.parse(init.body) as SaveBody & { operation?: string };
        if (body.operation !== undefined) {
          return new Promise<Response>(() => undefined);
        }
        const answer = (status: number, json: unknown) => {
          saves.push({ ...body, status });
          return Response.json(json, { status });
        };
        let next = stored;
        for (const composition of body.compositions ?? []) {
          const target = findPageByCompositionSlotId(next, composition.slotId)!;
          const composed = applyPageComposition(next, target, composition, registry);
          if (!composed.ok) return answer(422, { fields: composed.errors });
          next = composed.definition;
        }
        if ((body.compositions ?? []).length > 0) {
          next = pruneTranslations(next, registry);
        }
        const edited = applySiteDefinitionEdits(
          next,
          body.edits,
          (value): value is SiteDefinition =>
            isSiteDefinitionWithPageComponents(value, registry),
          registry,
        );
        if (!edited.ok) return answer(422, { fields: edited.errors });
        stored = edited.definition;
        current += 1;
        return answer(200, {
          ...revisionOf(body.workspaceId, stored, current),
          previewUrl: "/preview/section-unavailable",
        });
      }
      return new Promise<Response>(() => undefined);
    }),
  );
  return { saves, stored: () => stored };
}

function revisionOf(workspaceId: string, definition: SiteDefinition, revision: number) {
  return {
    workspaceId,
    revision,
    definition,
    inputs: {
      contentHash: `section-unavailable-hash-${revision}`,
      schemaVersion: "1.8.0",
      rendererVersion: "renderer-section-unavailable",
      productionBase: "published-section-unavailable",
    },
    createdAt: "2026-12-24T00:00:00.000Z",
    createdBy: "membership-section-unavailable",
  };
}

type Mounted = Readonly<{
  host: HTMLElement;
  root: ReturnType<typeof createRoot>;
  uncaught: unknown[];
}>;

const mounted: Mounted[] = [];

function mount(
  workspaceId: string,
  definition: SiteDefinition,
  language?: string,
): Mounted {
  const host = document.createElement("div");
  host.className = "dashboard";
  document.body.append(host);
  const uncaught: unknown[] = [];
  const root = createRoot(host, {
    onUncaughtError: (error) => uncaught.push(error),
  });
  const initialRevision = revisionOf(workspaceId, definition, 2);
  flushSync(() =>
    root.render(
      createElement(ContentEditor, {
        csrfToken: "csrf-section-unavailable",
        initialRevision: initialRevision as never,
        initialPreviewUrl: "/preview/section-unavailable",
        activeWorkspaceUrl: `/dash/pages?workspace=${workspaceId}`,
        revisionHead: initialRevision as never,
        heading: "Pages",
        fieldGroups: ["Page", "Navigation", "Footer", "SEO"],
        showComposition: true,
        selectedPageId: homePage(definition).id,
        pages: listEditorPages(definition),
        selectedLanguage: language,
      }),
    ),
  );
  const entry = { host, root, uncaught };
  mounted.push(entry);
  return entry;
}

async function waitFor(check: () => boolean, what: string): Promise<void> {
  for (let index = 0; index < 250; index += 1) {
    if (check()) return;
    await new Promise((resolve) => window.setTimeout(resolve, 20));
  }
  throw new Error(`timed out waiting for ${what}`);
}

function canvasDocument(host: HTMLElement): Document | null {
  return host.querySelector("iframe")?.contentDocument ?? null;
}

function canvasPlaceholder(host: HTMLElement, id: string): HTMLElement | null {
  return (
    canvasDocument(host)?.querySelector<HTMLElement>(
      `[data-section-unavailable="${id}"]`,
    ) ?? null
  );
}

function buttonNamed(host: HTMLElement, text: string): HTMLButtonElement | undefined {
  return [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) =>
      button.textContent?.replace(/\s+/gu, " ").trim() === text ||
      button.getAttribute("aria-label") === text,
  );
}

/**
 * Opens the editor and waits until it has drawn browse mode, or crashed.
 * A crash fails the test here.
 */
async function openEditor(
  workspaceId: string,
  definition: SiteDefinition,
  failingId: string,
  language?: string,
): Promise<Mounted> {
  const editor = mount(workspaceId, definition, language);
  await waitFor(
    () =>
      editor.uncaught.length > 0 ||
      editor.host.querySelector(`[data-section-unavailable="${failingId}"]`) !== null,
    "browse mode or a crash",
  );
  expect(editor.uncaught).toEqual([]);
  // Browse mode is an editing surface too.
  expect(
    editor.host.querySelector(`[data-section-unavailable="${failingId}"]`)?.textContent,
  ).toBe(unavailable);
  expect(editor.host.querySelector(".editor-browse #section_services")).not.toBeNull();
  return editor;
}

async function enterEditMode(editor: Mounted, failingId: string): Promise<void> {
  const edit = [...editor.host.querySelectorAll<HTMLButtonElement>(".mode-toggle button")]
    .find((button) => button.textContent === "Edit");
  expect(edit).toBeDefined();
  await userEvent.click(edit!);
  await waitFor(
    () => editor.uncaught.length > 0 || canvasPlaceholder(editor.host, failingId) !== null,
    "the placeholder on the canvas, or a crash",
  );
  expect(editor.uncaught).toEqual([]);
  expect(canvasPlaceholder(editor.host, failingId)?.textContent).toBe(unavailable);
  // The other sections and the side panel still work.
  expect(canvasDocument(editor.host)?.getElementById("section_services")).not.toBeNull();
  expect(
    editor.host.querySelector('[aria-label="Page settings and selected section"]'),
  ).not.toBeNull();
}

/** The hero title in the page field list beside the canvas. */
function heroTitleField(host: HTMLElement): HTMLInputElement | HTMLTextAreaElement | null {
  return host.querySelector<HTMLInputElement | HTMLTextAreaElement>(
    `.editor-side-page [data-field-path="${heroTitlePath}"] :is(input, textarea)`,
  );
}

const quietTime = () => new Promise((resolve) => window.setTimeout(resolve, 600));

beforeEach(async () => {
  await page.viewport(1440, 900);
});

afterEach(() => {
  for (const { root, host } of mounted.splice(0)) {
    flushSync(() => root.unmount());
    host.remove();
  }
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a section that fails its check in the page editor (#522)", () => {
  it("opens the editor, changes nothing, and draws the section again when the owner repairs it", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const workspaceId = "workspace_section_unavailable_repair";
    await clearContentEditorOutbox(workspaceId);
    const draft = blankHeroSite();
    const route = fakeRevisionsRoute(draft, 2);
    const editor = await openEditor(workspaceId, draft, "section_hero");
    await enterEditMode(editor, "section_hero");

    // The placeholder changes, saves and repairs nothing.
    await quietTime();
    expect(route.saves).toEqual([]);
    expect(await readContentEditorOutbox(workspaceId)).toBeNull();

    // The owner types a title in the page field list. The same editor draws
    // the section again, with no reload.
    await waitFor(() => heroTitleField(editor.host) !== null, "the hero title field");
    await userEvent.fill(heroTitleField(editor.host)!, repairedTitle);
    await waitFor(
      () =>
        canvasDocument(editor.host)?.getElementById("section_hero_title")?.textContent ===
        repairedTitle,
      "the repaired hero on the canvas",
    );
    expect(canvasPlaceholder(editor.host, "section_hero")).toBeNull();
    await waitFor(
      () => route.saves.some(({ status }) => status === 200),
      "an accepted save",
    );

    // Undo brings the failing section back as a placeholder; Redo repairs it.
    await userEvent.click(buttonNamed(editor.host, "Undo")!);
    await waitFor(
      () => canvasPlaceholder(editor.host, "section_hero") !== null,
      "the placeholder after Undo",
    );
    await userEvent.click(buttonNamed(editor.host, "Redo")!);
    await waitFor(
      () => canvasPlaceholder(editor.host, "section_hero") === null,
      "the repaired section after Redo",
    );
    expect(editor.uncaught).toEqual([]);
  });

  it("opens the editor in the French canvas", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const workspaceId = "workspace_section_unavailable_french";
    await clearContentEditorOutbox(workspaceId);
    const draft = blankHeroSite(true);
    fakeRevisionsRoute(draft, 2);
    const editor = await openEditor(workspaceId, draft, "section_hero", "fr");
    await enterEditMode(editor, "section_hero");
  });

  it("draws a call-to-action with a blank body as a placeholder, and other edits still send a save", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const workspaceId = "workspace_section_unavailable_body";
    await clearContentEditorOutbox(workspaceId);
    const draft = blankBodySite();
    const route = fakeRevisionsRoute(draft, 2);
    const editor = await openEditor(workspaceId, draft, "section_contact");
    await enterEditMode(editor, "section_contact");

    // The body editor on the canvas is gone with the section. An edit to
    // another field still sends a save request.
    await waitFor(() => heroTitleField(editor.host) !== null, "the hero title field");
    await userEvent.fill(heroTitleField(editor.host)!, repairedTitle);
    await waitFor(
      () =>
        route.saves.some(({ edits }) =>
          edits.some(({ path, value }) => path === heroTitlePath && value === repairedTitle),
        ),
      "a save request with the new hero title",
    );
    expect(editor.uncaught).toEqual([]);
  });
});

describe.each([
  { languages: "English", french: false, language: undefined },
  { languages: "French", french: true, language: "fr" },
])("removing a section that fails its check, $languages canvas (#522)", ({ french, language }) => {
  const suffix = french ? "fr" : "en";

  async function removeWithTheMouse(workspaceId: string) {
    await clearContentEditorOutbox(workspaceId);
    const draft = blankHeroSite(french);
    const route = fakeRevisionsRoute(draft, 2);
    const editor = await openEditor(workspaceId, draft, "section_hero", language);
    await enterEditMode(editor, "section_hero");
    expect(route.saves).toEqual([]);

    // The owner clicks the placeholder, then "Remove section", with the mouse.
    await userEvent.click(canvasPlaceholder(editor.host, "section_hero")!);
    await waitFor(
      () => buttonNamed(editor.host, "Remove section")?.disabled === false,
      "the 'Remove section' control",
    );
    await userEvent.click(buttonNamed(editor.host, "Remove section")!);
    await waitFor(
      () =>
        canvasPlaceholder(editor.host, "section_hero") === null &&
        canvasDocument(editor.host)?.getElementById("section_hero") === null,
      "the section removed from the canvas",
    );
    return { editor, route };
  }

  it("removes the section, and the next save is accepted", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { editor, route } = await removeWithTheMouse(
      `workspace_section_unavailable_remove_${suffix}`,
    );
    await waitFor(() => route.saves.length > 0, "the next save");
    expect(route.saves[0]!.status).toBe(200);
    expect(route.saves[0]!.compositions?.length ?? 0).toBeGreaterThan(0);
    expect(
      homePage(route.stored()).sections.some(({ id }) => id === "section_hero"),
    ).toBe(false);
    expect(editor.uncaught).toEqual([]);
  });

  it("brings the section back as the placeholder on Undo, with no crash", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { editor } = await removeWithTheMouse(
      `workspace_section_unavailable_undo_${suffix}`,
    );
    await waitFor(
      () => buttonNamed(editor.host, "Undo")?.disabled === false,
      "the Undo control",
    );
    await userEvent.click(buttonNamed(editor.host, "Undo")!);
    await waitFor(
      () => editor.uncaught.length > 0 || canvasPlaceholder(editor.host, "section_hero") !== null,
      "the placeholder after Undo, or a crash",
    );
    expect(editor.uncaught).toEqual([]);
    expect(canvasPlaceholder(editor.host, "section_hero")?.textContent).toBe(unavailable);
    expect(canvasDocument(editor.host)?.getElementById("section_services")).not.toBeNull();
  });
});

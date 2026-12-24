import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi, type TaskMeta } from "vitest";
import { page, userEvent } from "vitest/browser";

import {
  applyPageComposition,
  applySiteDefinitionEdits,
  clearTranslation,
  createRichTextDocumentFromPlainText,
  findPageByCompositionSlotId,
  findTranslation,
  homePage,
  isSiteDefinitionWithPageComponents,
  pruneTranslations,
  serializeRichTextDocument,
  setTranslation,
  type PageComposition,
  type SerializedRichTextDocument,
  type SiteDefinition,
  type SiteDefinitionEdit,
  type TranslationClear,
} from "@humber-foundry/site-definition";

import "../app/globals.css";
import "../app/dash/dashboard.css";
import "../app/public.css";
import "@puckeditor/core/no-external.css";

import { ContentEditor } from "./content-editor";
import {
  clearContentEditorOutbox,
  listContentEditorOutboxRecords,
  readContentEditorOutbox,
  writeContentEditorOutbox,
} from "../src/content-editor-outbox";
import {
  draftRecoveryEdits,
  noTranslation,
  preserveStaleEdits,
  translationRecoveryEdits,
  type StaleRecoveryEdit,
} from "../src/content-editor-recovery";
import { listEditorPages } from "../src/editor-page-selection";
import { otherNavLabel } from "../src/test-support/page-field-harness";
import { installedPageComponentRegistry } from "../foundry/page-components";
import { installedSiteDefinition } from "../foundry/site-definition";

/**
 * Issue #343 in a real browser: recovery keeps the text of a registered
 * section, such as the newsletter section's title.
 *
 * Each test mounts the whole editor. The save route is a small fake in this
 * file. It applies a save body with the same site-definition functions the
 * real save command uses.
 *
 * Two cases lost the owner's text before the fix:
 * 1. "Reload latest" after a conflict with another tab, then "Use my value".
 * 2. A crash before the save, with no other tab.
 * Each runs with English only, and with French text on the section.
 */

const registry = installedPageComponentRegistry;
const titlePath = "section_newsletter.props.title";
const frenchTitle = "Recevez la lettre";

/** The title of the newsletter section on the home page. */
function newsletterTitle(definition: SiteDefinition): unknown {
  const section = homePage(definition).sections.find(
    ({ id }) => id === "section_newsletter",
  );
  return section?.type === "registered" ? section.props.title : undefined;
}

const startTitle = newsletterTitle(installedSiteDefinition) as string;
const ownerTitle = "The owner's unsaved title";
const otherTabTitle = "A title saved in another tab";

function withTitle(definition: SiteDefinition, title: string): SiteDefinition {
  return {
    ...definition,
    pages: definition.pages.map((candidate) => ({
      ...candidate,
      sections: candidate.sections.map((section) =>
        section.id === "section_newsletter" && section.type === "registered"
          ? { ...section, props: { ...section.props, title } }
          : section,
      ),
    })),
  };
}

/**
 * The installed site. With `french`, the site is in English and French, and
 * the newsletter title has a French translation.
 */
function startSite(french: boolean): SiteDefinition {
  if (!french) return installedSiteDefinition;
  return setTranslation(
    {
      ...installedSiteDefinition,
      site: {
        ...installedSiteDefinition.site,
        languages: { default: "en", available: ["en", "fr"], addressMode: "single" },
      },
    },
    "fr",
    titlePath,
    frenchTitle,
    registry,
  );
}

type SaveBody = Readonly<{
  workspaceId: string;
  baseRevision: number;
  edits: ReadonlyArray<SiteDefinitionEdit>;
  compositions?: ReadonlyArray<PageComposition>;
  clearedTranslations?: ReadonlyArray<TranslationClear>;
}>;

/**
 * A fake save route. It keeps one stored draft and applies each save body to
 * it in the order the real save command does: compositions, then pruning,
 * then cleared translations, then field edits.
 */
function fakeRevisionsRoute(
  initial: SiteDefinition,
  revision: number,
  options: { conflict?: boolean; hang?: boolean } = {},
) {
  let stored = initial;
  let current = revision;
  const saves: SaveBody[] = [];
  // The idempotency key of each save, in the same order as `saves`.
  const keys: Array<string | null> = [];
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
        saves.push(body);
        keys.push(new Headers(init.headers).get("idempotency-key"));
        // Another tab saved first.
        if (options.conflict === true) {
          return Response.json({ error: "revision_conflict" }, { status: 409 });
        }
        // The tab closes before the save ends.
        if (options.hang === true) {
          return new Promise<Response>(() => undefined);
        }
        let next = stored;
        for (const composition of body.compositions ?? []) {
          const target = findPageByCompositionSlotId(next, composition.slotId)!;
          const composed = applyPageComposition(next, target, composition, registry);
          if (!composed.ok) {
            return Response.json({ fields: composed.errors }, { status: 422 });
          }
          next = composed.definition;
        }
        if ((body.compositions ?? []).length > 0) {
          next = pruneTranslations(next, registry);
        }
        for (const { language, path } of body.clearedTranslations ?? []) {
          next = clearTranslation(next, language, path);
        }
        const edited = applySiteDefinitionEdits(
          next,
          body.edits,
          (value): value is SiteDefinition =>
            isSiteDefinitionWithPageComponents(value, registry),
          registry,
        );
        if (!edited.ok) {
          return Response.json({ fields: edited.errors }, { status: 422 });
        }
        stored = edited.definition;
        current += 1;
        return Response.json({
          ...revisionOf(body.workspaceId, stored, current),
          previewUrl: "/preview/registered-recovery",
        });
      }
      return new Promise<Response>(() => undefined);
    }),
  );
  return { saves, keys, stored: () => stored };
}

function revisionOf(
  workspaceId: string,
  definition: SiteDefinition,
  revision: number,
) {
  return {
    workspaceId,
    revision,
    definition,
    inputs: {
      contentHash: `registered-recovery-hash-${revision}`,
      schemaVersion: "1.8.0",
      rendererVersion: "renderer-registered-recovery",
      productionBase: "published-registered-recovery",
    },
    createdAt: "2026-12-14T00:00:00.000Z",
    createdBy: "membership-registered-recovery",
  };
}

type Mounted = Readonly<{
  host: HTMLElement;
  root: ReturnType<typeof createRoot>;
  /** A newer revision reaches this page, as another tab's save does. */
  setHead: (revision: number, definition: SiteDefinition) => void;
}>;

const mounted: Mounted[] = [];

function mount(
  workspaceId: string,
  definition: SiteDefinition,
  revision: number,
  staleRecovery?: Readonly<{ id: string; sourceWorkspaceId: string }>,
  language?: string,
): Mounted {
  const host = document.createElement("div");
  host.className = "dashboard";
  document.body.append(host);
  const root = createRoot(host);
  const initialRevision = revisionOf(workspaceId, definition, revision);
  const render = (head = initialRevision) =>
    root.render(
      createElement(ContentEditor, {
        csrfToken: "csrf-registered-recovery",
        initialRevision: initialRevision as never,
        initialPreviewUrl: "/preview/registered-recovery",
        activeWorkspaceUrl: `/dash/pages?workspace=${workspaceId}`,
        revisionHead: head as never,
        heading: "Pages",
        fieldGroups: ["Page", "Navigation", "Footer", "SEO"],
        showComposition: true,
        selectedPageId: homePage(definition).id,
        pages: listEditorPages(definition),
        selectedLanguage: language,
        ...(staleRecovery === undefined ? {} : { staleRecovery }),
      }),
    );
  flushSync(() => render());
  const entry: Mounted = {
    host,
    root,
    setHead: (next, nextDefinition) =>
      flushSync(() => render(revisionOf(workspaceId, nextDefinition, next))),
  };
  mounted.push(entry);
  return entry;
}

function unmount(entry: Mounted) {
  const index = mounted.indexOf(entry);
  if (index >= 0) mounted.splice(index, 1);
  flushSync(() => entry.root.unmount());
  entry.host.remove();
}

async function waitFor(check: () => boolean, what: string): Promise<void> {
  for (let index = 0; index < 250; index += 1) {
    if (check()) return;
    await new Promise((resolve) => window.setTimeout(resolve, 20));
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function enterEditMode(host: HTMLElement): Promise<void> {
  const edit = [...host.querySelectorAll<HTMLButtonElement>(".mode-toggle button")]
    .find((button) => button.textContent === "Edit");
  expect(edit).toBeDefined();
  await userEvent.click(edit!);
  await waitFor(
    () => canvasTitle(host) !== null,
    "the newsletter title on the canvas",
  );
}

/** The newsletter title as the canvas draws it. */
function canvasTitle(host: HTMLElement): HTMLElement | null {
  return (
    host
      .querySelector("iframe")
      ?.contentDocument?.getElementById("section_newsletter_title") ?? null
  );
}

/**
 * The newsletter title in the section's own fields. They draw after the
 * section is selected.
 */
function titleField(host: HTMLElement): HTMLInputElement | null {
  return host.querySelector<HTMLInputElement>(
    `[data-field-path="${titlePath}"] input`,
  );
}

function buttonNamed(host: HTMLElement, text: string): HTMLButtonElement | undefined {
  return [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.replace(/\s+/gu, " ").trim() === text,
  );
}

/** Selects the newsletter section and types a new title in its fields. */
async function typeTitle(host: HTMLElement, next: string) {
  await userEvent.click(canvasTitle(host)!);
  await waitFor(() => titleField(host) !== null, "the newsletter's title field");
  await userEvent.fill(titleField(host)!, next);
  await waitFor(
    () => canvasTitle(host)?.textContent === next,
    "the typed title on the canvas",
  );
}

/** The ids of the home page's sections, in the order the canvas draws them. */
function canvasOrder(host: HTMLElement): string[] {
  return [
    ...(host
      .querySelector("iframe")
      ?.contentDocument?.querySelectorAll<HTMLElement>(".site-canvas section[id]") ??
      []),
  ].map(({ id }) => id);
}

/** Waits until browser recovery storage holds a record with `text`. */
async function waitForRecordWith(workspaceId: string, text: string) {
  for (let index = 0; index < 250; index += 1) {
    const record = await readContentEditorOutbox(workspaceId);
    if (record?.edits.some(({ value }) => value.includes(text)) ?? false) return;
    await new Promise((resolve) => window.setTimeout(resolve, 20));
  }
  throw new Error(`timed out waiting for "${text}" in browser recovery storage`);
}

declare module "vitest" {
  interface TaskMeta {
    /** The named waits that passed, with their times (#516). */
    waitTimes?: string[];
  }
}

/**
 * Notes each named wait that passes in the test's meta, which the JSON
 * reporter prints for every test, passed or failed (#516).
 */
function waitTimesOf(task: Readonly<{ meta: TaskMeta }>) {
  return async (message: string): Promise<void> => {
    task.meta.waitTimes = [...(task.meta.waitTimes ?? []), message];
  };
}

/**
 * How long one named wait of the #516 recovery tests waits before it fails.
 * It is well inside each test's own 15 s limit.
 */
const recoveryWaitLimitMs = 4_000;

/**
 * Checks `check` every 20 ms and stops at `recoveryWaitLimitMs`. It notes
 * the time of a wait that passes.
 */
async function waitWithinLimit(
  note: (message: string) => Promise<unknown>,
  check: () => boolean | Promise<boolean>,
  what: string,
): Promise<void> {
  const start = performance.now();
  while (performance.now() - start < recoveryWaitLimitMs) {
    if (await check()) {
      await note(`${what}: passed after ${Math.round(performance.now() - start)} ms`);
      return;
    }
    await new Promise((resolve) => window.setTimeout(resolve, 20));
  }
  throw new Error(`timed out after ${recoveryWaitLimitMs} ms waiting for ${what}`);
}

/**
 * Closes the first editor of a test after its save reached the hanging
 * route, and waits until its tab lock is free. Each fake route replaces the
 * global `fetch`. A save that is still writing its record when the editor
 * closes would send its request to the next route, which a closed page
 * never does. And a second editor that reads while the first editor's lock
 * is held does not take the first editor's record (#516).
 */
async function closeAfterSaveReachedHangingRoute(
  note: (message: string) => Promise<unknown>,
  workspaceId: string,
  entry: Mounted,
  hangingRoute: Readonly<{ saves: ReadonlyArray<SaveBody> }>,
): Promise<void> {
  await waitWithinLimit(
    note,
    () => hangingRoute.saves.length === 1,
    "the first editor's save has reached the hanging route",
  );
  const scoped = (await listContentEditorOutboxRecords(workspaceId)).filter(
    ({ workspaceId: id }) => id.startsWith(`${workspaceId}::`),
  );
  expect(scoped.length, "the first editor's scoped record (before the unmount)").toBe(1);
  const tabId = scoped[0]!.workspaceId.slice(`${workspaceId}::`.length);
  const lockName = `foundry-cms:content-editor:${workspaceId}:scope:${tabId}`;
  const lockHeld = async () =>
    ((await navigator.locks.query()).held ?? []).some(({ name }) => name === lockName);
  expect(await lockHeld(), "the first editor's lock is held (before the unmount)").toBe(true);
  unmount(entry);
  await waitWithinLimit(
    note,
    async () => !(await lockHeld()),
    "the first editor's lock is free (after the first load)",
  );
}

/** The conflict row for the newsletter title, if the editor shows one. */
function titleConflict(host: HTMLElement): HTMLLIElement | undefined {
  return [
    ...host.querySelectorAll<HTMLLIElement>(".editor-recovery-conflicts li"),
  ].find((row) => row.querySelector("code")?.textContent === titlePath);
}

/**
 * The address the editor next navigates to. The browser's `navigate` event
 * names it, and the navigation is cancelled, so the test page stays.
 */
function nextNavigation(): Promise<string> {
  const navigation = (window as unknown as { navigation: EventTarget }).navigation;
  return new Promise((resolve) => {
    const listener = (event: Event) => {
      const navigate = event as Event & { destination: { url: string } };
      navigation.removeEventListener("navigate", listener);
      event.preventDefault();
      resolve(navigate.destination.url);
    };
    navigation.addEventListener("navigate", listener);
  });
}

let addressBefore = "";

beforeEach(async () => {
  addressBefore = window.location.href;
  await page.viewport(1440, 900);
});

afterEach(() => {
  while (mounted.length > 0) unmount(mounted[0]!);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", addressBefore);
});

describe.each([
  { languages: "English only", french: false },
  { languages: "French text on the section", french: true },
])("recovering the text of a registered section, $languages (#343)", ({ french }) => {
  const suffix = french ? "fr" : "en";

  it("offers the owner's title after 'Reload latest', and 'Use my value' restores it", async () => {
    const workspaceId = `workspace_registered_reload_${suffix}`;
    await clearContentEditorOutbox(workspaceId);
    const startDraft = startSite(french);
    const otherTabDraft = withTitle(startDraft, otherTabTitle);

    // The owner types a title. Another tab saved its own title first, so the
    // save is refused.
    fakeRevisionsRoute(startDraft, 2, { conflict: true });
    const first = mount(workspaceId, startDraft, 2);
    await enterEditMode(first.host);
    await typeTitle(first.host, ownerTitle);
    await waitFor(
      () => buttonNamed(first.host, "Reload latest")?.disabled === false,
      "the 'Reload latest' control",
    );
    // The other tab's revision reaches this page. The merge keeps the
    // owner's title.
    first.setHead(3, otherTabDraft);
    await waitFor(
      () => canvasTitle(first.host)?.textContent === ownerTitle,
      "the owner's title kept after the merge",
    );
    await waitFor(
      () => buttonNamed(first.host, "Reload latest")?.disabled === false,
      "the 'Reload latest' control after the merge",
    );
    const reloaded = nextNavigation();
    await userEvent.click(buttonNamed(first.host, "Reload latest")!);
    const address = new URL(await reloaded);
    const recoveryId = address.searchParams.get("recovery");
    const sourceWorkspaceId = address.searchParams.get("recoverFrom");
    expect(recoveryId).not.toBeNull();
    expect(sourceWorkspaceId).toBe(workspaceId);
    unmount(first);
    vi.unstubAllGlobals();
    await clearContentEditorOutbox(workspaceId);

    // The reload opens the other tab's draft and offers the owner's title back.
    const route = fakeRevisionsRoute(otherTabDraft, 3);
    const second = mount(workspaceId, otherTabDraft, 3, {
      id: recoveryId!,
      sourceWorkspaceId: sourceWorkspaceId!,
    });
    // Recovery has run once it lists a conflict.
    await waitFor(
      () => second.host.querySelector(".editor-recovery-conflicts li") !== null,
      "a recovery conflict",
    );
    const row = titleConflict(second.host);
    expect(row, "the conflict on the newsletter title").toBeDefined();
    expect(row!.textContent).toContain(`Latest: ${otherTabTitle}`);
    expect(row!.textContent).toContain(`Your unsaved value: ${ownerTitle}`);

    await userEvent.click(buttonNamed(row!, "Use my value")!);
    await waitFor(
      () => titleConflict(second.host) === undefined,
      "the conflict to be settled",
    );
    await enterEditMode(second.host);
    await waitFor(
      () => canvasTitle(second.host)?.textContent === ownerTitle,
      "the owner's title on the canvas",
    );
    await waitFor(
      () => newsletterTitle(route.stored()) === ownerTitle,
      "the owner's title to be saved",
    );
    if (french) {
      expect(
        findTranslation(route.stored(), "fr", titlePath, registry)?.value,
      ).toBe(frenchTitle);
    }
    await clearContentEditorOutbox(workspaceId);
  });

  it("restores the owner's title after a crash before the save, with no other tab", async ({ task }) => {
    const note = waitTimesOf(task);
    const workspaceId = `workspace_registered_crash_${suffix}`;
    await clearContentEditorOutbox(workspaceId);
    const startDraft = startSite(french);

    // The save never answers: the tab closes with the owner's title unsaved.
    const hangingRoute = fakeRevisionsRoute(startDraft, 2, { hang: true });
    const first = mount(workspaceId, startDraft, 2);
    await enterEditMode(first.host);
    await typeTitle(first.host, ownerTitle);
    await waitForRecordWith(workspaceId, ownerTitle);
    await closeAfterSaveReachedHangingRoute(note, workspaceId, first, hangingRoute);
    vi.unstubAllGlobals();

    // Reopen the same stored draft.
    const route = fakeRevisionsRoute(startDraft, 2);
    const second = mount(workspaceId, startDraft, 2);
    await waitFor(
      () =>
        second.host.textContent?.includes("Unsaved browser edits were") === true ||
        second.host.textContent?.includes(
          "Your last unsaved edits were already in this draft.",
        ) === true,
      "the recovery message",
    );
    expect(second.host.textContent).toContain(
      "Unsaved browser edits were recovered.",
    );
    await enterEditMode(second.host);
    await waitFor(
      () => canvasTitle(second.host)?.textContent === ownerTitle,
      "the owner's title on the canvas",
    );
    await waitFor(
      () => newsletterTitle(route.stored()) === ownerTitle,
      "the owner's title to be saved",
    );
    if (french) {
      expect(
        findTranslation(route.stored(), "fr", titlePath, registry)?.value,
      ).toBe(frenchTitle);
    }
    await clearContentEditorOutbox(workspaceId);
  });
});

describe("recovering a section move with registered text (#343)", () => {
  it("restores both the new order and the owner's title after a crash", async () => {
    const workspaceId = "workspace_registered_crash_move";
    await clearContentEditorOutbox(workspaceId);
    const startDraft = startSite(false);
    const order = homePage(startDraft).sections.map(({ id }) => id);
    const at = order.indexOf("section_newsletter");
    const moved = [...order];
    [moved[at - 1], moved[at]] = [moved[at]!, moved[at - 1]!];
    const home = homePage(startDraft);
    const working: SiteDefinition = withTitle(
      {
        ...startDraft,
        pages: startDraft.pages.map((candidate) =>
          candidate.id === home.id
            ? {
                ...candidate,
                sections: moved.map(
                  (id) => candidate.sections.find((section) => section.id === id)!,
                ),
              }
            : candidate,
        ),
      },
      ownerTitle,
    );
    // The record the editor keeps when the owner moved the section up, typed
    // a title, and the tab closed before the save. The test writes it, and
    // does not type it, because an autosave that starts between the two
    // edits keeps the second one out of the record (#347).
    await writeContentEditorOutbox({
      workspaceId,
      baseRevision: 2,
      edits: draftRecoveryEdits(startDraft, working),
    });

    // Reopen the same stored draft.
    const route = fakeRevisionsRoute(startDraft, 2);
    const reopened = mount(workspaceId, startDraft, 2);
    await waitFor(
      () => reopened.host.textContent?.includes("Unsaved browser edits were") === true,
      "the recovery message",
    );
    expect(reopened.host.textContent).toContain(
      "Unsaved browser edits were recovered.",
    );
    await enterEditMode(reopened.host);
    await waitFor(
      () =>
        canvasOrder(reopened.host).join() === moved.join() &&
        canvasTitle(reopened.host)?.textContent === ownerTitle,
      "the new order and the owner's title on the canvas",
    );
    await waitFor(
      () =>
        homePage(route.stored()).sections.map(({ id }) => id).join() ===
          moved.join() && newsletterTitle(route.stored()) === ownerTitle,
      "the new order and the owner's title to be saved",
    );
    await clearContentEditorOutbox(workspaceId);
  });
});

/** The French newsletter title stored in a draft, if it has one. */
function frenchTitleOf(definition: SiteDefinition): unknown {
  return findTranslation(definition, "fr", titlePath, registry)?.value;
}

describe("recovering French text of a registered section (#343)", () => {
  const ownerFrench = "Le titre du propriétaire";
  const otherTabFrench = "Un titre d'un autre onglet";

  it("offers the owner's French title after 'Reload latest', and 'Use my value' restores it", async () => {
    const workspaceId = "workspace_registered_reload_french";
    await clearContentEditorOutbox(workspaceId);
    const startDraft = startSite(true);
    const otherTabDraft = setTranslation(
      startDraft,
      "fr",
      titlePath,
      otherTabFrench,
      registry,
    );

    // The owner types a French title. Another tab saved its own first.
    fakeRevisionsRoute(startDraft, 2, { conflict: true });
    const first = mount(workspaceId, startDraft, 2, undefined, "fr");
    await enterEditMode(first.host);
    await typeTitle(first.host, ownerFrench);
    await waitFor(
      () => buttonNamed(first.host, "Reload latest")?.disabled === false,
      "the 'Reload latest' control",
    );
    first.setHead(3, otherTabDraft);
    await waitFor(
      () => canvasTitle(first.host)?.textContent === ownerFrench,
      "the owner's French title kept after the merge",
    );
    const reloaded = nextNavigation();
    await userEvent.click(buttonNamed(first.host, "Reload latest")!);
    const address = new URL(await reloaded);
    unmount(first);
    vi.unstubAllGlobals();
    await clearContentEditorOutbox(workspaceId);

    const route = fakeRevisionsRoute(otherTabDraft, 3);
    const second = mount(
      workspaceId,
      otherTabDraft,
      3,
      {
        id: address.searchParams.get("recovery")!,
        sourceWorkspaceId: address.searchParams.get("recoverFrom")!,
      },
      "fr",
    );
    await waitFor(
      () => second.host.querySelector(".editor-recovery-conflicts li") !== null,
      "a recovery conflict",
    );
    const row = titleConflict(second.host);
    expect(row, "the conflict on the French newsletter title").toBeDefined();
    expect(row!.textContent).toContain("French");
    expect(row!.textContent).toContain(`Latest: ${otherTabFrench}`);
    expect(row!.textContent).toContain(`Your unsaved value: ${ownerFrench}`);
    await userEvent.click(buttonNamed(row!, "Use my value")!);
    await waitFor(
      () => frenchTitleOf(route.stored()) === ownerFrench,
      "the owner's French title to be saved",
    );
    expect(newsletterTitle(route.stored())).toBe(startTitle);
    await clearContentEditorOutbox(workspaceId);
  });

  it("restores the owner's French title after a crash before the save", async ({ task }) => {
    const note = waitTimesOf(task);
    const workspaceId = "workspace_registered_crash_french";
    await clearContentEditorOutbox(workspaceId);
    const startDraft = startSite(true);

    const hangingRoute = fakeRevisionsRoute(startDraft, 2, { hang: true });
    const first = mount(workspaceId, startDraft, 2, undefined, "fr");
    await enterEditMode(first.host);
    await typeTitle(first.host, ownerFrench);
    await waitForRecordWith(workspaceId, ownerFrench);
    await closeAfterSaveReachedHangingRoute(note, workspaceId, first, hangingRoute);
    vi.unstubAllGlobals();

    const route = fakeRevisionsRoute(startDraft, 2);
    const second = mount(workspaceId, startDraft, 2, undefined, "fr");
    await waitFor(
      () => second.host.textContent?.includes("Unsaved browser edits were") === true,
      "the recovery message",
    );
    expect(second.host.textContent).toContain(
      "Unsaved browser edits were recovered. Some are in French.",
    );
    await waitFor(
      () => frenchTitleOf(route.stored()) === ownerFrench,
      "the owner's French title to be saved",
    );
    expect(newsletterTitle(route.stored())).toBe(startTitle);
    await clearContentEditorOutbox(workspaceId);
  });
});

/**
 * The records an editor before #343 kept when the owner typed `title` in
 * English and `french` in French: the page's structure record, which holds
 * the English text, and a French field record. It kept no field record for
 * registered text.
 */
function recordsBefore343(
  startDraft: SiteDefinition,
  title: string,
  french: string,
) {
  const working = setTranslation(
    withTitle(startDraft, title),
    "fr",
    titlePath,
    french,
    registry,
  );
  const home = homePage(startDraft);
  return [
    {
      path: "slot_home_sections",
      value: JSON.stringify({
        slotId: "slot_home_sections",
        components: homePage(working).sections,
      }),
      baseValue: JSON.stringify({
        slotId: "slot_home_sections",
        components: home.sections,
      }),
    },
    ...translationRecoveryEdits(startDraft, working),
  ];
}

describe("recovering a record written before #343", () => {
  const ownerFrench = "Le titre du propriétaire";

  it("restores both titles from a browser outbox record after a crash", async () => {
    const workspaceId = "workspace_registered_old_outbox";
    await clearContentEditorOutbox(workspaceId);
    const startDraft = startSite(true);
    await writeContentEditorOutbox({
      workspaceId,
      baseRevision: 2,
      edits: recordsBefore343(startDraft, ownerTitle, ownerFrench),
    });

    const route = fakeRevisionsRoute(startDraft, 2);
    const reopened = mount(workspaceId, startDraft, 2);
    await waitFor(
      () => reopened.host.textContent?.includes("Unsaved browser edits were") === true ||
        reopened.host.textContent?.includes("already in this draft") === true,
      "the recovery message",
    );
    expect(reopened.host.textContent).toContain(
      "Unsaved browser edits were recovered.",
    );
    // Recovery puts back every edit before the first save, so that save
    // carries both titles.
    await waitFor(
      () => frenchTitleOf(route.stored()) === ownerFrench,
      "the French title to be saved",
    );
    expect(newsletterTitle(route.stored())).toBe(ownerTitle);
    await clearContentEditorOutbox(workspaceId);
  });

  it("offers the English title from a 'Reload latest' record, and 'Use my value' restores it", async () => {
    const workspaceId = "workspace_registered_old_reload";
    await clearContentEditorOutbox(workspaceId);
    const startDraft = startSite(true);
    const otherTabDraft = withTitle(startDraft, otherTabTitle);
    const recoveryId = "recovery-before-343";
    expect(
      preserveStaleEdits(
        window.localStorage,
        recoveryId,
        workspaceId,
        recordsBefore343(startDraft, ownerTitle, ownerFrench),
      ),
    ).toBe(true);

    const route = fakeRevisionsRoute(otherTabDraft, 3);
    const reopened = mount(workspaceId, otherTabDraft, 3, {
      id: recoveryId,
      sourceWorkspaceId: workspaceId,
    });
    // Recovery has run once it lists a conflict or says what it recovered.
    await waitFor(
      () =>
        reopened.host.querySelector(".editor-recovery-conflicts li") !== null ||
        reopened.host.textContent?.includes(
          "Unsaved edits were recovered in this fresh workspace.",
        ) === true,
      "the recovery to run",
    );
    const row = titleConflict(reopened.host);
    expect(row, "the conflict on the newsletter title").toBeDefined();
    expect(row!.textContent).toContain(`Latest: ${otherTabTitle}`);
    expect(row!.textContent).toContain(`Your unsaved value: ${ownerTitle}`);
    await userEvent.click(buttonNamed(row!, "Use my value")!);
    await waitFor(
      () =>
        newsletterTitle(route.stored()) === ownerTitle &&
        frenchTitleOf(route.stored()) === ownerFrench,
      "both titles to be saved",
    );
    await clearContentEditorOutbox(workspaceId);
  });
});

describe("a browser recovery record at the size limit (#343)", () => {
  it("keeps a stored record with more than 500 edits, says so, and still saves new edits", async () => {
    const workspaceId = "workspace_registered_full_record";
    await clearContentEditorOutbox(workspaceId);
    const startDraft = startSite(false);
    // A tab that closed left a record with more edits than recovery reads.
    const full = Array.from({ length: 501 }, (_, index) => ({
      path: `section_hero.title_${index}`,
      baseValue: "Base",
      value: `Value ${index}`,
    }));
    await writeContentEditorOutbox({
      workspaceId: `${workspaceId}::closed_tab`,
      baseRevision: 2,
      edits: full,
    });

    const route = fakeRevisionsRoute(startDraft, 2);
    const reopened = mount(workspaceId, startDraft, 2);
    // The editor says so when it reads the record. The save message
    // replaces it later, so the test records every message it shows.
    const unavailable =
      "Browser recovery storage is unavailable. Keep this tab open until your edits are saved.";
    let saidUnavailable = false;
    const messages = new MutationObserver(() => {
      if (reopened.host.textContent?.includes(unavailable) === true) {
        saidUnavailable = true;
      }
    });
    messages.observe(reopened.host, {
      childList: true,
      characterData: true,
      subtree: true,
    });
    // The owner can still edit, and the edit still reaches the server.
    // A save starts only after the editor has read the stored record.
    await enterEditMode(reopened.host);
    await typeTitle(reopened.host, ownerTitle);
    await waitFor(
      () => newsletterTitle(route.stored()) === ownerTitle,
      "the owner's title to be saved",
    );
    messages.disconnect();
    expect(saidUnavailable, "the storage-unavailable message").toBe(true);
    const stored = await listContentEditorOutboxRecords(workspaceId);
    expect(
      stored.find(({ workspaceId: id }) => id === `${workspaceId}::closed_tab`)
        ?.edits,
    ).toHaveLength(501);
    await clearContentEditorOutbox(workspaceId);
  });
});


/**
 * Issue #487: a browser recovery record written before #487 can hold an
 * empty English page name. Every save refuses that text, so "Use my value" does
 * not put it back into the draft. The conflict stays, and the editor says
 * why. Before #487 the draft took the empty name, the conflict closed, and
 * every later save was refused.
 */
describe("'Use my value' with an empty recovered page name (#487)", () => {
  it("keeps the conflict and says why when 'Use my value' gives back an empty page name, and makes zero saves of the page name", async () => {
    const workspaceId = "workspace_registered_blank_page_name";
    await clearContentEditorOutbox(workspaceId);
    const startDraft = installedSiteDefinition;
    const home = homePage(startDraft);
    const pageNamePath = `${home.id}.title`;
    const otherTabName = "A page name saved in another tab";
    const otherTabDraft: SiteDefinition = {
      ...startDraft,
      pages: startDraft.pages.map((candidate) =>
        candidate.id === home.id ? { ...candidate, title: otherTabName } : candidate,
      ),
    };
    const recoveryId = "recovery-blank-page-name";
    expect(
      preserveStaleEdits(window.localStorage, recoveryId, workspaceId, [
        { path: pageNamePath, baseValue: home.title, value: "" },
      ]),
    ).toBe(true);

    const route = fakeRevisionsRoute(otherTabDraft, 3);
    const reopened = mount(workspaceId, otherTabDraft, 3, {
      id: recoveryId,
      sourceWorkspaceId: workspaceId,
    });
    const pageNameConflict = () =>
      [...reopened.host.querySelectorAll<HTMLLIElement>(".editor-recovery-conflicts li")].find(
        (row) => row.querySelector("code")?.textContent === pageNamePath,
      );
    await waitFor(() => pageNameConflict() !== undefined, "the conflict on the page name");
    expect(pageNameConflict()!.textContent).toContain(`Latest: ${otherTabName}`);

    await userEvent.click(buttonNamed(pageNameConflict()!, "Use my value")!);
    await waitFor(
      () =>
        reopened.host.textContent?.includes(
          "That recovered value no longer fits the current Site Definition. It remains preserved until you keep the latest value.",
        ) === true,
      "the message that the recovered value is not used",
    );
    expect(pageNameConflict(), "the conflict on the page name").toBeDefined();
    // The editor saves nothing while a conflict is open.
    expect(route.saves).toHaveLength(0);

    // "Keep latest" ends the conflict, and the editor saves again. Then a
    // control save: the Owner types in a navigation label, and the route
    // stores it. Before #487, "Use my value" put the empty page name into
    // the draft, so this save carried it, and the route refused the save.
    await userEvent.click(buttonNamed(pageNameConflict()!, "Keep latest")!);
    await waitFor(() => pageNameConflict() === undefined, "the conflict to be settled");
    await enterEditMode(reopened.host);
    const navInput = () =>
      reopened.host.querySelector<HTMLInputElement>(
        `.editor-side-page [data-field-path="${otherNavLabel}"] input`,
      );
    await waitFor(() => navInput()?.disabled === false, "the navigation label field");
    await userEvent.click(navInput()!);
    navInput()!.setSelectionRange(navInput()!.value.length, navInput()!.value.length);
    await userEvent.keyboard("?");
    const typed = navInput()!.value;
    expect(typed.endsWith("?")).toBe(true);
    await waitFor(
      () =>
        route.stored().site.navigation.find(({ id }) => `${id}.label` === otherNavLabel)?.label === typed,
      "the control save of the navigation label",
    );
    expect(
      route.saves.filter(({ edits }) => edits.some(({ path }) => path === pageNamePath)),
    ).toHaveLength(0);
    expect(homePage(route.stored()).title).toBe(otherTabName);
    await clearContentEditorOutbox(workspaceId);
  });
});

/**
 * Issue #516: a browser recovery record written before #516 can hold a call
 * to action body with no visible text. The page cannot draw that section, so
 * before #516 the editor stopped with "This page couldn't load" on every
 * load in that browser. Now the body never goes back into the draft, and it
 * is not offered as a conflict: nobody changed it elsewhere. It leaves the
 * record. The other edits come back, and the body says that it was not
 * saved.
 */

describe.each([
  { languageName: "English", language: undefined },
  { languageName: "French", language: "fr" },
])("a recovery record with an empty call to action body, in $languageName (#516)", ({ language }) => {
  it("opens the editor with the other edit, says the empty body was not saved, and opens again after a second reload", async ({ task }) => {
    const note = waitTimesOf(task);
    const workspaceId = `workspace_registered_blank_body_${language ?? "en"}`;
    await clearContentEditorOutbox(workspaceId);
    const english = installedSiteDefinition;
    const startDraft: SiteDefinition =
      language === undefined
        ? english
        : {
            ...english,
            site: {
              ...english.site,
              languages: { default: "en", available: ["en", "fr"], addressMode: "single" },
            },
          };
    const home = homePage(startDraft);
    const callToAction = home.sections.find((section) => section.type === "callToAction");
    if (callToAction?.type !== "callToAction") {
      throw new Error("no call to action section on the home page");
    }
    const bodyPath = `${callToAction.id}.body`;
    const pageNamePath = `${home.id}.title`;
    const recoveredName = language === undefined ? "A recovered page name" : "Un nom recouvré";
    const languageOf = language === undefined ? {} : { language };
    await writeContentEditorOutbox({
      workspaceId,
      baseRevision: 2,
      edits: [
        {
          path: pageNamePath,
          ...languageOf,
          baseValue: language === undefined ? home.title : noTranslation,
          value: recoveredName,
        },
        {
          path: bodyPath,
          format: "richText",
          ...languageOf,
          baseValue:
            language === undefined ? serializeRichTextDocument(callToAction.body) : noTranslation,
          value: serializeRichTextDocument({
            ...callToAction.body,
            children: [{ type: "paragraph", children: [] }],
          }),
        },
      ],
    });
    // The body shows the draft's text: the English body, which a French
    // page shows while the body has no French text.
    const wordsOf = (nodes: readonly object[]): string =>
      nodes
        .map((node) =>
          "text" in node && typeof node.text === "string"
            ? node.text
            : "children" in node && Array.isArray(node.children)
              ? wordsOf(node.children)
              : "",
        )
        .join("");
    const draftWords = wordsOf(callToAction.body.children);
    const pageNameInput = (host: HTMLElement) =>
      host.querySelector<HTMLInputElement>(
        `.editor-side-page [data-field-path="${pageNamePath}"] input`,
      );
    const bodyEditor = (host: HTMLElement) =>
      host.querySelector<HTMLElement>(
        `.editor-side-page [data-field-path="${bodyPath}"] [contenteditable]`,
      );
    const bodyMessage = () => document.getElementById(`${bodyPath}-error`)?.textContent ?? "";
    const bodyConflict = (host: HTMLElement) =>
      [...host.querySelectorAll<HTMLLIElement>(".editor-recovery-conflicts li")].find(
        (row) => row.querySelector("code")?.textContent === bodyPath,
      );
    /**
     * Checks `check` every 20 ms and stops at `recoveryWaitLimitMs`, inside
     * the test's time limit. It logs the time of a wait that passes. On
     * failure it says what the page, the record and the saves held at that
     * moment.
     */
    const waitWithin = async (
      load: Readonly<{ name: string; host: HTMLElement; mountedAt: number; saves: () => number }>,
      check: () => boolean | Promise<boolean>,
      what: string,
    ): Promise<void> => {
      const start = performance.now();
      while (performance.now() - start < recoveryWaitLimitMs) {
        if (await check()) {
          const passed =
            `[#516 ${language ?? "en"}] ${what}: passed after ${Math.round(performance.now() - start)} ms ` +
            `(${Math.round(performance.now() - load.mountedAt)} ms after the ${load.name} mount)`;
          await note(passed);
          return;
        }
        await new Promise((resolve) => window.setTimeout(resolve, 20));
      }
      const waited = Math.round(performance.now() - start);
      const stored = await readContentEditorOutbox(workspaceId);
      const describeEdits = (edits: ReadonlyArray<StaleRecoveryEdit> | undefined) =>
        (edits ?? [])
          .map(
            (edit) =>
              `${edit.path}${edit.language === undefined ? "" : ` (${edit.language})`}` +
              (edit.path === pageNamePath ? ` = ${JSON.stringify(edit.value)}` : ""),
          )
          .join(", ");
      const host = load.host;
      const input = pageNameInput(host);
      const messages = [
        ...host.querySelectorAll<HTMLElement>('[role="status"], [role="alert"], .editor-message'),
      ]
        .map((element) => element.textContent?.trim() ?? "")
        .filter((text) => text !== "");
      const conflicts = [...host.querySelectorAll<HTMLLIElement>(".editor-recovery-conflicts li")]
        .map((row) => row.querySelector("code")?.textContent ?? row.textContent ?? "");
      throw new Error(
        `timed out after ${waited} ms waiting for ${what}, ` +
          `${Math.round(performance.now() - load.mountedAt)} ms after the ${load.name} mount. ` +
          `Page name field: ${input === null ? "none" : JSON.stringify(input.value)}; ` +
          `page name field disabled: ${input === null ? "none" : String(input.disabled)}; ` +
          // The recovery read ends before the editor unlocks, so an enabled
          // field means it has finished. No product hook says it.
          `recovery read finished (the page name field is enabled): ${input === null ? "unknown" : String(!input.disabled)}; ` +
          `body message: ${JSON.stringify(bodyMessage())}; ` +
          `body editable: ${bodyEditor(host)?.getAttribute("contenteditable") ?? "none"}; ` +
          `editor status: ${host.querySelector("[data-status]")?.getAttribute("data-status") ?? "none"}; ` +
          `messages: ${JSON.stringify([...new Set(messages)])}; ` +
          `open conflicts: ${JSON.stringify(conflicts)}; ` +
          `saves of this load: ${load.saves()}; ` +
          (stored === null
            ? "record: none"
            : `record: edits [${describeEdits(stored.edits)}], ` +
              `newerEdits ${stored.newerEdits === undefined ? "none" : `[${describeEdits(stored.newerEdits)}]`}, ` +
              `attempt ${stored.attempt === undefined ? "none" : "kept"}`),
      );
    };

    // The first load. The saves never end, so the record stays, as when
    // the tab closes before the save.
    const firstRoute = fakeRevisionsRoute(startDraft, 2, { hang: true });
    const firstMountedAt = performance.now();
    const first = mount(workspaceId, startDraft, 2, undefined, language);
    const firstLoad = {
      name: "first",
      host: first.host,
      mountedAt: firstMountedAt,
      saves: () => firstRoute.saves.length,
    };
    await enterEditMode(first.host);
    // Before #516 the restored empty body stopped the editor here.
    await waitWithin(
      firstLoad,
      () => pageNameInput(first.host)?.value === recoveredName,
      "the recovered page name in the draft (first load)",
    );
    // The load message names the recovered edit, then says that the blank
    // body was not saved.
    const loadMessage =
      language === undefined
        ? `Unsaved browser edits were recovered. Review and save them when ready. ${blankTextNotSaved}`
        : `Unsaved browser edits were recovered. Some are in French. Review and save them when ready. ${blankFrenchTextNotSaved}`;
    await waitWithin(
      firstLoad,
      () => editorMessages(first.host).includes(loadMessage),
      "the full load message (first load)",
    );
    expect(bodyEditor(first.host)?.textContent).toBe(draftWords);
    await waitWithin(
      firstLoad,
      () => bodyMessage() === "Not saved: an empty field. Enter at least one visible character.",
      "the message at the call to action body (first load)",
    );
    expect(bodyConflict(first.host), "a conflict on the call to action body").toBeUndefined();

    // The empty body leaves the record. The other edit stays.
    let record = await readContentEditorOutbox(workspaceId);
    await waitWithin(
      firstLoad,
      async () => {
        record = await readContentEditorOutbox(workspaceId);
        const edits = [...(record?.edits ?? []), ...(record?.newerEdits ?? [])];
        return (
          edits.some(({ path }) => path === pageNamePath) &&
          !edits.some(({ path }) => path === bodyPath)
        );
      },
      "the record without the body",
    );
    const recordEdits = [...(record?.edits ?? []), ...(record?.newerEdits ?? [])];
    expect(recordEdits.some(({ path }) => path === pageNamePath), "the page name in the record").toBe(true);
    expect(recordEdits.some(({ path }) => path === bodyPath), "the body in the record").toBe(false);

    // The second load opens the editor too, with the other edit, and the
    // message does not come back.
    await closeAfterSaveReachedHangingRoute(note, workspaceId, first, firstRoute);
    const secondRoute = fakeRevisionsRoute(startDraft, 2);
    const secondMountedAt = performance.now();
    const second = mount(workspaceId, startDraft, 2, undefined, language);
    const secondLoad = {
      name: "second",
      host: second.host,
      mountedAt: secondMountedAt,
      saves: () => secondRoute.saves.length,
    };
    await enterEditMode(second.host);
    await waitWithin(
      secondLoad,
      () => pageNameInput(second.host)?.value === recoveredName,
      "the recovered page name in the draft (second load)",
    );
    expect(bodyEditor(second.host)?.textContent).toBe(draftWords);
    expect(bodyMessage()).toBe("");
    expect(bodyConflict(second.host), "a conflict on the call to action body").toBeUndefined();
    await clearContentEditorOutbox(workspaceId);
  });
});

/**
 * Issue #516: a browser recovery record whose only edit is an empty call to
 * action body. No edit is recovered, so the editor does not say that edits
 * were recovered. It says that the recovered text was not saved, in the
 * load message and at the body. The record is removed, and the editor is
 * not locked.
 */
describe("a recovery record with only an empty call to action body (#516)", () => {
  it("removes the record, keeps the editor unlocked, and says the body was not saved in the load message and at the body", async () => {
    const workspaceId = "workspace_registered_only_blank_body";
    await clearContentEditorOutbox(workspaceId);
    const startDraft = installedSiteDefinition;
    const home = homePage(startDraft);
    const callToAction = home.sections.find((section) => section.type === "callToAction");
    if (callToAction?.type !== "callToAction") {
      throw new Error("no call to action section on the home page");
    }
    const bodyPath = `${callToAction.id}.body`;
    await writeContentEditorOutbox({
      workspaceId,
      baseRevision: 2,
      edits: [
        {
          path: bodyPath,
          format: "richText",
          baseValue: serializeRichTextDocument(callToAction.body),
          value: serializeRichTextDocument({
            ...callToAction.body,
            children: [{ type: "paragraph", children: [] }],
          }),
        },
      ],
    });

    fakeRevisionsRoute(startDraft, 2);
    const reopened = mount(workspaceId, startDraft, 2);
    await enterEditMode(reopened.host);
    // Before #516 the restored empty body stopped the editor here.
    await waitFor(
      () =>
        document.getElementById(`${bodyPath}-error`)?.textContent ===
        "Not saved: an empty field. Enter at least one visible character.",
      "the message at the call to action body",
    );
    const pageNameInput = reopened.host.querySelector<HTMLInputElement>(
      `.editor-side-page [data-field-path="${home.id}.title"] input`,
    );
    await waitFor(() => pageNameInput?.disabled === false, "the unlocked page name field");
    expect(reopened.host.querySelector(".editor-recovery-conflicts li")).toBeNull();
    expect(editorMessages(reopened.host), "the load message").toContain(blankTextNotSaved);
    expect(reopened.host.textContent).not.toContain("Unsaved browser edits were");
    expect(reopened.host.textContent).not.toContain("already in this draft");
    for (let index = 0; index < 250; index += 1) {
      if ((await readContentEditorOutbox(workspaceId)) === null) break;
      await new Promise((resolve) => window.setTimeout(resolve, 20));
    }
    expect(await readContentEditorOutbox(workspaceId), "the recovery record").toBeNull();
    await clearContentEditorOutbox(workspaceId);
  });
});

/** The texts of the editor's messages, such as the load message. */
function editorMessages(host: HTMLElement): string[] {
  return [...host.querySelectorAll<HTMLElement>(".editor-message")].map(
    (element) => element.textContent ?? "",
  );
}

/** The load message when recovered texts with no visible characters were not saved (#516). */
const blankTextNotSaved =
  "Not saved: recovered text with no visible characters. It replaced nothing in your draft.";
const blankFrenchTextNotSaved =
  "Not saved: recovered text in French with no visible characters. It replaced nothing in your draft.";
const blankEnglishAndFrenchTextNotSaved =
  "Not saved: recovered text in English and French with no visible characters. It replaced nothing in your draft.";

/** The call to action section on the home page. */
function callToActionOf(definition: SiteDefinition) {
  const section = homePage(definition).sections.find((candidate) => candidate.type === "callToAction");
  if (section?.type !== "callToAction") {
    throw new Error("no call to action section on the home page");
  }
  return section;
}

/** The serialized form of `body` with one empty paragraph and no words. */
function blankOf(body: ReturnType<typeof callToActionOf>["body"]): SerializedRichTextDocument {
  return serializeRichTextDocument({ ...body, children: [{ type: "paragraph", children: [] }] });
}

const frenchBodyWords = "Apportez vos notes.";

/** The installed site in English and French, with a French call to action body. */
function siteWithFrenchBody(): SiteDefinition {
  const english = installedSiteDefinition;
  return setTranslation(
    {
      ...english,
      site: {
        ...english.site,
        languages: { default: "en", available: ["en", "fr"], addressMode: "single" },
      },
    },
    "fr",
    `${callToActionOf(english).id}.body`,
    createRichTextDocumentFromPlainText(frenchBodyWords),
    registry,
  );
}

/** Waits until the browser recovery record for `workspaceId` is gone. */
async function expectRecordRemoved(
  note: (message: string) => Promise<unknown>,
  workspaceId: string,
): Promise<void> {
  await waitWithinLimit(
    note,
    async () => (await readContentEditorOutbox(workspaceId)) === null,
    "the browser recovery record to be removed",
  );
}

/**
 * Issue #516: the load message says when recovered texts with no visible
 * characters were not saved. A field says it only in its own language
 * view, and the record no longer holds the texts. So the load message
 * names every language that has such a text when any of them is not the
 * default language.
 */
describe("the load message for recovered texts with no visible characters (#516)", () => {
  it("names French when the only blank text is French, in the English view", async ({ task }) => {
    const note = waitTimesOf(task);
    const workspaceId = "workspace_registered_blank_french_only";
    await clearContentEditorOutbox(workspaceId);
    const startDraft = siteWithFrenchBody();
    const callToAction = callToActionOf(startDraft);
    const bodyPath = `${callToAction.id}.body`;
    await writeContentEditorOutbox({
      workspaceId,
      baseRevision: 2,
      edits: [
        {
          path: bodyPath,
          format: "richText",
          language: "fr",
          baseValue: serializeRichTextDocument(createRichTextDocumentFromPlainText(frenchBodyWords)),
          value: blankOf(callToAction.body),
        },
      ],
    });

    fakeRevisionsRoute(startDraft, 2);
    const reopened = mount(workspaceId, startDraft, 2);
    await waitWithinLimit(
      note,
      () => editorMessages(reopened.host).includes(blankFrenchTextNotSaved),
      "the load message says the French text was not saved",
    );
    expect(reopened.host.textContent).not.toContain("Unsaved browser edits were");
    await expectRecordRemoved(note, workspaceId);
    await clearContentEditorOutbox(workspaceId);
  });

  it("names English and French when both have a blank text", async ({ task }) => {
    const note = waitTimesOf(task);
    const workspaceId = "workspace_registered_blank_both_languages";
    await clearContentEditorOutbox(workspaceId);
    const startDraft = siteWithFrenchBody();
    const callToAction = callToActionOf(startDraft);
    const bodyPath = `${callToAction.id}.body`;
    await writeContentEditorOutbox({
      workspaceId,
      baseRevision: 2,
      edits: [
        {
          path: bodyPath,
          format: "richText",
          baseValue: serializeRichTextDocument(callToAction.body),
          value: blankOf(callToAction.body),
        },
        {
          path: bodyPath,
          format: "richText",
          language: "fr",
          baseValue: serializeRichTextDocument(createRichTextDocumentFromPlainText(frenchBodyWords)),
          value: blankOf(callToAction.body),
        },
      ],
    });

    fakeRevisionsRoute(startDraft, 2);
    const reopened = mount(workspaceId, startDraft, 2);
    await waitWithinLimit(
      note,
      () => editorMessages(reopened.host).includes(blankEnglishAndFrenchTextNotSaved),
      "the load message says the English and French texts were not saved",
    );
    await expectRecordRemoved(note, workspaceId);
    await clearContentEditorOutbox(workspaceId);
  });

  it("adds the sentence after the message for the recovered edits", async ({ task }) => {
    const note = waitTimesOf(task);
    const workspaceId = "workspace_registered_blank_with_good_edit";
    await clearContentEditorOutbox(workspaceId);
    const startDraft = installedSiteDefinition;
    const home = homePage(startDraft);
    const callToAction = callToActionOf(startDraft);
    const recoveredName = "A recovered page name";
    await writeContentEditorOutbox({
      workspaceId,
      baseRevision: 2,
      edits: [
        { path: `${home.id}.title`, baseValue: home.title, value: recoveredName },
        {
          path: `${callToAction.id}.body`,
          format: "richText",
          baseValue: serializeRichTextDocument(callToAction.body),
          value: blankOf(callToAction.body),
        },
      ],
    });

    const route = fakeRevisionsRoute(startDraft, 2);
    const reopened = mount(workspaceId, startDraft, 2);
    await waitWithinLimit(
      note,
      () =>
        editorMessages(reopened.host).includes(
          `Unsaved browser edits were recovered. Review and save them when ready. ${blankTextNotSaved}`,
        ),
      "the load message for the recovered edit, then the sentence for the blank text",
    );
    await waitWithinLimit(
      note,
      () => homePage(route.stored()).title === recoveredName,
      "the recovered page name to be saved",
    );
    await clearContentEditorOutbox(workspaceId);
  });

  it("adds the sentence after the message for a conflict", async ({ task }) => {
    const note = waitTimesOf(task);
    const workspaceId = "workspace_registered_blank_with_conflict";
    await clearContentEditorOutbox(workspaceId);
    const english = installedSiteDefinition;
    const home = homePage(english);
    const callToAction = callToActionOf(english);
    // Another tab saved a different page name, so the recovered page name
    // is a conflict.
    const startDraft: SiteDefinition = {
      ...english,
      pages: english.pages.map((candidate) =>
        candidate.id === home.id ? { ...candidate, title: "A page name saved in another tab" } : candidate,
      ),
    };
    await writeContentEditorOutbox({
      workspaceId,
      baseRevision: 2,
      edits: [
        { path: `${home.id}.title`, baseValue: home.title, value: "The owner's page name" },
        {
          path: `${callToAction.id}.body`,
          format: "richText",
          baseValue: serializeRichTextDocument(callToAction.body),
          value: blankOf(callToAction.body),
        },
      ],
    });

    fakeRevisionsRoute(startDraft, 3);
    const reopened = mount(workspaceId, startDraft, 3);
    await waitWithinLimit(
      note,
      () =>
        editorMessages(reopened.host).includes(
          `Unsaved browser edits were recovered, but some overlap newer values. Resolve each one before saving. ${blankTextNotSaved}`,
        ),
      "the load message for the conflict, then the sentence for the blank text",
    );
    await clearContentEditorOutbox(workspaceId);
  });
});

/**
 * Issue #516: a browser recovery record written before records kept a
 * list of newer edits. Its edits hold the latest text at each field, but
 * its save attempt still sends an older blank body. The blank rule that
 * sets recovered blank texts aside also stops the attempt from being sent
 * again: the server would refuse it. The recovered draft is saved as a new
 * attempt, with its own idempotency key, and every recovered edit arrives.
 */
describe("an older recovery record whose save attempt sends a blank body (#516)", () => {
  it("does not send the attempt again, and saves the recovered edits as a new attempt", async ({ task }) => {
    const note = waitTimesOf(task);
    const workspaceId = "workspace_registered_legacy_blank_attempt";
    await clearContentEditorOutbox(workspaceId);
    const startDraft = installedSiteDefinition;
    const home = homePage(startDraft);
    const callToAction = callToActionOf(startDraft);
    const pageNamePath = `${home.id}.title`;
    const bodyPath = `${callToAction.id}.body`;
    const recoveredName = "A recovered page name";
    const bodyWords = serializeRichTextDocument(createRichTextDocumentFromPlainText("Write to us"));
    const blankBody = blankOf(callToAction.body);
    const legacyKey = "legacy-attempt-with-a-blank-body";
    await writeContentEditorOutbox({
      workspaceId,
      baseRevision: 2,
      edits: [
        { path: pageNamePath, baseValue: home.title, value: recoveredName },
        {
          path: bodyPath,
          format: "richText",
          baseValue: serializeRichTextDocument(callToAction.body),
          value: bodyWords,
        },
      ],
      attempt: {
        idempotencyKey: legacyKey,
        body: JSON.stringify({
          workspaceId,
          schemaVersion: startDraft.schemaVersion,
          baseRevision: 2,
          edits: [
            { path: pageNamePath, value: recoveredName },
            { path: bodyPath, format: "richText", value: blankBody },
          ],
        }),
      },
    });

    const route = fakeRevisionsRoute(startDraft, 2);
    mount(workspaceId, startDraft, 2);
    await waitWithinLimit(note, () => route.saves.length > 0, "the first save after the load");
    expect(
      route.saves.filter(({ edits }) =>
        edits.some(({ path, value }) => path === bodyPath && value === blankBody),
      ),
      "the server refused no save (no blank body sent)",
    ).toHaveLength(0);
    expect(route.keys, "the idempotency keys of the saves").not.toContain(legacyKey);
    await waitWithinLimit(
      note,
      () => homePage(route.stored()).title === recoveredName,
      "the recovered page name to be saved",
    );
    await waitWithinLimit(
      note,
      () => serializeRichTextDocument(callToActionOf(route.stored()).body) === bodyWords,
      "the recovered body words to be saved",
    );
    await clearContentEditorOutbox(workspaceId);
  });
});

/**
 * Issue #516: a recovered blank body, when another tab saved a different
 * body. The body is a conflict, as a recovered blank page name is (#487):
 * the Owner sees it, "Use my value" is refused and the conflict stays, and
 * "Keep latest" ends it. The editor sends no blank body. This guards the
 * behaviour the editor already had.
 */
describe.each([
  { languageName: "English", language: undefined },
  { languageName: "French", language: "fr" },
])("a recovered blank body that another tab changed, in $languageName (#516)", ({ language }) => {
  it("shows the conflict, keeps it when 'Use my value' gives back the blank body, and ends it with 'Keep latest'", async ({ task }) => {
    const note = waitTimesOf(task);
    const workspaceId = `workspace_registered_blank_body_conflict_${language ?? "en"}`;
    await clearContentEditorOutbox(workspaceId);
    const callToAction = callToActionOf(installedSiteDefinition);
    const bodyPath = `${callToAction.id}.body`;
    const otherTabBody = createRichTextDocumentFromPlainText("A body saved in another tab");
    // The draft holds the other tab's body. The record's base is the body
    // before it.
    const startDraft: SiteDefinition =
      language === undefined
        ? {
            ...installedSiteDefinition,
            pages: installedSiteDefinition.pages.map((candidate) => ({
              ...candidate,
              sections: candidate.sections.map((section) =>
                section.id === callToAction.id && section.type === "callToAction"
                  ? { ...section, body: otherTabBody }
                  : section,
              ),
            })),
          }
        : setTranslation(siteWithFrenchBody(), "fr", bodyPath, otherTabBody, registry);
    await writeContentEditorOutbox({
      workspaceId,
      baseRevision: 2,
      edits: [
        {
          path: bodyPath,
          format: "richText",
          ...(language === undefined ? {} : { language }),
          baseValue: serializeRichTextDocument(
            language === undefined
              ? callToAction.body
              : createRichTextDocumentFromPlainText(frenchBodyWords),
          ),
          value: blankOf(callToAction.body),
        },
      ],
    });

    const route = fakeRevisionsRoute(startDraft, 3);
    const reopened = mount(workspaceId, startDraft, 3);
    const bodyConflict = () =>
      [...reopened.host.querySelectorAll<HTMLLIElement>(".editor-recovery-conflicts li")].find(
        (row) => row.querySelector("code")?.textContent === bodyPath,
      );
    await waitWithinLimit(note, () => bodyConflict() !== undefined, "the conflict on the body");
    if (language !== undefined) {
      expect(bodyConflict()!.textContent, "the language of the conflict").toContain("French");
    }

    await userEvent.click(buttonNamed(bodyConflict()!, "Use my value")!);
    await waitWithinLimit(
      note,
      () =>
        reopened.host.textContent?.includes(
          "That recovered value no longer fits the current Site Definition. It remains preserved until you keep the latest value.",
        ) === true,
      "the message that the recovered body is not used",
    );
    expect(bodyConflict(), "the conflict on the body after 'Use my value'").toBeDefined();
    // The editor saves nothing while a conflict is open.
    expect(route.saves, "the saves while the conflict is open").toHaveLength(0);

    await userEvent.click(buttonNamed(bodyConflict()!, "Keep latest")!);
    await waitWithinLimit(note, () => bodyConflict() === undefined, "the conflict to be settled by 'Keep latest'");
    expect(
      route.saves.filter(({ edits }) => edits.some(({ path }) => path === bodyPath)),
      "the saves of the body",
    ).toHaveLength(0);
    await clearContentEditorOutbox(workspaceId);
  });
});

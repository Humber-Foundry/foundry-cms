import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";

import {
  applyPageComposition,
  findPageByCompositionSlotId,
  homePage,
  referenceSiteDefinition,
  updateEditableSiteField,
  type SiteDefinition,
  type SiteDefinitionEdit,
} from "@humber-foundry/site-definition";

import { installedPageComponentRegistry } from "@/foundry/page-components";
import {
  clearContentEditorOutbox,
  listContentEditorOutboxRecords,
  writeContentEditorOutbox,
  type ContentEditorOutboxRecord,
} from "../src/content-editor-outbox";

import { checkSaveCount } from "../src/test-support/save-count";
import { ContentEditor } from "./content-editor";

/**
 * Autosave starts a short time after each edit. These tests hold that save
 * open on a stand-in revisions route and keep editing while it runs, the way
 * an owner who works quickly does. Before #326 the editor refused every edit
 * while a save ran, and a quick second choice was lost without a message.
 *
 * WHAT #326 AND #335 PROMISE
 * - An edit made while a save runs is taken. It stays on screen and in
 *   memory, and the editor shows "Saving…".
 * - That edit is held back from the next save until the save ends. A running
 *   save is not ended or sent under a new key because of it.
 * - Browser recovery storage holds it at once, as a newer edit beside the
 *   running save attempt (#335). A tab that closes during the save keeps it.
 * - When the save ends, the edit is compared with the confirmed revision and
 *   becomes a pending edit as usual:
 *   - success: the confirmed revision is the one the server returned. One
 *     write replaces the stored record with the edits still to save on it;
 *   - any other answer: the confirmed draft does not change. After a stale
 *     answer, the sent edit and the new edit go to a fresh workspace
 *     together, as the sent edit did before #326.
 *   Browser recovery storage is then written for every outcome, conflict and
 *   stale too.
 * - A save whose answer was lost is kept and sent again under its key, also
 *   when an undo left nothing else to save, because the server may hold it.
 * - After a reload, the stored attempt is sent again first, with its own key
 *   and body. The newer edits go in a later save. When the server already
 *   took the attempt, the reload opens that revision and puts only the newer
 *   edits on it.
 *
 * WHAT #364 AND #373 PROMISE
 * - The per-edit write does not wait for the workspace lock. A tab that
 *   closes while a locked write waits keeps its edits (#364).
 * - A recovery clear or snapshot that waits for the workspace lock is not
 *   made if this tab wrote a more recent record in that time (#373).
 *
 * KNOWN LIMITS
 * - After an acknowledged stale answer, the confirmed draft stays the draft
 *   the save started from (#365).
 */

/**
 * How the stand-in route ends one save. `lost` stores the save and then fails
 * on the network, the way a response lost on its way back looks to the editor.
 */
type SaveOutcome =
  | "ok"
  | "network"
  | "conflict"
  | "stale"
  | "key conflict"
  | "invalid"
  | "acknowledged stale"
  | "lost";

type SaveBody = Readonly<{
  baseRevision: number;
  edits: ReadonlyArray<SiteDefinitionEdit>;
  compositions?: ReadonlyArray<unknown>;
}>;

type HeldSave = Readonly<{
  key: string;
  body: SaveBody;
  /** The request body as sent, to compare a resent attempt byte for byte. */
  raw: string;
  finish(outcome: SaveOutcome): void;
}>;

function revisionRecord(
  workspaceId: string,
  revision: number,
  definition: SiteDefinition,
) {
  return {
    workspaceId,
    revision,
    definition,
    inputs: {
      contentHash: `autosave-content-hash-${revision}`,
      schemaVersion: "1.8.0",
      rendererVersion: "renderer-autosave",
      productionBase: "published-autosave",
    },
    createdAt: "2026-12-14T00:00:00.000Z",
    createdBy: "membership-autosave",
  };
}

/** The stored draft after one save, built the way the server builds it. */
function applySave(definition: SiteDefinition, body: SaveBody): SiteDefinition {
  let next = definition;
  for (const edit of body.edits) {
    const updated = updateEditableSiteField(next, edit);
    if (updated === null) {
      throw new Error(`stand_in_server_refused_edit:${edit.path}`);
    }
    next = updated;
  }
  for (const composition of body.compositions ?? []) {
    const slotId = (composition as { slotId: string }).slotId;
    const page = findPageByCompositionSlotId(next, slotId);
    if (page === undefined) {
      throw new Error(`stand_in_server_unknown_slot:${slotId}`);
    }
    const applied = applyPageComposition(
      next,
      page,
      composition,
      installedPageComponentRegistry,
    );
    if (!applied.ok) {
      throw new Error(`stand_in_server_refused_composition:${slotId}`);
    }
    next = applied.definition;
  }
  return next;
}

/**
 * A stand-in for the revisions route. Each save waits until the test finishes
 * it, unless `hold` is false. A save on any revision but the stored one is
 * refused as out of date, as the real route refuses it. A replayed attempt gets
 * the answer its idempotency key already has.
 */
/** The save count of the route the current test made, for the check after it. */
let currentRouteSaves: (() => number) | null = null;

/**
 * The exact number of saves each test sends (#456). A change that makes
 * autosave send one save more, or one less, fails the test that shows it.
 */
/**
 * The exact number of saves each test sends (#456), by full test name.
 * Recorded from a run of this file before autosave resent the same edits
 * on a newer revision. The tests that need that resend expect 2.
 */
const expectedSaves: Readonly<Record<string, number>> = {
  "editing while an autosave runs > keeps a design choice made during a save and sends it next, on the new revision": 2,
  "editing while an autosave runs > keeps the choice and resends the running save under its own key when the save fails on the network": 3,
  "editing while an autosave runs > undoes a choice made during a save, and redoes it": 2,
  "editing while an autosave runs > keeps a page field typed during a save": 2,
  "editing while an autosave runs > keeps a section added on the canvas during a save": 2,
  "editing while an autosave runs > keeps a choice made in the same moment the autosave starts": 2,
  "editing while an autosave runs > keeps a choice made during a failed save when the page reloads before the retry lands": 4,
  "editing while an autosave runs > no edit made during a save is lost while the tab stays open > 'success', 'nothing'": 1,
  "editing while an autosave runs > no edit made during a save is lost while the tab stays open > 'success', 'edit'": 2,
  "editing while an autosave runs > no edit made during a save is lost while the tab stays open > 'success', 'undo to start'": 2,
  "editing while an autosave runs > no edit made during a save is lost while the tab stays open > 'lost answer', 'nothing'": 2,
  "editing while an autosave runs > no edit made during a save is lost while the tab stays open > 'lost answer', 'edit'": 3,
  "editing while an autosave runs > no edit made during a save is lost while the tab stays open > 'lost answer', 'undo to start'": 3,
  "editing while an autosave runs > no edit made during a save is lost while the tab stays open > 'conflict', 'nothing'": 1,
  "editing while an autosave runs > no edit made during a save is lost while the tab stays open > 'conflict', 'edit'": 1,
  "editing while an autosave runs > no edit made during a save is lost while the tab stays open > 'conflict', 'undo to start'": 1,
  "editing while an autosave runs > no edit made during a save is lost while the tab stays open > 'stale', 'nothing'": 1,
  "editing while an autosave runs > no edit made during a save is lost while the tab stays open > 'stale', 'edit'": 1,
  "editing while an autosave runs > no edit made during a save is lost while the tab stays open > 'stale', 'undo to start'": 1,
  "editing while an autosave runs > no edit made during a save is lost while the tab stays open > 'acknowledged stale', 'nothing'": 2,
  "editing while an autosave runs > no edit made during a save is lost while the tab stays open > 'acknowledged stale', 'edit'": 2,
  "editing while an autosave runs > no edit made during a save is lost while the tab stays open > 'acknowledged stale', 'undo to start'": 1,
  "editing while an autosave runs > no edit made during a save is lost while the tab stays open > 'idempotency_key_conflict', 'nothing'": 1,
  "editing while an autosave runs > no edit made during a save is lost while the tab stays open > 'idempotency_key_conflict', 'edit'": 2,
  "editing while an autosave runs > no edit made during a save is lost while the tab stays open > 'idempotency_key_conflict', 'undo to start'": 1,
  "editing while an autosave runs > no edit made during a save is lost while the tab stays open > '422', 'nothing'": 1,
  "editing while an autosave runs > no edit made during a save is lost while the tab stays open > '422', 'edit'": 2,
  "editing while an autosave runs > no edit made during a save is lost while the tab stays open > '422', 'undo to start'": 1,
  "editing while an autosave runs > no edit made during a save is lost while the tab stays open > 'network failure', 'nothing'": 2,
  "editing while an autosave runs > no edit made during a save is lost while the tab stays open > 'network failure', 'edit'": 3,
  "editing while an autosave runs > no edit made during a save is lost while the tab stays open > 'network failure', 'undo to start'": 3,
  "editing while an autosave runs > no edit made during a save is lost while the tab stays open > 'external revision with the sent value', 'nothing'": 1,
  "editing while an autosave runs > no edit made during a save is lost while the tab stays open > 'external revision with the sent value', 'edit'": 2,
  "editing while an autosave runs > no edit made during a save is lost while the tab stays open > 'external revision with the sent value', 'undo to start'": 2,
  "editing while an autosave runs > no edit made during a save is lost while the tab stays open > 'external revision with another value', 'nothing'": 1,
  "editing while an autosave runs > no edit made during a save is lost while the tab stays open > 'external revision with another value', 'edit'": 1,
  "editing while an autosave runs > no edit made during a save is lost while the tab stays open > 'external revision with another value', 'undo to start'": 1,
  "editing while an autosave runs > a tab closed during a save > offers back an edit made during a save that then failed on the network, and resends the save unchanged first": 3,
  "editing while an autosave runs > a tab closed during a save > keeps an edit made during a save the server took but whose answer was lost, when the reload opens the saved revision": 2,
  "editing while an autosave runs > a tab closed during a save > keeps an undo to start made during a save the server took but whose answer was lost, when the reload opens the saved revision": 2,
  "editing while an autosave runs > a tab closed during a save > keeps an edit made during a save when the tab closes at the first storage write after the save succeeds": 2,
  "editing while an autosave runs > a tab closed during a save > keeps a field put back to its start value during a save across two reloads and a lost retry, with a second field still to save": 3,
  "editing while an autosave runs > a tab closed during a save > keeps a pending edit that a record with an attempt and no newer edits field holds beside that attempt": 2,
  "editing while an autosave runs > a tab closed during a save > keeps a pending edit stored beside an attempt in main's shape across a failed retry and a second reload": 3,
  "editing while an autosave runs > a tab closed during a save > offers an edit back and saves it when the tab closed while its save attempt waited for the workspace lock another tab held (#364)": 1,
  "editing while an autosave runs > a tab closed during a save > offers back an edit typed while the clear of an already applied record waited for the workspace lock (#373)": 1,
  "editing while an autosave runs > a tab closed during a save > offers back an edit typed while the snapshot after a recovery choice waited for the workspace lock (#373)": 1,
  "editing while an autosave runs > a tab closed during a save > leaves another tab's record and its newer edit alone when this tab's save succeeds": 2,
  "editing while an autosave runs > a tab closed during a save > recovers a record with an attempt and no newer edits list, and resends that attempt unchanged": 1,
};
const saveCountsRecorded = true;

function standInRevisionsRoute(workspaceId: string, { hold = true } = {}) {
  let stored = { revision: 4, definition: referenceSiteDefinition };
  const receipts = new Map<string, Response>();
  const saves: HeldSave[] = [];
  currentRouteSaves = () => saves.length;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    const body =
      typeof init?.body === "string"
        ? (JSON.parse(init.body) as Record<string, unknown>)
        : {};
    if (
      init?.method !== "POST" ||
      !url.endsWith("/api/foundry-cms/revisions") ||
      "operation" in body
    ) {
      return Response.json({ publication: null });
    }
    const key = new Headers(init.headers).get("idempotency-key") ?? "";
    const outcome = await new Promise<SaveOutcome>((finish) => {
      saves.push({
        key,
        body: body as unknown as SaveBody,
        raw: typeof init.body === "string" ? init.body : "",
        finish,
      });
      if (!hold) finish("ok");
    });
    if (outcome === "network") {
      throw new TypeError("Failed to fetch");
    }
    if (outcome === "stale") {
      return Response.json({ error: "revision_stale" }, { status: 409 });
    }
    if (outcome === "acknowledged stale") {
      // The server stores the save, then says the deployment cannot render it.
      const save = body as unknown as SaveBody;
      stored = {
        revision: stored.revision + 1,
        definition: applySave(stored.definition, save),
      };
      return Response.json(
        { error: "revision_stale", acknowledgedRevision: stored.revision },
        { status: 409 },
      );
    }
    if (outcome === "invalid") {
      return Response.json(
        { fields: { [siteNamePath]: "Enter a shorter name." } },
        { status: 422 },
      );
    }
    if (outcome === "key conflict") {
      return Response.json(
        { error: "idempotency_key_conflict" },
        { status: 409 },
      );
    }
    const receipt = receipts.get(key);
    if (receipt !== undefined) {
      return receipt.clone();
    }
    if (outcome === "lost") {
      const save = body as unknown as SaveBody;
      stored = {
        revision: stored.revision + 1,
        definition: applySave(stored.definition, save),
      };
      receipts.set(
        key,
        Response.json({
          ...revisionRecord(workspaceId, stored.revision, stored.definition),
          previewUrl: `/preview/autosave/${stored.revision}`,
        }),
      );
      throw new TypeError("Failed to fetch");
    }
    const save = body as unknown as SaveBody;
    if (outcome === "conflict" || save.baseRevision !== stored.revision) {
      return Response.json({ error: "revision_conflict" }, { status: 409 });
    }
    stored = {
      revision: stored.revision + 1,
      definition: applySave(stored.definition, save),
    };
    const answer = Response.json({
      ...revisionRecord(workspaceId, stored.revision, stored.definition),
      previewUrl: `/preview/autosave/${stored.revision}`,
    });
    receipts.set(key, answer.clone());
    return answer;
  });
  return {
    saves,
    stored: () => stored,
    /** Stores a revision saved somewhere else, such as another editor. */
    storeElsewhere(definition: SiteDefinition) {
      stored = { revision: stored.revision + 1, definition };
      return stored;
    },
  };
}

async function waitFor(
  condition: () => boolean,
  failure: string,
  attempts = 300,
): Promise<void> {
  for (let index = 0; index < attempts; index += 1) {
    if (condition()) return;
    await new Promise((resolve) => window.setTimeout(resolve, 10));
  }
  throw new Error(failure);
}

/** Waits long enough that a save which was going to start would have. */
async function quietPeriod(): Promise<void> {
  await new Promise((resolve) => window.setTimeout(resolve, 600));
}

type MountOptions = Readonly<{
  design: boolean;
  /** The revision the page loads. Revision 4, the start draft, by default. */
  initial?: Readonly<{ revision: number; definition: SiteDefinition }>;
  /** A fresh workspace opened to carry edits from a stale one. */
  staleRecovery?: Readonly<{ id: string; sourceWorkspaceId: string }>;
}>;

function mountEditor(
  workspaceId: string,
  {
    design,
    initial = { revision: 4, definition: referenceSiteDefinition },
    staleRecovery,
  }: MountOptions,
) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const initialRevision = revisionRecord(
    workspaceId,
    initial.revision,
    initial.definition,
  );
  const render = (head = initialRevision) =>
    root.render(
      createElement(ContentEditor, {
        csrfToken: "csrf-autosave",
        initialRevision: initialRevision as never,
        initialPreviewUrl: "/preview/autosave",
        activeWorkspaceUrl: `/dash/design?workspace=${workspaceId}`,
        revisionHead: head as never,
        revisionHeadPreviewUrl: `/preview/autosave/${head.revision}`,
        ...(staleRecovery === undefined ? {} : { staleRecovery }),
        ...(design
          ? {
              heading: "Design",
              fieldGroups: ["Design"],
              showComposition: false,
              showDesignDestination: true,
              showPublicationHistory: false,
            }
          : {}),
      }),
    );
  flushSync(() => render());
  /** A newer revision reaches this page, as another editor's save does. */
  const setHead = (revision: number, definition: SiteDefinition) =>
    flushSync(() => render(revisionRecord(workspaceId, revision, definition)));
  return { host, root, setHead };
}

const accentInput = (host: HTMLElement, value: string) =>
  host.querySelector<HTMLInputElement>(
    `.design-option input[name="design.colour.accent"][value="${value}"]`,
  )!;

const previewAccent = (host: HTMLElement) =>
  host
    .querySelector(".design-preview .site-canvas")
    ?.getAttribute("data-colour-accent");

function accentValues(host: HTMLElement): string[] {
  return Array.from(
    host.querySelectorAll<HTMLInputElement>(
      '.design-option input[name="design.colour.accent"]',
    ),
  ).map((input) => input.value);
}

function siteNameEdit(body: SaveBody): unknown {
  return body.edits.find((edit) => edit.path === siteNamePath)?.value;
}

function accentEdit(body: SaveBody): unknown {
  return body.edits.find((edit) => edit.path === "design.colour.accent")?.value;
}

const savedText = "All changes are saved.";
const networkMessage =
  "The save did not finish. Press Save to try again — the same change is sent, so nothing is duplicated.";
const conflictMessage =
  "This draft changed somewhere else — maybe in another tab. Reload the latest before continuing.";
const staleMessage =
  "This workspace is based on an older production version. Start a fresh workspace to edit the current site; this draft will remain preserved.";
const acknowledgedStaleMessage =
  "Revision 5 was saved, but the current deployment cannot render it. Start a fresh workspace to recover those edits; the saved revision remains preserved.";
const keyConflictMessage = "The save did not finish. Press Save to try again.";
const invalidMessage = "Review the highlighted fields.";

const siteNamePath = `${referenceSiteDefinition.site.id}.name`;
const startName = referenceSiteDefinition.site.name;
const nameA = "Name sent first";
const nameB = "Name typed during the save";
const nameX = "Name saved in another editor";

function withSiteName(name: string): SiteDefinition {
  return {
    ...referenceSiteDefinition,
    site: { ...referenceSiteDefinition.site, name },
  };
}

/** Switches the page editor to Edit and returns a getter for the site name field. */
async function siteNameField(page: HTMLElement) {
  const editButton = Array.from(
    page.querySelectorAll<HTMLButtonElement>(".mode-toggle button"),
  ).find((button) => button.textContent === "Edit")!;
  await userEvent.click(editButton);
  const field = () =>
    page.querySelector<HTMLInputElement>(
      `[data-field-path="${siteNamePath}"] input`,
    )!;
  await waitFor(() => field() !== null, "site_name_field_missing");
  return field;
}

function toolbarButton(host: HTMLElement, name: string): HTMLButtonElement {
  return Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find(
    (button) => button.textContent?.trim() === name,
  )!;
}

/** The status chip's own label, without its help text. */
function statusLabel(host: HTMLElement): string {
  return host.querySelector(".state-label")?.firstChild?.textContent ?? "";
}

/** The newest browser recovery record for a workspace, or null. */
async function storedRecord(
  workspaceId: string,
): Promise<ContentEditorOutboxRecord | null> {
  const records = await listContentEditorOutboxRecords(workspaceId);
  return records.at(-1) ?? null;
}

/**
 * Waits until browser recovery storage holds a record that meets the
 * condition, and returns it. `read` picks the record: the newest one for the
 * workspace by default.
 */
async function waitForRecord(
  workspaceId: string,
  condition: (record: ContentEditorOutboxRecord | null) => boolean,
  failure: string,
  read: (workspaceId: string) => Promise<ContentEditorOutboxRecord | null> =
    storedRecord,
): Promise<ContentEditorOutboxRecord | null> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const record = await read(workspaceId);
    if (condition(record)) return record;
    await new Promise((resolve) => window.setTimeout(resolve, 10));
  }
  throw new Error(failure);
}

function storedName(record: ContentEditorOutboxRecord | null): unknown {
  return record?.edits.find((edit) => edit.path === siteNamePath)?.value;
}

/** What the owner does while the first save runs. */
type OwnerAction = "nothing" | "edit" | "undo to start";

/**
 * Does one owner action while the first save runs. Returns the site name the
 * working draft holds after it.
 */
async function doOwnerAction(
  host: HTMLElement,
  name: () => HTMLInputElement,
  action: OwnerAction,
): Promise<string> {
  if (action === "nothing") return nameA;
  if (action === "edit") {
    await userEvent.fill(name(), nameB);
    return nameB;
  }
  await userEvent.click(toolbarButton(host, "Undo"));
  expect(name().value).toBe(startName);
  return startName;
}

describe("editing while an autosave runs", () => {
  const mounted: Array<ReturnType<typeof createRoot>> = [];
  const workspaces: string[] = [];

  async function open(workspaceId: string, design = true) {
    return (await openEditor(workspaceId, { design })).host;
  }

  async function openEditor(workspaceId: string, options: MountOptions) {
    await clearContentEditorOutbox(workspaceId);
    workspaces.push(workspaceId);
    return mount(workspaceId, options);
  }

  /** Opens the editor again without clearing browser recovery storage, as a reload does. */
  async function reopen(workspaceId: string, design = true) {
    return (await mount(workspaceId, { design })).host;
  }

  async function mount(workspaceId: string, options: MountOptions) {
    const editor = mountEditor(workspaceId, options);
    mounted.push(editor.root);
    await waitFor(
      () =>
        editor.host.querySelector(
          options.design
            ? ".design-option input:not([disabled])"
            : ".mode-toggle button",
        ) !== null,
      "editor_not_ready",
    );
    return editor;
  }

  afterEach(async (context) => {
    const saves = currentRouteSaves;
    currentRouteSaves = null;
    try {
      if (saves !== null) {
        await checkSaveCount(context.task, expectedSaves, saveCountsRecorded, saves);
      }
    } finally {
      await cleanUp();
    }
  });

  async function cleanUp() {
    for (const root of mounted.splice(0)) {
      flushSync(() => root.unmount());
    }
    vi.restoreAllMocks();
    document.body.replaceChildren();
    for (const key of Object.keys(window.localStorage)) {
      if (key.includes("workspace_kept_")) window.localStorage.removeItem(key);
    }
    for (const workspaceId of workspaces.splice(0)) {
      await clearContentEditorOutbox(workspaceId);
    }
  }

  it("keeps a design choice made during a save and sends it next, on the new revision", async () => {
    const route = standInRevisionsRoute("workspace_autosave_design");
    const host = await open("workspace_autosave_design");
    const [first, second] = accentValues(host).filter(
      (value) => value !== referenceSiteDefinition.design.colour.accent,
    );

    await userEvent.click(accentInput(host, first!));
    await waitFor(() => route.saves.length === 1, "first_save_not_sent");
    await userEvent.click(accentInput(host, second!));
    expect(previewAccent(host)).toBe(second);

    route.saves[0]!.finish("ok");
    await waitFor(() => route.saves.length === 2, "second_save_not_sent");
    // The save's answer did not put the older choice back on screen.
    expect(previewAccent(host)).toBe(second);
    expect(accentEdit(route.saves[1]!.body)).toBe(second);
    expect(route.saves[1]!.body.baseRevision).toBe(5);
    expect(route.saves[1]!.key).not.toBe(route.saves[0]!.key);

    route.saves[1]!.finish("ok");
    await waitFor(
      () => host.textContent?.includes(savedText) === true,
      "draft_not_saved",
    );
    expect(host.textContent).not.toContain(conflictMessage);
    expect(route.stored().revision).toBe(6);
    expect(route.stored().definition.design.colour.accent).toBe(second);
  });

  it("keeps the choice and resends the running save under its own key when the save fails on the network", async () => {
    const route = standInRevisionsRoute("workspace_autosave_network");
    const host = await open("workspace_autosave_network");
    const [first, second] = accentValues(host).filter(
      (value) => value !== referenceSiteDefinition.design.colour.accent,
    );

    await userEvent.click(accentInput(host, first!));
    await waitFor(() => route.saves.length === 1, "first_save_not_sent");
    await userEvent.click(accentInput(host, second!));
    route.saves[0]!.finish("network");

    await waitFor(
      () => host.textContent?.includes(networkMessage) === true,
      "network_message_not_shown",
    );
    expect(previewAccent(host)).toBe(second);

    // The edit did not cancel or re-key the attempt that was running: the
    // retry sends that same attempt, so a server that stored it already
    // answers from its receipt and nothing is saved twice.
    await waitFor(() => route.saves.length === 2, "retry_not_sent");
    expect(route.saves[1]!.key).toBe(route.saves[0]!.key);
    expect(route.saves[1]!.body).toEqual(route.saves[0]!.body);
    route.saves[1]!.finish("ok");

    // Then the newer choice is sent on the revision that save returned.
    await waitFor(() => route.saves.length === 3, "newer_choice_not_sent");
    expect(accentEdit(route.saves[2]!.body)).toBe(second);
    expect(route.saves[2]!.body.baseRevision).toBe(5);
    route.saves[2]!.finish("ok");
    await waitFor(
      () => host.textContent?.includes(savedText) === true,
      "draft_not_saved",
    );
    expect(previewAccent(host)).toBe(second);
    expect(route.stored().definition.design.colour.accent).toBe(second);
  });

  it("undoes a choice made during a save, and redoes it", async () => {
    const route = standInRevisionsRoute("workspace_autosave_undo");
    const host = await open("workspace_autosave_undo");
    const [first, second] = accentValues(host).filter(
      (value) => value !== referenceSiteDefinition.design.colour.accent,
    );
    const toolbarButton = (name: string) =>
      Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find(
        (button) => button.textContent?.trim() === name,
      )!;

    await userEvent.click(accentInput(host, first!));
    await waitFor(() => route.saves.length === 1, "first_save_not_sent");
    await userEvent.click(accentInput(host, second!));
    await userEvent.click(toolbarButton("Undo"));
    expect(previewAccent(host)).toBe(first);

    route.saves[0]!.finish("ok");
    await waitFor(
      () => host.textContent?.includes(savedText) === true,
      "draft_not_saved",
    );
    await quietPeriod();
    // Undo went back to exactly what the save sent, so nothing is left to send.
    expect(route.saves).toHaveLength(1);

    await userEvent.click(toolbarButton("Redo"));
    expect(previewAccent(host)).toBe(second);
    await waitFor(() => route.saves.length === 2, "redo_not_sent");
    expect(accentEdit(route.saves[1]!.body)).toBe(second);
    expect(route.saves[1]!.body.baseRevision).toBe(5);
  });

  it("keeps a page field typed during a save", async () => {
    const route = standInRevisionsRoute("workspace_autosave_field");
    const host = await open("workspace_autosave_field", false);
    const editButton = Array.from(
      host.querySelectorAll<HTMLButtonElement>(".mode-toggle button"),
    ).find((button) => button.textContent === "Edit")!;
    await userEvent.click(editButton);
    const siteName = () =>
      host.querySelector<HTMLInputElement>(
        `[data-field-path="${referenceSiteDefinition.site.id}.name"] input`,
      )!;
    await waitFor(() => siteName() !== null, "site_name_field_missing");

    await userEvent.fill(siteName(), "Name sent first");
    await waitFor(() => route.saves.length === 1, "first_save_not_sent");
    expect(siteName().disabled).toBe(false);
    await userEvent.fill(siteName(), "Name typed during the save");

    route.saves[0]!.finish("ok");
    await waitFor(() => route.saves.length === 2, "second_save_not_sent");
    expect(siteName().value).toBe("Name typed during the save");
    expect(route.saves[1]!.body.baseRevision).toBe(5);
    expect(route.saves[1]!.body.edits).toContainEqual(
      expect.objectContaining({
        path: `${referenceSiteDefinition.site.id}.name`,
        value: "Name typed during the save",
      }),
    );
  });

  it("keeps a section added on the canvas during a save", async () => {
    const route = standInRevisionsRoute("workspace_autosave_canvas");
    const host = await open("workspace_autosave_canvas", false);
    const editButton = Array.from(
      host.querySelectorAll<HTMLButtonElement>(".mode-toggle button"),
    ).find((button) => button.textContent === "Edit")!;
    await userEvent.click(editButton);
    await waitFor(
      () => host.querySelector(".visual-component-editor") !== null,
      "canvas_not_ready",
    );
    const siteName = host.querySelector<HTMLInputElement>(
      `[data-field-path="${referenceSiteDefinition.site.id}.name"] input`,
    )!;

    await userEvent.fill(siteName, "Name sent first");
    await waitFor(() => route.saves.length === 1, "first_save_not_sent");
    host.querySelector<HTMLElement>(".add-section-menu summary")!.click();
    await waitFor(
      () => host.querySelector(".add-section-menu button") !== null,
      "add_section_menu_closed",
    );
    const addStory = Array.from(
      host.querySelectorAll<HTMLButtonElement>(".add-section-menu button"),
    ).find((button) => button.textContent === "Image and copy story")!;
    expect(addStory.disabled).toBe(false);
    addStory.click();

    route.saves[0]!.finish("ok");
    await waitFor(() => route.saves.length === 2, "canvas_change_not_sent");
    expect(route.saves[1]!.body.baseRevision).toBe(5);
    route.saves[1]!.finish("ok");
    await waitFor(
      () => host.textContent?.includes(savedText) === true,
      "draft_not_saved",
    );
    expect(
      homePage(route.stored().definition).sections.filter(
        (section) =>
          section.type === "registered" &&
          section.component === "imageCopyStory",
      ),
    ).toHaveLength(1);
    expect(route.stored().definition.site.name).toBe("Name sent first");
  });

  it("keeps a choice made in the same moment the autosave starts", async () => {
    const route = standInRevisionsRoute("workspace_autosave_same_moment", {
      hold: false,
    });
    const host = await open("workspace_autosave_same_moment");
    const [first, second] = accentValues(host).filter(
      (value) => value !== referenceSiteDefinition.design.colour.accent,
    );
    // The owner's click arrives in the same task that starts the autosave,
    // before the page has drawn again. That is the moment #326 lost it: the
    // control still looked ready, and the editor refused the edit with no
    // message.
    // Autosave waits 250 ms after an edit (`useContentEditorAutosave`).
    const realSetTimeout = window.setTimeout.bind(window);
    let armed = false;
    vi.spyOn(window, "setTimeout").mockImplementation(((
      callback: () => void,
      delay?: number,
    ) =>
      realSetTimeout(() => {
        callback();
        if (armed && delay === 250) {
          armed = false;
          accentInput(host, second!).click();
        }
      }, delay)) as typeof window.setTimeout);

    armed = true;
    accentInput(host, first!).click();
    await waitFor(() => !armed, "autosave_did_not_start");
    // The request leaves after the attempt is written to browser recovery storage.
    await waitFor(() => route.saves.length === 1, "first_save_not_sent");
    expect(accentEdit(route.saves[0]!.body)).toBe(first);
    expect(previewAccent(host)).toBe(second);
    await waitFor(() => route.saves.length === 2, "second_choice_not_sent");
    expect(accentEdit(route.saves[1]!.body)).toBe(second);
    expect(route.saves[1]!.body.baseRevision).toBe(5);
  });

  it("keeps a choice made during a failed save when the page reloads before the retry lands", async () => {
    const route = standInRevisionsRoute("workspace_autosave_reload");
    const host = await open("workspace_autosave_reload");
    const [first, second] = accentValues(host).filter(
      (value) => value !== referenceSiteDefinition.design.colour.accent,
    );

    await userEvent.click(accentInput(host, first!));
    await waitFor(() => route.saves.length === 1, "first_save_not_sent");
    await userEvent.click(accentInput(host, second!));
    route.saves[0]!.finish("network");
    // The retry sends the first save's attempt again. Browser recovery storage now
    // holds that attempt next to the newer choice.
    await waitFor(() => route.saves.length === 2, "retry_not_sent");
    expect(route.saves[1]!.key).toBe(route.saves[0]!.key);

    // The page reloads before the retry lands.
    const [before] = mounted.splice(0);
    flushSync(() => before!.unmount());
    document.body.replaceChildren();
    const reloaded = await reopen("workspace_autosave_reload");
    await waitFor(
      () => previewAccent(reloaded) === second,
      "recovered_choice_not_shown",
    );

    // The reloaded editor sends the stored attempt under its own key, and the
    // server stores the first choice from it.
    await waitFor(() => route.saves.length === 3, "restored_attempt_not_sent");
    expect(route.saves[2]!.key).toBe(route.saves[0]!.key);
    expect(route.saves[2]!.body).toEqual(route.saves[0]!.body);
    route.saves[2]!.finish("ok");

    // The newer choice is still on screen, still to be saved, and is sent on
    // the revision that save returned.
    await waitFor(() => route.saves.length === 4, "newer_choice_not_sent");
    expect(previewAccent(reloaded)).toBe(second);
    expect(accentEdit(route.saves[3]!.body)).toBe(second);
    expect(route.saves[3]!.body.baseRevision).toBe(5);
    route.saves[3]!.finish("ok");
    await waitFor(
      () => reloaded.textContent?.includes(savedText) === true,
      "draft_not_saved",
    );
    expect(route.stored().definition.design.colour.accent).toBe(second);
  }, 60_000);

  describe("no edit made during a save is lost while the tab stays open", () => {
    const outcomes = [
      ["success", "ok"],
      ["lost answer", "lost"],
      ["conflict", "conflict"],
      ["stale", "stale"],
      ["acknowledged stale", "acknowledged stale"],
      ["idempotency_key_conflict", "key conflict"],
      ["422", "invalid"],
      ["network failure", "network"],
      ["external revision with the sent value", "external sent"],
      ["external revision with another value", "external other"],
    ] as const;
    // "nothing" shows each outcome is the same as before #326.
    const actions = ["nothing", "edit", "undo to start"] as const;
    const cases = outcomes.flatMap(([row, outcome]) =>
      actions.map((action) => ({ row, outcome, action })),
    );

    /** Answers every save from `from` on, until the editor says Saved. */
    async function answerEverySave(
      route: ReturnType<typeof standInRevisionsRoute>,
      host: HTMLElement,
      from: number,
    ) {
      await waitFor(() => {
        for (const save of route.saves.slice(from)) save.finish("ok");
        return statusLabel(host) === "Saved";
      }, "draft_not_saved");
    }

    it.each(cases)("$row, $action", async ({ row, outcome, action }) => {
      const workspaceId = `workspace_kept_${row}_${action}`.replace(
        /\W+/g,
        "_",
      );
      const route = standInRevisionsRoute(workspaceId);
      const editor = await openEditor(workspaceId, { design: false });
      const host = editor.host;
      const name = await siteNameField(host);
      await userEvent.fill(name(), nameA);
      await waitFor(() => route.saves.length === 1, "first_save_not_sent");
      const finalName = await doOwnerAction(host, name, action);
      expect(statusLabel(host)).toBe("Saving…");

      if (outcome === "external sent" || outcome === "external other") {
        // Another editor of this workspace saves revision 5 while this save
        // runs, so this save is refused as out of date when it ends. That
        // refusal is a late answer: the editor already has revision 5. It is
        // dropped and adds no message (#456).
        const elsewhere = route.storeElsewhere(
          withSiteName(outcome === "external sent" ? nameA : nameX),
        );
        editor.setHead(elsewhere.revision, elsewhere.definition);
        expect(name().value).toBe(finalName);
        route.saves[0]!.finish("ok");
        const sendsAgain = outcome === "external sent" && action !== "nothing";
        if (outcome === "external sent") {
          // Revision 5 holds the value this save sent, so nothing conflicts.
          if (sendsAgain) {
            // The owner's later value is sent next, on revision 5.
            await waitFor(
              () => route.saves.length === 2,
              "edit_not_sent_on_the_newer_revision",
            );
            expect(route.saves[1]!.body.baseRevision).toBe(5);
            expect(siteNameEdit(route.saves[1]!.body)).toBe(finalName);
          } else {
            await waitFor(() => statusLabel(host) === "Saved", "draft_not_saved");
            await quietPeriod();
          }
          expect(statusLabel(host)).not.toBe("Out of date");
        } else {
          // Revision 5 holds another value: the editor stops at a conflict.
          await waitFor(
            () => statusLabel(host) === "Out of date",
            "conflict_not_shown",
          );
          expect(
            host.querySelector(".editor-publication-note")?.textContent,
          ).toBe("Something you have not saved was changed elsewhere.");
          expect(toolbarButton(host, "Reload latest")).toBeDefined();
          expect(name().disabled || name().readOnly).toBe(true);
        }
        expect(host.textContent).not.toContain(conflictMessage);
        expect(name().value).toBe(finalName);
        // Browser recovery storage keeps the value on screen as a change
        // against revision 5, or nothing when the two are the same.
        await waitForRecord(
          workspaceId,
          (record) =>
            finalName === elsewhere.definition.site.name
              ? record === null
              : record?.baseRevision === 5 &&
                storedName(record) === finalName,
          "edit_not_stored_against_the_newer_revision",
        );
        expect(route.saves).toHaveLength(sendsAgain ? 2 : 1);
        return;
      }

      route.saves[0]!.finish(outcome);

      if (outcome === "ok") {
        if (action === "nothing") {
          await waitFor(() => statusLabel(host) === "Saved", "draft_not_saved");
          await quietPeriod();
          expect(route.saves).toHaveLength(1);
          expect(route.stored().definition.site.name).toBe(nameA);
          return;
        }
        // The edit is sent next, on the revision the save returned.
        await waitFor(() => route.saves.length === 2, "edit_not_sent_next");
        expect(route.saves[1]!.body.baseRevision).toBe(5);
        await answerEverySave(route, host, 1);
        expect(route.stored().definition.site.name).toBe(finalName);
        return;
      }
      if (outcome === "lost" || outcome === "network") {
        if (action === "nothing") {
          // As before #326, the owner presses Save to send it again.
          await waitFor(
            () => host.textContent?.includes(networkMessage) === true,
            "network_message_not_shown",
          );
          await userEvent.click(toolbarButton(host, "Save"));
        }
        // The kept save goes again under its key, then the edit on 5.
        await waitFor(() => route.saves.length === 2, "save_not_sent_again");
        expect(route.saves[1]!.key).toBe(route.saves[0]!.key);
        expect(route.saves[1]!.body).toEqual(route.saves[0]!.body);
        route.saves[1]!.finish("ok");
        if (action === "nothing") {
          await waitFor(() => statusLabel(host) === "Saved", "draft_not_saved");
          await quietPeriod();
          expect(route.saves).toHaveLength(2);
          expect(route.stored().definition.site.name).toBe(nameA);
          return;
        }
        await waitFor(() => route.saves.length === 3, "edit_not_sent_next");
        expect(route.saves[2]!.body.baseRevision).toBe(5);
        await answerEverySave(route, host, 2);
        expect(host.textContent).not.toContain(conflictMessage);
        expect(route.stored().definition.site.name).toBe(finalName);
        return;
      }
      if (outcome === "conflict" || outcome === "stale") {
        await waitFor(
          () =>
            host.textContent?.includes(
              outcome === "conflict" ? conflictMessage : staleMessage,
            ) === true,
          "out_of_date_message_not_shown",
        );
        // The save was not applied. The edit is on screen, and storage holds
        // it as a change against revision 4.
        expect(name().value).toBe(finalName);
        await waitForRecord(
          workspaceId,
          (record) =>
            finalName === startName
              ? record === null
              : record?.baseRevision === 4 && storedName(record) === finalName,
          "edit_not_stored",
        );
        expect(route.stored().definition.site.name).toBe(startName);
        return;
      }
      if (outcome === "acknowledged stale") {
        // The server stored the save as revision 5, but this deployment
        // cannot render it, so the owner starts a fresh workspace from
        // production. Browser recovery storage keeps every change against the draft
        // the save started from, as before #326, so the fresh workspace gets
        // the sent edit and any edit made during the save.
        await waitFor(
          () => host.textContent?.includes(acknowledgedStaleMessage) === true,
          "acknowledged_stale_message_not_shown",
        );
        expect(route.stored().definition.site.name).toBe(nameA);
        expect(name().value).toBe(finalName);
        const record = await waitForRecord(
          workspaceId,
          (candidate) =>
            finalName === startName
              ? candidate === null
              : storedName(candidate) === finalName,
          "edit_not_kept_for_the_fresh_workspace",
        );
        if (record !== null) {
          expect(
            record.edits.find((edit) => edit.path === siteNamePath)?.baseValue,
          ).toBe(startName);
        }
        // The owner starts a fresh workspace. The stand-in route does not
        // create one, so the page stays here after it writes the edits it
        // carries; the fresh workspace is then opened on production.
        await userEvent.click(toolbarButton(host, "Start a fresh draft"));
        const recoveryPrefix = `foundry-cms:stale-edit-recovery:${workspaceId}:`;
        let recoveryKey: string | undefined;
        await waitFor(() => {
          recoveryKey = Object.keys(window.localStorage).find((key) =>
            key.startsWith(recoveryPrefix),
          );
          return recoveryKey !== undefined;
        }, "edits_not_carried_to_a_fresh_workspace");
        const freshWorkspaceId = `${workspaceId}_fresh`;
        const fresh = await openEditor(freshWorkspaceId, {
          design: false,
          initial: { revision: 1, definition: referenceSiteDefinition },
          staleRecovery: {
            id: recoveryKey!.slice(recoveryPrefix.length),
            sourceWorkspaceId: workspaceId,
          },
        });
        const freshName = await siteNameField(fresh.host);
        await waitFor(
          () => freshName().value === finalName,
          "fresh_workspace_does_not_hold_the_owner_value",
        );
        return;
      }
      // idempotency_key_conflict and 422: the save was not applied.
      await waitFor(
        () =>
          host.textContent?.includes(
            outcome === "key conflict" ? keyConflictMessage : invalidMessage,
          ) === true,
        "known_failure_message_not_shown",
      );
      expect(name().value).toBe(finalName);
      if (action === "nothing") {
        // As before #326: the edit stays, and storage keeps it.
        await quietPeriod();
        expect(route.saves).toHaveLength(1);
        await waitForRecord(
          workspaceId,
          (record) => storedName(record) === nameA,
          "sent_edit_not_stored",
        );
        return;
      }
      if (finalName === startName) {
        // Nothing is left to save, and the server never took the save.
        await quietPeriod();
        expect(route.saves).toHaveLength(1);
        expect(route.stored().definition.site.name).toBe(startName);
        return;
      }
      // The edit goes in a new save, under a new key.
      await waitFor(() => route.saves.length === 2, "edit_not_sent_next");
      expect(route.saves[1]!.key).not.toBe(route.saves[0]!.key);
      await answerEverySave(route, host, 1);
      expect(route.stored().definition.site.name).toBe(finalName);
    });
  });

  /**
   * #335: the tab closes while a save runs, or just after it ends. A closed
   * tab runs no more code, so the only copy of an edit made during the save is
   * the one in browser recovery storage. These tests close the tab by
   * unmounting the editor, then reload it on the revision the server holds.
   */
  describe("a tab closed during a save", () => {
    const pageTitlePath = `${homePage(referenceSiteDefinition).id}.title`;
    const startTitle = homePage(referenceSiteDefinition).title;
    const titleA = "Title sent first";

    /** Closes every open editor, as closing the tab does. */
    function closeTab() {
      for (const root of mounted.splice(0)) {
        flushSync(() => root.unmount());
      }
      document.body.replaceChildren();
    }

    async function reload(
      workspaceId: string,
      initial?: Readonly<{ revision: number; definition: SiteDefinition }>,
    ) {
      return mount(workspaceId, {
        design: false,
        ...(initial === undefined ? {} : { initial }),
      });
    }

    /**
     * The value browser recovery storage holds for a path: the newer edit
     * made after the attempt started, else the attempt's own edit.
     */
    function recordedValue(
      record: ContentEditorOutboxRecord | null,
      path: string,
    ): unknown {
      const newer = record?.newerEdits?.find((edit) => edit.path === path);
      return newer !== undefined
        ? newer.value
        : record?.edits.find((edit) => edit.path === path)?.value;
    }

    function valueSent(body: SaveBody, path: string): unknown {
      return body.edits.find((edit) => edit.path === path)?.value;
    }

    function textField(host: HTMLElement, path: string) {
      return () =>
        host.querySelector<HTMLInputElement>(
          `[data-field-path="${path}"] input`,
        )!;
    }

    it("offers back an edit made during a save that then failed on the network, and resends the save unchanged first", async () => {
      const workspaceId = "workspace_closed_network";
      const route = standInRevisionsRoute(workspaceId);
      const editor = await openEditor(workspaceId, { design: false });
      const name = await siteNameField(editor.host);
      await userEvent.fill(name(), nameA);
      await waitFor(() => route.saves.length === 1, "first_save_not_sent");
      await userEvent.fill(name(), nameB);
      // The newer edit is stored beside the running attempt while it runs.
      await waitForRecord(
        workspaceId,
        (record) =>
          record?.attempt?.idempotencyKey === route.saves[0]!.key &&
          recordedValue(record, siteNamePath) === nameB,
        "edit_made_during_the_save_not_stored",
      );

      closeTab();
      route.saves[0]!.finish("network");

      const reloaded = await reload(workspaceId);
      const reloadedName = await siteNameField(reloaded.host);
      await waitFor(
        () => reloadedName().value === nameB,
        "edit_made_during_the_save_not_offered_back",
      );
      // The stored attempt goes first, with its own key and the same bytes.
      await waitFor(() => route.saves.length === 2, "stored_attempt_not_sent");
      expect(route.saves[1]!.key).toBe(route.saves[0]!.key);
      expect(route.saves[1]!.raw).toBe(route.saves[0]!.raw);
      route.saves[1]!.finish("ok");
      // The newer edit goes in a later save, on the revision it returned.
      await waitFor(() => route.saves.length === 3, "newer_edit_not_sent");
      expect(route.saves[2]!.key).not.toBe(route.saves[0]!.key);
      expect(route.saves[2]!.body.baseRevision).toBe(5);
      expect(valueSent(route.saves[2]!.body, siteNamePath)).toBe(nameB);
      route.saves[2]!.finish("ok");
      await waitFor(
        () => statusLabel(reloaded.host) === "Saved",
        "draft_not_saved",
      );
      expect(route.stored().definition.site.name).toBe(nameB);
    }, 60_000);

    it.each(["edit", "undo to start"] as const)(
      "keeps an %s made during a save the server took but whose answer was lost, when the reload opens the saved revision",
      async (action) => {
        const workspaceId = `workspace_closed_lost_${action}`.replace(
          /\W+/g,
          "_",
        );
        const route = standInRevisionsRoute(workspaceId);
        const editor = await openEditor(workspaceId, { design: false });
        const name = await siteNameField(editor.host);
        await userEvent.fill(name(), nameA);
        await waitFor(() => route.saves.length === 1, "first_save_not_sent");
        const finalName = await doOwnerAction(editor.host, name, action);
        await waitForRecord(
          workspaceId,
          (record) =>
            record?.attempt !== undefined &&
            recordedValue(record, siteNamePath) === finalName,
          "change_made_during_the_save_not_stored",
        );

        closeTab();
        // The server stores the save as revision 5. Its answer is lost.
        route.saves[0]!.finish("lost");
        await waitFor(
          () => route.stored().revision === 5,
          "server_did_not_store",
        );

        const reloaded = await reload(workspaceId, route.stored());
        const reloadedName = await siteNameField(reloaded.host);
        await waitFor(
          () => reloadedName().value === finalName,
          "change_made_during_the_save_lost",
        );
        expect(reloaded.host.textContent).not.toContain("overlap newer values");
        // The server already holds the attempt, so only the newer change is
        // sent, under a new key, on revision 5.
        await waitFor(() => route.saves.length === 2, "newer_change_not_sent");
        expect(route.saves[1]!.key).not.toBe(route.saves[0]!.key);
        expect(route.saves[1]!.body.baseRevision).toBe(5);
        expect(valueSent(route.saves[1]!.body, siteNamePath)).toBe(finalName);
        route.saves[1]!.finish("ok");
        await waitFor(
          () => statusLabel(reloaded.host) === "Saved",
          "draft_not_saved",
        );
        expect(route.stored().definition.site.name).toBe(finalName);
      },
      60_000,
    );

    it("keeps an edit made during a save when the tab closes at the first storage write after the save succeeds", async () => {
      const workspaceId = "workspace_closed_on_success";
      const route = standInRevisionsRoute(workspaceId);
      const editor = await openEditor(workspaceId, { design: false });
      const name = await siteNameField(editor.host);
      await userEvent.fill(name(), nameA);
      await waitFor(() => route.saves.length === 1, "first_save_not_sent");
      await userEvent.fill(name(), nameB);
      await waitForRecord(
        workspaceId,
        (record) => recordedValue(record, siteNamePath) === nameB,
        "edit_made_during_the_save_not_stored",
      );

      // The tab closes at the first write to browser recovery storage after
      // the answer arrives. The write itself still lands.
      let answered = false;
      let closedAt: "put" | "delete" | undefined;
      const closeOnFirstWrite = (operation: "put" | "delete") => {
        if (answered && closedAt === undefined) {
          closedAt = operation;
          closeTab();
        }
      };
      const put = IDBObjectStore.prototype.put;
      const remove = IDBObjectStore.prototype.delete;
      const putSpy = vi
        .spyOn(IDBObjectStore.prototype, "put")
        .mockImplementation(function (
          this: IDBObjectStore,
          ...args: Parameters<IDBObjectStore["put"]>
        ) {
          if (this.name === "workspace-outbox") closeOnFirstWrite("put");
          return put.apply(this, args);
        });
      const deleteSpy = vi
        .spyOn(IDBObjectStore.prototype, "delete")
        .mockImplementation(function (
          this: IDBObjectStore,
          ...args: Parameters<IDBObjectStore["delete"]>
        ) {
          if (this.name === "workspace-outbox") closeOnFirstWrite("delete");
          return remove.apply(this, args);
        });
      answered = true;
      route.saves[0]!.finish("ok");
      await waitFor(
        () => closedAt !== undefined,
        "no_storage_write_after_the_answer",
      );
      putSpy.mockRestore();
      deleteSpy.mockRestore();
      expect(route.stored().revision).toBe(5);

      const reloaded = await reload(workspaceId, route.stored());
      const reloadedName = await siteNameField(reloaded.host);
      await waitFor(
        () => reloadedName().value === nameB,
        "edit_made_during_the_save_lost_on_success",
      );
      await waitFor(() => route.saves.length === 2, "newer_edit_not_sent");
      expect(route.saves[1]!.body.baseRevision).toBe(5);
      expect(valueSent(route.saves[1]!.body, siteNamePath)).toBe(nameB);
    }, 60_000);

    it("keeps a field put back to its start value during a save across two reloads and a lost retry, with a second field still to save", async () => {
      const workspaceId = "workspace_closed_two_fields";
      const route = standInRevisionsRoute(workspaceId);
      // Two unsaved fields from before, in main's record shape: X is the
      // site name and Y is the home page title. The editor sends both in one
      // save.
      await clearContentEditorOutbox(workspaceId);
      workspaces.push(workspaceId);
      await writeContentEditorOutbox({
        workspaceId,
        baseRevision: 4,
        edits: [
          { path: siteNamePath, baseValue: startName, value: nameA },
          { path: pageTitlePath, baseValue: startTitle, value: titleA },
        ],
      });
      const first = await reload(workspaceId);
      const name = await siteNameField(first.host);
      await waitFor(() => route.saves.length === 1, "first_save_not_sent");
      expect(valueSent(route.saves[0]!.body, siteNamePath)).toBe(nameA);
      expect(valueSent(route.saves[0]!.body, pageTitlePath)).toBe(titleA);

      // X goes back to its start value while the save runs. The save fails
      // on the network, and the page reloads.
      await userEvent.fill(name(), startName);
      route.saves[0]!.finish("network");
      await waitFor(
        () => first.host.textContent?.includes(networkMessage) === true,
        "network_message_not_shown",
      );
      await waitForRecord(
        workspaceId,
        (record) =>
          record?.attempt?.idempotencyKey === route.saves[0]!.key &&
          recordedValue(record, siteNamePath) === startName &&
          recordedValue(record, pageTitlePath) === titleA,
        "start_value_not_stored_with_the_attempt",
      );
      closeTab();

      // Counted before the reload: the restored attempt can leave while the
      // page is still drawing its fields.
      const sentBefore = route.saves.length;
      const second = await reload(workspaceId);
      const secondName = await siteNameField(second.host);
      const secondTitle = textField(second.host, pageTitlePath);
      await waitFor(
        () =>
          secondName().value === startName && secondTitle().value === titleA,
        "first_reload_lost_a_field",
      );
      // The restored attempt goes again, unchanged. Its answer is lost too,
      // and the tab closes.
      await waitFor(
        () =>
          route.saves
            .slice(sentBefore)
            .some((save) => save.key === route.saves[0]!.key),
        "restored_attempt_not_sent",
      );
      const retry = route.saves.at(-1)!;
      expect(retry.key).toBe(route.saves[0]!.key);
      expect(retry.raw).toBe(route.saves[0]!.raw);
      // The rewrite after the attempt restarts still holds X's start value.
      await waitForRecord(
        workspaceId,
        (record) => recordedValue(record, siteNamePath) === startName,
        "start_value_dropped_by_the_retry",
      );
      closeTab();
      retry.finish("lost");
      await waitFor(
        () => route.stored().revision === 5,
        "server_did_not_store",
      );

      const sentAtThird = route.saves.length;
      const third = await reload(workspaceId, route.stored());
      const thirdName = await siteNameField(third.host);
      const thirdTitle = textField(third.host, pageTitlePath);
      await waitFor(
        () => thirdName().value === startName && thirdTitle().value === titleA,
        "second_reload_lost_the_start_value",
      );
      await waitFor(
        () => route.saves.length > sentAtThird,
        "start_value_not_sent",
      );
      const next = route.saves.at(-1)!;
      expect(next.key).not.toBe(route.saves[0]!.key);
      expect(next.body.baseRevision).toBe(5);
      expect(valueSent(next.body, siteNamePath)).toBe(startName);
      next.finish("ok");
      await waitFor(
        () => statusLabel(third.host) === "Saved",
        "draft_not_saved",
      );
      expect(route.stored().definition.site.name).toBe(startName);
      expect(homePage(route.stored().definition).title).toBe(titleA);
    }, 60_000);

    it("keeps a pending edit that a record with an attempt and no newer edits field holds beside that attempt", async () => {
      // Before the newer edits field, a failed save wrote every pending edit
      // beside its attempt, also an edit the attempt does not send.
      const workspaceId = "workspace_closed_old_record_extra_edit";
      const route = standInRevisionsRoute(workspaceId);
      await clearContentEditorOutbox(workspaceId);
      workspaces.push(workspaceId);
      const body = JSON.stringify({
        workspaceId,
        schemaVersion: referenceSiteDefinition.schemaVersion,
        baseRevision: 4,
        edits: [{ path: siteNamePath, format: "plainText", value: nameA }],
      });
      const idempotencyKey = "stable-attempt-old-record-extra-0004";
      await writeContentEditorOutbox({
        workspaceId: `${workspaceId}::tab_old`,
        baseRevision: 4,
        edits: [
          { path: siteNamePath, baseValue: startName, value: nameA },
          { path: pageTitlePath, baseValue: startTitle, value: titleA },
        ],
        attempt: { body, idempotencyKey },
      });

      const reloaded = await reload(workspaceId);
      const reloadedName = await siteNameField(reloaded.host);
      const reloadedTitle = textField(reloaded.host, pageTitlePath);
      await waitFor(
        () =>
          reloadedName().value === nameA && reloadedTitle().value === titleA,
        "old_record_not_offered_back",
      );
      // The attempt goes first, unchanged.
      await waitFor(() => route.saves.length === 1, "old_attempt_not_sent");
      expect(route.saves[0]!.key).toBe(idempotencyKey);
      expect(route.saves[0]!.raw).toBe(body);
      route.saves[0]!.finish("ok");
      // The title it does not send stays on screen and goes in a later save.
      await waitFor(() => route.saves.length === 2, "pending_title_not_sent");
      expect(reloadedTitle().value).toBe(titleA);
      expect(route.saves[1]!.body.baseRevision).toBe(5);
      expect(valueSent(route.saves[1]!.body, pageTitlePath)).toBe(titleA);
      route.saves[1]!.finish("ok");
      await waitFor(
        () => statusLabel(reloaded.host) === "Saved",
        "draft_not_saved",
      );
      expect(homePage(route.stored().definition).title).toBe(titleA);
      expect(route.stored().definition.site.name).toBe(nameA);
    }, 60_000);

    it("keeps a pending edit stored beside an attempt in main's shape across a failed retry and a second reload", async () => {
      // The record holds an attempt that sends X, and an unsent edit Y. The
      // reload's retry fails, so the editor writes the record again while
      // it still does not know the draft the attempt sends. That write must
      // not mark Y as part of the attempt.
      const workspaceId = "workspace_closed_old_record_failed_retry";
      const route = standInRevisionsRoute(workspaceId);
      await clearContentEditorOutbox(workspaceId);
      workspaces.push(workspaceId);
      const body = JSON.stringify({
        workspaceId,
        schemaVersion: referenceSiteDefinition.schemaVersion,
        baseRevision: 4,
        edits: [{ path: siteNamePath, format: "plainText", value: nameA }],
      });
      const idempotencyKey = "stable-attempt-old-record-retry-0004";
      await writeContentEditorOutbox({
        workspaceId: `${workspaceId}::tab_old`,
        baseRevision: 4,
        edits: [
          { path: siteNamePath, baseValue: startName, value: nameA },
          { path: pageTitlePath, baseValue: startTitle, value: titleA },
        ],
        attempt: { body, idempotencyKey },
      });

      const first = await reload(workspaceId);
      await waitFor(() => route.saves.length === 1, "old_attempt_not_sent");
      expect(route.saves[0]!.key).toBe(idempotencyKey);
      route.saves[0]!.finish("network");
      await waitFor(
        () => first.host.textContent?.includes(networkMessage) === true,
        "network_message_not_shown",
      );
      // The record is written again after the failure, still with Y.
      await waitForRecord(
        workspaceId,
        (record) =>
          record?.attempt?.idempotencyKey === idempotencyKey &&
          recordedValue(record, pageTitlePath) === titleA &&
          !record.workspaceId.endsWith("::tab_old"),
        "record_not_written_again_after_the_failed_retry",
      );
      closeTab();

      // A second reload on the same revision. The retry succeeds.
      const sentBefore = route.saves.length;
      const second = await reload(workspaceId);
      await siteNameField(second.host);
      const secondTitle = textField(second.host, pageTitlePath);
      await waitFor(
        () =>
          route.saves
            .slice(sentBefore)
            .some((save) => save.key === idempotencyKey),
        "old_attempt_not_sent_after_the_second_reload",
      );
      const retry = route.saves.at(-1)!;
      expect(retry.raw).toBe(body);
      await waitFor(() => secondTitle().value === titleA, "title_not_shown");
      retry.finish("ok");
      // Y stays on screen and goes in the next save, on revision 5.
      await waitFor(
        () => route.saves.length > sentBefore + 1,
        "pending_title_not_sent",
      );
      const next = route.saves.at(-1)!;
      expect(secondTitle().value).toBe(titleA);
      expect(next.body.baseRevision).toBe(5);
      expect(valueSent(next.body, pageTitlePath)).toBe(titleA);
      next.finish("ok");
      await waitFor(
        () => statusLabel(second.host) === "Saved",
        "draft_not_saved",
      );
      expect(homePage(route.stored().definition).title).toBe(titleA);
    }, 60_000);

    it("offers an edit back and saves it when the tab closed while its save attempt waited for the workspace lock another tab held (#364)", async () => {
      const workspaceId = "workspace_closed_waiting_for_lock";
      // The same lock name as createContentEditorWorkspaceCoordinator uses.
      const workspaceLock = `foundry-cms:content-editor:${workspaceId}`;
      const route = standInRevisionsRoute(workspaceId);
      const tabB = await openEditor(workspaceId, { design: false });
      const name = await siteNameField(tabB.host);

      // Tab A holds the workspace lock.
      let releaseTabA!: () => void;
      const tabAHolds = new Promise<void>((resolve) => {
        releaseTabA = resolve;
      });
      await new Promise<void>((taken) => {
        void navigator.locks.request(workspaceLock, () => {
          taken();
          return tabAHolds;
        });
      });
      // Tab B closes before it gets the lock, so a request it makes for the
      // lock from now on is never granted and its callback never runs.
      const request = LockManager.prototype.request;
      let lockRequestsFromTabB = 0;
      const lockSpy = vi
        .spyOn(LockManager.prototype, "request")
        .mockImplementation(function (
          this: LockManager,
          ...args: Parameters<LockManager["request"]>
        ) {
          if (args[0] === workspaceLock) {
            lockRequestsFromTabB += 1;
            return new Promise(() => undefined);
          }
          return (request as (...values: unknown[]) => Promise<unknown>).apply(
            this,
            args,
          );
        } as LockManager["request"]);

      try {
        // Tab B makes an edit. Its autosave starts a save attempt, and the
        // write of the attempt to the browser recovery record waits for the
        // lock. The save request is sent only after that write, so it never
        // leaves: the server save fails, and the server still holds
        // revision 4 when tab B closes.
        await userEvent.fill(name(), nameA);
        await waitFor(
          () => lockRequestsFromTabB > 0,
          "recovery_write_did_not_wait_for_the_lock",
        );
        await quietPeriod();
        expect(route.saves).toHaveLength(0);
        expect(route.stored().revision).toBe(4);
        closeTab();
      } finally {
        lockSpy.mockRestore();
        releaseTabA();
      }

      // On reload, the edit is offered back and saved.
      const reloaded = await reload(workspaceId);
      const reloadedName = await siteNameField(reloaded.host);
      await waitFor(
        () => reloadedName().value === nameA,
        "edit_lost_while_waiting_for_the_lock",
      );
      await waitFor(() => route.saves.length === 1, "recovered_edit_not_sent");
      expect(valueSent(route.saves[0]!.body, siteNamePath)).toBe(nameA);
      route.saves[0]!.finish("ok");
      await waitFor(
        () => route.stored().revision === 5,
        "recovered_edit_not_saved",
      );
    }, 60_000);

    /**
     * Holds back every request this page makes for the workspace lock, as
     * when another tab holds it. `grantNext` gives the lock to the oldest
     * waiting request, runs its write and waits until it ends. A request that
     * is never granted never runs, as for a tab that closes first.
     */
    function holdWorkspaceLock(workspaceId: string) {
      // The same lock name as createContentEditorWorkspaceCoordinator uses.
      const workspaceLock = `foundry-cms:content-editor:${workspaceId}`;
      const request = LockManager.prototype.request;
      const waiting: Array<() => Promise<void>> = [];
      const lockSpy = vi.spyOn(LockManager.prototype, "request");
      lockSpy.mockImplementation(function (
        this: LockManager,
        ...args: Parameters<LockManager["request"]>
      ) {
        if (args[0] !== workspaceLock) {
          return (request as (...values: unknown[]) => Promise<unknown>).apply(
            this,
            args,
          );
        }
        const operation = args.at(-1) as (lock: Lock | null) => unknown;
        return new Promise<unknown>((resolve, reject) => {
          waiting.push(async () => {
            try {
              resolve(await operation(null));
            } catch (error) {
              reject(error);
            }
          });
        });
      } as LockManager["request"]);
      return {
        waiting: () => waiting.length,
        async grantNext() {
          const next = waiting.shift();
          if (next === undefined) throw new Error("no_lock_request_waiting");
          await next();
        },
        /** Gives every later request the real lock again. */
        release: () => lockSpy.mockRestore(),
      };
    }

    /**
     * Stores one edit of the site name, from start to name A, in a browser
     * recovery record that a closed tab left. The server holds `serverName`
     * at revision 5. Then the page loads with every request for the
     * workspace lock held back, and the read of the record gets the lock.
     */
    async function reloadWithStoredEdit(
      workspaceId: string,
      serverName: string,
    ) {
      const route = standInRevisionsRoute(workspaceId);
      route.storeElsewhere(withSiteName(serverName));
      await clearContentEditorOutbox(workspaceId);
      workspaces.push(workspaceId);
      await writeContentEditorOutbox({
        workspaceId: `${workspaceId}::tab_old`,
        baseRevision: 4,
        edits: [{ path: siteNamePath, baseValue: startName, value: nameA }],
      });
      const lock = holdWorkspaceLock(workspaceId);
      const editor = await reload(workspaceId, route.stored());
      await waitFor(
        () => lock.waiting() === 1,
        "record_read_did_not_ask_for_the_lock",
      );
      await lock.grantNext();
      return { route, lock, editor };
    }

    it("offers back an edit typed while the clear of an already applied record waited for the workspace lock (#373)", async () => {
      const workspaceId = "workspace_late_clear";
      // The server already holds the stored edit, so every recovered edit is
      // already in the draft and recovery clears the record.
      const { route, lock, editor } = await reloadWithStoredEdit(
        workspaceId,
        nameA,
      );
      await waitFor(
        () =>
          editor.host.textContent?.includes("already in this draft") === true,
        "already_applied_message_missing",
      );
      // The clear waits for the lock. The owner types a more recent edit,
      // and the per-edit write stores it without the lock.
      await waitFor(
        () => lock.waiting() === 1,
        "clear_did_not_wait_for_the_lock",
      );
      const name = await siteNameField(editor.host);
      await userEvent.fill(name(), nameB);
      await waitForRecord(
        workspaceId,
        (record) => recordedValue(record, siteNamePath) === nameB,
        "recent_edit_not_stored",
      );
      // The clear gets the lock. The tab closes before any later locked
      // write, such as an autosave's, gets it.
      await lock.grantNext();
      closeTab();
      lock.release();

      const reloaded = await reload(workspaceId, route.stored());
      const reloadedName = await siteNameField(reloaded.host);
      await waitFor(
        () => reloadedName().value === nameB,
        "recent_edit_lost_to_the_late_clear",
      );
    }, 60_000);

    it("offers back an edit typed while the snapshot after a recovery choice waited for the workspace lock (#373)", async () => {
      const workspaceId = "workspace_late_recovery_snapshot";
      // Another editor changed the name after the stored edit was made, so
      // recovery offers a choice.
      const { route, lock, editor } = await reloadWithStoredEdit(
        workspaceId,
        nameX,
      );
      await waitFor(
        () => toolbarButton(editor.host, "Use my value") !== undefined,
        "recovery_choice_missing",
      );
      // The snapshot of the owner's choice waits for the lock. The owner
      // types a more recent edit, and the per-edit write stores it without
      // the lock.
      await userEvent.click(toolbarButton(editor.host, "Use my value"));
      await waitFor(
        () => lock.waiting() === 1,
        "snapshot_did_not_wait_for_the_lock",
      );
      const name = await siteNameField(editor.host);
      await waitFor(() => name().value === nameA, "chosen_value_not_used");
      await userEvent.fill(name(), nameB);
      await waitForRecord(
        workspaceId,
        (record) => recordedValue(record, siteNamePath) === nameB,
        "recent_edit_not_stored",
      );
      // The snapshot gets the lock. The tab closes before any later locked
      // write, such as an autosave's, gets it.
      await lock.grantNext();
      closeTab();
      lock.release();

      const reloaded = await reload(workspaceId, route.stored());
      const reloadedName = await siteNameField(reloaded.host);
      await waitFor(
        () => reloadedName().value === nameB,
        "recent_edit_lost_to_the_late_snapshot",
      );
    }, 60_000);

    it("leaves another tab's record and its newer edit alone when this tab's save succeeds", async () => {
      const workspaceId = "workspace_two_tabs_acknowledge";
      const typedInB = "Name typed in tab B during its save";
      const route = standInRevisionsRoute(workspaceId);
      // Two tabs open on one workspace. Each has its own recovery record.
      const tabA = await openEditor(workspaceId, { design: false });
      const tabB = await mount(workspaceId, { design: false });
      const nameInA = await siteNameField(tabA.host);
      const nameInB = await siteNameField(tabB.host);

      await userEvent.fill(nameInB(), nameB);
      await waitFor(() => route.saves.length === 1, "tab_b_save_not_sent");
      const saveB = route.saves[0]!;
      await userEvent.fill(nameInA(), nameA);
      await waitFor(() => route.saves.length === 2, "tab_a_save_not_sent");
      const saveA = route.saves[1]!;
      // Tab B makes a newer edit while its own save runs.
      await userEvent.fill(nameInB(), typedInB);
      await waitForRecord(
        workspaceId,
        (record) => recordedValue(record, siteNamePath) === typedInB,
        "tab_b_newer_edit_not_stored",
        async (id) =>
          (await listContentEditorOutboxRecords(id)).find(
            (record) => record.attempt?.idempotencyKey === saveB.key,
          ) ?? null,
      );

      // Tab A's save succeeds, and tab A writes its own record once.
      saveA.finish("ok");
      await waitFor(
        () => statusLabel(tabA.host) === "Saved",
        "tab_a_not_saved",
      );
      await quietPeriod();
      const records = await listContentEditorOutboxRecords(workspaceId);
      expect(records).toHaveLength(1);
      expect(records[0]!.attempt?.idempotencyKey).toBe(saveB.key);
      expect(recordedValue(records[0]!, siteNamePath)).toBe(typedInB);
    }, 60_000);

    it("recovers a record with an attempt and no newer edits list, and resends that attempt unchanged", async () => {
      const workspaceId = "workspace_closed_old_record";
      const route = standInRevisionsRoute(workspaceId);
      await clearContentEditorOutbox(workspaceId);
      workspaces.push(workspaceId);
      const body = JSON.stringify({
        workspaceId,
        schemaVersion: referenceSiteDefinition.schemaVersion,
        baseRevision: 4,
        edits: [{ path: siteNamePath, format: "plainText", value: nameA }],
      });
      const idempotencyKey = "stable-attempt-old-record-0004";
      await writeContentEditorOutbox({
        workspaceId: `${workspaceId}::tab_old`,
        baseRevision: 4,
        edits: [{ path: siteNamePath, baseValue: startName, value: nameA }],
        attempt: { body, idempotencyKey },
      });

      const reloaded = await reload(workspaceId);
      const reloadedName = await siteNameField(reloaded.host);
      await waitFor(
        () => reloadedName().value === nameA,
        "old_record_not_offered_back",
      );
      await waitFor(() => route.saves.length === 1, "old_attempt_not_sent");
      expect(route.saves[0]!.key).toBe(idempotencyKey);
      expect(route.saves[0]!.raw).toBe(body);
      route.saves[0]!.finish("ok");
      await waitFor(
        () => statusLabel(reloaded.host) === "Saved",
        "draft_not_saved",
      );
      await quietPeriod();
      expect(route.saves).toHaveLength(1);
      expect(route.stored().definition.site.name).toBe(nameA);
    }, 60_000);
  });
});

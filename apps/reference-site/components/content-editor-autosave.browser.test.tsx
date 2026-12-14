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
  createContentEditorOutboxController,
  listContentEditorOutboxRecords,
  type ContentEditorOutboxRecord,
} from "../src/content-editor-outbox";

import { ContentEditor } from "./content-editor";

/**
 * Autosave starts a short time after each edit. These tests hold that save
 * open on a stand-in revisions route and keep editing while it runs, the way
 * an owner who works quickly does. Before #326 the editor refused every edit
 * while a save ran, and a quick second choice was lost without a message.
 *
 * THE SAVE MODEL (#326). A change to the editor's save code must keep it.
 *
 * 1. Attempt. One save request: the base revision, the body and the
 *    idempotency key. It does not change after it is sent. It ends in exactly
 *    one outcome: success (with the new revision), known failure (not
 *    applied: 422 or idempotency_key_conflict), conflict, stale, or unknown
 *    (the answer was lost, so the server may hold it).
 * 2. Confirmed revision. The last revision the server confirmed
 *    (`persistedRevision` and `persistedDefinition`).
 * 3. Pending edits. Always computed: the working draft's difference from the
 *    confirmed revision (`edits` in content-editor.tsx). Never collected from
 *    events.
 * 4. An attempt with an unknown outcome is sent again, with the same key and
 *    the same body, before any other save. This holds whatever the working
 *    draft is, also when it equals the confirmed revision. While such an
 *    attempt exists the editor shows unsaved work, and a reload restores it
 *    even when the stored record has no edits.
 * 5. Browser recovery storage always holds the pending edits, plus the attempt
 *    with an unknown outcome if there is one. Every outcome writes it,
 *    conflict and stale too. A running attempt counts as unknown until its
 *    answer comes.
 *
 * THE TABLE. Rows: how the attempt ends. Columns: what the owner does while
 * the attempt runs. Each cell gives three things, in this order: what the
 * editor shows; what browser storage holds; what the editor sends next.
 * "A" is the attempt. "Pending" is the pending edits. "On 4" means stored
 * against revision 4. The tests in "the save model, cell by cell" are named
 * "<row>, <column>".
 *
 * Columns: none; edit (a second value); undo to start (back to the confirmed
 * revision); redo (undo, then redo: back to A's draft); blocked link (a
 * rich-text link the editor will not store, so no save can start).
 *
 * success (the server stores A as revision 5)
 *   none           Saved; nothing; nothing.
 *   edit           Saved after the next save; pending on 5; the edit on
 *                  base 5.
 *   undo to start  Saved after the next save; pending on 5; the start values
 *                  on base 5.
 *   redo           Saved; nothing; nothing.
 *   blocked link   Saved, with the link error; nothing; nothing until the
 *                  link is fixed.
 * network failure (unknown outcome: the server stores A, the answer is lost)
 *   none           Unsaved, "Press Save"; A and pending on 4; A under its
 *                  key when Save is pressed.
 *   edit           Unsaved; A and pending on 4; A under its key at once, then
 *                  the edit on base 5.
 *   undo to start  Unsaved; A with no pending edits; A under its key at once,
 *                  then the start values on base 5.
 *   redo           As none.
 *   blocked link   Unsaved, Save is off; A and pending on 4; A under its key
 *                  once the link is fixed.
 * conflict (409 revision_conflict: A is not applied)
 *   every column   Out of date; pending on 4, no attempt; nothing until the
 *                  owner reloads the latest. Undo to start leaves no pending
 *                  edits, so storage is cleared.
 * stale (409 revision_stale: A is not applied)
 *   every column   As conflict, with the stale message. After a reload the
 *                  workspace opens stale. The editor does not write storage
 *                  then, so the stored pending edits stay until the owner
 *                  starts a fresh draft ("stale, then a reload").
 * idempotency_key_conflict, and 422 (known failure: A is not applied)
 *   none, redo     Unsaved, with the message; pending on 4, no attempt; a new
 *                  attempt under a new key when Save is pressed.
 *   edit           Unsaved; pending on 4; a new attempt with the edit, at
 *                  once.
 *   undo to start  Saved; nothing; nothing.
 *   blocked link   Unsaved, Save is off; pending on 4; a new attempt once the
 *                  link is fixed.
 * external revision (revision 5 arrives while A runs)
 *   The attempt ends: the server holds a newer revision, so A is either in it
 *   or refused. The draft is merged onto 5. The status stays "saving" until
 *   the answer, so no other save starts first. The answer to A is refused as
 *   out of date. In the app only this editor's own save answers move the
 *   head (workspace-editor-surface.tsx), so this row tests the prop path.
 *   none, edit,    Out of date; pending on 5, no attempt; nothing until the
 *   redo, blocked  owner reloads the latest.
 *   link
 *   undo to start  Out of date; nothing; nothing.
 * reload (the page reloads before A's answer)
 *   every column   Storage held A and pending on 4, written while A ran.
 *                  After the reload: A under its key, then any pending edits
 *                  on base 5, then Saved. The blocked link is not part of the
 *                  draft, so it is not stored.
 * recovery resolve (a reload brings back A with an edit that clashes)
 *   none           The clash notice; A and the recovered edits; after "Keep
 *                  latest": A under its key, then the pending edits on base 5.
 *   other columns  Not possible: the editor refuses edits while a clash is
 *                  open ("recovery resolve, any edit").
 *
 * Any other answer (a 401, 403 or 500, or a 422 with no field list) is an
 * unknown outcome: A stays and is sent again under its key.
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
  | "lost";

type SaveBody = Readonly<{
  baseRevision: number;
  edits: ReadonlyArray<SiteDefinitionEdit>;
  compositions?: ReadonlyArray<unknown>;
}>;

type HeldSave = Readonly<{
  key: string;
  body: SaveBody;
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
function standInRevisionsRoute(workspaceId: string, { hold = true } = {}) {
  let stored = { revision: 4, definition: referenceSiteDefinition };
  const receipts = new Map<string, Response>();
  const saves: HeldSave[] = [];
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
      saves.push({ key, body: body as unknown as SaveBody, finish });
      if (!hold) finish("ok");
    });
    if (outcome === "network") {
      throw new TypeError("Failed to fetch");
    }
    if (outcome === "stale") {
      return Response.json({ error: "revision_stale" }, { status: 409 });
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
    /** Another session stores a revision with the same content. */
    advance() {
      stored = { revision: stored.revision + 1, definition: stored.definition };
      return revisionRecord(workspaceId, stored.revision, stored.definition);
    },
  };
}

/** The document inside the page editor's canvas frame, once it has drawn. */
async function editorCanvas(host: HTMLElement): Promise<Document> {
  let canvas: Document | null | undefined;
  await waitFor(() => {
    canvas = host.querySelector("iframe")?.contentDocument;
    return canvas?.getElementById("section_contact") != null;
  }, "editor_canvas_not_ready");
  return canvas!;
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

function mountEditor(
  workspaceId: string,
  { design, stale = false }: { design: boolean; stale?: boolean },
) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const render = (revisionHead?: ReturnType<typeof revisionRecord>) =>
    root.render(
      createElement(ContentEditor, {
        ...(revisionHead === undefined
          ? {}
          : { revisionHead: revisionHead as never }),
        csrfToken: "csrf-autosave",
        initialStale: stale,
        initialRevision: revisionRecord(
          workspaceId,
          4,
          referenceSiteDefinition,
        ) as never,
        initialPreviewUrl: "/preview/autosave",
        activeWorkspaceUrl: `/dash/design?workspace=${workspaceId}`,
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
  return {
    host,
    root,
    /** Gives the editor a newer revision head, as its page does. */
    setRevisionHead(revisionHead: ReturnType<typeof revisionRecord>) {
      flushSync(() => render(revisionHead));
    },
  };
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

function accentEdit(body: SaveBody): unknown {
  return body.edits.find((edit) => edit.path === "design.colour.accent")
    ?.value;
}

const savedText = "All changes are saved.";
const networkMessage =
  "The save did not finish. Press Save to try again — the same change is sent, so nothing is duplicated.";
const conflictMessage =
  "This draft changed somewhere else — maybe in another tab. Reload the latest before continuing.";
const staleMessage =
  "This workspace is based on an older production version. Start a fresh workspace to edit the current site; this draft will remain preserved.";
const keyConflictMessage = "The save did not finish. Press Save to try again.";
const invalidMessage = "Review the highlighted fields.";

const siteNamePath = `${referenceSiteDefinition.site.id}.name`;
const startName = referenceSiteDefinition.site.name;
const nameA = "Name sent first";
const nameB = "Name typed during the save";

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

const contactBodySelector = "#section_contact-rendered-body-editor";

/**
 * Adds a link the editor will not store to the contact section's body. The
 * body is then invalid, and no save can start until it is fixed.
 */
async function makeContactLinkUnsafe(host: HTMLElement): Promise<void> {
  vi.stubGlobal("prompt", vi.fn().mockReturnValue("javascript:alert(1)"));
  const canvas = await editorCanvas(host);
  const contact = canvas.getElementById("section_contact")!;
  await userEvent.click(contact.querySelector<HTMLElement>("h1, h2") ?? contact);
  const linkButton = Array.from(
    contact
      .querySelector(contactBodySelector)
      ?.closest(".rich-text-editor")
      ?.querySelectorAll<HTMLButtonElement>("button") ?? [],
  ).find((button) => button.textContent === "Link");
  await userEvent.click(linkButton!);
  await waitFor(
    () =>
      canvas.querySelector(contactBodySelector)?.getAttribute("aria-invalid") ===
      "true",
    "unsafe_link_not_reported",
  );
}

/** Types into the contact body, which removes the unsafe link's error. */
async function fixContactLink(host: HTMLElement): Promise<void> {
  const canvas = await editorCanvas(host);
  const body = canvas.querySelector<HTMLElement>(contactBodySelector)!;
  body.focus();
  await userEvent.keyboard("{End}x");
  await waitFor(
    () => body.getAttribute("aria-invalid") === "false",
    "body_still_invalid",
  );
}

/** The newest browser recovery record for a workspace, or null. */
async function storedRecord(
  workspaceId: string,
): Promise<ContentEditorOutboxRecord | null> {
  const records = await listContentEditorOutboxRecords(workspaceId);
  return records.at(-1) ?? null;
}

function storedName(record: ContentEditorOutboxRecord | null): unknown {
  return record?.edits.find((edit) => edit.path === siteNamePath)?.value;
}

/** What the owner does while the first save runs. */
type OwnerAction = "none" | "edit" | "undo to start" | "redo" | "blocked link";
const ownerActions: ReadonlyArray<OwnerAction> = [
  "none",
  "edit",
  "undo to start",
  "redo",
  "blocked link",
];

/**
 * Does one owner action while the first save runs. Returns the site name the
 * working draft holds after it.
 */
async function doOwnerAction(
  host: HTMLElement,
  name: () => HTMLInputElement,
  action: OwnerAction,
): Promise<string> {
  switch (action) {
    case "none":
      return nameA;
    case "edit":
      await userEvent.fill(name(), nameB);
      return nameB;
    case "undo to start":
      await userEvent.click(toolbarButton(host, "Undo"));
      expect(name().value).toBe(startName);
      return startName;
    case "redo":
      await userEvent.click(toolbarButton(host, "Undo"));
      await userEvent.click(toolbarButton(host, "Redo"));
      expect(name().value).toBe(nameA);
      return nameA;
    case "blocked link":
      await makeContactLinkUnsafe(host);
      return nameA;
  }
}

describe("editing while an autosave runs", () => {
  const mounted: Array<ReturnType<typeof createRoot>> = [];
  const editors = new Map<HTMLElement, ReturnType<typeof mountEditor>>();
  const workspaces: string[] = [];

  async function open(workspaceId: string, design = true) {
    await clearContentEditorOutbox(workspaceId);
    workspaces.push(workspaceId);
    return reopen(workspaceId, design);
  }

  /** Opens the editor again without clearing browser storage, as a reload does. */
  async function reopen(workspaceId: string, design = true) {
    const editor = mountEditor(workspaceId, { design });
    mounted.push(editor.root);
    editors.set(editor.host, editor);
    await waitFor(
      () =>
        editor.host.querySelector(
          design ? ".design-option input:not([disabled])" : ".mode-toggle button",
        ) !== null,
      "editor_not_ready",
    );
    return editor.host;
  }

  afterEach(async () => {
    for (const root of mounted.splice(0)) {
      flushSync(() => root.unmount());
    }
    editors.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
    for (const workspaceId of workspaces.splice(0)) {
      await clearContentEditorOutbox(workspaceId);
    }
  });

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

  it("keeps the choice and shows the conflict when the running save is refused as out of date", async () => {
    const route = standInRevisionsRoute("workspace_autosave_conflict");
    const host = await open("workspace_autosave_conflict");
    const [first, second] = accentValues(host).filter(
      (value) => value !== referenceSiteDefinition.design.colour.accent,
    );

    await userEvent.click(accentInput(host, first!));
    await waitFor(() => route.saves.length === 1, "first_save_not_sent");
    await userEvent.click(accentInput(host, second!));
    route.saves[0]!.finish("conflict");

    await waitFor(
      () => host.textContent?.includes(conflictMessage) === true,
      "conflict_message_not_shown",
    );
    expect(previewAccent(host)).toBe(second);
    await quietPeriod();
    expect(route.saves).toHaveLength(1);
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
    // The request leaves after the attempt is written to browser storage.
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
    // The retry sends the first save's attempt again. Browser storage now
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

  it("resends the running save under its own key after a link is made unsafe and fixed during it", async () => {
    vi.stubGlobal("prompt", vi.fn().mockReturnValue("javascript:alert(1)"));
    const route = standInRevisionsRoute("workspace_autosave_rich_text");
    const host = await open("workspace_autosave_rich_text", false);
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

    // While the save runs, the owner adds a link the editor will not store.
    const canvas = await editorCanvas(host);
    const contact = canvas.getElementById("section_contact")!;
    await userEvent.click(contact.querySelector<HTMLElement>("h1, h2") ?? contact);
    const linkButton = Array.from(
      contact
        .querySelector("#section_contact-rendered-body-editor")
        ?.closest(".rich-text-editor")
        ?.querySelectorAll<HTMLButtonElement>("button") ?? [],
    ).find((button) => button.textContent === "Link");
    expect(linkButton).toBeDefined();
    await userEvent.click(linkButton!);
    await waitFor(
      () =>
        canvas
          .querySelector("#section_contact-rendered-body-editor")
          ?.getAttribute("aria-invalid") === "true",
      "unsafe_link_not_reported",
    );

    // The server stores the save, but its answer is lost.
    route.saves[0]!.finish("lost");
    await waitFor(
      () => host.textContent?.includes(networkMessage) === true,
      "network_message_not_shown",
    );

    // The owner fixes the body. The next save must send the stored attempt
    // again under its own key, so the server answers from its receipt. A new
    // key on the old revision would be refused as out of date.
    const body = canvas.querySelector<HTMLElement>(
      "#section_contact-rendered-body-editor",
    )!;
    body.focus();
    await userEvent.keyboard("{End}x");
    await waitFor(
      () => body.getAttribute("aria-invalid") === "false",
      "body_still_invalid",
    );
    await waitFor(() => route.saves.length >= 2, "retry_not_sent");
    expect(route.saves[1]!.key).toBe(route.saves[0]!.key);
    // From here every save the editor sends is answered.
    await waitFor(() => {
      for (const save of route.saves.slice(1)) save.finish("ok");
      return (
        host.textContent?.includes(savedText) === true ||
        host.textContent?.includes(conflictMessage) === true
      );
    }, "save_did_not_end");
    expect(host.textContent).not.toContain(conflictMessage);
    expect(route.stored().definition.site.name).toBe("Name sent first");
  });

  it("keeps an edit in browser storage while a failed save waits behind an unsafe link", async () => {
    vi.stubGlobal("prompt", vi.fn().mockReturnValue("javascript:alert(1)"));
    const route = standInRevisionsRoute("workspace_autosave_blocked_retry");
    const host = await open("workspace_autosave_blocked_retry", false);
    const siteNamePath = `${referenceSiteDefinition.site.id}.name`;
    const startEditing = async (page: HTMLElement) => {
      const editButton = Array.from(
        page.querySelectorAll<HTMLButtonElement>(".mode-toggle button"),
      ).find((button) => button.textContent === "Edit")!;
      await userEvent.click(editButton);
      await waitFor(
        () =>
          page.querySelector(`[data-field-path="${siteNamePath}"] input`) !==
          null,
        "site_name_field_missing",
      );
      return () =>
        page.querySelector<HTMLInputElement>(
          `[data-field-path="${siteNamePath}"] input`,
        )!;
    };
    const siteName = await startEditing(host);
    await userEvent.fill(siteName(), "Name sent first");
    await waitFor(() => route.saves.length === 1, "first_save_not_sent");
    route.saves[0]!.finish("network");
    await waitFor(
      () => host.textContent?.includes(networkMessage) === true,
      "network_message_not_shown",
    );

    // The owner adds a link the editor will not store. No save can start
    // until the link is fixed, so the failed save stays stored.
    const canvas = await editorCanvas(host);
    const contact = canvas.getElementById("section_contact")!;
    await userEvent.click(contact.querySelector<HTMLElement>("h1, h2") ?? contact);
    const linkButton = Array.from(
      contact
        .querySelector("#section_contact-rendered-body-editor")
        ?.closest(".rich-text-editor")
        ?.querySelectorAll<HTMLButtonElement>("button") ?? [],
    ).find((button) => button.textContent === "Link");
    await userEvent.click(linkButton!);
    await waitFor(
      () =>
        canvas
          .querySelector("#section_contact-rendered-body-editor")
          ?.getAttribute("aria-invalid") === "true",
      "unsafe_link_not_reported",
    );

    // The owner adds a section, then the page reloads.
    host.querySelector<HTMLElement>(".add-section-menu summary")!.click();
    await waitFor(
      () => host.querySelector(".add-section-menu button") !== null,
      "add_section_menu_closed",
    );
    Array.from(
      host.querySelectorAll<HTMLButtonElement>(".add-section-menu button"),
    )
      .find((button) => button.textContent === "Image and copy story")!
      .click();
    await quietPeriod();
    expect(route.saves).toHaveLength(1);
    const [before] = mounted.splice(0);
    flushSync(() => before!.unmount());
    document.body.replaceChildren();
    const reloaded = await reopen("workspace_autosave_blocked_retry", false);

    // The reloaded editor sends the failed save again under its own key, then
    // the added section on the revision that save returned.
    await waitFor(() => route.saves.length === 2, "restored_attempt_not_sent");
    expect(route.saves[1]!.key).toBe(route.saves[0]!.key);
    route.saves[1]!.finish("ok");
    await waitFor(() => route.saves.length === 3, "added_section_not_sent");
    expect(route.saves[2]!.body.baseRevision).toBe(5);
    route.saves[2]!.finish("ok");
    await waitFor(
      () => reloaded.textContent?.includes(savedText) === true,
      "draft_not_saved",
    );
    expect(route.stored().definition.site.name).toBe("Name sent first");
    expect(
      homePage(route.stored().definition).sections.filter(
        (section) =>
          section.type === "registered" &&
          section.component === "imageCopyStory",
      ),
    ).toHaveLength(1);
  }, 60_000);

  describe("the save model, cell by cell", () => {
    const cellWorkspace = (row: string, action: OwnerAction) =>
      `workspace_cell_${row}_${action}`.replace(/\W+/g, "_");

    /** Opens the page editor and starts the first save, which the route holds. */
    async function startAttempt(workspaceId: string) {
      const route = standInRevisionsRoute(workspaceId);
      const host = await open(workspaceId, false);
      const name = await siteNameField(host);
      await userEvent.fill(name(), nameA);
      await waitFor(() => route.saves.length === 1, "first_save_not_sent");
      return { route, host, name };
    }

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

    async function waitForRecord(
      workspaceId: string,
      condition: (record: ContentEditorOutboxRecord | null) => boolean,
      failure: string,
    ): Promise<ContentEditorOutboxRecord | null> {
      for (let attempt = 0; attempt < 200; attempt += 1) {
        const record = await storedRecord(workspaceId);
        if (condition(record)) return record;
        await new Promise((resolve) => window.setTimeout(resolve, 10));
      }
      throw new Error(failure);
    }

    /** True when the record holds the draft's site name, or no pending edit for it. */
    const recordHoldsDraft =
      (finalName: string) => (record: ContentEditorOutboxRecord | null) =>
        finalName === startName
          ? storedName(record) === undefined
          : storedName(record) === finalName;

    function unmountCurrent() {
      const [before] = mounted.splice(0);
      flushSync(() => before!.unmount());
      document.body.replaceChildren();
    }

    it.each(ownerActions)("success, %s", async (action) => {
      const workspaceId = cellWorkspace("success", action);
      const { route, host, name } = await startAttempt(workspaceId);
      const finalName = await doOwnerAction(host, name, action);

      route.saves[0]!.finish("ok");
      if (finalName === nameA) {
        await waitFor(() => statusLabel(host) === "Saved", "draft_not_saved");
        await quietPeriod();
        expect(route.saves).toHaveLength(1);
      } else {
        await waitFor(() => route.saves.length === 2, "diff_not_sent");
        expect(route.saves[1]!.body.baseRevision).toBe(5);
        expect(route.saves[1]!.body.edits).toContainEqual(
          expect.objectContaining({ path: siteNamePath, value: finalName }),
        );
        await answerEverySave(route, host, 1);
      }
      expect(route.stored().definition.site.name).toBe(finalName);
      await waitForRecord(workspaceId, (record) => record === null, "record_not_cleared");
    });

    it.each(ownerActions)("network failure, %s", async (action) => {
      const workspaceId = cellWorkspace("network", action);
      const { route, host, name } = await startAttempt(workspaceId);
      const finalName = await doOwnerAction(host, name, action);

      // The server stores the attempt, but its answer is lost.
      route.saves[0]!.finish("lost");
      await waitFor(
        () => host.textContent?.includes(networkMessage) === true,
        "network_message_not_shown",
      );
      expect(statusLabel(host)).toBe("Unsaved changes");
      await waitForRecord(
        workspaceId,
        (record) =>
          record?.attempt?.idempotencyKey === route.saves[0]!.key &&
          record.baseRevision === 4 &&
          recordHoldsDraft(finalName)(record),
        "attempt_and_diff_not_stored",
      );
      if (action === "none" || action === "redo") {
        await quietPeriod();
        expect(route.saves).toHaveLength(1);
        await userEvent.click(toolbarButton(host, "Save"));
      } else if (action === "blocked link") {
        await quietPeriod();
        expect(route.saves).toHaveLength(1);
        expect(toolbarButton(host, "Save").disabled).toBe(true);
        await fixContactLink(host);
      }

      // The attempt goes again under its own key, with its own body, before
      // anything else.
      await waitFor(() => route.saves.length >= 2, "attempt_not_sent_again");
      expect(route.saves[1]!.key).toBe(route.saves[0]!.key);
      expect(route.saves[1]!.body).toEqual(route.saves[0]!.body);
      if (action === "edit" || action === "undo to start") {
        // Then the pending edits, on the revision the attempt returned.
        route.saves[1]!.finish("ok");
        await waitFor(() => route.saves.length === 3, "pending_edits_not_sent");
        expect(route.saves[2]!.body.baseRevision).toBe(5);
        expect(route.saves[2]!.body.edits).toContainEqual(
          expect.objectContaining({ path: siteNamePath, value: finalName }),
        );
      }
      await answerEverySave(route, host, 1);
      expect(host.textContent).not.toContain(conflictMessage);
      expect(route.stored().definition.site.name).toBe(finalName);
      await waitForRecord(workspaceId, (record) => record === null, "record_not_cleared");
    });

    for (const [row, outcome, message] of [
      ["conflict", "conflict", conflictMessage],
      ["stale", "stale", staleMessage],
    ] as const) {
      it.each(ownerActions)(`${row}, %s`, async (action) => {
        const workspaceId = cellWorkspace(row, action);
        const { route, host, name } = await startAttempt(workspaceId);
        const finalName = await doOwnerAction(host, name, action);

        route.saves[0]!.finish(outcome);
        await waitFor(
          () => host.textContent?.includes(message) === true,
          "out_of_date_message_not_shown",
        );
        expect(statusLabel(host)).toBe("Out of date");
        await waitForRecord(
          workspaceId,
          (record) =>
            finalName === startName
              ? record === null
              : record !== null &&
                record.attempt === undefined &&
                record.baseRevision === 4 &&
                storedName(record) === finalName,
          "diff_not_stored",
        );
        await quietPeriod();
        expect(route.saves).toHaveLength(1);
      });
    }

    it("stale, then a reload: the stored edits stay until the owner moves them", async () => {
      const workspaceId = "workspace_cell_stale_reload";
      const { route, host, name } = await startAttempt(workspaceId);
      await doOwnerAction(host, name, "edit");
      route.saves[0]!.finish("stale");
      await waitFor(
        () => host.textContent?.includes(staleMessage) === true,
        "stale_message_not_shown",
      );
      await waitForRecord(
        workspaceId,
        (record) => storedName(record) === nameB,
        "pending_edits_not_stored",
      );

      // The page reloads. The workspace now opens stale, and holds the edits
      // outside the draft until the owner starts a fresh draft.
      unmountCurrent();
      const reloaded = mountEditor(workspaceId, { design: false, stale: true });
      mounted.push(reloaded.root);
      await waitFor(
        () =>
          reloaded.host.textContent?.includes(
            "Unsaved browser edits were recovered",
          ) === true,
        "recovered_edits_not_reported",
      );
      await quietPeriod();
      expect(storedName(await storedRecord(workspaceId))).toBe(nameB);
      expect(route.saves).toHaveLength(1);
    });

    for (const [row, outcome, message] of [
      ["idempotency_key_conflict", "key conflict", keyConflictMessage],
      ["422", "invalid", invalidMessage],
    ] as const) {
      it.each(ownerActions)(`${row}, %s`, async (action) => {
        const workspaceId = cellWorkspace(row, action);
        const { route, host, name } = await startAttempt(workspaceId);
        const finalName = await doOwnerAction(host, name, action);

        route.saves[0]!.finish(outcome);
        if (finalName === startName) {
          await waitFor(() => statusLabel(host) === "Saved", "draft_not_saved");
          await waitForRecord(workspaceId, (record) => record === null, "record_not_cleared");
          await quietPeriod();
          expect(route.saves).toHaveLength(1);
          return;
        }
        await waitFor(
          () => host.textContent?.includes(message) === true,
          "known_failure_message_not_shown",
        );
        await waitForRecord(
          workspaceId,
          (record) =>
            record !== null &&
            record.attempt === undefined &&
            record.baseRevision === 4 &&
            storedName(record) === finalName,
          "pending_edits_not_stored",
        );
        if (action === "none" || action === "redo") {
          await quietPeriod();
          expect(route.saves).toHaveLength(1);
          await userEvent.click(toolbarButton(host, "Save"));
        } else if (action === "blocked link") {
          await quietPeriod();
          expect(route.saves).toHaveLength(1);
          expect(toolbarButton(host, "Save").disabled).toBe(true);
          await fixContactLink(host);
        }

        // The ended attempt is not sent again. A new attempt carries the draft.
        await waitFor(() => route.saves.length >= 2, "new_attempt_not_sent");
        expect(route.saves[1]!.key).not.toBe(route.saves[0]!.key);
        expect(route.saves[1]!.body.baseRevision).toBe(4);
        await answerEverySave(route, host, 1);
        expect(route.stored().definition.site.name).toBe(finalName);
      });
    }

    it.each(ownerActions)("external revision, %s", async (action) => {
      const workspaceId = cellWorkspace("external", action);
      const { route, host, name } = await startAttempt(workspaceId);
      const finalName = await doOwnerAction(host, name, action);

      editors.get(host)!.setRevisionHead(route.advance());
      // The route now holds revision 5, so it refuses the attempt on 4.
      route.saves[0]!.finish("ok");

      await waitFor(
        () => host.textContent?.includes(conflictMessage) === true,
        "late_answer_not_refused",
      );

      expect(statusLabel(host)).toBe("Out of date");
      await waitForRecord(
        workspaceId,
        (record) =>
          finalName === startName
            ? record === null
            : record !== null &&
              record.attempt === undefined &&
              record.baseRevision === 5 &&
              storedName(record) === finalName,
        "diff_not_stored_on_5",
      );
      await quietPeriod();
      expect(route.saves).toHaveLength(1);
    });

    it("external revision, then an edit and a reload before the answer", async () => {
      const workspaceId = "workspace_cell_external_reload";
      const { route, host, name } = await startAttempt(workspaceId);
      editors.get(host)!.setRevisionHead(route.advance());
      // The attempt has ended, but its answer has not come. An edit made now
      // is stored at once, against revision 5.
      await userEvent.fill(name(), nameB);
      await waitForRecord(
        workspaceId,
        (record) =>
          record !== null &&
          record.attempt === undefined &&
          record.baseRevision === 5 &&
          storedName(record) === nameB,
        "edit_after_external_revision_not_stored",
      );
      unmountCurrent();
      const reloaded = await reopen(workspaceId, false);
      const reloadedName = await siteNameField(reloaded);
      await waitFor(
        () => reloadedName().value === nameB,
        "edit_not_recovered",
      );
    }, 60_000);

    it.each(ownerActions)(
      "reload, %s",
      async (action) => {
        const workspaceId = cellWorkspace("reload", action);
        const { route, host, name } = await startAttempt(workspaceId);
        const finalName = await doOwnerAction(host, name, action);

        // Storage holds the running attempt and the pending edits, written
        // while the attempt runs.
        await waitForRecord(
          workspaceId,
          (record) =>
            record?.attempt?.idempotencyKey === route.saves[0]!.key &&
            recordHoldsDraft(finalName)(record),
          "running_attempt_not_stored",
        );
        unmountCurrent();
        const reloaded = await reopen(workspaceId, false);

        await waitFor(() => route.saves.length === 2, "attempt_not_sent_again");
        expect(route.saves[1]!.key).toBe(route.saves[0]!.key);
        expect(route.saves[1]!.body).toEqual(route.saves[0]!.body);
        route.saves[1]!.finish("ok");
        if (finalName !== nameA) {
          // Then the pending edits, on the revision the attempt returned.
          await waitFor(() => route.saves.length === 3, "pending_edits_not_sent");
          expect(route.saves[2]!.body.baseRevision).toBe(5);
          expect(route.saves[2]!.body.edits).toContainEqual(
            expect.objectContaining({ path: siteNamePath, value: finalName }),
          );
        }
        await answerEverySave(route, reloaded, 1);
        expect(route.stored().definition.site.name).toBe(finalName);
      },
      60_000,
    );

    /**
     * Fails the first save on the network, then changes the stored record so
     * that its name edit says another session changed the name first. A reload
     * then shows that edit as a clash, next to the stored attempt.
     */
    async function reloadWithClash(workspaceId: string) {
      const { route, host } = await startAttempt(workspaceId);
      route.saves[0]!.finish("network");
      await waitFor(
        () => host.textContent?.includes(networkMessage) === true,
        "network_message_not_shown",
      );
      const record = (await waitForRecord(
        workspaceId,
        (candidate) => candidate?.attempt !== undefined,
        "attempt_not_stored",
      ))!;
      unmountCurrent();
      await createContentEditorOutboxController(
        workspaceId,
        undefined,
        record.workspaceId.slice(workspaceId.length + 2),
      ).saveAttempt(
        record.baseRevision,
        record.edits.map((edit) =>
          edit.path === siteNamePath
            ? { ...edit, baseValue: "Name changed elsewhere" }
            : edit,
        ),
        record.attempt!,
      );
      const reloaded = await reopen(workspaceId, false);
      await waitFor(
        () => toolbarButton(reloaded, "Keep latest") !== undefined,
        "clash_not_shown",
      );
      return { route, reloaded };
    }

    it("recovery resolve, none", async () => {
      const { route, reloaded } = await reloadWithClash(
        "workspace_cell_recovery_none",
      );
      await quietPeriod();
      expect(route.saves).toHaveLength(1);

      await userEvent.click(toolbarButton(reloaded, "Keep latest"));
      await waitFor(() => route.saves.length === 2, "attempt_not_sent_again");
      expect(route.saves[1]!.key).toBe(route.saves[0]!.key);
      expect(route.saves[1]!.body).toEqual(route.saves[0]!.body);
      await answerEverySave(route, reloaded, 1);
      expect(reloaded.textContent).not.toContain(conflictMessage);
      expect(route.stored().definition.site.name).toBe(startName);
    }, 60_000);

    it("recovery resolve, any edit", async () => {
      const { route, reloaded } = await reloadWithClash(
        "workspace_cell_recovery_edit",
      );
      const name = await siteNameField(reloaded);
      expect(name().disabled).toBe(true);
      expect(toolbarButton(reloaded, "Undo").disabled).toBe(true);
      expect(toolbarButton(reloaded, "Redo").disabled).toBe(true);
      await quietPeriod();
      expect(route.saves).toHaveLength(1);
    }, 60_000);
  });
});

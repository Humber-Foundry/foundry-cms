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
import { clearContentEditorOutbox } from "../src/content-editor-outbox";

import { ContentEditor } from "./content-editor";

/**
 * Autosave starts a short time after each edit. These tests hold that save
 * open on a stand-in revisions route and keep editing while it runs, the way
 * an owner who works quickly does. Before #326 the editor refused every edit
 * while a save ran, and a quick second choice was lost without a message.
 */

/**
 * How the stand-in route ends one save. `lost` stores the save and then fails
 * on the network, the way a response lost on its way back looks to the editor.
 */
type SaveOutcome = "ok" | "network" | "conflict" | "lost";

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
  { design }: { design: boolean },
) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  flushSync(() => {
    root.render(
      createElement(ContentEditor, {
        csrfToken: "csrf-autosave",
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
  });
  return { host, root };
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

describe("editing while an autosave runs", () => {
  const mounted: Array<ReturnType<typeof createRoot>> = [];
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
    vi.restoreAllMocks();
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
});

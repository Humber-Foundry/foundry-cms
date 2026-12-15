import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import {
  applySiteDefinitionEdits,
  homePage,
  isSiteDefinitionWithPageComponents,
  listEditableSiteFields,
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
 * Issue #339 in a real browser: a save from another tab that merges without
 * a conflict keeps the undo history, and a step that cannot be kept is
 * named on screen.
 *
 * The save route is a small fake in this file. Another tab's save reaches
 * the editor as a newer revision head, the way the dashboard passes it in.
 */

const registry = installedPageComponentRegistry;
const title = "section_hero.title";
const footer = `${installedSiteDefinition.site.id}.footer`;

function text(definition: SiteDefinition, path: string): string {
  const field = listEditableSiteFields(definition, registry).find(
    (candidate) => candidate.path === path,
  );
  if (field === undefined) throw new Error(`no field ${path}`);
  return field.value;
}

function withText(
  definition: SiteDefinition,
  path: string,
  value: string,
): SiteDefinition {
  const changed = updateEditableSiteField(definition, { path, value }, registry);
  if (changed === null) throw new Error(`cannot change ${path}`);
  return changed;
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
      contentHash: `undo-merge-hash-${revision}`,
      schemaVersion: "1.8.0",
      rendererVersion: "renderer-undo-merge",
      productionBase: "published-undo-merge",
    },
    createdAt: "2026-12-15T00:00:00.000Z",
    createdBy: "membership-undo-merge",
  };
}

/** A fake save route that applies each save's field edits to one draft. */
function fakeRevisionsRoute(initial: SiteDefinition) {
  let stored = initial;
  let revision = 2;
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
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
        operation?: string;
        workspaceId: string;
        edits: ReadonlyArray<SiteDefinitionEdit>;
      };
      if (body.operation !== undefined) {
        return new Promise<Response>(() => undefined);
      }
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
        previewUrl: "/preview/undo-merge",
      });
    }
    return new Promise<Response>(() => undefined);
  });
  vi.stubGlobal("fetch", fetchMock);
  return { stored: () => stored, revision: () => revision };
}

const mounted: Array<{ host: HTMLElement; root: ReturnType<typeof createRoot> }> =
  [];

/**
 * Mounts the editor. `receive` passes in a newer revision head, as the
 * dashboard does when another tab saves.
 */
function mount(workspaceId: string, definition: SiteDefinition) {
  const host = document.createElement("div");
  host.className = "dashboard";
  document.body.append(host);
  const root = createRoot(host);
  const props = {
    csrfToken: "csrf-undo-merge-test",
    initialRevision: revisionOf(workspaceId, definition, 2) as never,
    initialPreviewUrl: "/preview/undo-merge",
    activeWorkspaceUrl: `/dash/pages?workspace=${workspaceId}`,
    heading: "Pages",
    fieldGroups: ["Page", "Navigation", "Footer", "SEO"] as const,
    showComposition: true,
    selectedPageId: homePage(definition).id,
    pages: listEditorPages(definition),
    initialStale: false,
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
  };
}

async function waitFor(check: () => boolean, what: string): Promise<void> {
  for (let index = 0; index < 250; index += 1) {
    if (check()) return;
    await new Promise((resolve) => window.setTimeout(resolve, 20));
  }
  throw new Error(`timed out waiting for ${what}`);
}

function canvasOf(host: HTMLElement): Document | null | undefined {
  return host.querySelector("iframe")?.contentDocument;
}

/** The value of a field in the page fields beside the canvas. */
function panelValue(host: HTMLElement, fieldPath: string): string | undefined {
  return (
    host.querySelector<HTMLInputElement | HTMLTextAreaElement>(
      `[data-field-path="${fieldPath}"] input, [data-field-path="${fieldPath}"] textarea`,
    )?.value ?? undefined
  );
}

function canvasText(host: HTMLElement, fieldPath: string): HTMLElement | null {
  return (
    canvasOf(host)?.querySelector<HTMLElement>(
        `[data-field-path="${fieldPath}"][data-inline-edit]`,
      ) ?? null
  );
}

async function enterEditMode(host: HTMLElement): Promise<void> {
  const edit = [...host.querySelectorAll<HTMLButtonElement>(".mode-toggle button")]
    .find((button) => button.textContent === "Edit");
  expect(edit).toBeDefined();
  await userEvent.click(edit!);
  await waitFor(() => canvasText(host, title) !== null, "the hero title");
}

async function typeOnCanvas(host: HTMLElement, fieldPath: string, next: string) {
  const target = canvasText(host, fieldPath);
  expect(target).not.toBeNull();
  target!.focus();
  target!.textContent = next;
  // Typing sends an input event; setting the text directly does not.
  target!.dispatchEvent(new InputEvent("input", { bubbles: true }));
  target!.blur();
  await new Promise((resolve) => window.setTimeout(resolve, 20));
}

function buttonNamed(host: HTMLElement, name: string): HTMLButtonElement | undefined {
  return [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (candidate) => candidate.textContent?.trim() === name,
  );
}

/**
 * Shows the page fields beside the canvas, as the owner does: "Done" ends the
 * section selection, and the group that holds the field is opened.
 */
async function showPageFields(
  host: HTMLElement,
  fieldPath: string,
  group: string,
): Promise<void> {
  const done = buttonNamed(host, "Done");
  if (done !== undefined) await userEvent.click(done);
  await waitFor(
    () => buttonNamed(host, group) !== undefined || panelValue(host, fieldPath) !== undefined,
    `the ${group} group`,
  );
  if (panelValue(host, fieldPath) === undefined) {
    await userEvent.click(buttonNamed(host, group)!);
  }
  await waitFor(() => panelValue(host, fieldPath) !== undefined, `the ${group} field`);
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

/** Types `value` into `path` and waits until autosave stored it. */
async function typeAndAutosave(
  host: HTMLElement,
  route: ReturnType<typeof fakeRevisionsRoute>,
  path: string,
  value: string,
): Promise<void> {
  await typeOnCanvas(host, path, value);
  await waitFor(() => text(route.stored(), path) === value, "the autosave");
  await waitFor(() => editorStatus(host) === "saved", "the saved status");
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

describe("undo after another tab's save (#339)", () => {
  it("undoes a local edit on top of another tab's change to a different text", async () => {
    const workspaceId = "workspace_undo_merge_clean";
    await clearContentEditorOutbox(workspaceId);
    const route = fakeRevisionsRoute(installedSiteDefinition);
    const editor = mount(workspaceId, installedSiteDefinition);
    await enterEditMode(editor.host);
    const originalTitle = text(installedSiteDefinition, title);

    await typeAndAutosave(editor.host, route, title, "Local headline");
    await showPageFields(editor.host, footer, "Footer");
    expect(panelValue(editor.host, footer)).toBe(
      text(installedSiteDefinition, footer),
    );
    // Another tab saves a new footer on top of that save.
    const elsewhere = withText(route.stored(), footer, "Footer from another tab");
    editor.receive(elsewhere, route.revision() + 1);

    // Before Undo, the page fields beside the canvas show the merged draft.
    // The canvas is checked only after Undo: it does not redraw a merge
    // from another tab until it is rebuilt (#427).
    await waitFor(
      () => panelValue(editor.host, footer) === "Footer from another tab",
      "the other tab's footer in the page fields",
    );
    expect(editor.host.textContent).not.toContain("Undo cannot go back");
    const undo = undoButton(editor.host);
    expect(undo.disabled).toBe(false);
    await userEvent.click(undo);

    await waitFor(
      () => canvasText(editor.host, title)?.textContent === originalTitle,
      "the title as it was",
    );
    // The canvas draws the page sections only, so the footer is read from
    // the page fields.
    expect(panelValue(editor.host, footer)).toBe("Footer from another tab");
    await clearContentEditorOutbox(workspaceId);
  });

  it("tells the owner when a step cannot be kept", async () => {
    const workspaceId = "workspace_undo_merge_dropped";
    await clearContentEditorOutbox(workspaceId);
    const route = fakeRevisionsRoute(installedSiteDefinition);
    const editor = mount(workspaceId, installedSiteDefinition);
    await enterEditMode(editor.host);

    await typeAndAutosave(editor.host, route, title, "Headline one");
    // Another tab saves a different title. Undo would write over it.
    const elsewhere = withText(route.stored(), title, "Headline from another tab");
    editor.receive(elsewhere, route.revision() + 1);

    const note = () =>
      [...editor.host.querySelectorAll('[role="status"]')].find(
        (element) => element.textContent?.includes("Undo cannot go back") === true,
      );
    await waitFor(() => note() !== undefined, "the notice");
    expect(note()?.textContent).toBe(
      "Another tab saved changes to this draft. Undo cannot go back past them, because an earlier change of yours changed the same part of the page.",
    );
    expect(undoButton(editor.host).disabled).toBe(true);
    await clearContentEditorOutbox(workspaceId);
  });
});

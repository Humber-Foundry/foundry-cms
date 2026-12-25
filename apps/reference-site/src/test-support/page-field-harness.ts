import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, vi } from "vitest";
import { userEvent } from "vitest/browser";

import {
  applySiteDefinitionEdits,
  findTranslation,
  homePage,
  isSiteDefinitionWithPageComponents,
  listEditableSiteFields,
  setTranslation,
  updateEditableSiteField,
  type SiteDefinition,
  type SiteDefinitionEdit,
} from "@humber-foundry/site-definition";

import { ContentEditor } from "../../components/content-editor";
import { installedPageComponentRegistry } from "../../foundry/page-components";
import { listEditorPages } from "../editor-page-selection";
import {
  applySaveCompositions,
  countCompositions,
  noCompositionCount,
  type CompositionCount,
  type FakeSaveBody,
} from "./fake-revision-save";
import { waitFor } from "./wait-for";
import { waitForSavesInFlight } from "./wait-for-saves-in-flight";

/**
 * The parts that the browser tests of the page field list beside the canvas
 * share (#441, #485): a fake save route, the editor mounted in one content
 * language, and a save count by field path.
 *
 * The save route is a small fake. It applies a save body with the same
 * site-definition function the real save command uses. Another tab's save
 * reaches the editor as a newer revision head, the way the dashboard passes
 * it in.
 */

const registry = installedPageComponentRegistry;

export type Language = "en" | "fr";

/** A text field's text in one language. */
export function fieldText(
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
export function withFieldText(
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
export function withDefaultValue(
  definition: SiteDefinition,
  path: string,
  value: string,
): SiteDefinition {
  const changed = updateEditableSiteField(definition, { path, value }, registry);
  if (changed === null) throw new Error(`cannot change ${path}`);
  return changed;
}

/** The site with a second language, French, in the single address mode. */
export function withFrench(definition: SiteDefinition): SiteDefinition {
  return {
    ...definition,
    site: {
      ...definition.site,
      languages: { default: "en", available: ["en", "fr"], addressMode: "single" },
    },
  };
}

function revisionOf(workspaceId: string, definition: SiteDefinition, revision: number) {
  return {
    workspaceId,
    revision,
    definition,
    inputs: {
      contentHash: `page-field-hash-${revision}`,
      schemaVersion: "1.8.0",
      rendererVersion: "renderer-page-field",
      productionBase: "published-page-field",
    },
    createdAt: "2026-12-19T00:00:00.000Z",
    createdBy: "membership-page-field",
  };
}

/**
 * A fake save route. It keeps one stored draft and applies each save as the
 * real route does: the page compositions first, then the field edits.
 */
export function fakeRevisionsRoute(initial: SiteDefinition) {
  let stored = initial;
  let revision = 2;
  // Every stored draft, the oldest first. A save finds the original of a
  // section it brings back in these, as the real save finds it in the
  // stored revisions (#548).
  let history: SiteDefinition[] = [initial];
  // The body of every save that reached the route, in order.
  const bodies: Array<ReadonlyArray<SiteDefinitionEdit>> = [];
  // For each save in `bodies`, at the same index: what the request carried,
  // as it was sent: its field edits, page compositions and cleared
  // translations. A test can compare two requests with it, whatever the
  // stored draft was (#531).
  const sentBodies: Array<FakeSaveBody> = [];
  // For each save in `bodies`, at the same index: when it reached the
  // route, in milliseconds since the page loaded (`performance.now()`).
  const arrivedAt: number[] = [];
  // For each save in `bodies`, at the same index: the field paths whose
  // default-language text its compositions change, compared with the stored
  // draft just before the route applies the save, or the errors when the
  // route could not apply its compositions. A save that the route did not
  // apply (a conflict) changes nothing.
  const compositionCounts: Array<CompositionCount> = [];
  // For each save in `bodies`, at the same index: the same count made when
  // the save reaches the route, against the stored draft at that time. A
  // held save and a save refused with a conflict have it too, so a test can
  // count what a save carried before its answer (#506).
  const arrivedCounts: Array<CompositionCount> = [];
  // How many saves the route refused with field errors (422).
  let fieldRefusals = 0;
  let refuseNextWithConflict = false;
  // While a hold is on, a save reaches the route, but its answer waits
  // until the hold is released.
  let hold: Promise<void> | null = null;
  let releaseHold: (() => void) | null = null;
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
        const body = JSON.parse(init.body) as FakeSaveBody & {
          workspaceId: string;
          operation?: string;
        };
        if (body.operation !== undefined) {
          return new Promise<Response>(() => undefined);
        }
        bodies.push(body.edits);
        sentBodies.push({
          edits: body.edits,
          ...(body.compositions === undefined ? {} : { compositions: body.compositions }),
          ...(body.clearedTranslations === undefined
            ? {}
            : { clearedTranslations: body.clearedTranslations }),
        });
        arrivedAt.push(Math.round(performance.now()));
        arrivedCounts.push(
          countCompositions(
            stored,
            body,
            applySaveCompositions(stored, body, registry, history),
            registry,
          ),
        );
        const index = compositionCounts.length;
        compositionCounts.push(noCompositionCount);
        if (hold !== null) await hold;
        if (refuseNextWithConflict) {
          refuseNextWithConflict = false;
          return Response.json({ error: "revision_conflict" }, { status: 409 });
        }
        // The compositions are applied once, here, on the stored draft as it
        // is now, after any hold. The count of this save comes from the same
        // apply.
        const composed = applySaveCompositions(stored, body, registry, history);
        compositionCounts[index] = countCompositions(stored, body, composed, registry);
        if (!composed.ok) {
          fieldRefusals += 1;
          return Response.json({ fields: composed.errors }, { status: 422 });
        }
        const edited = applySiteDefinitionEdits(
          composed.definition,
          body.edits,
          (value): value is SiteDefinition =>
            isSiteDefinitionWithPageComponents(value, registry),
          registry,
        );
        if (!edited.ok) {
          fieldRefusals += 1;
          return Response.json({ fields: edited.errors }, { status: 422 });
        }
        stored = edited.definition;
        history.push(stored);
        revision += 1;
        return Response.json({
          ...revisionOf(body.workspaceId, stored, revision),
          previewUrl: "/preview/page-field",
        });
      }
      return new Promise<Response>(() => undefined);
    }),
  );
  return {
    stored: () => stored,
    /** The revision of the stored draft. */
    revision: () => revision,
    /** The edits of every save that reached the route, in order. */
    bodies: () => bodies,
    /**
     * For each save in `bodies`, at the same index: what the request carried,
     * as it was sent. It does not depend on the stored draft.
     */
    sentBodies: () => sentBodies,
    /**
     * For each save in `bodies`, at the same index: the field paths whose
     * default-language text its compositions change, or the errors when the
     * route refused its compositions.
     */
    compositionCounts: () => compositionCounts,
    /**
     * For each save in `bodies`, at the same index: the same count, made
     * when the save reached the route. A held save and a conflict have one.
     */
    arrivedCounts: () => arrivedCounts,
    /**
     * For each save in `bodies`, at the same index: when it reached the
     * route, in milliseconds since the page loaded.
     */
    arrivedAt: () => arrivedAt,
    /** How many saves the route refused with field errors (422). */
    fieldRefusals: () => fieldRefusals,
    /** Another tab saves: the stored draft moves on by one revision. */
    saveElsewhere(next: SiteDefinition): number {
      stored = next;
      history.push(stored);
      revision += 1;
      return revision;
    },
    /**
     * From now on, a save finds no section in the drafts stored before:
     * as when they are past the revisions the real save reads (#548).
     */
    forgetHistory(): void {
      history = [stored];
    },
    /** Refuses the next save with 409 revision_conflict. */
    refuseNextWithConflict(): void {
      refuseNextWithConflict = true;
    },
    /** Keeps back the answer of every save until `release`. */
    holdAnswers(): void {
      hold = new Promise<void>((resolve) => {
        releaseHold = resolve;
      });
    },
    release(): void {
      releaseHold?.();
      hold = null;
      releaseHold = null;
    },
  };
}

export type FakeRevisionsRoute = ReturnType<typeof fakeRevisionsRoute>;

const mounted: Array<{ host: HTMLElement; root: ReturnType<typeof createRoot> }> = [];

/**
 * Mounts the editor in one language, on `pageId` (the home page when it is
 * not given). The language can be the site's default language or another
 * language of the site. `receive` passes in a newer revision head, as the dashboard
 * does when another tab saves.
 */
export function mount(
  workspaceId: string,
  definition: SiteDefinition,
  language: Language,
  pageId: string = homePage(definition).id,
  revision = 2,
  // The record "Reload latest" stored, as the reloaded address names it.
  staleRecovery?: Readonly<{ id: string; sourceWorkspaceId: string }>,
) {
  const host = document.createElement("div");
  host.className = "dashboard";
  document.body.append(host);
  const root = createRoot(host);
  const props = {
    csrfToken: "csrf-page-field-test",
    initialRevision: revisionOf(workspaceId, definition, revision) as never,
    initialPreviewUrl: "/preview/page-field",
    activeWorkspaceUrl: `/dash/pages?workspace=${workspaceId}`,
    heading: "Pages",
    fieldGroups: ["Page", "Navigation", "Footer", "SEO"] as const,
    showComposition: true,
    selectedPageId: pageId,
    pages: listEditorPages(definition),
    initialStale: false,
    ...(staleRecovery === undefined ? {} : { staleRecovery }),
    // The editor opens in the site's default language unless it is told
    // another one.
    ...(language !== definition.site.languages.default
      ? { selectedLanguage: language }
      : {}),
  };
  flushSync(() => root.render(createElement(ContentEditor, props)));
  const entry = { host, root };
  mounted.push(entry);
  return {
    host,
    /** Closes this editor, as a reload or a closed tab does. */
    unmount(): void {
      const index = mounted.indexOf(entry);
      if (index >= 0) mounted.splice(index, 1);
      flushSync(() => root.unmount());
      host.remove();
    },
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

export type MountedEditor = ReturnType<typeof mount>;

/** Unmounts every editor this file mounted. Call it in `afterEach`. */
export async function unmountAll(): Promise<void> {
  while (mounted.length > 0) {
    const entry = mounted.pop()!;
    flushSync(() => entry.root.unmount());
    entry.host.remove();
  }
  await waitForSavesInFlight();
}

export { waitFor };

export function inField<T extends HTMLElement>(
  host: HTMLElement,
  path: string,
  selector: string,
): T | null {
  return host.querySelector<T>(`.editor-side-page [data-field-path="${path}"] ${selector}`);
}

/** The side panel's back button to the page field list (#512), or null. */
export function backButton(host: HTMLElement): HTMLButtonElement | null {
  return host.querySelector<HTMLButtonElement>(".editor-side .section-actions-back");
}

/** The page field list's box in the side panel, or null while a section is selected. */
export function pageFieldList(host: HTMLElement): HTMLElement | null {
  return host.querySelector<HTMLElement>(".editor-side-page");
}

/**
 * Runs the back action with `click()` from script while `field` still has
 * the focus, and waits for the page field list (#512). A click from script
 * moves no focus, as in a browser that gives a clicked button no focus. So
 * the back action itself must take the focus out of the field.
 */
export async function backWhileFocused(host: HTMLElement, field: HTMLElement): Promise<void> {
  const back = backButton(host);
  expect(back).not.toBeNull();
  expect(field.ownerDocument.activeElement).toBe(field);
  back!.click();
  await waitFor(() => pageFieldList(host) !== null, "the page field list");
}

export function editorStatus(host: HTMLElement): string | null {
  return host.querySelector("[data-status]")?.getAttribute("data-status") ?? null;
}

/** Whether the control has the caret. */
export function hasCaret(control: HTMLElement): boolean {
  const active = control.ownerDocument.activeElement;
  return active !== null && (active === control || control.contains(active));
}

/**
 * Another page field, for a merge the test can see and for the save count.
 * No case changes it, except where a step says so.
 */
export const otherNavLabel = "nav_approach.label";

export function otherNavLabelInput(host: HTMLElement): HTMLInputElement {
  const input = inField<HTMLInputElement>(host, otherNavLabel, "input");
  if (input === null) throw new Error("no second navigation label field");
  return input;
}

/**
 * The text control of a side-panel field of the selected section. The side
 * panel shows these fields only while a section is selected.
 */
export function sidePanelTextControl(
  host: HTMLElement,
  path: string,
): HTMLInputElement | HTMLTextAreaElement {
  const control = host.querySelector<HTMLInputElement | HTMLTextAreaElement>(
    `.editor-side [data-field-path="${path}"] input, .editor-side [data-field-path="${path}"] textarea`,
  );
  if (control === null) throw new Error(`no side panel field ${path}`);
  return control;
}

/** A canvas text, a control, a link or an image: not a plain part of a section. */
const notPlainPart =
  "[data-inline-edit], a, button, input, textarea, select, label, img, svg, video, [role], [contenteditable]";

/**
 * True when `element` is a plain part of `section`: no canvas text, control,
 * link or image holds it, between it and the section.
 */
function isPlainPart(element: Element, section: Element): boolean {
  const holder = element.closest(notPlainPart);
  return holder === null || holder === section || !section.contains(holder);
}

/**
 * Selects a section the way the Owner does: a real click on a part of the
 * section that is not a canvas text. Then it waits until the side panel
 * shows the field `panelPath` of that section. A section whose texts are
 * all edited on the canvas has no such field: for it, a test gives `ready`,
 * a check that the side panel shows the section, and `panelPath` only names
 * what the wait is for.
 *
 * In the canvas, Puck turns off pointer events inside a section, except for
 * canvas texts and other controls. So the helper first looks for a point
 * that hits the section element itself (#488). Some sections have no such
 * point, because their parts cover all of the section. Then it takes a
 * point that hits a plain part inside the section: not a canvas text, a
 * control, a link or an image, and not a part of another section. The click
 * goes to that part, and Puck's own click handler selects the section, as
 * for the Owner's click. When no point is found, it throws an error that
 * names the section and says what each point hit.
 */
export async function selectSectionByClick(
  host: HTMLElement,
  sectionId: string,
  panelPath: string,
  ready?: () => boolean,
): Promise<void> {
  const canvas = host.querySelector("iframe")?.contentDocument;
  const section = canvas?.querySelector<HTMLElement>(`[data-puck-component="${sectionId}"]`);
  if (canvas === null || canvas === undefined || section === null || section === undefined) {
    throw new Error(`no section ${sectionId} in the canvas`);
  }
  const view = canvas.defaultView;
  if (view === null) throw new Error("no canvas window");
  // The canvas page scrolls smoothly (globals.css), so a plain scroll is
  // still moving when the box is read. Scroll the canvas's own document at
  // once, then wait until the section's box is inside the canvas's view.
  section.scrollIntoView({ block: "center", behavior: "instant" });
  await waitFor(() => {
    const shown = section.getBoundingClientRect();
    return (
      view.innerHeight > 0 &&
      shown.top < view.innerHeight &&
      shown.bottom > 0 &&
      shown.left < view.innerWidth &&
      shown.right > 0
    );
  }, `the section ${sectionId} inside the canvas's view`);
  const box = section.getBoundingClientRect();
  const top = Math.max(box.top, 0);
  const bottom = Math.min(box.bottom, view.innerHeight);
  const left = Math.max(box.left, 0);
  const right = Math.min(box.right, view.innerWidth);
  // Points on a grid inside the part of the section that shows.
  const points: Array<readonly [number, number]> = [];
  for (let row = 1; row < 10; row += 1) {
    for (let column = 1; column < 10; column += 1) {
      points.push([
        left + ((right - left) * column) / 10,
        top + ((bottom - top) * row) / 10,
      ]);
    }
  }
  const hits = points.map(([x, y]) => ({ x, y, hit: canvas.elementFromPoint(x, y) }));
  const onSection = hits.find(
    ({ hit }) => hit === section && hit.closest("[data-puck-overlay-portal], [data-inline-edit]") === null,
  );
  const insideSection = hits.find(
    ({ hit }) =>
      hit !== null &&
      hit !== section &&
      section.contains(hit) &&
      hit.closest("[data-puck-component]") === section &&
      isPlainPart(hit, section),
  );
  const found = onSection ?? insideSection;
  if (found === undefined) {
    const seen = [
      ...new Set(
        hits.map(({ hit }) =>
          hit === null
            ? "nothing"
            : `${hit.tagName.toLowerCase()}${hit.getAttribute("class") ? `.${hit.getAttribute("class")!.split(" ")[0]}` : ""}`,
        ),
      ),
    ];
    throw new Error(`no part of ${sectionId} to click; the points hit: ${seen.join(", ")}`);
  }
  const { x, y } = found;
  await userEvent.click(section, { position: { x: x - box.left, y: y - box.top } });
  await waitFor(
    ready ??
      (() =>
        host.querySelector(
          `.editor-side [data-field-path="${panelPath}"] input, .editor-side [data-field-path="${panelPath}"] textarea`,
        ) !== null),
    ready === undefined ? `the side panel field ${panelPath}` : `the side panel of ${sectionId}: ${panelPath}`,
  );
}

/**
 * Counts the saves of `path` since `mark` (an index into the route's save
 * bodies). Autosave sends every unsaved change of the draft in one save, so
 * a count is only sure when no save can still come. So this first makes one
 * save that the test can see: it types "?" in the second navigation label
 * and waits until the route stores it. Any change to `path` that was not
 * sent yet goes in that same save, and is counted.
 *
 * A save counts for `path` when one of its field edits names `path`, or when
 * its compositions change the default-language text of `path` from the
 * stored draft. A registered section's default-language text travels in a
 * composition, not in a field edit (#488). It throws when the route refused
 * a composition of any save since `mark`.
 *
 * `controlField` is optional. When a test gives it, the control save types
 * in that side-panel field of the selected section, in place of the second
 * navigation label. The navigation label is in the page field list, which
 * shows only while no section is selected (#488).
 */
export async function savesOfPathSince(
  host: HTMLElement,
  route: FakeRevisionsRoute,
  language: Language,
  mark: number,
  path: string,
  controlField?: string,
): Promise<number> {
  const input =
    controlField === undefined
      ? otherNavLabelInput(host)
      : sidePanelTextControl(host, controlField);
  await userEvent.click(input);
  input.setSelectionRange(input.value.length, input.value.length);
  await userEvent.keyboard("?");
  const typed = input.value;
  expect(typed.endsWith("?")).toBe(true);
  await waitFor(
    () => fieldText(route.stored(), controlField ?? otherNavLabel, language) === typed,
    controlField === undefined
      ? "the control save of the second navigation label"
      : `the control save of ${controlField}`,
  );
  return savesOfPathSoFar(route, mark, path);
}

/**
 * The saves of `path` since `mark` that `savesOfPathSoFar` counts, each with
 * its place in the route's list, when it reached the route, its edits of
 * `path` (the language and the text), and the default-language text its
 * compositions give `path`. A translation travels as an edit, so it is in
 * `edits`. A test puts this in the message of a count's assert, so a wrong
 * count shows what was saved, and when.
 */
export function savesOfPathDetails(
  route: FakeRevisionsRoute,
  mark: number,
  path: string,
  { when = "applied" }: Readonly<{ when?: "applied" | "arrived" }> = {},
): Array<
  Readonly<{
    save: number;
    ms: number | undefined;
    edits: unknown[];
    byComposition: boolean;
    compositionText: string | undefined;
  }>
> {
  const counts = when === "applied" ? route.compositionCounts() : route.arrivedCounts();
  const arrivedAt = route.arrivedAt();
  return route
    .bodies()
    .map((edits, index) => ({
      save: index,
      ms: arrivedAt[index],
      edits: edits
        .filter((edit) => edit.path === path)
        .map((edit) => ({ language: edit.language, value: edit.value })),
      byComposition: counts[index]?.paths.has(path) === true,
      compositionText: counts[index]?.texts.get(path),
    }))
    .slice(mark)
    .filter(({ edits, byComposition }) => edits.length > 0 || byComposition);
}

/**
 * Counts the saves of `path` since `mark` that reached the route so far,
 * with no control save first. Use it where no save can still come, or with
 * `when: "arrived"` while the route holds its answers.
 *
 * A save counts for `path` when one of its field edits names `path`, or
 * when its compositions change the default-language text of `path`. By
 * default the composition count is the one the route made when it applied
 * the save, against the stored draft just before: a held save has no count
 * until its answer, and a conflict has none. With `when: "arrived"` the
 * count is the one the route made when the save reached it, so a held save
 * and a conflict count too (#506). It throws when the route refused a
 * composition of any save since `mark`.
 */
export function savesOfPathSoFar(
  route: FakeRevisionsRoute,
  mark: number,
  path: string,
  { when = "applied" }: Readonly<{ when?: "applied" | "arrived" }> = {},
): number {
  const counts = when === "applied" ? route.compositionCounts() : route.arrivedCounts();
  const saves = route
    .bodies()
    .map((edits, index) => ({ edits, composition: counts[index] }))
    .slice(mark);
  // A refused composition may hold the text this counts, so it can never
  // count as "no save of this path".
  const refused = saves.find(({ composition }) => composition?.refused != null);
  if (refused !== undefined) {
    throw new Error(
      `the route refused a save's composition: ${JSON.stringify(refused.composition!.refused)}`,
    );
  }
  return saves.filter(
    ({ edits, composition }) =>
      edits.some((edit) => edit.path === path) || composition?.paths.has(path) === true,
  ).length;
}

/** The Edit button of the mode toggle. */
export function editButton(host: HTMLElement): HTMLButtonElement | undefined {
  return [...host.querySelectorAll<HTMLButtonElement>(".mode-toggle button")].find(
    (button) => button.textContent === "Edit",
  );
}

export async function enterEditMode(host: HTMLElement): Promise<void> {
  const edit = editButton(host);
  expect(edit).toBeDefined();
  await userEvent.click(edit!);
}

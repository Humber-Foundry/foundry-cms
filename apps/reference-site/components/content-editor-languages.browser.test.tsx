import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cdp, page, userEvent } from "vitest/browser";

import {
  applyPageComposition,
  applySiteDefinitionEdits,
  clearTranslation,
  createBlogPostId,
  createRichTextDocumentFromPlainText,
  editorLanguageView,
  pageTranslationTexts,
  findPageByCompositionSlotId,
  findTranslation,
  homePage,
  isSiteDefinitionWithPageComponents,
  listTranslatableSiteFields,
  pruneTranslations,
  serializeRichTextDocument,
  setTranslation,
  type PageComposition,
  type SiteDefinition,
  type SiteDefinitionEdit,
  type TranslationClear,
} from "@humber-foundry/site-definition";

// The stylesheets the dashboard loads (app/layout.tsx and
// app/dash/layout.tsx), so the canvas and the screenshots look as they do
// for the owner.
import "../app/globals.css";
import "../app/dash/dashboard.css";
import "../app/public.css";
import "@puckeditor/core/no-external.css";

import { ContentEditor } from "./content-editor";
import {
  clearContentEditorOutbox,
  readContentEditorOutbox,
} from "../src/content-editor-outbox";
import {
  listEditorPages,
  readEditorLanguage,
  readEditorPageId,
} from "../src/editor-page-selection";
import {
  secondPageId,
  secondPageSectionId,
  withSecondPage,
} from "../src/test-support/two-page-site-definition";
import { installedPageComponentRegistry } from "../foundry/page-components";
import { installedSiteDefinition } from "../foundry/site-definition";
import { waitForSavesInFlight } from "../src/test-support/wait-for-saves-in-flight";

/**
 * Issue #299 in a real browser: the editor on a site in English and French.
 *
 * Each test mounts the whole editor on a draft with two languages. The save
 * route is a small fake in this file. It applies a save body with the same
 * site-definition functions the real save command uses, so a save in French
 * round-trips through the editor's own request.
 *
 * The tests save screenshots of the language switch, a missing French text,
 * the count with "Next missing text", and "Same in French" under
 * `__screenshots__/cms-299-evidence/` beside this file. Git ignores that
 * folder.
 */

const registry = installedPageComponentRegistry;
const evidence = "__screenshots__/cms-299-evidence";

/**
 * The installed site in English and French. The hero title is already in
 * French, and every other text still needs a translation.
 */
function twoLanguageSite(): SiteDefinition {
  const base: SiteDefinition = {
    ...installedSiteDefinition,
    site: {
      ...installedSiteDefinition.site,
      languages: {
        default: "en",
        available: ["en", "fr"],
        addressMode: "single",
      },
    },
  };
  return setTranslation(
    base,
    "fr",
    "section_hero.title",
    "Un site que vous pouvez faire évoluer",
    registry,
  );
}

/**
 * The two-language site with an attention story after the hero. Its texts on
 * the canvas already have French, so its first missing text is the image
 * description, which is only in the story's own fields. Those fields draw
 * after the story is selected.
 */
function withAttentionStory(site: SiteDefinition): SiteDefinition {
  const story = {
    id: "section_story",
    type: "registered",
    component: "attentionStory",
    props: {
      title: "How it works",
      introduction: "People call it many things.",
      statementBefore: "What it comes down to is ",
      statementHighlight: "paying attention",
      body: "To what is said, and to what sits beneath it.",
      attentionLabel: "Worth paying attention to:",
      attentionHint: "go on, move them around",
      notes: [{ id: "note_space", body: "the space between people", tone: "green" }],
      quote: "That is not accidental.",
      imageSrc: "/foundry-workshop.svg",
      imageAlt: "A presenter writing on a whiteboard.",
    },
  } as unknown as SiteDefinition["pages"][number]["sections"][number];
  const home = homePage(site);
  let withStory: SiteDefinition = {
    ...site,
    pages: site.pages.map((page) =>
      page.id === home.id
        ? { ...page, sections: [page.sections[0]!, story, ...page.sections.slice(1)] }
        : page,
    ),
  };
  const french: Record<string, string> = {
    title: "Comment ça marche",
    introduction: "On lui donne bien des noms.",
    statementBefore: "Au fond, il s'agit de ",
    statementHighlight: "prêter attention",
    body: "À ce qui est dit, et à ce qui se cache dessous.",
    attentionLabel: "À surveiller :",
    attentionHint: "allez-y, déplacez-les",
    "notes.note_space.body": "l'espace entre les gens",
    quote: "Ce n'est pas un hasard.",
  };
  for (const [key, value] of Object.entries(french)) {
    withStory = setTranslation(
      withStory,
      "fr",
      `section_story.props.${key}`,
      value,
      registry,
    );
  }
  return withStory;
}

const englishHeroTitle = (() => {
  const hero = homePage(installedSiteDefinition).sections.find(
    ({ id }) => id === "section_hero",
  );
  if (hero?.type !== "hero") throw new Error("expected_hero_fixture");
  return hero.title;
})();

const englishProofQuote = (() => {
  const proof = homePage(installedSiteDefinition).sections.find(
    ({ id }) => id === "section_proof",
  );
  if (proof?.type !== "proof") throw new Error("expected_proof_fixture");
  return proof.quote;
})();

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
  options?: { hang?: boolean; conflict?: boolean; openPreview?: boolean },
) {
  let stored = initial;
  let revision = 2;
  const saves: SaveBody[] = [];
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
      const body = JSON.parse(init.body) as SaveBody & { operation?: string };
      if (body.operation === "create_workspace") {
        return Response.json({ workspaceId: "workspace_languages_fresh" });
      }
      if (body.operation === "open_preview" && options?.openPreview === true) {
        return Response.json({ previewUrl: "/preview/languages" });
      }
      if (body.operation !== undefined) {
        return new Promise<Response>(() => undefined);
      }
      saves.push(body);
      // Another tab saved first.
      if (options?.conflict === true) {
        return Response.json({ error: "revision_conflict" }, { status: 409 });
      }
      if (options?.hang === true) {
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
      revision += 1;
      return Response.json({
        ...revisionOf(body.workspaceId, stored, revision),
        previewUrl: "/preview/languages",
      });
    }
    return new Promise<Response>(() => undefined);
  });
  vi.stubGlobal("fetch", fetchMock);
  return {
    saves,
    stored: () => stored,
    revision: () => revision,
  };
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
      contentHash: `languages-hash-${revision}`,
      schemaVersion: "1.8.0",
      rendererVersion: "renderer-languages",
      productionBase: "published-languages",
    },
    createdAt: "2026-12-13T00:00:00.000Z",
    createdBy: "membership-languages",
  };
}

const mounted: Array<{ host: HTMLElement; root: ReturnType<typeof createRoot> }> =
  [];

function mount(
  workspaceId: string,
  definition: SiteDefinition,
  options: {
    language?: string;
    revision?: number;
    pageId?: string;
    stale?: boolean;
  } = {},
) {
  const host = document.createElement("div");
  // The dashboard layout wraps every destination in this element.
  host.className = "dashboard";
  document.body.append(host);
  const root = createRoot(host);
  flushSync(() => {
    root.render(
      createElement(ContentEditor, {
        csrfToken: "csrf-languages-test",
        initialRevision: revisionOf(
          workspaceId,
          definition,
          options.revision ?? 2,
        ) as never,
        initialPreviewUrl: "/preview/languages",
        activeWorkspaceUrl: `/dash/pages?workspace=${workspaceId}`,
        heading: "Pages",
        fieldGroups: ["Page", "Navigation", "Footer", "SEO"],
        showComposition: true,
        selectedPageId: options.pageId ?? homePage(definition).id,
        pages: listEditorPages(definition),
        selectedLanguage: options.language,
        initialStale: options.stale ?? false,
      }),
    );
  });
  const entry = { host, root };
  mounted.push(entry);
  return entry;
}

function unmount(entry: { host: HTMLElement; root: ReturnType<typeof createRoot> }) {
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
    () => canvasOf(host)?.querySelector(".site-canvas") != null,
    "the editor canvas",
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

function languageButton(host: HTMLElement, name: string): HTMLButtonElement {
  const button = host.querySelector<HTMLButtonElement>(
    `.language-switch button[aria-label="${name}"]`,
  );
  expect(button).not.toBeNull();
  return button!;
}

function buttonNamed(host: HTMLElement, text: string): HTMLButtonElement | undefined {
  return [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.replace(/\s+/gu, " ").trim() === text,
  );
}

/** Types into a canvas text the way the owner does: the value commits on blur. */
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

async function selectSection(host: HTMLElement, sectionId: string) {
  const section = canvasOf(host)?.getElementById(sectionId);
  expect(section).not.toBeNull();
  await userEvent.click(section!.querySelector<HTMLElement>("h1, h2") ?? section!);
  await waitFor(
    () => host.querySelector(".section-actions") !== null,
    "the selected section's controls",
  );
}

/** Whether a field is drawn in the side panel. */
function fieldIsDrawn(fieldPath: string): boolean {
  const holder = document.querySelector(`[data-field-path="${fieldPath}"]`);
  return holder !== null && holder.getClientRects().length > 0;
}

/**
 * The field path of the text that has the caret, in the side panel or in
 * the canvas.
 */
function focusedFieldPath(): string | null {
  let active = document.activeElement;
  if (active instanceof HTMLIFrameElement) {
    active = active.contentDocument?.activeElement ?? null;
  }
  return active?.closest("[data-field-path]")?.getAttribute("data-field-path") ?? null;
}

/**
 * The texts "Next missing text" marks now and that are drawn: a field in the
 * side panel carries aria-current, and a text on the canvas carries the ring.
 */
function markedTexts(host: HTMLElement): HTMLElement[] {
  const inPanel = [
    ...document.querySelectorAll<HTMLElement>(
      "[data-field-path][aria-current='true']",
    ),
  ];
  const canvas = canvasOf(host);
  const onCanvas =
    canvas === null || canvas === undefined
      ? []
      : [
          ...canvas.querySelectorAll<HTMLElement>(
            "[data-inline-edit][data-field-path]",
          ),
        ].filter(
          (element) =>
            canvas.defaultView!.getComputedStyle(element).outlineStyle ===
            "solid",
        );
  return [...inPanel, ...onCanvas].filter(
    (element) => element.getClientRects().length > 0,
  );
}

/** The marked, drawn copies of one text. */
function markedCopies(host: HTMLElement, fieldPath: string): HTMLElement[] {
  return markedTexts(host).filter(
    (element) => element.dataset.fieldPath === fieldPath,
  );
}

/** Whether an element is inside its window and every box that scrolls it. */
function isInView(element: HTMLElement): boolean {
  const view = element.ownerDocument.defaultView!;
  const rect = element.getBoundingClientRect();
  if (rect.bottom <= 0 || rect.top >= view.innerHeight) return false;
  for (let box = element.parentElement; box !== null; box = box.parentElement) {
    const overflow = view.getComputedStyle(box).overflowY;
    if (overflow !== "auto" && overflow !== "scroll") continue;
    const boxRect = box.getBoundingClientRect();
    if (rect.bottom <= boxRect.top || rect.top >= boxRect.bottom) return false;
  }
  return true;
}

/** The "needs French" mark of a text: beside a canvas text, inside a field. */
function missingMarkOf(element: HTMLElement): string | null {
  const mark = element.classList.contains("inline-text-missing")
    ? element.nextElementSibling
    : element.querySelector(".needs-translation-mark");
  return mark?.textContent ?? null;
}

/** Whether the focus is where the owner put it: the button, or nowhere. */
function focusStayedOn(button: HTMLElement): boolean {
  return (
    document.activeElement === button || document.activeElement === document.body
  );
}

/**
 * Presses "Next missing text" once for each missing text in the field list's
 * order, up to and with `fieldPath`. Each press waits until that text is
 * marked, or has the caret, as older editors did.
 */
async function walkTo(
  host: HTMLElement,
  site: SiteDefinition,
  fieldPath: string,
): Promise<void> {
  const order = pageTranslationTexts(
    site,
    editorLanguageView(site, "fr", registry),
    homePage(site).id,
    registry,
  ).missing;
  const stop = order.indexOf(fieldPath);
  expect(stop, `${fieldPath} in the missing texts`).toBeGreaterThanOrEqual(0);
  const next = buttonNamed(host, "Next missing text →")!;
  for (const path of order.slice(0, stop + 1)) {
    next.focus();
    next.click();
    await waitFor(
      () => markedCopies(host, path).length > 0 || focusedFieldPath() === path,
      `the press to ${path}`,
    );
  }
}

function selectedSectionLabel(host: HTMLElement): string | null {
  return host.querySelector(".section-actions-label")?.textContent ?? null;
}

function canvasScrollY(host: HTMLElement): number {
  return host.querySelector("iframe")?.contentWindow?.scrollY ?? 0;
}

/**
 * The address the editor next navigates to. The browser's `navigate` event
 * names it, and the navigation is cancelled, so the test page stays.
 */
function nextNavigation(): Promise<string> {
  const navigation = (window as unknown as {
    navigation: EventTarget;
  }).navigation;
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
  // A desktop window, where the editor shows its toolbar and side panel.
  await page.viewport(1440, 900);
});

afterEach(async () => {
  try {
    // One test slows the browser; the next test runs at full speed.
    await cdp().send("Emulation.setCPUThrottlingRate", { rate: 1 });
    while (mounted.length > 0) unmount(mounted[0]!);
    // A save that started before unmount must finish while this test's
    // fetch stand-in is still in place (#338).
    await waitForSavesInFlight();
  } finally {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    window.history.replaceState(null, "", addressBefore);
  }
});

describe("editing a two-language site (#299)", () => {
  it("switches EN to FR without a reload and keeps the page, the section and the scroll", async () => {
    const workspaceId = "workspace_languages_switch";
    await clearContentEditorOutbox(workspaceId);
    const route = fakeRevisionsRoute(twoLanguageSite());
    const editor = mount(workspaceId, twoLanguageSite());
    const { host } = editor;
    await enterEditMode(host);
    const iframe = host.querySelector("iframe")!;

    await selectSection(host, "section_proof");
    const proof = canvasOf(host)!.getElementById("section_proof")!;
    // The site scrolls smoothly; an instant scroll gives a settled position.
    proof.scrollIntoView({ behavior: "instant" });
    await waitFor(() => canvasScrollY(host) > 0, "the canvas to scroll");
    expect(selectedSectionLabel(host)).toBe("Proof");
    expect(languageButton(host, "English").getAttribute("aria-pressed")).toBe("true");
    expect(canvasText(host, "section_hero.title")?.textContent).toBe(englishHeroTitle);

    // Let the page settle, then note where the section is on the screen.
    await new Promise((resolve) => window.setTimeout(resolve, 200));
    const proofTopBefore = proof.getBoundingClientRect().top;
    await userEvent.click(languageButton(host, "French"));
    await waitFor(
      () =>
        canvasText(host, "section_hero.title")?.textContent ===
        "Un site que vous pouvez faire évoluer",
      "the French hero title",
    );

    // The same iframe, page, section and scroll: nothing reloaded.
    expect(host.querySelector("iframe")).toBe(iframe);
    expect(languageButton(host, "French").getAttribute("aria-pressed")).toBe("true");
    expect(selectedSectionLabel(host)).toBe("Proof");
    // The French hero title is a different height from the English one, so
    // the scroll offset itself may change. What stays is the owner's place:
    // the section they were on is where it was on the screen.
    const proofMoved = () =>
      Math.abs(
        canvasOf(host)!.getElementById("section_proof")!.getBoundingClientRect().top -
          proofTopBefore,
      );
    await waitFor(() => proofMoved() <= 1, "the proof section to stay in place");
    expect(canvasScrollY(host)).toBeGreaterThan(0);
    expect(host.querySelector<HTMLSelectElement>(".editor-page-choose select")?.value)
      .toBe(homePage(twoLanguageSite()).id);
    const address = new URL(window.location.href);
    expect(address.pathname).toBe("/dash/pages");
    expect(address.searchParams.get("lang")).toBe("fr");
    expect(address.searchParams.get("page")).toBe(homePage(twoLanguageSite()).id);

    await page.screenshot({ path: `${evidence}/01-en-fr-switch.png` });

    await userEvent.click(languageButton(host, "English"));
    await waitFor(
      () => canvasText(host, "section_hero.title")?.textContent === englishHeroTitle,
      "the English hero title",
    );
    expect(new URL(window.location.href).searchParams.has("lang")).toBe(false);
    // The round trip wrote nothing: no English text took the French words.
    await new Promise((resolve) => window.setTimeout(resolve, 400));
    expect(route.saves).toEqual([]);
    await clearContentEditorOutbox(workspaceId);
  });

  it("opens in French when the address names it, as after a reload", async () => {
    const workspaceId = "workspace_languages_reload";
    await clearContentEditorOutbox(workspaceId);
    fakeRevisionsRoute(twoLanguageSite());
    const { host } = mount(workspaceId, twoLanguageSite(), { language: "fr" });
    await enterEditMode(host);
    expect(languageButton(host, "French").getAttribute("aria-pressed")).toBe("true");
    await waitFor(
      () =>
        canvasText(host, "section_hero.title")?.textContent ===
        "Un site que vous pouvez faire évoluer",
      "the French hero title",
    );
    await clearContentEditorOutbox(workspaceId);
  });

  it("shows a missing French text dimmed with 'needs French', counts them, and goes to the next one", async () => {
    const workspaceId = "workspace_languages_missing";
    await clearContentEditorOutbox(workspaceId);
    fakeRevisionsRoute(twoLanguageSite());
    const { host } = mount(workspaceId, twoLanguageSite(), { language: "fr" });
    await enterEditMode(host);

    // The proof quote has no French yet: the English shows, dimmed and marked.
    await waitFor(
      () => canvasText(host, "section_proof.quote") !== null,
      "the proof quote",
    );
    const quote = canvasText(host, "section_proof.quote")!;
    expect(quote.textContent).toBe(englishProofQuote);
    expect(quote.classList.contains("inline-text-missing")).toBe(true);
    expect(Number(getComputedStyle(quote).opacity)).toBeLessThan(1);
    expect(quote.nextElementSibling?.textContent).toBe("needs French");
    // The hero title has French, so it is not marked.
    const heroTitle = canvasText(host, "section_hero.title")!;
    expect(heroTitle.classList.contains("inline-text-missing")).toBe(false);

    // The editor's own order of the missing texts: the field list's order.
    const site = twoLanguageSite();
    const missingInOrder = pageTranslationTexts(
      site,
      editorLanguageView(site, "fr", registry),
      homePage(site).id,
      registry,
    ).missing;
    const missingCount = missingInOrder.length;
    expect(missingCount).toBeGreaterThan(1);
    expect(missingInOrder).toContain("section_proof.quote");
    expect(missingInOrder).not.toContain("section_hero.title");
    expect(host.querySelector(".language-strip-count")?.textContent).toBe(
      `${missingCount} texts need French on this page`,
    );
    canvasOf(host)!
      .getElementById("section_proof")!
      .scrollIntoView({ behavior: "instant" });
    await page.screenshot({ path: `${evidence}/02-needs-french.png` });

    const next = buttonNamed(host, "Next missing text →");
    expect(next).toBeDefined();
    // Each press shows the next missing text, marked, in the side panel or
    // on the canvas. The owner clicks it to edit it.
    await userEvent.click(next!);
    await waitFor(
      () => markedCopies(host, missingInOrder[0]!).length > 0,
      `the mark on ${missingInOrder[0]}`,
    );
    await userEvent.click(next!);
    await waitFor(
      () => markedCopies(host, missingInOrder[1]!).length > 0,
      `the mark on ${missingInOrder[1]}`,
    );
    expect(markedCopies(host, missingInOrder[0]!)).toEqual([]);
    await page.screenshot({ path: `${evidence}/03-count-and-next-missing.png` });

    // Writing one translation takes one off the count.
    await typeOnCanvas(host, "section_proof.quote", "Une citation en français");
    await waitFor(
      () =>
        host.querySelector(".language-strip-count")?.textContent ===
        `${missingCount - 1} texts need French on this page`,
      "the count to go down",
    );
    await clearContentEditorOutbox(workspaceId);
  });

  it("stores the English text as the French with 'Same in French'", async () => {
    const workspaceId = "workspace_languages_same";
    await clearContentEditorOutbox(workspaceId);
    const route = fakeRevisionsRoute(twoLanguageSite());
    const { host } = mount(workspaceId, twoLanguageSite(), { language: "fr" });
    await enterEditMode(host);
    await waitFor(
      () => canvasText(host, "section_proof.attribution") !== null,
      "the proof attribution",
    );
    const attribution = canvasText(host, "section_proof.attribution")!;
    const english = attribution.textContent ?? "";
    attribution.focus();
    await waitFor(
      () => buttonNamed(host, "Same in French") !== undefined,
      "the 'Same in French' control",
    );
    canvasOf(host)!
      .getElementById("section_proof")!
      .scrollIntoView({ behavior: "instant" });
    await page.screenshot({ path: `${evidence}/04-same-in-french.png` });
    await userEvent.click(buttonNamed(host, "Same in French")!);

    await waitFor(
      () =>
        canvasText(host, "section_proof.attribution")?.classList.contains(
          "inline-text-missing",
        ) === false,
      "the mark to go",
    );
    await waitFor(
      () =>
        route.saves.some((save) =>
          save.edits.some(
            (edit) =>
              edit.path === "section_proof.attribution" && edit.language === "fr",
          ),
        ),
      "the save of the French text",
    );
    const save = route.saves.find((body) =>
      body.edits.some((edit) => edit.path === "section_proof.attribution"),
    )!;
    expect(save.edits).toContainEqual({
      path: "section_proof.attribution",
      format: "plainText",
      value: english,
      language: "fr",
    });
    await waitFor(
      () =>
        findTranslation(route.stored(), "fr", "section_proof.attribution", registry)
          ?.value === english,
      "the stored translation",
    );
    await clearContentEditorOutbox(workspaceId);
  });

  // The call-to-action body is rich text. The action labels and the service
  // and metric texts are only in the side panel: in the page's field list,
  // which has a card for each section.
  const walkRichTextBody = "section_contact.body";
  const walkPanelField = "action_email.label";

  /**
   * The page's missing French texts in the field list's order, and the same
   * list cut at its middle. Each of the two walk tests below walks one half
   * with the browser slowed ten times, so that neither test runs close to
   * its time limit on a slow machine (#537). The cut follows the list, so a
   * text added to the page goes into one of the halves.
   */
  function missingTextHalves(site: SiteDefinition) {
    const missingInOrder = pageTranslationTexts(
      site,
      editorLanguageView(site, "fr", registry),
      homePage(site).id,
      registry,
    ).missing;
    const cut = Math.ceil(missingInOrder.length / 2);
    return {
      missingInOrder,
      firstHalf: missingInOrder.slice(0, cut),
      secondHalf: missingInOrder.slice(cut),
    };
  }

  /**
   * Mounts the editor in French for a walk with "Next missing text", and
   * checks the two halves against the full list of missing texts and the
   * count the page shows.
   */
  async function mountMissingTextWalk(workspaceId: string) {
    await clearContentEditorOutbox(workspaceId);
    const route = fakeRevisionsRoute(twoLanguageSite());
    const { host } = mount(workspaceId, twoLanguageSite(), { language: "fr" });
    await enterEditMode(host);
    await waitFor(
      () => canvasText(host, "section_proof.quote") !== null,
      "the canvas texts",
    );

    const site = twoLanguageSite();
    const { missingInOrder, firstHalf, secondHalf } = missingTextHalves(site);
    expect(missingInOrder).toContain(walkRichTextBody);
    expect(missingInOrder).toContain(walkPanelField);
    expect(missingInOrder).toContain("action_start.label");
    expect(missingInOrder).toContain("service_shape.title");
    // Together the two halves are the full list, in order, and each half
    // has about half of the texts.
    expect([...firstHalf, ...secondHalf]).toEqual(missingInOrder);
    expect(firstHalf.length - secondHalf.length).toBeGreaterThanOrEqual(0);
    expect(firstHalf.length - secondHalf.length).toBeLessThanOrEqual(1);
    expect(secondHalf.length).toBeGreaterThan(0);
    // The full list is the list the page counts.
    await waitFor(
      () =>
        host.querySelector(".language-strip-count")?.textContent ===
        `${missingInOrder.length} texts need French on this page`,
      "the count of the missing texts",
    );

    const next = buttonNamed(host, "Next missing text →")!;
    expect(next).toBeDefined();
    return { host, route, site, next, firstHalf, secondHalf };
  }

  /**
   * Slows the browser ten times, then presses "Next missing text" once for
   * each of `fieldPaths` in turn and checks that each is shown and marked.
   * For the rich-text body and the panel field it presses "Same in French".
   */
  async function walkMissingTextsSlowed(
    host: HTMLElement,
    route: ReturnType<typeof fakeRevisionsRoute>,
    next: HTMLButtonElement,
    fieldPaths: ReadonlyArray<string>,
  ): Promise<void> {
    // A slow device draws the side panel late. "Next missing text" must
    // still select the place of each text, scroll it into view and mark it,
    // so the walk runs with the browser slowed ten times. The button gets a
    // plain DOM click: a Playwright click takes a quarter of a second to
    // return, which gives a slow panel time to draw.
    await cdp().send("Emulation.setCPUThrottlingRate", { rate: 10 });
    for (const fieldPath of fieldPaths) {
      next.focus();
      next.click();
      await waitFor(
        () => markedCopies(host, fieldPath).some(isInView),
        `${fieldPath} marked and in view`,
      );
      // The page's field list shows a built-in text. A registered section's
      // text is in its own fields, so its section is selected.
      expect(
        document.querySelector(".editor-side-page") !== null,
        `the place of ${fieldPath}`,
      ).toBe(!fieldPath.includes(".props."));
      expect(
        markedCopies(host, fieldPath).map(missingMarkOf),
        fieldPath,
      ).toContain("needs French");
      // The mark is a ring the owner sees, not only an attribute.
      expect(
        markedCopies(host, fieldPath).map(
          (element) =>
            element.ownerDocument.defaultView!.getComputedStyle(element)
              .outlineStyle,
        ),
        `the ring on ${fieldPath}`,
      ).toContain("solid");
      // No code put the caret anywhere.
      expect(focusStayedOn(next), `the focus after ${fieldPath}`).toBe(true);
      await waitFor(
        () => buttonNamed(host, "Same in French") !== undefined,
        `'Same in French' for ${fieldPath}`,
      );
      if (fieldPath === walkRichTextBody || fieldPath === walkPanelField) {
        await page.screenshot({
          path: `${evidence}/${fieldPath === walkRichTextBody ? "05-rich-text" : "06-panel-field"}-needs-french.png`,
        });
        // "Same in French" stores the English text as the French.
        await userEvent.click(buttonNamed(host, "Same in French")!);
        await waitFor(
          () =>
            findTranslation(route.stored(), "fr", fieldPath, registry) !==
            undefined,
          `the stored French text of ${fieldPath}`,
        );
      }
    }
  }

  /**
   * The checks at the end of a walk. "Same in French" stored the English
   * text as the French of the rich-text body and the panel field when the
   * walk visited them, and the walk stored no French for them otherwise.
   * The English text did not change.
   */
  function expectWalkStored(
    route: ReturnType<typeof fakeRevisionsRoute>,
    site: SiteDefinition,
    walked: ReadonlyArray<string>,
  ): void {
    const contact = homePage(site).sections.find(
      ({ id }) => id === "section_contact",
    );
    if (contact?.type !== "callToAction") {
      throw new Error("expected_call_to_action_fixture");
    }
    expect(
      findTranslation(route.stored(), "fr", walkRichTextBody, registry)?.value,
    ).toEqual(walked.includes(walkRichTextBody) ? contact.body : undefined);
    expect(
      findTranslation(route.stored(), "fr", walkPanelField, registry)?.value,
    ).toBe(walked.includes(walkPanelField) ? contact.action.label : undefined);
    expect(homePage(route.stored()).sections).toEqual(homePage(site).sections);
  }

  // The two walk tests below each visit about half of the page's missing
  // texts with the browser slowed ten times. Each needs more than the
  // default 15 seconds.
  it("marks every missing text, rich-text body and panel fields too, and shows each with 'Next missing text': the first half", async () => {
    const workspaceId = "workspace_languages_every_missing_first";
    const { host, route, site, next, firstHalf } =
      await mountMissingTextWalk(workspaceId);
    await walkMissingTextsSlowed(host, route, next, firstHalf);
    expectWalkStored(route, site, firstHalf);
    await clearContentEditorOutbox(workspaceId);
  }, 60_000);

  it("marks every missing text, rich-text body and panel fields too, and shows each with 'Next missing text': the second half", async () => {
    const workspaceId = "workspace_languages_every_missing_second";
    const { host, route, site, next, firstHalf, secondHalf } =
      await mountMissingTextWalk(workspaceId);
    // The first half at full speed. The first test checks it slowed.
    await walkTo(host, site, firstHalf[firstHalf.length - 1]!);
    await walkMissingTextsSlowed(host, route, next, secondHalf);
    expectWalkStored(route, site, secondHalf);
    await clearContentEditorOutbox(workspaceId);
  }, 60_000);

  it("stops 'Next missing text' when the owner clicks another text and types, so the caret, the text and the selection stay theirs", async () => {
    const workspaceId = "workspace_languages_owner_acts";
    await clearContentEditorOutbox(workspaceId);
    fakeRevisionsRoute(twoLanguageSite());
    const { host } = mount(workspaceId, twoLanguageSite(), { language: "fr" });
    await enterEditMode(host);
    await waitFor(
      () => canvasText(host, "section_proof.quote") !== null,
      "the canvas texts",
    );
    // "Next missing text" walks to the last text before the newsletter
    // section, so the next one is the newsletter's title. That title is only
    // in the newsletter's own fields, which draw after the section is
    // selected.
    const next = buttonNamed(host, "Next missing text →")!;
    await walkTo(host, twoLanguageSite(), "metric_control.label");

    // On a slow device the newsletter's fields draw late. The owner does
    // not wait: they click the proof quote on the canvas and type. A click
    // presses the pointer, then moves the focus, and the keys follow.
    await cdp().send("Emulation.setCPUThrottlingRate", { rate: 10 });
    next.focus();
    next.click();
    await new Promise((resolve) => window.requestAnimationFrame(resolve));
    const quote = canvasText(host, "section_proof.quote")!;
    quote.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true, composed: true }),
    );
    quote.focus();
    await userEvent.keyboard("Oui");

    // Long enough for the newsletter's fields to draw and for the old
    // retry to end.
    await new Promise((resolve) => window.setTimeout(resolve, 2_000));
    await cdp().send("Emulation.setCPUThrottlingRate", { rate: 1 });
    expect(focusedFieldPath()).toBe("section_proof.quote");
    expect(canvasText(host, "section_proof.quote")?.textContent).toContain("Oui");
    // The quote's section stays selected: the newsletter's fields are not
    // shown, and the page's field list, which shows when no section is
    // selected, is not shown either.
    expect(
      document.querySelector('[data-field-path="section_newsletter.props.title"]'),
    ).toBeNull();
    expect(document.querySelector(".editor-side-page")).toBeNull();
    await clearContentEditorOutbox(workspaceId);
  });

  it("puts the focus nowhere by itself: after 'Next missing text' it stays on the button", async () => {
    const workspaceId = "workspace_languages_no_focus";
    await clearContentEditorOutbox(workspaceId);
    fakeRevisionsRoute(twoLanguageSite());
    const { host } = mount(workspaceId, twoLanguageSite(), { language: "fr" });
    await enterEditMode(host);
    await waitFor(
      () => canvasText(host, "section_proof.quote") !== null,
      "the canvas texts",
    );
    const next = buttonNamed(host, "Next missing text →")!;
    // The walk shows each text up to the last one before the newsletter.
    // The newsletter's texts are in its own fields, which draw after the
    // press. After each press, the focus is still on the button.
    await walkTo(host, twoLanguageSite(), "metric_control.label");
    expect(focusStayedOn(next), "the focus after the walk").toBe(true);
    for (const fieldPath of [
      "section_newsletter.props.title",
      "section_newsletter.props.body",
    ]) {
      await userEvent.click(next);
      // Long enough for a late focus to happen.
      await new Promise((resolve) => window.setTimeout(resolve, 500));
      expect(document.activeElement, `the focus after ${fieldPath}`).toBe(next);
      expect(markedCopies(host, fieldPath), fieldPath).not.toEqual([]);
    }
    await clearContentEditorOutbox(workspaceId);
  });

  /**
   * Walks "Next missing text" to the hero's last missing text, so the next
   * one is the story's image description. Then the browser is slowed ten
   * times and "Next" is clicked: the story is selected, and its fields draw
   * late.
   */
  async function requestStoryImageDescription(
    host: HTMLElement,
    site: SiteDefinition,
  ) {
    const next = buttonNamed(host, "Next missing text →")!;
    await walkTo(host, site, "action_explore.label");
    await cdp().send("Emulation.setCPUThrottlingRate", { rate: 10 });
    next.focus();
    next.click();
    await new Promise((resolve) => window.requestAnimationFrame(resolve));
  }

  async function mountStorySite(workspaceId: string) {
    await clearContentEditorOutbox(workspaceId);
    const route = fakeRevisionsRoute(withAttentionStory(twoLanguageSite()));
    const { host } = mount(workspaceId, withAttentionStory(twoLanguageSite()), {
      language: "fr",
    });
    await enterEditMode(host);
    await waitFor(
      () => canvasText(host, "section_story.props.title") !== null,
      "the story title on the canvas",
    );
    return { host, route };
  }

  it("does not select again after Undo rebuilds the editor while a text is marked", async () => {
    const workspaceId = "workspace_languages_undo_rebuild";
    const { host, route } = await mountStorySite(workspaceId);
    // An edit, so that Undo has something to undo. The editor is rebuilt
    // after it, as after any edit in the page's field list.
    const pageTitle = document.querySelector<HTMLInputElement>(
      '[data-field-path="page_home.title"] input',
    )!;
    await userEvent.fill(pageTitle, "Accueil");
    const undo = buttonNamed(host, "Undo")!;
    await waitFor(() => !undo.disabled, "Undo to be on");
    await waitFor(
      () => canvasText(host, "section_story.props.title") !== null,
      "the rebuilt canvas",
    );
    // The edit is saved, and the editor is open for typing again.
    await waitFor(() => route.saves.length > 0, "the save of the edit");
    await waitFor(
      () =>
        document.querySelector<HTMLInputElement>(
          '[data-field-path="page_home.title"] input',
        )?.disabled === false,
      "the editor to open again after the save",
    );

    // The page title now has French, so the walk follows the stored site.
    await requestStoryImageDescription(host, route.stored());
    // The owner presses Undo while the story's fields draw. Undo changes
    // the draft from outside the canvas, so the editor is rebuilt.
    undo.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true, composed: true }),
    );
    undo.click();
    await new Promise((resolve) => window.setTimeout(resolve, 2_000));
    await cdp().send("Emulation.setCPUThrottlingRate", { rate: 1 });
    // The rebuilt editor has no section selected, and nothing selected the
    // story again or put the caret in its image description.
    expect(focusedFieldPath()).not.toBe("section_story.props.imageAlt");
    expect(document.querySelector(".editor-side-page")).not.toBeNull();
    await clearContentEditorOutbox(workspaceId);
  });

  it("on a phone, hides 'Next missing text' and still shows the count of missing texts", async () => {
    // The phone size other editor tests use. "Next missing text" is for a
    // wide screen only; the phone version is a separate ticket (#353).
    await page.viewport(390, 844);
    const workspaceId = "workspace_languages_phone_hidden";
    await clearContentEditorOutbox(workspaceId);
    fakeRevisionsRoute(twoLanguageSite());
    const { host } = mount(workspaceId, twoLanguageSite(), { language: "fr" });
    // On a phone the Menu sheet holds the editor controls and the count.
    const edit = [
      ...host.querySelectorAll<HTMLButtonElement>(".mode-toggle button"),
    ].find((button) => button.textContent === "Edit");
    edit!.click();
    await waitFor(
      () => canvasOf(host)?.querySelector(".site-canvas") != null,
      "the editor canvas",
    );
    await userEvent.click(page.getByRole("button", { name: "Menu" }));
    const count = host.querySelector<HTMLElement>(".language-strip-count")!;
    await waitFor(
      () => count.getClientRects().length > 0 && isInView(count),
      "the count in the open Menu",
    );
    expect(count.textContent).toMatch(/texts need French on this page$/u);

    // The button is in the page, but it is not drawn and has no role.
    expect(buttonNamed(host, "Next missing text →")).toBeDefined();
    expect(
      page.getByRole("button", { name: /Next missing text/u }).query(),
      "the button in the accessibility tree",
    ).toBeNull();
    expect(
      buttonNamed(host, "Next missing text →")!.getClientRects().length,
      "the drawn button",
    ).toBe(0);
    await clearContentEditorOutbox(workspaceId);
  });

  it("comes back to the same page and language after 'Reload latest' and 'Start a fresh draft'", async () => {
    const site: SiteDefinition = {
      ...withSecondPage(),
      site: {
        ...withSecondPage().site,
        languages: { default: "en", available: ["en", "fr"], addressMode: "single" },
      },
    };
    const quote = `${secondPageId}.${secondPageSectionId}.quote`;

    // "Reload latest" after a save that met another tab's save.
    const conflictWorkspace = "workspace_languages_reload_latest";
    await clearContentEditorOutbox(conflictWorkspace);
    fakeRevisionsRoute(site, { conflict: true });
    const conflicted = mount(conflictWorkspace, site, {
      language: "fr",
      pageId: secondPageId,
    });
    await enterEditMode(conflicted.host);
    await waitFor(() => canvasText(conflicted.host, quote) !== null, "the about quote");
    await typeOnCanvas(conflicted.host, quote, "Une citation");
    await waitFor(
      () => buttonNamed(conflicted.host, "Reload latest")?.disabled === false,
      "the 'Reload latest' control",
    );
    const reloaded = nextNavigation();
    await userEvent.click(buttonNamed(conflicted.host, "Reload latest")!);
    const reloadAddress = new URL(await reloaded);
    expect(reloadAddress.searchParams.get("page")).toBe(secondPageId);
    expect(reloadAddress.searchParams.get("lang")).toBe("fr");
    expect(reloadAddress.searchParams.get("workspace")).toBe(conflictWorkspace);
    expect(reloadAddress.searchParams.get("recovery")).not.toBeNull();
    unmount(conflicted);
    await clearContentEditorOutbox(conflictWorkspace);

    // "Start a fresh draft" from a draft made on an older site.
    const staleWorkspace = "workspace_languages_fresh_draft";
    await clearContentEditorOutbox(staleWorkspace);
    fakeRevisionsRoute(site);
    const stale = mount(staleWorkspace, site, {
      language: "fr",
      pageId: secondPageId,
      stale: true,
    });
    await waitFor(
      () => buttonNamed(stale.host, "Start a fresh draft")?.disabled === false,
      "the 'Start a fresh draft' control",
    );
    const fresh = nextNavigation();
    await userEvent.click(buttonNamed(stale.host, "Start a fresh draft")!);
    const freshAddress = new URL(await fresh);
    expect(freshAddress.searchParams.get("page")).toBe(secondPageId);
    expect(freshAddress.searchParams.get("lang")).toBe("fr");
    expect(freshAddress.searchParams.get("workspace")).toBe(
      "workspace_languages_fresh",
    );
    await clearContentEditorOutbox(staleWorkspace);
  });

  it("saves typed French as a translation, leaves English alone, and undoes across a switch", async () => {
    const workspaceId = "workspace_languages_type";
    await clearContentEditorOutbox(workspaceId);
    const route = fakeRevisionsRoute(twoLanguageSite());
    const { host } = mount(workspaceId, twoLanguageSite(), { language: "fr" });
    await enterEditMode(host);
    await waitFor(
      () => canvasText(host, "section_proof.quote") !== null,
      "the proof quote",
    );

    await typeOnCanvas(host, "section_proof.quote", "Une citation en français");
    await waitFor(() => route.saves.length > 0, "the autosave");
    expect(route.saves[0]!.edits).toEqual([
      {
        path: "section_proof.quote",
        format: "plainText",
        value: "Une citation en français",
        language: "fr",
      },
    ]);
    await waitFor(
      () =>
        findTranslation(route.stored(), "fr", "section_proof.quote", registry)
          ?.value === "Une citation en français",
      "the stored translation",
    );
    const storedProof = homePage(route.stored()).sections.find(
      ({ id }) => id === "section_proof",
    );
    expect(storedProof?.type === "proof" ? storedProof.quote : "").toBe(
      englishProofQuote,
    );

    // English shows the English quote, unchanged.
    await userEvent.click(languageButton(host, "English"));
    await waitFor(
      () => canvasText(host, "section_proof.quote")?.textContent === englishProofQuote,
      "the English quote",
    );

    // Undo from the English view takes the French edit back.
    const undo = host.querySelector<HTMLButtonElement>('button[aria-label="Undo"]')
      ?? buttonNamed(host, "Undo");
    expect(undo).toBeDefined();
    await waitFor(() => undo!.disabled === false, "Undo to be ready");
    await userEvent.click(undo!);
    await userEvent.click(languageButton(host, "French"));
    await waitFor(
      () =>
        canvasText(host, "section_proof.quote")?.textContent === englishProofQuote &&
        canvasText(host, "section_proof.quote")?.classList.contains(
          "inline-text-missing",
        ) === true,
      "the French quote to be missing again",
    );
    await waitFor(
      () =>
        findTranslation(route.stored(), "fr", "section_proof.quote", registry) ===
        undefined,
      "the undo to save",
    );
    expect(route.saves.at(-1)?.clearedTranslations).toEqual([
      { language: "fr", path: "section_proof.quote" },
    ]);
    await clearContentEditorOutbox(workspaceId);
  });

  it("moves a section in French and English gets the same order", async () => {
    const workspaceId = "workspace_languages_move";
    await clearContentEditorOutbox(workspaceId);
    const route = fakeRevisionsRoute(twoLanguageSite());
    const { host } = mount(workspaceId, twoLanguageSite(), { language: "fr" });
    await enterEditMode(host);
    await selectSection(host, "section_proof");
    const orderBefore = homePage(twoLanguageSite()).sections.map(({ id }) => id);
    await userEvent.click(
      host.querySelector<HTMLButtonElement>('button[aria-label="Move section up"]')!,
    );
    await waitFor(
      () => route.saves.some((save) => (save.compositions ?? []).length > 0),
      "the save of the new order",
    );
    const expected = [...orderBefore];
    const at = expected.indexOf("section_proof");
    [expected[at - 1], expected[at]] = [expected[at]!, expected[at - 1]!];
    await waitFor(
      () =>
        homePage(route.stored()).sections.map(({ id }) => id).join() ===
        expected.join(),
      "the stored order",
    );
    // The translation on the hero title stays where it was.
    expect(
      findTranslation(route.stored(), "fr", "section_hero.title", registry)?.value,
    ).toBe("Un site que vous pouvez faire évoluer");

    await userEvent.click(languageButton(host, "English"));
    await waitFor(
      () => {
        const ids = [
          ...(canvasOf(host)?.querySelectorAll<HTMLElement>(".site-canvas section[id]") ??
            []),
        ].map(({ id }) => id);
        return ids.indexOf("section_proof") < ids.indexOf(expected[at]!);
      },
      "the English canvas in the new order",
    );
    await clearContentEditorOutbox(workspaceId);
  });

  it("offers typed French back after a crash before the save, with English unchanged", async () => {
    const workspaceId = "workspace_languages_crash";
    await clearContentEditorOutbox(workspaceId);
    // The save never answers: the tab "crashes" with the French unsaved.
    const route = fakeRevisionsRoute(twoLanguageSite(), { hang: true });
    const first = mount(workspaceId, twoLanguageSite(), { language: "fr" });
    await enterEditMode(first.host);
    await waitFor(
      () => canvasText(first.host, "section_proof.quote") !== null,
      "the proof quote",
    );
    await typeOnCanvas(first.host, "section_proof.quote", "Texte non enregistré");
    let record = await readContentEditorOutbox(workspaceId);
    for (let index = 0; index < 50 && record === null; index += 1) {
      await new Promise((resolve) => window.setTimeout(resolve, 20));
      record = await readContentEditorOutbox(workspaceId);
    }
    expect(record?.edits).toContainEqual(
      expect.objectContaining({
        path: "section_proof.quote",
        language: "fr",
        value: "Texte non enregistré",
      }),
    );
    unmount(first);
    vi.unstubAllGlobals();

    // Reload on the same stored draft: the French comes back from the outbox.
    fakeRevisionsRoute(twoLanguageSite(), { hang: true });
    const second = mount(workspaceId, twoLanguageSite(), { language: "fr" });
    await waitFor(
      () =>
        second.host.textContent?.includes(
          "Unsaved browser edits were recovered. Some are in French.",
        ) === true,
      "the recovery message",
    );
    await enterEditMode(second.host);
    await waitFor(
      () =>
        canvasText(second.host, "section_proof.quote")?.textContent ===
        "Texte non enregistré",
      "the recovered French quote",
    );
    await userEvent.click(languageButton(second.host, "English"));
    await waitFor(
      () =>
        canvasText(second.host, "section_proof.quote")?.textContent ===
        englishProofQuote,
      "the English quote, unchanged",
    );
    expect(route.saves.every((save) =>
      save.edits.every((edit) => edit.language === "fr"),
    )).toBe(true);
    await clearContentEditorOutbox(workspaceId);
  });

  it("offers French typed during a save back after the tab closes, with English unchanged (#335)", async () => {
    const workspaceId = "workspace_languages_closed_during_save";
    await clearContentEditorOutbox(workspaceId);
    // The first save never answers: the tab closes while it runs.
    const first = fakeRevisionsRoute(twoLanguageSite(), { hang: true });
    const closing = mount(workspaceId, twoLanguageSite(), { language: "fr" });
    await enterEditMode(closing.host);
    await waitFor(
      () => canvasText(closing.host, "section_proof.quote") !== null,
      "the proof quote",
    );
    await typeOnCanvas(closing.host, "section_proof.quote", "Texte envoyé");
    await waitFor(() => first.saves.length === 1, "the first save");
    await typeOnCanvas(
      closing.host,
      "section_proof.quote",
      "Texte tapé pendant la sauvegarde",
    );
    // Browser recovery storage holds the newer French beside the attempt.
    let record = await readContentEditorOutbox(workspaceId);
    for (
      let index = 0;
      index < 50 &&
      !(record?.newerEdits ?? []).some(
        (edit) => edit.value === "Texte tapé pendant la sauvegarde",
      );
      index += 1
    ) {
      await new Promise((resolve) => window.setTimeout(resolve, 20));
      record = await readContentEditorOutbox(workspaceId);
    }
    expect(record?.attempt).toBeDefined();
    expect(record?.newerEdits).toContainEqual(
      expect.objectContaining({
        path: "section_proof.quote",
        language: "fr",
        baseValue: "Texte envoyé",
        value: "Texte tapé pendant la sauvegarde",
      }),
    );
    unmount(closing);
    vi.unstubAllGlobals();

    // Reload on the same stored draft.
    const route = fakeRevisionsRoute(twoLanguageSite());
    const reloaded = mount(workspaceId, twoLanguageSite(), { language: "fr" });
    await enterEditMode(reloaded.host);
    await waitFor(
      () =>
        canvasText(reloaded.host, "section_proof.quote")?.textContent ===
        "Texte tapé pendant la sauvegarde",
      "the French typed during the save",
    );
    // The stored attempt is sent again first, then the newer French.
    await waitFor(() => route.saves.length === 2, "the two saves");
    expect(route.saves[0]).toEqual(first.saves[0]);
    expect(route.saves[1]!.baseRevision).toBe(3);
    expect(route.saves[1]!.edits).toContainEqual(
      expect.objectContaining({
        path: "section_proof.quote",
        language: "fr",
        value: "Texte tapé pendant la sauvegarde",
      }),
    );
    await userEvent.click(languageButton(reloaded.host, "English"));
    await waitFor(
      () =>
        canvasText(reloaded.host, "section_proof.quote")?.textContent ===
        englishProofQuote,
      "the English quote, unchanged",
    );
    expect(
      route.saves.every((save) =>
        save.edits.every((edit) => edit.language === "fr"),
      ),
    ).toBe(true);
    await clearContentEditorOutbox(workspaceId);
  });
});

describe("a text styled in capitals in the French view (#349)", () => {
  const eyebrowPath = "section_hero.eyebrow";
  const titlePath = "section_hero.title";

  /**
   * Selects the whole canvas text, types over it with real key presses, and
   * leaves it. The file's typeOnCanvas sets the text directly; key presses
   * type the letters the way the owner does, so the case-only edit is a
   * real edit.
   */
  async function typeOverOnCanvas(
    host: HTMLElement,
    fieldPath: string,
    next: string,
  ): Promise<void> {
    const target = canvasText(host, fieldPath);
    expect(target).not.toBeNull();
    target!.focus();
    target!.ownerDocument.getSelection()!.selectAllChildren(target!);
    await userEvent.keyboard(next);
    target!.blur();
  }

  /** The hero eyebrow on the canvas, checked to show in capitals. */
  async function capitalsEyebrow(host: HTMLElement): Promise<HTMLElement> {
    await waitFor(() => canvasText(host, eyebrowPath) !== null, "the eyebrow");
    const eyebrow = canvasText(host, eyebrowPath)!;
    // The public stylesheet shows every eyebrow in capitals. The test is only
    // meaningful while that is so.
    expect(
      eyebrow.ownerDocument.defaultView!.getComputedStyle(eyebrow).textTransform,
    ).toBe("uppercase");
    return eyebrow;
  }

  it("stores no French when the caret only visits a text with no French yet", async () => {
    const workspaceId = "workspace_languages_capitals_visit";
    await clearContentEditorOutbox(workspaceId);
    const route = fakeRevisionsRoute(twoLanguageSite());
    const { host } = mount(workspaceId, twoLanguageSite(), { language: "fr" });
    await enterEditMode(host);
    const eyebrow = await capitalsEyebrow(host);
    expect(eyebrow.classList.contains("inline-text-missing")).toBe(true);
    const english = eyebrow.textContent;

    eyebrow.focus();
    expect(eyebrow.ownerDocument.activeElement).toBe(eyebrow);
    eyebrow.blur();

    // A real French edit to another text starts a save. That save carries
    // every edit the editor holds, so the visit must not be in it.
    await typeOverOnCanvas(host, titlePath, "Un autre titre");
    await waitFor(() => route.saves.length > 0, "the save of the French title");
    expect(route.saves).toHaveLength(1);
    expect(route.saves[0]!.edits).toEqual([
      {
        path: titlePath,
        format: "plainText",
        value: "Un autre titre",
        language: "fr",
      },
    ]);
    await waitFor(
      () =>
        findTranslation(route.stored(), "fr", titlePath, registry)?.value ===
        "Un autre titre",
      "the stored French title",
    );
    expect(findTranslation(route.stored(), "fr", eyebrowPath, registry))
      .toBeUndefined();
    expect(canvasText(host, eyebrowPath)!.textContent).toBe(english);
    expect(
      canvasText(host, eyebrowPath)!.classList.contains("inline-text-missing"),
    ).toBe(true);
    await clearContentEditorOutbox(workspaceId);
  });

  it("stores a French edit that only changes letter case", async () => {
    const workspaceId = "workspace_languages_capitals_case";
    await clearContentEditorOutbox(workspaceId);
    const french = "Un travail indépendant";
    const site = setTranslation(
      twoLanguageSite(),
      "fr",
      eyebrowPath,
      french,
      registry,
    );
    const route = fakeRevisionsRoute(site);
    const { host } = mount(workspaceId, site, { language: "fr" });
    await enterEditMode(host);
    const eyebrow = await capitalsEyebrow(host);
    expect(eyebrow.textContent).toBe(french);

    await typeOverOnCanvas(host, eyebrowPath, french.toLowerCase());
    await waitFor(
      () =>
        findTranslation(route.stored(), "fr", eyebrowPath, registry)?.value ===
        french.toLowerCase(),
      "the French eyebrow in small letters",
    );

    // On screen this reads the same as before; the typed capitals are stored.
    await typeOverOnCanvas(host, eyebrowPath, french.toUpperCase());
    await waitFor(
      () =>
        findTranslation(route.stored(), "fr", eyebrowPath, registry)?.value ===
        french.toUpperCase(),
      "the French eyebrow in capitals",
    );
    // Every save holds only the French eyebrow. Any other edit is named.
    expect(
      route.saves
        .flatMap(({ workspaceId: saved, edits }) =>
          edits.map((edit) => ({ workspaceId: saved, ...edit })),
        )
        .filter(
          ({ path, language }) => path !== eyebrowPath || language !== "fr",
        ),
    ).toEqual([]);
    await clearContentEditorOutbox(workspaceId);
  });
});

/**
 * Issue #300 in a real browser: out-of-date marks with the old and the new
 * English side by side, "Still correct", the hint on English text that has
 * French, and the section and page language controls. Screenshots go under
 * `__screenshots__/cms-300-evidence/`, which Git ignores.
 */
describe("out-of-date marks and language controls (#300)", () => {
  const evidence300 = "__screenshots__/cms-300-evidence";
  const newEnglishTitle = "A site you can grow, now and later";
  const newEnglishBody = createRichTextDocumentFromPlainText(
    "Write to us today. We answer within two days.",
  );
  const newEnglishEmailLabel = "Write to the studio";

  /**
   * The two-language site where three French texts were written before their
   * English changed: the hero title (plain text on the canvas), the contact
   * body (rich text on the canvas) and the email button label (plain text in
   * the side panel's field list).
   */
  function outOfDateSite(): SiteDefinition {
    let site = twoLanguageSite();
    site = setTranslation(
      site,
      "fr",
      "section_contact.body",
      createRichTextDocumentFromPlainText("Écrivez-nous."),
      registry,
    );
    site = setTranslation(site, "fr", "action_email.label", "Écrire au studio", registry);
    const edited = applySiteDefinitionEdits(
      site,
      [
        { path: "section_hero.title", value: newEnglishTitle },
        {
          path: "section_contact.body",
          format: "richText",
          value: serializeRichTextDocument(newEnglishBody),
        },
        { path: "action_email.label", value: newEnglishEmailLabel },
      ],
      (value): value is SiteDefinition =>
        isSiteDefinitionWithPageComponents(value, registry),
      registry,
    );
    if (!edited.ok) throw new Error("expected the English edits to apply");
    return edited.definition;
  }

  const englishContactBody = (() => {
    const contact = homePage(installedSiteDefinition).sections.find(
      ({ id }) => id === "section_contact",
    );
    if (contact?.type !== "callToAction") throw new Error("expected_contact_fixture");
    return contact.body;
  })();

  function stripCheck(host: HTMLElement): HTMLElement | null {
    return host.querySelector<HTMLElement>(".language-strip-check .translation-check");
  }

  function sides(check: HTMLElement) {
    return [...check.querySelectorAll<HTMLElement>(".translation-check-side")].map(
      (side) => ({
        label: side.querySelector(".translation-check-label")?.textContent,
        text: side.querySelector(".translation-check-text")?.textContent,
      }),
    );
  }

  it("marks a French plain text whose English changed, shows the old and the new English side by side, and 'Still correct' confirms it", async () => {
    const workspaceId = "workspace_out_of_date_plain";
    await clearContentEditorOutbox(workspaceId);
    const route = fakeRevisionsRoute(outOfDateSite());
    const { host } = mount(workspaceId, outOfDateSite(), { language: "fr" });
    await enterEditMode(host);
    await waitFor(() => canvasText(host, "section_hero.title") !== null, "the hero title");

    const title = canvasText(host, "section_hero.title")!;
    expect(title.textContent).toBe("Un site que vous pouvez faire évoluer");
    expect(title.nextElementSibling?.textContent).toBe("↻ English changed — check this");
    expect(host.querySelector(".language-strip-count")?.textContent).toMatch(
      / · 3 to check$/u,
    );

    title.focus();
    await waitFor(() => stripCheck(host) !== null, "the check of the hero title");
    expect(sides(stripCheck(host)!)).toEqual([
      { label: "Old English", text: englishHeroTitle },
      { label: "New English", text: newEnglishTitle },
    ]);
    await page.screenshot({ path: `${evidence300}/01-check-plain-text.png` });

    await userEvent.click(buttonNamed(host, "✓ Still correct")!);
    await waitFor(
      () => canvasText(host, "section_hero.title")?.nextElementSibling === null,
      "the mark to go",
    );
    await waitFor(
      () =>
        findTranslation(route.stored(), "fr", "section_hero.title", registry)?.basis ===
        newEnglishTitle,
      "the stored basis",
    );
    expect(findTranslation(route.stored(), "fr", "section_hero.title", registry)?.value).toBe(
      "Un site que vous pouvez faire évoluer",
    );
    expect(
      route.saves.some((save) =>
        save.edits.some(
          (edit) => edit.path === "section_hero.title" && edit.language === "fr",
        ),
      ),
    ).toBe(true);
    expect(host.querySelector(".language-strip-count")?.textContent).toMatch(
      / · 2 to check$/u,
    );
    await clearContentEditorOutbox(workspaceId);
  });

  it("shows the old and the new English of a rich text side by side, and 'Still correct' stores the new document", async () => {
    const workspaceId = "workspace_out_of_date_rich";
    await clearContentEditorOutbox(workspaceId);
    const route = fakeRevisionsRoute(outOfDateSite());
    const { host } = mount(workspaceId, outOfDateSite(), { language: "fr" });
    await enterEditMode(host);
    const holder = () =>
      canvasOf(host)?.querySelector<HTMLElement>(
        '[data-field-path="section_contact.body"]',
      ) ?? null;
    await waitFor(() => holder() !== null, "the contact body");
    expect(holder()!.querySelector(".check-translation-mark")?.textContent).toBe(
      "↻ English changed — check this",
    );

    holder()!.querySelector<HTMLElement>("[contenteditable]")!.focus();
    await waitFor(() => stripCheck(host) !== null, "the check of the contact body");
    const [before, after] = sides(stripCheck(host)!);
    expect(before!.label).toBe("Old English");
    expect(after!.label).toBe("New English");
    expect(after!.text).toBe("Write to us today. We answer within two days.");
    expect(before!.text).not.toBe(after!.text);
    expect(stripCheck(host)!.querySelectorAll(".translation-check-rich p").length).toBe(
      englishContactBody.children.filter((block) => block.type === "paragraph").length + 1,
    );
    canvasOf(host)!.getElementById("section_contact")!.scrollIntoView({ behavior: "instant" });
    await page.screenshot({ path: `${evidence300}/02-check-rich-text.png` });

    await userEvent.click(buttonNamed(host, "✓ Still correct")!);
    await waitFor(
      () =>
        JSON.stringify(
          findTranslation(route.stored(), "fr", "section_contact.body", registry)?.basis,
        ) === JSON.stringify(newEnglishBody),
      "the stored basis of the rich text",
    );
    expect(
      findTranslation(route.stored(), "fr", "section_contact.body", registry)?.value,
    ).toEqual(createRichTextDocumentFromPlainText("Écrivez-nous."));
    await clearContentEditorOutbox(workspaceId);
  });

  it("opens the old and the new English from the mark in the field list, and an edit of the French clears the mark", async () => {
    const workspaceId = "workspace_out_of_date_panel";
    await clearContentEditorOutbox(workspaceId);
    const route = fakeRevisionsRoute(outOfDateSite());
    const { host } = mount(workspaceId, outOfDateSite(), { language: "fr" });
    await enterEditMode(host);
    const field = () =>
      document.querySelector<HTMLElement>('[data-field-path="action_email.label"]');
    await waitFor(() => field() !== null, "the email label field");
    const mark = field()!.querySelector<HTMLButtonElement>("button.check-translation-mark")!;
    expect(mark.textContent).toBe("↻ English changed — check this");
    expect(mark.getAttribute("aria-expanded")).toBe("false");

    await userEvent.click(mark);
    await waitFor(
      () => field()!.querySelector(".translation-check") !== null,
      "the check in the field list",
    );
    expect(mark.getAttribute("aria-expanded")).toBe("true");
    const check = field()!.querySelector<HTMLElement>(".translation-check")!;
    expect(sides(check)[1]).toEqual({ label: "New English", text: newEnglishEmailLabel });
    // The check sits next to the French field, before its input.
    expect(
      check.compareDocumentPosition(field()!.querySelector("input")!) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    field()!.scrollIntoView({ block: "center" });
    await page.screenshot({ path: `${evidence300}/03-check-in-field-list.png` });

    // Editing the French text confirms it too.
    await userEvent.fill(field()!.querySelector("input")!, "Écrire à l'atelier");
    await waitFor(
      () => field()!.querySelector(".check-translation-mark") === null,
      "the mark to go after the edit",
    );
    await waitFor(
      () =>
        findTranslation(route.stored(), "fr", "action_email.label", registry)?.basis ===
        newEnglishEmailLabel,
      "the stored basis after the edit",
    );
    await clearContentEditorOutbox(workspaceId);
  });

  it("keeps an unsaved 'Still correct' through a reload before the save", async () => {
    const workspaceId = "workspace_out_of_date_reload";
    await clearContentEditorOutbox(workspaceId);
    // The first page never gets an answer: no check reaches the server.
    const first = fakeRevisionsRoute(outOfDateSite(), { hang: true });
    const closing = mount(workspaceId, outOfDateSite(), { language: "fr" });
    await enterEditMode(closing.host);
    await waitFor(
      () => canvasText(closing.host, "section_hero.title") !== null,
      "the hero title",
    );
    canvasText(closing.host, "section_hero.title")!.focus();
    await waitFor(() => stripCheck(closing.host) !== null, "the check of the hero title");
    await userEvent.click(buttonNamed(closing.host, "✓ Still correct")!);
    // Browser recovery storage holds the check, with the English it was
    // checked against, before any save answers.
    let record = await readContentEditorOutbox(workspaceId);
    const holdsCheck = () =>
      [...(record?.edits ?? []), ...(record?.newerEdits ?? [])].some(
        (edit) =>
          edit.path === "section_hero.title" &&
          edit.language === "fr" &&
          edit.basis === newEnglishTitle,
      );
    for (let index = 0; index < 50 && !holdsCheck(); index += 1) {
      await new Promise((resolve) => window.setTimeout(resolve, 20));
      record = await readContentEditorOutbox(workspaceId);
    }
    expect(holdsCheck()).toBe(true);
    expect(
      findTranslation(first.stored(), "fr", "section_hero.title", registry)?.basis,
    ).not.toBe(newEnglishTitle);
    unmount(closing);
    vi.unstubAllGlobals();

    // Reload on the same stored draft: the check comes back and is saved.
    const route = fakeRevisionsRoute(outOfDateSite());
    const reloaded = mount(workspaceId, outOfDateSite(), { language: "fr" });
    await enterEditMode(reloaded.host);
    await waitFor(
      () =>
        findTranslation(route.stored(), "fr", "section_hero.title", registry)?.basis ===
        newEnglishTitle,
      "the stored basis after the reload",
    );
    await waitFor(
      () => canvasText(reloaded.host, "section_hero.title")?.nextElementSibling === null,
      "no mark on the hero title after the reload",
    );
    await clearContentEditorOutbox(workspaceId);
  });

  it("keeps the name of an out-of-date field on its input, and works the check from the keyboard", async () => {
    const workspaceId = "workspace_out_of_date_keyboard";
    await clearContentEditorOutbox(workspaceId);
    const route = fakeRevisionsRoute(outOfDateSite());
    const { host } = mount(workspaceId, outOfDateSite(), { language: "fr" });
    await enterEditMode(host);
    const field = () =>
      document.querySelector<HTMLElement>('[data-field-path="action_email.label"]');
    await waitFor(() => field() !== null, "the email label field");
    const input = field()!.querySelector<HTMLInputElement>("input")!;
    const name = field()!.querySelector("label")!.textContent!;

    // The input is named by the field's label alone. No button sits inside
    // a label, so no button can take the input's name.
    expect(name).not.toBe("");
    expect([...input.labels!].map((label) => label.textContent)).toEqual([name]);
    expect(field()!.querySelector("label button")).toBeNull();
    await expect.element(page.getByRole("textbox", { name, exact: true })).toBe(input);

    // The mark opens the check with Enter, and "Still correct" confirms it.
    const mark = field()!.querySelector<HTMLButtonElement>("button.check-translation-mark")!;
    mark.focus();
    await userEvent.keyboard("{Enter}");
    await waitFor(
      () => field()!.querySelector(".translation-check") !== null,
      "the check opened from the keyboard",
    );
    const confirm = field()!.querySelector<HTMLButtonElement>(
      ".translation-check-confirm",
    )!;
    confirm.focus();
    await userEvent.keyboard("{Enter}");
    await waitFor(
      () => field()!.querySelector(".check-translation-mark") === null,
      "the mark to go after Still correct",
    );
    await waitFor(
      () =>
        findTranslation(route.stored(), "fr", "action_email.label", registry)?.basis ===
        newEnglishEmailLabel,
      "the stored basis after Still correct",
    );
    await clearContentEditorOutbox(workspaceId);
  });

  it("says in English that French exists for a text and will be marked for checking", async () => {
    const workspaceId = "workspace_out_of_date_hint";
    await clearContentEditorOutbox(workspaceId);
    const site = setTranslation(
      twoLanguageSite(),
      "fr",
      "action_email.label",
      "Écrire au studio",
      registry,
    );
    fakeRevisionsRoute(site);
    const { host } = mount(workspaceId, site);
    await enterEditMode(host);
    const hint = "French exists for this text. It will be marked for checking.";
    await waitFor(
      () =>
        document
          .querySelector('[data-field-path="action_email.label"] .editor-field-hint')
          ?.textContent?.includes(hint) === true,
      "the hint on the email label",
    );
    // A text with no French has no such hint.
    expect(
      document
        .querySelector('[data-field-path="action_start.label"] .editor-field-hint')
        ?.textContent ?? "",
    ).not.toContain("French exists");

    await waitFor(() => canvasText(host, "section_hero.title") !== null, "the hero title");
    canvasText(host, "section_hero.title")!.focus();
    await waitFor(
      () => host.querySelector(".language-strip-count")?.textContent === hint,
      "the hint for the canvas text",
    );
    await page.screenshot({ path: `${evidence300}/04-english-hint.png` });
    await clearContentEditorOutbox(workspaceId);
  });

  it("starts a section added in the French view hidden in English, until it is shown there", async () => {
    const workspaceId = "workspace_section_added_french";
    await clearContentEditorOutbox(workspaceId);
    const route = fakeRevisionsRoute(twoLanguageSite());
    const { host } = mount(workspaceId, twoLanguageSite(), { language: "fr" });
    await enterEditMode(host);
    const sectionsBefore = homePage(twoLanguageSite()).sections.map(({ id }) => id);

    await userEvent.click(host.querySelector<HTMLElement>(".add-section-menu summary")!);
    const choice = host.querySelector<HTMLButtonElement>(
      '.add-section-menu [role="group"] button',
    )!;
    await userEvent.click(choice);
    const added = () =>
      homePage(route.stored()).sections.find(({ id }) => !sectionsBefore.includes(id));
    await waitFor(() => added() !== undefined, "the saved new section");
    expect(added()!.hiddenIn).toEqual(["en"]);

    await clearContentEditorOutbox(workspaceId);
  });

  it("dims a section hidden in English in the English view, with 'Show in English'", async () => {
    const workspaceId = "workspace_section_show_english";
    await clearContentEditorOutbox(workspaceId);
    const site: SiteDefinition = {
      ...twoLanguageSite(),
      pages: twoLanguageSite().pages.map((sitePage) =>
        sitePage.id !== homePage(twoLanguageSite()).id
          ? sitePage
          : {
              ...sitePage,
              sections: sitePage.sections.map((section) =>
                section.id === "section_proof" ? { ...section, hiddenIn: ["en"] } : section,
              ),
            },
      ),
    };
    const route = fakeRevisionsRoute(site);
    const { host } = mount(workspaceId, site);
    await enterEditMode(host);
    const note = () =>
      canvasOf(host)?.querySelector<HTMLElement>(".section-hidden-note") ?? null;
    await waitFor(() => note() !== null, "the hidden section note in English");
    expect(note()!.textContent).toBe("Shown in French only — Show in English");
    note()!.scrollIntoView({ behavior: "instant", block: "center" });
    await page.screenshot({ path: `${evidence300}/05-shown-in-french-only.png` });

    await userEvent.click(note()!.querySelector("button")!);
    const proof = () =>
      homePage(route.stored()).sections.find(({ id }) => id === "section_proof");
    await waitFor(() => proof()?.hiddenIn === undefined, "the section shown in English");
    await waitFor(() => note() === null, "the note to go");
    await clearContentEditorOutbox(workspaceId);
  });

  it("hides a section in French from the section menu, and says so in the French view", async () => {
    const workspaceId = "workspace_section_hide_french";
    await clearContentEditorOutbox(workspaceId);
    const route = fakeRevisionsRoute(twoLanguageSite());
    const { host } = mount(workspaceId, twoLanguageSite(), { language: "fr" });
    await enterEditMode(host);
    await selectSection(host, "section_proof");

    const menu = host.querySelector<HTMLElement>(".section-language-menu summary")!;
    expect(menu.textContent).toBe("ENFR");
    await userEvent.click(menu);
    await page.screenshot({ path: `${evidence300}/06-section-language-menu.png` });
    await userEvent.click(buttonNamed(host, "Hide in French")!);

    const proof = () =>
      homePage(route.stored()).sections.find(({ id }) => id === "section_proof");
    await waitFor(() => proof()?.hiddenIn?.[0] === "fr", "the saved hidden section");
    const note = () =>
      canvasOf(host)?.querySelector<HTMLElement>(".section-hidden-note") ?? null;
    await waitFor(() => note() !== null, "the hidden section note in French");
    expect(note()!.textContent).toBe("Shown in English only — Show in French");
    // The last language a section is shown in cannot be hidden.
    await selectSection(host, "section_proof");
    await userEvent.click(host.querySelector<HTMLElement>(".section-language-menu summary")!);
    expect(buttonNamed(host, "Hide in English")?.disabled).toBe(true);
    await clearContentEditorOutbox(workspaceId);
  });

  it("says once in a session that layout and photos are shared", async () => {
    window.sessionStorage.removeItem("foundry-cms:editor:shared-layout-note");
    const workspaceId = "workspace_shared_layout_note";
    await clearContentEditorOutbox(workspaceId);
    fakeRevisionsRoute(twoLanguageSite());
    const first = mount(workspaceId, twoLanguageSite(), { language: "fr" });
    await waitFor(
      () => first.host.querySelector(".language-strip-note") !== null,
      "the shared layout note",
    );
    expect(first.host.querySelector(".language-strip-note")?.textContent).toBe(
      "Layout and photos are shared by English and French. OK",
    );
    unmount(first);

    const second = mount(workspaceId, twoLanguageSite(), { language: "fr" });
    await waitFor(
      () => second.host.querySelector(".language-strip") !== null,
      "the language strip",
    );
    expect(second.host.querySelector(".language-strip-note")).toBeNull();
    await clearContentEditorOutbox(workspaceId);
  });

  it("does not count a post's missing French title on the page, and 'Next missing text' never stops on it", async () => {
    const workspaceId = "workspace_post_not_on_page";
    await clearContentEditorOutbox(workspaceId);
    const postId = createBlogPostId("11111111-1111-4111-8111-111111111111");
    let site: SiteDefinition = {
      ...twoLanguageSite(),
      blog: {
        ...twoLanguageSite().blog,
        posts: [
          {
            id: postId,
            revision: 1,
            collectionState: "active",
            targetVisibility: "public",
            slug: "first-post",
            title: "First post",
            excerpt: "A first published post.",
            seo: {
              title: "First post",
              description: "A first published post.",
              keywords: [],
              shareImage: null,
            },
            mainImage: null,
            body: createRichTextDocumentFromPlainText("A first post."),
          },
        ],
      },
    };
    // Every text of the site has French, except the proof quote and the
    // post's texts.
    for (const field of listTranslatableSiteFields(site, registry)) {
      if (
        field.owner.kind === "post" ||
        field.path === "section_proof.quote" ||
        field.value === "" ||
        findTranslation(site, "fr", field.path, registry) !== undefined
      ) {
        continue;
      }
      site = setTranslation(site, "fr", field.path, field.value, registry);
    }
    expect(editorLanguageView(site, "fr", registry).missingPaths.has(`${postId}.title`)).toBe(
      true,
    );
    fakeRevisionsRoute(site);
    const { host } = mount(workspaceId, site, { language: "fr" });
    await enterEditMode(host);
    await waitFor(
      () =>
        host.querySelector(".language-strip-count")?.textContent ===
        "1 text needs French on this page",
      "the page count without the post",
    );

    const next = buttonNamed(host, "Next missing text →")!;
    for (let press = 0; press < 3; press += 1) {
      next.focus();
      next.click();
      await waitFor(
        () => markedCopies(host, "section_proof.quote").length > 0,
        `press ${press + 1} on the proof quote`,
      );
      expect(document.querySelector(`[data-field-path^="${postId}."]`)).toBeNull();
    }
    await clearContentEditorOutbox(workspaceId);
  });
});

/**
 * Issue #301: the Publish panel warns when a page has texts to write or to
 * check in another language. It never stops a publish (spec #291
 * decision 6).
 */
describe("the Publish panel warns about texts to translate (#301)", () => {
  /** Two pages in English and French. Most texts still need French. */
  function twoPagesInTwoLanguages(): SiteDefinition {
    const base = withSecondPage();
    return setTranslation(
      {
        ...base,
        site: {
          ...base.site,
          languages: { default: "en", available: ["en", "fr"], addressMode: "single" },
        },
      },
      "fr",
      "section_hero.title",
      "Un site que vous pouvez faire évoluer",
      registry,
    );
  }

  async function openPublishPanel(host: HTMLElement) {
    await userEvent.click(host.querySelector<HTMLElement>(".publish-menu > summary")!);
    const warning = host.querySelector<HTMLElement>(".publish-panel .translation-warning");
    expect(warning).not.toBeNull();
    return warning!;
  }

  it("says how many pages need French, and lists them only when asked", async () => {
    const workspaceId = "workspace_publish_warning_301";
    const site = twoPagesInTwoLanguages();
    fakeRevisionsRoute(site);
    const { host } = mount(workspaceId, site);

    const warning = await openPublishPanel(host);
    expect(
      [...warning.querySelectorAll(".translation-warning-languages li")].map(
        (line) => line.textContent,
      ),
    ).toEqual(["French: 2 pages need updating"]);

    const list = warning.querySelector<HTMLDetailsElement>("details")!;
    const links = [...list.querySelectorAll<HTMLAnchorElement>("a")];
    expect(links).toHaveLength(2);
    expect(list.open).toBe(false);
    expect(links[0]!.checkVisibility()).toBe(false);

    await userEvent.click(list.querySelector("summary")!);
    expect(list.open).toBe(true);
    expect(links[0]!.checkVisibility()).toBe(true);
    await page.screenshot({ path: `${evidence.replace("299", "301")}/publish-panel-warning.png` });
    await clearContentEditorOutbox(workspaceId);
  });

  it("keeps Publish now on with the warning shown", async () => {
    const workspaceId = "workspace_publish_enabled_301";
    const site = twoPagesInTwoLanguages();
    fakeRevisionsRoute(site, { openPreview: true });
    vi.stubGlobal("open", () => null);
    const { host } = mount(workspaceId, site);

    const warning = await openPublishPanel(host);
    await userEvent.click(buttonNamed(host, "Open the preview ↗")!);
    await waitFor(
      () => buttonNamed(host, "Publish now")?.disabled === false,
      "Publish now to turn on",
    );
    expect(warning.isConnected).toBe(true);
    expect(warning.textContent).toContain("French: 2 pages need updating");
    await clearContentEditorOutbox(workspaceId);
  });

  it("opens a listed page in the editor with the French tab active", async () => {
    const workspaceId = "workspace_publish_link_301";
    const site = twoPagesInTwoLanguages();
    fakeRevisionsRoute(site);
    const first = mount(workspaceId, site);

    const warning = await openPublishPanel(first.host);
    await userEvent.click(warning.querySelector("details > summary")!);
    const link = [...warning.querySelectorAll<HTMLAnchorElement>("a")].find(
      (candidate) => candidate.textContent?.startsWith("About (French)"),
    );
    expect(link).toBeDefined();
    // Keep this test page: the address is what the dashboard opens.
    let opened: string | undefined;
    const stay = (event: MouseEvent) => {
      opened = (event.target as HTMLElement).closest("a")?.getAttribute("href") ?? undefined;
      event.preventDefault();
    };
    window.addEventListener("click", stay);
    try {
      await userEvent.click(link!);
    } finally {
      window.removeEventListener("click", stay);
    }
    expect(opened).toBe(
      `/dash/pages?workspace=${workspaceId}&page=${secondPageId}&lang=fr`,
    );

    // The dashboard reads the page and the language from that address.
    const query = Object.fromEntries(new URL(opened!, window.location.origin).searchParams);
    unmount(first);
    const { host } = mount(workspaceId, site, {
      pageId: readEditorPageId(query),
      language: readEditorLanguage(query),
    });
    expect(languageButton(host, "French").getAttribute("aria-pressed")).toBe("true");
    await enterEditMode(host);
    await waitFor(
      () => canvasOf(host)?.querySelector(`#${secondPageSectionId}`) != null,
      "the about page on the canvas",
    );
    await clearContentEditorOutbox(workspaceId);
  });

  it("shows no warning on a one-language site", async () => {
    const workspaceId = "workspace_publish_single_301";
    const site = withSecondPage();
    fakeRevisionsRoute(site);
    const { host } = mount(workspaceId, site);

    await userEvent.click(host.querySelector<HTMLElement>(".publish-menu > summary")!);
    expect(host.querySelector(".translation-warning")).toBeNull();
    await clearContentEditorOutbox(workspaceId);
  });
});


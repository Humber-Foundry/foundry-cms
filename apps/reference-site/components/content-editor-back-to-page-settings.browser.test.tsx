import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import {
  homePage,
  pageFieldPath,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import "../app/globals.css";
import "../app/dash/dashboard.css";
import "@puckeditor/core/no-external.css";

import { clearContentEditorOutbox } from "../src/content-editor-outbox";
import { installedSiteDefinition } from "../foundry/site-definition";
import {
  backButton,
  editButton,
  editorStatus,
  enterEditMode,
  fakeRevisionsRoute,
  mount,
  pageFieldList,
  selectSectionByClick,
  sidePanelTextControl,
  unmountAll,
  waitFor,
  withFieldText,
  withFrench,
  type FakeRevisionsRoute,
  type Language,
  type MountedEditor,
} from "../src/test-support/page-field-harness";
import { focusRichText } from "../src/test-support/rich-text-focus";

/**
 * Issue #512 in a real browser, on a desktop: after a click on a canvas
 * text selects a section, the Owner gets back to the page field list.
 *
 * - While a section is selected, the top of the side panel shows a back
 *   button with the section's name, for example "‹ Hero". Its name for a
 *   screen reader is "Hero: back to page settings", and its tooltip is
 *   "Back to page settings".
 * - The back button ends the selection and shows the page field list. The
 *   focus goes to the page field list's box, named "Page settings", and the
 *   side panel shows its top.
 * - Escape does the same, but only when nothing is being typed and no menu
 *   or dialog is open. Escape in a canvas text first leaves the text (#488).
 * - A click on the empty part of the side panel does nothing.
 * - A phone keeps its "Done" button, and has no back button and no Escape.
 *
 * The page is taller than the canvas, so a test cannot pass with a click
 * below the last section. Each test checks that.
 */

const home = homePage(installedSiteDefinition);
const heroTitle = "section_hero.title";
const proofId = "section_proof";
const proofAttribution = "section_proof.attribution";
const callToAction = home.sections.find((section) => section.type === "callToAction");
if (callToAction === undefined) throw new Error("no call to action section on the home page");
const ctaId = callToAction.id;
const ctaBody = pageFieldPath(home, `${ctaId}.body`);

// Registered sections that the tests add to the home page, after the hero.
const invitationId = "section_invitation";
const invitationTitle = "section_invitation.props.title";
const storyId = "section_story";
const storyImageAlt = "section_story.props.imageAlt";
const imageStoryId = "section_image_story";
const imageStoryAlt = "section_image_story.props.imageAlt";

type Section = SiteDefinition["pages"][number]["sections"][number];

const invitation = {
  id: invitationId,
  type: "registered",
  component: "invitationNewsletter",
  props: {
    eyebrow: "An invitation",
    title: "Stay close to the useful questions",
    body: "Occasional notes about gathering people.",
    actionLabel: "Join the list",
    actionHref: "mailto:hello@example.com",
    note: "A thoughtful note now and then.",
  },
} as unknown as Section;

// A section with many side-panel fields, so the side panel scrolls: eight
// notes, the most the section takes, are taller than the panel at 1440×900.
const story = {
  id: storyId,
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
    notes: [
      { id: "note_space", body: "the space between people", tone: "green" },
      { id: "note_pause", body: "the pause before an answer", tone: "periwinkle" },
      { id: "note_word", body: "the word that comes back", tone: "yellow" },
      { id: "note_look", body: "the look before a reply", tone: "green" },
      { id: "note_question", body: "the question under the question", tone: "periwinkle" },
      { id: "note_silence", body: "the silence after a hard thing", tone: "yellow" },
      { id: "note_name", body: "the name someone uses for it", tone: "green" },
      { id: "note_step", body: "the next small step", tone: "periwinkle" },
    ],
    quote: "That is not accidental.",
    imageSrc: "/foundry-workshop.svg",
    imageAlt: "A presenter writing on a whiteboard.",
  },
} as unknown as Section;

// A section with a photo and a select field in the side panel.
const imageStory = {
  id: imageStoryId,
  type: "registered",
  component: "imageCopyStory",
  props: {
    eyebrow: "A shared practice",
    title: "Make room for a better question",
    body: "Begin with curiosity, listen closely, and make the next step together.",
    imageSrc: "/foundry-workshop.svg",
    imageAlt: "People sharing ideas around a workshop table",
    imagePosition: "start",
  },
} as unknown as Section;

/** The installed site with `added` after the hero. */
function withSections(site: SiteDefinition, added: ReadonlyArray<Section>): SiteDefinition {
  return {
    ...site,
    pages: site.pages.map((candidate) =>
      candidate.id === home.id
        ? {
            ...candidate,
            sections: [candidate.sections[0]!, ...added, ...candidate.sections.slice(1)],
          }
        : candidate,
    ),
  };
}

/** The installed site with the added sections, in English, or in English and French. */
function startSite(language: Language): SiteDefinition {
  const site = withSections(installedSiteDefinition, [invitation, story, imageStory]);
  if (language === "en") return site;
  return withFieldText(withFrench(site), heroTitle, "fr", "Un site qui évolue avec vous");
}

/** The side panel. */
function sidePanel(host: HTMLElement): HTMLElement {
  const panel = host.querySelector<HTMLElement>(".editor-side");
  if (panel === null) throw new Error("no side panel");
  return panel;
}

/** Whether a section is selected: its bar shows, and the page field list does not. */
function sectionSelected(host: HTMLElement): boolean {
  return host.querySelector(".editor-side .section-actions") !== null && pageFieldList(host) === null;
}

/** The text a person sees on an element, with white space made single. */
function visibleText(element: Element): string {
  return (element.textContent ?? "").replace(/\s+/gu, " ").trim();
}

function canvasOf(host: HTMLElement): Document {
  const canvas = host.querySelector("iframe")?.contentDocument;
  if (canvas === null || canvas === undefined) throw new Error("no canvas");
  return canvas;
}

function canvasText(host: HTMLElement, fieldPath: string): HTMLElement | null {
  return canvasOf(host).querySelector<HTMLElement>(
    `[data-field-path="${fieldPath}"][data-inline-edit]`,
  );
}

/** The call to action's rich-text body on the canvas. */
function canvasBody(host: HTMLElement): HTMLElement | null {
  return canvasOf(host).getElementById(`${ctaId}-rendered-body-editor`);
}

/** The call to action's rich-text body in the side panel. */
function panelBody(host: HTMLElement): HTMLElement | null {
  return host.querySelector<HTMLElement>(
    `.editor-side [data-field-path="${ctaBody}"] [contenteditable]`,
  );
}

/** A button by its visible text or its accessible name, in `root`. */
function buttonNamed(root: ParentNode, text: string): HTMLButtonElement | undefined {
  return [...root.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => visibleText(button) === text || button.getAttribute("aria-label") === text,
  );
}

/** The elements in `root` that Tab reaches, in page order. */
function tabStops(root: ParentNode): HTMLElement[] {
  return [
    ...root.querySelectorAll<HTMLElement>(
      "a[href], button, input, select, textarea, summary, [tabindex], [contenteditable=\"true\"]",
    ),
  ].filter(
    (element) =>
      element.tabIndex >= 0 &&
      !(element as HTMLButtonElement).disabled &&
      element.offsetParent !== null,
  );
}

/** Checks that a click at the centre of `element` reaches it: nothing paints over it. */
function expectNotCovered(element: HTMLElement, what: string): void {
  const box = element.getBoundingClientRect();
  const hit = element.ownerDocument.elementFromPoint(
    box.left + box.width / 2,
    box.top + box.height / 2,
  );
  expect(
    hit !== null && element.contains(hit),
    `${what} at its own centre point, not ${hit?.outerHTML.slice(0, 120) ?? "nothing"}`,
  ).toBe(true);
}

/** Checks that the page is taller than the canvas, so no click can land below the last section. */
function expectPageTallerThanCanvas(host: HTMLElement): void {
  const frame = host.querySelector("iframe");
  expect(frame, "the canvas frame").not.toBeNull();
  expect(
    canvasOf(host).documentElement.scrollHeight,
    "the page's height, compared with the canvas's height",
  ).toBeGreaterThan(frame!.clientHeight);
}

/**
 * Puts the caret in a canvas text with a real click, as the Owner does. A
 * click on a canvas text selects its section.
 */
async function clickCanvasText(host: HTMLElement, fieldPath: string): Promise<HTMLElement> {
  const target = canvasText(host, fieldPath);
  if (target === null) throw new Error(`no canvas text ${fieldPath}`);
  target.scrollIntoView({ block: "center", behavior: "instant" });
  await userEvent.click(target);
  // A click in the canvas frame does not always leave the focus on the
  // text, so the text takes it here, as the #427 tests do.
  if (target.ownerDocument.activeElement !== target) target.focus();
  expect(target.ownerDocument.activeElement).toBe(target);
  await waitFor(() => sectionSelected(host), "the section of the canvas text to be selected");
  return target;
}

/** Waits a short time, then checks that the section is still selected. */
async function expectStillSelected(host: HTMLElement, after: string): Promise<void> {
  await new Promise((resolve) => window.setTimeout(resolve, 150));
  expect(sectionSelected(host), `the section still selected after ${after}`).toBe(true);
}

/** Checks that the page field list shows and has the focus. */
async function expectPageFieldListWithFocus(host: HTMLElement, after: string): Promise<void> {
  await waitUpTo(() => pageFieldList(host) !== null);
  expect(pageFieldList(host), `the page field list after ${after}`).not.toBeNull();
  await waitFor(
    () => document.activeElement === pageFieldList(host),
    `the focus on the page field list after ${after}`,
  );
}

/** Puts the focus on "Move section up" in the section bar: a place where nothing is typed. */
function focusMoveUp(host: HTMLElement): HTMLButtonElement {
  const button = buttonNamed(sidePanel(host), "Move section up");
  expect(button, "Move section up").toBeDefined();
  expect(button!.disabled).toBe(false);
  button!.focus();
  expect(document.activeElement).toBe(button);
  return button!;
}

/** Presses Escape from "Move section up", and checks that the page field list then shows. */
async function neutralEscapeGoesBack(host: HTMLElement): Promise<void> {
  focusMoveUp(host);
  await userEvent.keyboard("{Escape}");
  await waitUpTo(() => pageFieldList(host) !== null);
  expect(pageFieldList(host)).not.toBeNull();
}

/**
 * Waits until `check` holds, or for at most `ms` milliseconds, and does not
 * fail. The test's own check after it then fails with its name, not at a
 * wait's limit.
 */
async function waitUpTo(check: () => boolean, ms = 3000): Promise<void> {
  const end = performance.now() + ms;
  while (!check() && performance.now() < end) {
    await new Promise((resolve) => window.setTimeout(resolve, 20));
  }
}

const quietTime = () => new Promise((resolve) => window.setTimeout(resolve, 600));

beforeEach(async () => {
  await page.viewport(1440, 900);
});

afterEach(async () => {
  try {
    await unmountAll();
  } finally {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }
});

/**
 * Opens the editor on the home page, in edit mode, with the canvas drawn,
 * and checks that the page is taller than the canvas.
 */
async function open(
  name: string,
  {
    language = "en",
    site,
    beforeMount,
    phone = false,
  }: {
    language?: Language;
    site?: SiteDefinition;
    /** The editor is open at a phone's size. */
    phone?: boolean;
    /** Runs after the save route is made and before the editor mounts. */
    beforeMount?(): void;
  } = {},
): Promise<{ route: FakeRevisionsRoute; editor: MountedEditor; workspaceId: string }> {
  const workspaceId = `workspace_back_to_page_settings_${name}_${language}`;
  await clearContentEditorOutbox(workspaceId);
  const start = site ?? startSite(language);
  const route = fakeRevisionsRoute(start);
  beforeMount?.();
  const editor = mount(workspaceId, start, language);
  if (phone) {
    // At 390×844 the Edit button is outside the viewport, on main too, so a
    // real click cannot reach it. The script clicks it, as the phone tests
    // in panel-text-refused do.
    const edit = editButton(editor.host);
    expect(edit, "the Edit button").toBeDefined();
    edit!.click();
  } else {
    await enterEditMode(editor.host);
  }
  // The canvas frame can come after the switch to edit mode.
  await waitFor(
    () => editor.host.querySelector("iframe")?.contentDocument != null,
    "the canvas",
  );
  await waitFor(() => canvasText(editor.host, heroTitle) !== null, "the hero title on the canvas");
  await waitFor(() => pageFieldList(editor.host) !== null, "the page field list");
  expectPageTallerThanCanvas(editor.host);
  return { route, editor, workspaceId };
}

describe("the way back to the page field list on a desktop (#512)", () => {
  it("shows a back button with the section's name at the top of the side panel after a click on a canvas text", async () => {
    const { editor, workspaceId } = await open("button");
    await clickCanvasText(editor.host, heroTitle);

    const back = backButton(editor.host);
    expect(back).not.toBeNull();
    expect(back!.getAttribute("aria-label")).toBe("Hero: back to page settings");
    expect(back!.title).toBe("Back to page settings");
    expect(visibleText(back!)).toBe("‹ Hero");
    const arrow = [...back!.querySelectorAll("span")].find((span) => span.textContent === "‹");
    expect(arrow?.getAttribute("aria-hidden")).toBe("true");
    expect(back!.offsetParent).not.toBeNull();
    expect(tabStops(sidePanel(editor.host))[0]).toBe(back);
    await clearContentEditorOutbox(workspaceId);
  });

  it("shows the page field list with its top in view, and puts the focus on it, when the Owner clicks the back button", async () => {
    const { route, editor, workspaceId } = await open("back_click");
    await selectSectionByClick(editor.host, storyId, storyImageAlt);
    // The side panel shows its foot, far below the section's first fields.
    const panel = sidePanel(editor.host);
    expect(panel.scrollHeight, "the side panel's content, compared with its height").toBeGreaterThan(
      panel.clientHeight,
    );
    panel.scrollTop = panel.scrollHeight;
    await waitFor(() => panel.scrollTop > 0, "the side panel scrolled to its foot");
    await quietTime();
    const saves = route.bodies().length;

    const back = backButton(editor.host);
    expect(back).not.toBeNull();
    await userEvent.click(back!);
    await expectPageFieldListWithFocus(editor.host, "the back button");

    const list = pageFieldList(editor.host)!;
    expect(editor.host.querySelector(".editor-side .section-actions")).toBeNull();
    expect(editor.host.querySelector(".editor-side .section-actions-hint")).not.toBeNull();
    const panelBox = panel.getBoundingClientRect();
    const listBox = list.getBoundingClientRect();
    expect(listBox.top, "the top of the page field list, compared with the side panel's top").toBeGreaterThanOrEqual(
      panelBox.top,
    );
    expect(listBox.top, "the top of the page field list, compared with the side panel's foot").toBeLessThan(
      panelBox.bottom,
    );
    expect(list.getAttribute("role")).toBe("group");
    expect(list.getAttribute("aria-label")).toBe("Page settings");

    // The next Tab goes to the first control of the page field list.
    const first = tabStops(list)[0];
    expect(first, "the first control of the page field list").toBeDefined();
    await userEvent.keyboard("{Tab}");
    expect(document.activeElement).toBe(first);

    await quietTime();
    expect(route.bodies().length).toBe(saves);
    await clearContentEditorOutbox(workspaceId);
  });

  it("leaves the canvas text with the first Escape, and shows the page field list with the second", async () => {
    const { route, editor, workspaceId } = await open("escape_twice");
    const saves = route.bodies().length;
    await clickCanvasText(editor.host, heroTitle);

    await userEvent.keyboard("{Escape}");
    await expectStillSelected(editor.host, "the first Escape");
    expect(pageFieldList(editor.host)).toBeNull();

    await userEvent.keyboard("{Escape}");
    await waitUpTo(() => pageFieldList(editor.host) !== null);
    expect(pageFieldList(editor.host)).not.toBeNull();
    await expectPageFieldListWithFocus(editor.host, "the second Escape");

    await quietTime();
    expect(route.bodies().length).toBe(saves);
    await clearContentEditorOutbox(workspaceId);
  });

  it("does the same with French page content", async () => {
    const { editor, workspaceId } = await open("french", { language: "fr" });
    expect(canvasText(editor.host, heroTitle)?.textContent).toBe("Un site qui évolue avec vous");
    await clickCanvasText(editor.host, heroTitle);

    const back = backButton(editor.host);
    expect(back).not.toBeNull();
    expect(visibleText(back!)).toBe("‹ Hero");
    expect(back!.getAttribute("aria-label")).toBe("Hero: back to page settings");
    await userEvent.click(back!);
    await expectPageFieldListWithFocus(editor.host, "the back button");

    await clickCanvasText(editor.host, heroTitle);
    await userEvent.keyboard("{Escape}");
    await expectStillSelected(editor.host, "the first Escape");
    await userEvent.keyboard("{Escape}");
    await waitUpTo(() => pageFieldList(editor.host) !== null);
    expect(pageFieldList(editor.host)).not.toBeNull();
    await clearContentEditorOutbox(workspaceId);
  });

  it("names each kind of section on the back button", async () => {
    const { editor, workspaceId } = await open("names", { site: installedSiteDefinition });
    // The section bar names the selected section, before and after #512.
    const barNames = (name: string) => () =>
      editor.host.querySelector(".editor-side .section-actions-label")?.textContent === name;
    const expectBackButtonNamed = (name: string, what: string) => {
      const back = backButton(editor.host);
      expect(back, `the back button of ${what}`).not.toBeNull();
      expect(visibleText(back!)).toBe(`‹ ${name}`);
      expect(back!.getAttribute("aria-label")).toBe(`${name}: back to page settings`);
      expect(back!.title).toBe("Back to page settings");
    };

    // The sections on the installed home page.
    const onHomePage: ReadonlyArray<readonly [string, string]> = [
      ["section_hero", "Hero"],
      ["section_services", "Services"],
      ["section_proof", "Proof"],
      ["section_newsletter", "Newsletter signup"],
      ["section_contact_form", "Contact form"],
      [ctaId, "Call to action"],
    ];
    for (const [sectionId, name] of onHomePage) {
      await selectSectionByClick(editor.host, sectionId, `the section bar of ${sectionId}`, barNames(name));
      expectBackButtonNamed(name, sectionId);
    }

    // One section of each other kind, added with "+ Add section". The new
    // section is selected.
    const added = [
      "Image and copy story",
      "Full-width image",
      "Connector cards",
      "Invitation and newsletter",
      "Attention story",
    ];
    for (const name of added) {
      const menu = editor.host.querySelector<HTMLDetailsElement>("details.add-section-menu");
      expect(menu, "the Add section menu").not.toBeNull();
      await userEvent.click(menu!.querySelector("summary")!);
      await waitFor(() => menu!.open, "the open Add section menu");
      const add = buttonNamed(menu!, name);
      expect(add, `the Add section button for ${name}`).toBeDefined();
      await userEvent.click(add!);
      await waitFor(barNames(name), `the section bar of the new ${name}`);
      expectBackButtonNamed(name, `the new ${name}`);
    }
    await clearContentEditorOutbox(workspaceId);
  });

  it("keeps the section selected when the Owner presses Escape in a side-panel text field", async () => {
    const { editor, workspaceId } = await open("escape_panel_text");
    await selectSectionByClick(editor.host, invitationId, invitationTitle);
    const field = sidePanelTextControl(editor.host, invitationTitle);
    await userEvent.click(field);
    expect(document.activeElement).toBe(field);

    await userEvent.keyboard("{Escape}");
    await expectStillSelected(editor.host, "Escape in a side-panel text field");
    expect(document.activeElement).toBe(field);

    await neutralEscapeGoesBack(editor.host);
    await clearContentEditorOutbox(workspaceId);
  });

  it("keeps the section selected when the Owner presses Escape in a form control that is not a text", async () => {
    const { editor, workspaceId } = await open("escape_select");
    await selectSectionByClick(editor.host, imageStoryId, imageStoryAlt);
    const select = editor.host.querySelector<HTMLSelectElement>(".editor-side-fields select");
    expect(select, "the Image position control").not.toBeNull();
    select!.focus();
    expect(document.activeElement).toBe(select);

    await userEvent.keyboard("{Escape}");
    await expectStillSelected(editor.host, "Escape in a select control");

    await neutralEscapeGoesBack(editor.host);
    await clearContentEditorOutbox(workspaceId);
  });

  it("keeps the section selected when the Owner presses Escape in a rich text, on the canvas or in the side panel", async () => {
    const { editor, workspaceId } = await open("escape_rich_text");
    await selectSectionByClick(editor.host, ctaId, ctaBody, () => panelBody(editor.host) !== null);

    const onCanvas = canvasBody(editor.host);
    expect(onCanvas, "the call to action body on the canvas").not.toBeNull();
    onCanvas!.scrollIntoView({ block: "center", behavior: "instant" });
    await focusRichText(onCanvas!);
    expect(onCanvas!.ownerDocument.activeElement).toBe(onCanvas);
    await userEvent.keyboard("{Escape}");
    await expectStillSelected(editor.host, "Escape in the canvas body");

    const inPanel = panelBody(editor.host);
    expect(inPanel, "the call to action body in the side panel").not.toBeNull();
    inPanel!.scrollIntoView({ block: "center", behavior: "instant" });
    await focusRichText(inPanel!);
    expect(document.activeElement).toBe(inPanel);
    await userEvent.keyboard("{Escape}");
    await expectStillSelected(editor.host, "Escape in the side-panel body");

    await neutralEscapeGoesBack(editor.host);
    await clearContentEditorOutbox(workspaceId);
  });

  it("keeps the section selected and the menu open when the Owner presses Escape with a menu open", async () => {
    const { editor, workspaceId } = await open("escape_menus", { language: "fr" });
    await selectSectionByClick(editor.host, invitationId, invitationTitle);

    const menus: ReadonlyArray<readonly [string, string]> = [
      ["+ Add section", "details.add-section-menu"],
      ["Publish", "details.publish-menu"],
      ["the section's languages", "details.section-language-menu"],
    ];
    for (const [name, selector] of menus) {
      const menu = editor.host.querySelector<HTMLDetailsElement>(selector);
      expect(menu, `the ${name} menu`).not.toBeNull();
      const summary = menu!.querySelector<HTMLElement>("summary")!;
      // The Owner scrolls to the menu. Then nothing may cover it.
      summary.scrollIntoView({ block: "nearest", behavior: "instant" });
      expectNotCovered(summary, `the ${name} menu`);
      await userEvent.click(summary);
      await waitFor(() => menu!.open, `the open ${name} menu`);

      await userEvent.keyboard("{Escape}");
      await expectStillSelected(editor.host, `Escape with the ${name} menu open`);
      expect(menu!.open, `the ${name} menu after Escape`).toBe(true);

      await userEvent.click(summary);
      await waitFor(() => !menu!.open, `the closed ${name} menu`);
    }

    await neutralEscapeGoesBack(editor.host);
    await clearContentEditorOutbox(workspaceId);
  });

  it("keeps the section selected when Escape comes during an IME composition", async () => {
    const { editor, workspaceId } = await open("escape_composition");
    const text = await clickCanvasText(editor.host, heroTitle);
    const canvas = canvasOf(editor.host);
    const view = canvas.defaultView!;
    const escape = (composing: boolean) =>
      new view.KeyboardEvent("keydown", {
        key: "Escape",
        code: "Escape",
        bubbles: true,
        cancelable: true,
        isComposing: composing,
        keyCode: composing ? 229 : 27,
      });

    text.dispatchEvent(new view.CompositionEvent("compositionstart", { bubbles: true, data: "" }));
    text.dispatchEvent(escape(true));
    await expectStillSelected(editor.host, "Escape in the canvas text during a composition");

    // The focus leaves the text, and the composition has still not ended.
    text.blur();
    canvas.body.dispatchEvent(escape(true));
    await expectStillSelected(editor.host, "Escape on the canvas during a composition");
    // Safari can send a key without the composition flag before the
    // composition ends.
    canvas.body.dispatchEvent(escape(false));
    await expectStillSelected(editor.host, "Escape with no flag before the composition ends");

    text.dispatchEvent(new view.CompositionEvent("compositionend", { bubbles: true, data: "" }));
    await new Promise((resolve) => window.requestAnimationFrame(resolve));
    canvas.body.dispatchEvent(escape(false));
    await waitUpTo(() => pageFieldList(editor.host) !== null);
    expect(pageFieldList(editor.host)).not.toBeNull();
    await clearContentEditorOutbox(workspaceId);
  });

  it("closes the photo picker with the first Escape, and shows the page field list with the second", async () => {
    const { editor, workspaceId } = await open("escape_photo_picker");
    await selectSectionByClick(editor.host, imageStoryId, imageStoryAlt);
    // The photo is changed on the canvas, not in the side panel: the
    // "Change photo" control sits on the photo of the selected section. The
    // button also holds an icon, so its text is the icon and then "Change photo".
    const controls = [...canvasOf(editor.host).querySelectorAll<HTMLButtonElement>("button")].filter(
      (button) => button.textContent?.trim().endsWith("Change photo") === true,
    );
    expect(controls.length, "the Change photo controls on the canvas").toBe(1);
    const change = controls[0];
    change!.scrollIntoView({ block: "center", behavior: "instant" });
    await userEvent.click(change!);
    await waitFor(() => document.querySelector("dialog[open]") !== null, "the open photo picker");

    await userEvent.keyboard("{Escape}");
    await waitFor(() => document.querySelector("dialog[open]") === null, "the closed photo picker");
    await expectStillSelected(editor.host, "Escape in the photo picker");

    await userEvent.keyboard("{Escape}");
    await waitUpTo(() => pageFieldList(editor.host) !== null);
    expect(pageFieldList(editor.host)).not.toBeNull();
    await clearContentEditorOutbox(workspaceId);
  });

  // A guard of behaviour that is the same before and after #512.
  it("keeps the section selected after a click on the empty part of the side panel", async () => {
    const { editor, workspaceId } = await open("empty_panel_click");
    await selectSectionByClick(editor.host, proofId, proofAttribution);
    const panel = sidePanel(editor.host);
    const fields = editor.host.querySelector<HTMLElement>(".editor-side-fields")!;
    const add = editor.host.querySelector<HTMLElement>(".editor-side details.add-section-menu")!;
    const panelBox = panel.getBoundingClientRect();
    const below = fields.getBoundingClientRect().bottom;
    const foot = add.getBoundingClientRect().top;
    expect(foot - below, "an empty part of the side panel below the fields").toBeGreaterThan(8);
    const y = (below + foot) / 2;
    const x = panelBox.left + panelBox.width / 2;
    expect(document.elementFromPoint(x, y)).toBe(panel);
    await userEvent.click(panel, { position: { x: x - panelBox.left, y: y - panelBox.top } });
    await expectStillSelected(editor.host, "a click on the empty side panel");
    await clearContentEditorOutbox(workspaceId);
  });

  it("shows \"+ Add section\" with nothing over it at the foot of the side panel, for a long section and a short one", async () => {
    const { editor, workspaceId } = await open("add_section_foot");
    const panel = sidePanel(editor.host);
    const menu = editor.host.querySelector<HTMLElement>(".editor-side details.add-section-menu");
    expect(menu, "the Add section menu").not.toBeNull();
    const summary = menu!.querySelector<HTMLElement>("summary");
    expect(summary, "the + Add section control").not.toBeNull();

    // A long section: the side panel scrolls to its foot.
    await selectSectionByClick(editor.host, storyId, storyImageAlt);
    expect(panel.scrollHeight, "the side panel's content, compared with its height").toBeGreaterThan(
      panel.clientHeight,
    );
    panel.scrollTo({ top: panel.scrollHeight, behavior: "instant" });
    expect(panel.scrollTop, "the side panel scrolled to its foot").toBeGreaterThan(0);
    const panelBox = panel.getBoundingClientRect();
    const box = summary!.getBoundingClientRect();
    expect(box.top, "the top of + Add section, inside the side panel").toBeGreaterThanOrEqual(panelBox.top);
    expect(box.bottom, "the foot of + Add section, inside the side panel").toBeLessThanOrEqual(
      panelBox.bottom,
    );
    expectNotCovered(summary!, "+ Add section after a long section");

    // A short section: nothing to scroll, and the menu stays at the foot.
    await selectSectionByClick(editor.host, proofId, proofAttribution);
    expect(panel.scrollHeight, "a short section's side panel, with nothing to scroll").toBe(
      panel.clientHeight,
    );
    expect(
      Math.abs(panel.getBoundingClientRect().bottom - menu!.getBoundingClientRect().bottom),
      "the distance from + Add section to the foot of the side panel",
    ).toBeLessThanOrEqual(1);
    expectNotCovered(summary!, "+ Add section after a short section");
    await clearContentEditorOutbox(workspaceId);
  });

  // A guard of behaviour that is the same before and after #512.
  it("keeps Done on a phone, with no back button and no Escape", async () => {
    await page.viewport(390, 844);
    const { editor, workspaceId } = await open("phone", { phone: true });
    // A tap on the section selects it. The sheet stays closed.
    await selectSectionByClick(editor.host, proofId, proofAttribution);
    // Menu, then Page options, opens the sheet with the section's fields.
    await userEvent.click(page.getByRole("button", { name: "Menu" }));
    const options = editor.host.querySelector<HTMLButtonElement>(".editor-menu-page-options");
    expect(options, "the Page options button").not.toBeNull();
    await userEvent.click(options!);
    await waitFor(
      () => editor.host.querySelector('.visual-component-editor[data-panel-open="true"]') !== null,
      "the open sheet",
    );

    const back = backButton(editor.host);
    expect(back === null || back.offsetParent === null, "no back button laid out on a phone").toBe(true);
    const done = editor.host.querySelector<HTMLButtonElement>(".editor-side-done");
    expect(done?.offsetParent, "Done laid out on a phone").not.toBeNull();
    done!.focus();
    await userEvent.keyboard("{Escape}");
    await expectStillSelected(editor.host, "Escape on a phone");

    await userEvent.click(done!);
    await waitUpTo(() => pageFieldList(editor.host) !== null);
    expect(pageFieldList(editor.host)).not.toBeNull();
    await clearContentEditorOutbox(workspaceId);
  });

  // A guard of behaviour that is the same before and after #512.
  it("keeps the section selected when the Owner presses Escape while a conflict locks the editor", async () => {
    const { route, editor, workspaceId } = await open("locked");
    await selectSectionByClick(editor.host, proofId, proofAttribution);
    route.refuseNextWithConflict();
    const field = sidePanelTextControl(editor.host, proofAttribution);
    await userEvent.click(field);
    field.setSelectionRange(field.value.length, field.value.length);
    await userEvent.keyboard("!");
    await waitFor(() => editorStatus(editor.host) === "conflict", "the conflict");
    await waitFor(
      () => editor.host.querySelector(".puck-editor-frame[inert]") !== null,
      "the locked editor",
    );

    (document.activeElement as HTMLElement | null)?.blur();
    await userEvent.keyboard("{Escape}");
    await expectStillSelected(editor.host, "Escape while the editor is locked");
    await clearContentEditorOutbox(workspaceId);
  });

  it("shows the page field list with a second Escape while Technical details is open", async () => {
    const publishes: number[] = [];
    const { editor, workspaceId } = await open("technical_details", {
      beforeMount() {
        // The save route above answers saves. This answers the preview and
        // the publish: the publish is refused because the site's first
        // build has not finished, so the message has Technical details.
        const saveRoute = globalThis.fetch;
        vi.stubGlobal(
          "fetch",
          vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = String(input);
            const body =
              typeof init?.body === "string"
                ? (JSON.parse(init.body) as Record<string, unknown>)
                : {};
            if (url.endsWith("/api/foundry-cms/revisions") && body.operation === "open_preview") {
              return Response.json({ previewUrl: "/preview/exact-revision" });
            }
            if (url.endsWith("/api/foundry-cms/publications") && init?.method === "POST") {
              if (body.operation === "approve") {
                return Response.json({ approval: { id: `approval_${"a".repeat(32)}` } }, { status: 201 });
              }
              if (body.operation === "publish") {
                publishes.push(publishes.length);
                return Response.json({ error: "release_marker_unavailable" }, { status: 409 });
              }
            }
            return saveRoute(input, init);
          }),
        );
        vi.stubGlobal(
          "open",
          vi.fn().mockReturnValue({ opener: null, location: { href: "" }, close: vi.fn() }),
        );
      },
    });

    await userEvent.click(buttonNamed(editor.host, "Preview ↗")!);
    await waitFor(
      () => editor.host.textContent?.includes("Previewed. Ready to publish.") ?? false,
      "the preview",
    );
    const publishMenu = editor.host.querySelector<HTMLDetailsElement>("details.publish-menu")!;
    await userEvent.click(publishMenu.querySelector("summary")!);
    const publish = buttonNamed(editor.host, "Publish now")!;
    await waitFor(() => !publish.disabled, "Publish now");
    await userEvent.click(publish);
    await waitFor(() => publishes.length === 1, "the refused publish");
    await userEvent.click(publishMenu.querySelector("summary")!);
    await waitFor(() => !publishMenu.open, "the closed Publish menu");

    // "Technical details" of the message that shows.
    const shownDetails = () =>
      [...editor.host.querySelectorAll<HTMLDetailsElement>("details.connection-status-details")].find(
        (element) => element.offsetParent !== null,
      );
    await waitFor(() => shownDetails() !== undefined, "Technical details");
    const details = shownDetails()!;
    await userEvent.click(details.querySelector("summary")!);
    await waitFor(() => details.open, "the open Technical details");

    await clickCanvasText(editor.host, heroTitle);
    await userEvent.keyboard("{Escape}");
    await expectStillSelected(editor.host, "the first Escape");
    await userEvent.keyboard("{Escape}");
    await waitUpTo(() => pageFieldList(editor.host) !== null);
    expect(pageFieldList(editor.host)).not.toBeNull();
    expect(details.open, "Technical details after Escape").toBe(true);
    await clearContentEditorOutbox(workspaceId);
  });
});

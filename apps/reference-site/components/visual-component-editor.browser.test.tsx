import { createElement, StrictMode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cdp, page, userEvent } from "vitest/browser";

import {
  applySiteDefinitionEdits,
  createDefaultPageSection,
  findPageById,
  homePage,
  listEditableSiteFields,
  referenceSiteDefinition,
  serializeRichTextDocument,
  toPageComposition,
  type SiteDefinition,
  type SiteDefinitionEdit,
} from "@humber-foundry/site-definition";

import {
  createVisualComponentConfig,
  VisualComponentEditor,
} from "./visual-component-editor";
import { ContentEditor } from "./content-editor";
import { RichTextEditor } from "./rich-text-editor";
import {
  clearStaleEdits,
  preserveStaleEdits,
} from "../src/content-editor-recovery";
import {
  clearContentEditorOutbox,
  listContentEditorOutboxRecords,
  readContentEditorOutbox,
  writeContentEditorOutbox,
} from "../src/content-editor-outbox";
import { installedSiteDefinition } from "../foundry/site-definition";
import {
  secondPageId,
  secondPageSectionId,
  withSecondPage,
} from "../src/test-support/two-page-site-definition";
import { focusRichText } from "../src/test-support/rich-text-focus";
import { waitForSavesInFlight } from "../src/test-support/wait-for-saves-in-flight";
function browserRevision(
  workspaceId: string,
  definition: SiteDefinition = referenceSiteDefinition,
) {
  return {
    workspaceId,
    revision: 4,
    definition,
    inputs: {
      contentHash: "browser-content-hash",
      schemaVersion: "1.2.0",
      rendererVersion: "renderer-browser",
      productionBase: "published-browser",
    },
    createdAt: "2026-07-27T00:00:00.000Z",
    createdBy: "membership-browser",
  } as never;
}

/**
 * Finds a field's value wherever the owner edits it. Text the renderer edits in
 * place lives on the canvas and is deliberately absent from the side panel, so
 * looking only at panel inputs would miss it.
 */
async function waitForEditorValue(
  host: HTMLElement,
  expected: string,
): Promise<boolean> {
  // The canvas renders after the panel, so this waits longer than a panel-only
  // lookup needed: a second is not enough once the value can live on the page.
  for (let index = 0; index < 200; index += 1) {
    const inPanel = Array.from(
      host.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
        ".editor-groups input, .editor-groups textarea, .editor-side-fields input, .editor-side-fields textarea",
      ),
    ).some(({ value }) => value === expected);
    if (inPanel) return true;
    const canvas = host.querySelector("iframe")?.contentDocument;
    const onPage = Array.from(
      canvas?.querySelectorAll<HTMLElement>("[data-inline-edit]") ?? [],
    ).some((element) => element.textContent === expected);
    if (onPage) return true;
    await new Promise((resolve) => window.setTimeout(resolve, 20));
  }
  return false;
}

/**
 * Types into a piece of the page's own text, the way the owner does: the value
 * commits when the element loses focus.
 */
async function editOnPage(
  canvasDocument: Document,
  path: string,
  next: string,
): Promise<void> {
  const target = canvasDocument.querySelector<HTMLElement>(
    `[data-inline-edit="${path}"]`,
  );
  expect(target).not.toBeNull();
  target!.focus();
  target!.textContent = next;
  // Typing sends an input event; setting the text directly does not.
  target!.dispatchEvent(new InputEvent("input", { bubbles: true }));
  target!.blur();
  await new Promise((resolve) => window.setTimeout(resolve, 20));
}

async function enterEditMode(host: HTMLElement): Promise<void> {
  const editButton = Array.from(
    host.querySelectorAll<HTMLButtonElement>(".mode-toggle button"),
  ).find((button) => button.textContent === "Edit");
  expect(editButton).toBeDefined();
  await userEvent.click(editButton!);
  for (
    let index = 0;
    index < 100 && host.querySelector(".visual-component-editor") === null;
    index += 1
  ) {
    await new Promise((resolve) => window.setTimeout(resolve, 20));
  }
  expect(host.querySelector(".visual-component-editor")).not.toBeNull();
}

async function editorCanvasDocument(host: HTMLElement): Promise<Document> {
  for (let index = 0; index < 100; index += 1) {
    const document = host.querySelector("iframe")?.contentDocument;
    if (document?.querySelector(".site-canvas") != null) {
      return document;
    }
    await new Promise((resolve) => window.setTimeout(resolve, 20));
  }
  throw new Error("editor_canvas_not_ready");
}

async function selectEditorSection(
  host: HTMLElement,
  sectionId: string,
): Promise<Document> {
  let document = await editorCanvasDocument(host);
  let section: HTMLElement | null = null;
  for (let index = 0; index < 100 && section === null; index += 1) {
    document = await editorCanvasDocument(host);
    section = document.getElementById(sectionId);
    if (section === null) {
      await new Promise((resolve) => window.setTimeout(resolve, 20));
    }
  }
  expect(section).not.toBeNull();
  await userEvent.click(
    section!.querySelector<HTMLElement>("h1, h2") ?? section!,
  );
  for (
    let index = 0;
    index < 100 && host.querySelector(".section-actions") === null;
    index += 1
  ) {
    await new Promise((resolve) => window.setTimeout(resolve, 20));
  }
  expect(host.querySelector(".section-actions")).not.toBeNull();
  return document;
}

async function openPublishingHistory(host: HTMLElement): Promise<void> {
  const summary = host.querySelector<HTMLElement>(
    ".publication-history-panel > summary",
  );
  expect(summary).not.toBeNull();
  await userEvent.click(summary!);
  expect(
    host.querySelector<HTMLDetailsElement>(".publication-history-panel")?.open,
  ).toBe(true);
}

describe("visual component editor browser acceptance", () => {
  const mounted: Array<ReturnType<typeof createRoot>> = [];

  afterEach(async () => {
    try {
      for (const root of mounted.splice(0)) {
        flushSync(() => root.unmount());
      }
      await waitForSavesInFlight();
    } finally {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
      document.body.replaceChildren();
    }
  });

  it("keeps Shift+Enter inside the supported rich-text schema without crashing", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    mounted.push(root);
    const callToAction = homePage(referenceSiteDefinition).sections.find(
      (section) => section.type === "callToAction",
    )!;
    if (callToAction.type !== "callToAction") {
      throw new Error("expected_call_to_action_fixture");
    }
    const editorProps = {
      id: "rich-editor-regression",
      value: serializeRichTextDocument(callToAction.body),
      disabled: false,
      describedBy: "rich-editor-help",
      labelledBy: "rich-editor-label",
      onChange: () => undefined,
    };

    flushSync(() => {
      root.render(
        createElement(RichTextEditor, {
          ...editorProps,
          invalid: false,
        }),
      );
    });
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    });
    const editable = host.querySelector<HTMLElement>(
      '[contenteditable="true"]',
    );
    expect(editable).not.toBeNull();
    expect(editable!.getAttribute("id")).toBe("rich-editor-regression");
    expect(editable!.getAttribute("aria-label")).toBeNull();
    expect(editable!.getAttribute("aria-labelledby")).toBe("rich-editor-label");
    expect(editable!.getAttribute("aria-describedby")).toBe("rich-editor-help");
    expect(editable!.getAttribute("aria-invalid")).toBe("false");
    expect(
      host.querySelector(".rich-text-editor")?.getAttribute("aria-label"),
    ).toBeNull();
    expect(
      host.querySelector(".rich-text-toolbar")?.getAttribute(
        "aria-labelledby",
      ),
    ).toBe("rich-editor-label");

    flushSync(() => {
      root.render(
        createElement(RichTextEditor, {
          ...editorProps,
          invalid: true,
        }),
      );
    });
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    });
    const invalidEditable = host.querySelector<HTMLElement>(
      '[contenteditable="true"]',
    );
    expect(invalidEditable?.getAttribute("aria-invalid")).toBe("true");

    invalidEditable!.focus();
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");

    expect(host.querySelector("#rich-editor-regression")).not.toBeNull();
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it("reports local rich-text validation and clears it after a valid edit", async () => {
    vi.stubGlobal(
      "prompt",
      vi.fn().mockReturnValue("javascript:alert(1)"),
    );
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    mounted.push(root);
    const callToAction = homePage(referenceSiteDefinition).sections.find(
      (section) => section.type === "callToAction",
    )!;
    if (callToAction.type !== "callToAction") {
      throw new Error("expected_call_to_action_fixture");
    }
    const onValidationChange = vi.fn();

    flushSync(() => {
      root.render(
        createElement(RichTextEditor, {
          id: "rich-editor-local-validation",
          value: serializeRichTextDocument(callToAction.body),
          disabled: false,
          describedBy: "rich-editor-local-help",
          labelledBy: "rich-editor-local-label",
          invalid: false,
          onChange: () => undefined,
          onValidationChange,
        }),
      );
    });
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    });
    const linkButton = Array.from(
      host.querySelectorAll<HTMLButtonElement>("button"),
    ).find((button) => button.textContent === "Link");
    expect(linkButton).toBeDefined();
    await userEvent.click(linkButton!);

    expect(onValidationChange).toHaveBeenLastCalledWith(true);
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    const editable = host.querySelector<HTMLElement>(
      '[contenteditable="true"]',
    )!;
    expect(editable.getAttribute("aria-invalid")).toBe("true");

    await focusRichText(editable);
    await userEvent.keyboard("{End}x");
    for (
      let index = 0;
      index < 20 && host.querySelector('[role="alert"]') !== null;
      index += 1
    ) {
      await new Promise((resolve) => window.setTimeout(resolve, 10));
    }

    expect(onValidationChange).toHaveBeenLastCalledWith(false);
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(editable.getAttribute("aria-invalid")).toBe("false");
  });

  it("synchronizes a recovered rich-text value into the rendered editor", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    mounted.push(root);
    const callToAction = homePage(referenceSiteDefinition).sections.find(
      (section) => section.type === "callToAction",
    )!;
    if (callToAction.type !== "callToAction") {
      throw new Error("expected_call_to_action_fixture");
    }
    const props = {
      id: "rich-editor-external-value",
      disabled: false,
      describedBy: "rich-editor-external-help",
      labelledBy: "rich-editor-external-label",
      invalid: false,
      onChange: () => undefined,
    };

    flushSync(() => {
      root.render(
        createElement(RichTextEditor, {
          ...props,
          value: serializeRichTextDocument(callToAction.body),
        }),
      );
    });
    await new Promise((resolve) => window.setTimeout(resolve, 50));
    flushSync(() => {
      root.render(
        createElement(RichTextEditor, {
          ...props,
          value: serializeRichTextDocument({
            ...callToAction.body,
            children: [
              {
                type: "paragraph",
                children: [
                  {
                    type: "text",
                    text: "Recovered external value.",
                    marks: [],
                  },
                ],
              },
            ],
          }),
        }),
      );
    });
    for (
      let index = 0;
      index < 20 && !host.textContent?.includes("Recovered external value.");
      index += 1
    ) {
      await new Promise((resolve) => window.setTimeout(resolve, 20));
    }

    expect(host.textContent).toContain("Recovered external value.");
  });

  it("renders the registered editor in a same-origin iframe with keyboard-visible controls", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    mounted.push(root);

    flushSync(() => {
      root.render(
        createElement(VisualComponentEditor, {
          definition: referenceSiteDefinition,
          page: homePage(referenceSiteDefinition),
          disabled: false,
          onChange: () => undefined,
        }),
      );
    });
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    });

    expect(
      host.querySelector(".visual-component-editor")?.getAttribute("aria-label"),
    ).toBe("Page editor");
    expect(
      host.querySelector(".add-section-menu summary")?.textContent,
    ).toContain("Add section");
    const iframe = host.querySelector("iframe");
    expect(iframe).not.toBeNull();
    expect(iframe?.getAttribute("src")).toBeNull();
    expect(iframe?.contentDocument).not.toBeNull();
    await new Promise((resolve) => window.setTimeout(resolve, 100));
    const designScope =
      host.querySelector(".site-canvas") ??
      iframe?.contentDocument?.querySelector(".site-canvas");
    expect(designScope?.getAttribute("data-colour-accent")).toBe("moss");

    (document.activeElement as HTMLElement | null)?.blur();
    // The one add-section menu is a keyboard-openable disclosure.
    const addMenu = host.querySelector<HTMLDetailsElement>(".add-section-menu");
    const addSummary = addMenu?.querySelector("summary") ?? null;
    expect(addSummary).not.toBeNull();
    expect(addMenu!.open).toBe(false);
    addSummary!.focus();
    await userEvent.keyboard("{Enter}");
    expect(addMenu!.open).toBe(true);

    for (
      let index = 0;
      index < 30 && document.activeElement !== iframe;
      index += 1
    ) {
      await userEvent.tab();
    }
    expect(document.activeElement).toBe(iframe);
    const firstIframeControl = iframe!.contentDocument!.activeElement;
    expect(firstIframeControl).not.toBe(iframe!.contentDocument!.body);
    await userEvent.tab();
    expect(iframe!.contentDocument!.activeElement).not.toBe(firstIframeControl);
    expect(iframe!.contentDocument!.activeElement).not.toBe(
      iframe!.contentDocument!.body,
    );
  });

  it("edits rich text at the caret directly on the rendered page", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    mounted.push(root);
    let latest = referenceSiteDefinition;

    flushSync(() => {
      root.render(
        createElement(VisualComponentEditor, {
          definition: referenceSiteDefinition,
          page: homePage(referenceSiteDefinition),
          disabled: false,
          iframeEnabled: false,
          onChange: (definition) => {
            latest = definition;
          },
        }),
      );
    });
    let editable: HTMLElement | null = null;
    for (let index = 0; index < 30 && editable === null; index += 1) {
      await new Promise((resolve) => window.setTimeout(resolve, 20));
      editable = host.querySelector<HTMLElement>(
        ".site-canvas .contact [contenteditable=true]",
      );
    }

    expect(editable).not.toBeNull();
    expect(
      host.querySelector(".site-canvas .contact .rich-text-toolbar"),
    ).not.toBeNull();
    await focusRichText(editable!);
    await userEvent.keyboard("{End} Caret edit.");
    for (
      let index = 0;
      index < 30 &&
      !homePage(latest).sections.some(
        (section) =>
          section.type === "callToAction" &&
          JSON.stringify(section.body).includes("Caret edit."),
      );
      index += 1
    ) {
      await new Promise((resolve) => window.setTimeout(resolve, 20));
    }

    expect(
      homePage(latest).sections.find(
        (section) => section.type === "callToAction",
      ),
    ).toEqual(
      expect.objectContaining({
        body: expect.objectContaining({
          children: expect.arrayContaining([
            expect.objectContaining({
              children: expect.arrayContaining([
                expect.objectContaining({
                  text: expect.stringContaining("Caret edit."),
                }),
              ]),
            }),
          ]),
        }),
      }),
    );
  });

  // Puck gets one onChange function for the editor's life (#462). It must
  // still call the accept of the latest render: a change made after a new
  // render with a new handler goes to the new handler. A stale accept would
  // report it to the old one.
  it("sends a canvas change made after a new render to the new render's handler", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    mounted.push(root);
    const first = vi.fn();
    let latest: SiteDefinition | null = null;
    const render = (onChange: (definition: SiteDefinition) => void) =>
      flushSync(() => {
        root.render(
          createElement(VisualComponentEditor, {
            definition: referenceSiteDefinition,
            page: homePage(referenceSiteDefinition),
            disabled: false,
            iframeEnabled: false,
            onChange,
          }),
        );
      });

    render(first);
    let editable: HTMLElement | null = null;
    for (let index = 0; index < 30 && editable === null; index += 1) {
      await new Promise((resolve) => window.setTimeout(resolve, 20));
      editable = host.querySelector<HTMLElement>(
        ".site-canvas .contact [contenteditable=true]",
      );
    }
    expect(editable).not.toBeNull();
    render((definition) => {
      latest = definition;
    });
    await focusRichText(editable!);
    await userEvent.keyboard("{End} After a new render.");
    // Browser timers run late here (#466), so the wait is by real time, and
    // the asserts after it say what failed.
    const started = performance.now();
    while (
      latest === null &&
      first.mock.calls.length === 0 &&
      performance.now() - started < 5000
    ) {
      await new Promise((resolve) => window.setTimeout(resolve, 20));
    }

    expect(first).not.toHaveBeenCalled();
    expect(latest).not.toBeNull();
    expect(
      JSON.stringify(
        homePage(latest!).sections.find((section) => section.type === "callToAction")?.body,
      ),
    ).toContain("After a new render.");
  });

  it("keeps protected props out of the editable field controls", () => {
    const config = createVisualComponentConfig(
      () => new Set(["section_contact"]),
      () => referenceSiteDefinition,
      () => homePage(referenceSiteDefinition),
    );
    expect(Object.keys(config.components.hero.fields!)).toEqual([
      "id",
      "type",
      "variant",
      "eyebrow",
      "title",
      "summary",
      "primaryAction",
      "secondaryAction",
    ]);
    expect(
      config.components.hero.fields!.primaryAction,
    ).toEqual(expect.objectContaining({ visible: false }));
    expect(
      config.components.hero.fields!.variant,
    ).toEqual(expect.objectContaining({ visible: false }));
    expect(config.components.services.fields!.items).toEqual(
      expect.objectContaining({ visible: false }),
    );
    expect(
      config.components.callToAction.resolvePermissions!(
        { props: { id: "section_contact" } } as never,
        {} as never,
      ),
    ).toEqual({ delete: false });
    expect(
      config.components.hero.resolvePermissions!(
        { props: { id: "section_hero" } } as never,
        {} as never,
      ),
    ).toEqual({ delete: true });
  });

  it("inserts a registered component through Puck without changing its generated identity", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    mounted.push(root);
    let latest: SiteDefinition = referenceSiteDefinition;
    flushSync(() => {
      root.render(
        createElement(
          StrictMode,
          null,
          createElement(VisualComponentEditor, {
            definition: referenceSiteDefinition,
            page: homePage(referenceSiteDefinition),
            disabled: false,
            iframeEnabled: false,
            onChange: (definition) => {
              latest = definition;
            },
          }),
        ),
      );
    });
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    });

    // The single add-section menu opens, then offers one button per
    // installed component. Insert a Proof section from it.
    const addMenu = host.querySelector<HTMLElement>(".add-section-menu summary");
    expect(addMenu).not.toBeNull();
    addMenu!.click();
    await new Promise((resolve) => window.setTimeout(resolve, 50));
    const proofButton = Array.from(
      host.querySelectorAll<HTMLButtonElement>(".add-section-menu button"),
    ).find((button) => button.textContent === "Proof");
    expect(proofButton).toBeDefined();
    proofButton!.click();
    await new Promise((resolve) => window.setTimeout(resolve, 100));

    expect(homePage(latest).sections).toHaveLength(
      homePage(referenceSiteDefinition).sections.length + 1,
    );
    expect(
      homePage(latest).sections.some(
        (section) =>
          section.type === "proof" &&
          !homePage(referenceSiteDefinition).sections.some(
            ({ id }) => id === section.id,
          ) &&
          // A new section's id starts with its page id, so no other page
          // can hold it (#434).
          /^page_home_proof_[0-9a-f]{32}$/u.test(section.id),
      ),
    ).toBe(true);
  });

  it("adds a Recent posts section from the menu, in the site's default language (#272)", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    mounted.push(root);
    const site: SiteDefinition = {
      ...referenceSiteDefinition,
      blog: { ...referenceSiteDefinition.blog, posts: [] },
    };
    let latest: SiteDefinition = site;
    flushSync(() => {
      root.render(
        createElement(
          StrictMode,
          null,
          createElement(VisualComponentEditor, {
            definition: site,
            page: homePage(site),
            disabled: false,
            iframeEnabled: false,
            onChange: (definition) => {
              latest = definition;
            },
          }),
        ),
      );
    });
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    });

    host.querySelector<HTMLElement>(".add-section-menu summary")!.click();
    await new Promise((resolve) => window.setTimeout(resolve, 50));
    const recentButton = Array.from(
      host.querySelectorAll<HTMLButtonElement>(".add-section-menu button"),
    ).find((button) => button.textContent === "Recent posts");
    expect(recentButton, "the menu has a Recent posts button").toBeDefined();
    recentButton!.click();
    await new Promise((resolve) => window.setTimeout(resolve, 100));

    const added = homePage(latest).sections.find(
      (section) => section.type === "registered" && section.component === "recentPosts",
    );
    expect(added?.type === "registered" ? added.props : undefined).toEqual({
      heading: "Latest posts",
      count: "3",
      linkLabel: "All posts",
    });
    expect(host.textContent, "the note on the canvas").toContain(
      "No published posts yet. Visitors do not see this section.",
    );
  });

  it("adds, edits, reorders, duplicates, and removes an installation-owned component through Puck", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    mounted.push(root);
    let latest = installedSiteDefinition;
    flushSync(() => {
      root.render(
        createElement(VisualComponentEditor, {
          definition: installedSiteDefinition,
          page: homePage(installedSiteDefinition),
          disabled: false,
          iframeEnabled: false,
          onChange: (definition) => {
            latest = definition;
          },
        }),
      );
    });
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    });

    // Add an Image and copy story from the single add-section menu.
    host.querySelector<HTMLElement>(".add-section-menu summary")!.click();
    await new Promise((resolve) => window.setTimeout(resolve, 50));
    const addStory = Array.from(
      host.querySelectorAll<HTMLButtonElement>(".add-section-menu button"),
    ).find((button) => button.textContent === "Image and copy story");
    expect(addStory).toBeDefined();
    addStory!.click();
    await new Promise((resolve) => window.setTimeout(resolve, 100));
    const added = homePage(latest).sections.find(
      (section) =>
        section.type === "registered" &&
        section.component === "imageCopyStory" &&
        !homePage(installedSiteDefinition).sections.some(
          ({ id }) => id === section.id,
        ),
    );
    expect(added?.id).toMatch(/^page_home_image_copy_story_[0-9a-f]{32}$/u);

    // Select the new section and edit its Title from the side panel.
    await page.getByRole("heading", {
      name: "Make room for a better question",
    }).click();
    const title = page.getByTitle("Title");
    await expect.element(title).toBeVisible();
    await title.fill("A visible custom component edit");
    await new Promise((resolve) => window.setTimeout(resolve, 100));
    expect(host.textContent).toContain("A visible custom component edit");
    expect(
      homePage(latest).sections.some(
        (section) =>
          section.type === "registered" &&
          section.props.title === "A visible custom component edit",
      ),
    ).toBe(true);

    // Duplicate the selected section from its action bar.
    await page.getByRole("button", { name: "Duplicate section" }).click();
    await new Promise((resolve) => window.setTimeout(resolve, 100));
    expect(
      homePage(latest).sections.filter(
        (section) =>
          section.type === "registered" &&
          section.component === "imageCopyStory",
      ),
    ).toHaveLength(2);
    // Puck makes the copy's id; the save gives it the page id in front, and
    // keeps no id another page could hold (#434).
    const copies = homePage(latest).sections.filter(
      (section) =>
        section.type === "registered" &&
        section.component === "imageCopyStory",
    );
    expect(copies.every(({ id }) => id.startsWith("page_home_"))).toBe(true);
    expect(new Set(copies.map(({ id }) => id)).size).toBe(2);

    // Reordering the selected section changes the page order.
    const beforeOrder = homePage(latest).sections.map(({ id }) => id).join(",");
    await page.getByRole("button", { name: "Move section down" }).click();
    await new Promise((resolve) => window.setTimeout(resolve, 100));
    expect(homePage(latest).sections.map(({ id }) => id).join(",")).not.toBe(
      beforeOrder,
    );

    // Remove the selected section, leaving one copy.
    await page.getByRole("button", { name: "Remove section" }).click();
    await new Promise((resolve) => window.setTimeout(resolve, 100));
    expect(
      homePage(latest).sections.filter(
        (section) =>
          section.type === "registered" &&
          section.component === "imageCopyStory",
      ),
    ).toHaveLength(1);
  });

  it("round-trips unsaved structural edits through the browser outbox", async () => {
    const workspaceId = "workspace_browser_acceptance";
    await clearContentEditorOutbox(workspaceId);
    await writeContentEditorOutbox({
      workspaceId,
      baseRevision: 12,
      edits: [
        {
          path: "slot_home_sections",
          baseValue: '{"slotId":"slot_home_sections","components":[]}',
          value:
            '{"slotId":"slot_home_sections","components":[{"id":"section_hero","type":"hero"}]}',
        },
      ],
      attempt: {
        body: '{"workspaceId":"workspace_browser_acceptance"}',
        idempotencyKey: "browser-outbox-attempt-0001",
      },
    });

    expect(await readContentEditorOutbox(workspaceId)).toEqual({
      workspaceId,
      baseRevision: 12,
      edits: [
        {
          path: "slot_home_sections",
          baseValue: '{"slotId":"slot_home_sections","components":[]}',
          value:
            '{"slotId":"slot_home_sections","components":[{"id":"section_hero","type":"hero"}]}',
        },
      ],
      attempt: {
        body: '{"workspaceId":"workspace_browser_acceptance"}',
        idempotencyKey: "browser-outbox-attempt-0001",
      },
    });
    await clearContentEditorOutbox(workspaceId);
    expect(await readContentEditorOutbox(workspaceId)).toBeNull();
  });

  it("records an accepted edit before the autosave debounce", async () => {
    const workspaceId = "workspace_browser_snapshot";
    await clearContentEditorOutbox(workspaceId);
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    mounted.push(root);
    flushSync(() => {
      root.render(
        createElement(ContentEditor, {
          csrfToken: "csrf-browser-test",
          initialRevision: browserRevision(workspaceId),
          initialPreviewUrl: "/preview/browser",
          activeWorkspaceUrl: "/dash?workspace=browser",
        }),
      );
    });
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    });
    await enterEditMode(host);
    const siteName = Array.from(
      host.querySelectorAll<HTMLInputElement>(
        `[data-field-path="${referenceSiteDefinition.site.id}.name"] input`,
      ),
    ).at(0);
    expect(siteName).toBeDefined();
    await userEvent.fill(siteName!, "Recovered immediately");

    let record = await readContentEditorOutbox(workspaceId);
    for (let index = 0; record === null && index < 5; index += 1) {
      await new Promise((resolve) => window.setTimeout(resolve, 10));
      record = await readContentEditorOutbox(workspaceId);
    }
    expect(record).toEqual({
      workspaceId,
      baseRevision: 4,
      edits: [
        {
          path: "site_foundry_reference.name",
          format: "plainText",
          baseValue: "Foundry Reference",
          value: "Recovered immediately",
        },
      ],
    });
    await clearContentEditorOutbox(workspaceId);
  });

  it("blocks save, preview, and autosave while a rich-text editor is locally invalid", async () => {
    const workspaceId = "workspace_browser_invalid_rich_text";
    await clearContentEditorOutbox(workspaceId);
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (
          url.includes("/api/foundry-cms/publications?") &&
          init?.method === undefined
        ) {
          return new Response(JSON.stringify({ publication: null }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        const body =
          typeof init?.body === "string"
            ? JSON.parse(init.body) as Record<string, unknown>
            : {};
        if (
          url.endsWith("/api/foundry-cms/revisions") &&
          body.operation === "open_preview"
        ) {
          return new Response(
            JSON.stringify({ previewUrl: "/preview/exact-revision" }),
            {
              status: 200,
              headers: { "content-type": "application/json" },
            },
          );
        }
        if (
          url.endsWith("/api/foundry-cms/publications") &&
          body.operation === "approve"
        ) {
          return new Response(
            JSON.stringify({
              approval: { id: `approval_${"a".repeat(32)}` },
            }),
            {
              status: 201,
              headers: { "content-type": "application/json" },
            },
          );
        }
        return new Promise<Response>(() => undefined);
      },
    );
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal(
      "open",
      vi.fn().mockReturnValue({
        opener: null,
        location: { href: "" },
        close: vi.fn(),
      }),
    );
    vi.stubGlobal(
      "prompt",
      vi.fn().mockReturnValue("javascript:alert(1)"),
    );
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    mounted.push(root);
    flushSync(() => {
      root.render(
        createElement(ContentEditor, {
          csrfToken: "csrf-browser-test",
          initialRevision: browserRevision(workspaceId),
          initialPreviewUrl: "/preview/browser",
          activeWorkspaceUrl: "/dash?workspace=browser",
        }),
      );
    });
    const previewButton = Array.from(
      host.querySelectorAll<HTMLButtonElement>("button"),
    ).find((button) => button.textContent === "Preview ↗");
    expect(previewButton).toBeDefined();
    await userEvent.click(previewButton!);
    for (
      let index = 0;
      index < 20 && !host.textContent?.includes("Previewed. Ready to publish.");
      index += 1
    ) {
      await new Promise((resolve) => window.setTimeout(resolve, 10));
    }
    expect(host.textContent).toContain("Previewed. Ready to publish.");
    const publishSummary = host.querySelector<HTMLElement>(
      ".publish-menu > summary",
    );
    expect(publishSummary).not.toBeNull();
    await userEvent.click(publishSummary!);
    const publishButton = Array.from(
      host.querySelectorAll<HTMLButtonElement>("button"),
    ).find((button) => button.textContent === "Publish now");
    expect(publishButton).toBeDefined();
    for (
      let index = 0;
      index < 20 && publishButton!.disabled;
      index += 1
    ) {
      await new Promise((resolve) => window.setTimeout(resolve, 10));
    }
    expect(publishButton!.disabled).toBe(false);

    await enterEditMode(host);
    const canvasDocument = await selectEditorSection(host, "section_contact");
    const richTextEditor = canvasDocument
      .querySelector("#section_contact-rendered-body-editor")
      ?.closest(".rich-text-editor");
    const linkButton = Array.from(
      richTextEditor?.querySelectorAll<HTMLButtonElement>("button") ?? [],
    ).find((button) => button.textContent === "Link");
    expect(linkButton).toBeDefined();
    await userEvent.click(linkButton!);

    await editOnPage(
      canvasDocument,
      "title",
      "Unsaved while rich text is invalid",
    );

    const saveButton = Array.from(
      host.querySelectorAll<HTMLButtonElement>("button"),
    ).find((button) => button.textContent === "Save");
    const blockedPreviewButton = Array.from(
      host.querySelectorAll<HTMLButtonElement>("button"),
    ).find((button) => button.textContent === "Preview last save ↗");
    expect(saveButton?.disabled).toBe(true);
    expect(blockedPreviewButton?.disabled).toBe(true);
    expect(publishButton!.disabled).toBe(true);
    const saveRequests = () =>
      fetchMock.mock.calls.filter(
        ([input, init]) =>
          String(input).includes("/api/foundry-cms/revisions") &&
          init?.method === "POST" &&
          typeof init.body === "string" &&
          !("operation" in (JSON.parse(init.body) as object)),
      );
    await new Promise((resolve) => window.setTimeout(resolve, 350));
    expect(saveRequests()).toHaveLength(0);

    const editable = canvasDocument.querySelector<HTMLElement>(
      "#section_contact-rendered-body-editor",
    )!;
    await focusRichText(editable);
    await userEvent.keyboard("{End}x");
    for (
      let index = 0;
      index < 20 && saveButton?.disabled !== false;
      index += 1
    ) {
      await new Promise((resolve) => window.setTimeout(resolve, 10));
    }
    expect(saveButton?.disabled).toBe(false);
    expect(editable.getAttribute("aria-invalid")).toBe("false");
    // The valid edit starts an autosave. Its POST must reach this test's
    // fetch stand-in. If the test ended first, the POST could reach the
    // next test's fetch stand-in instead (#338). The wait covers the
    // autosave delay (250 ms) and the browser recovery storage write.
    await expect
      .poll(() => saveRequests().length, { timeout: 5_000 })
      .toBe(1);
    await clearContentEditorOutbox(workspaceId);
  });

  it("shows verified publication evidence with a restore-as-draft action", async () => {
    const publicationId = `publish_${"2".repeat(32)}`;
    const restoreKeys: string[] = [];
    const restoreBodies: unknown[] = [];
    // Only restore requests are counted. Each other POST is kept with its
    // URL and body. It came from somewhere else, and the check at the end of
    // the test names it (#338).
    const otherPosts: Array<{ url: string; body: unknown }> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (init?.method === "POST") {
        const body: unknown =
          typeof init.body === "string" ? JSON.parse(init.body) : init.body;
        if (
          !url.endsWith("/api/foundry-cms/publications") ||
          typeof body !== "object" ||
          body === null ||
          !("operation" in body) ||
          body.operation !== "restore"
        ) {
          otherPosts.push({ url, body });
          return new Promise<Response>(() => undefined);
        }
        restoreKeys.push(
          new Headers(init.headers).get("idempotency-key") ?? "",
        );
        restoreBodies.push(body);
        if (restoreKeys.length > 2 && restoreKeys.length <= 4) {
          throw new Error("transport_response_lost");
        }
        if (restoreKeys.length > 4) {
          return Response.json({ draft: {} });
        }
        return Response.json(
          { error: "restore_source_not_live" },
          { status: 422 },
        );
      }
      return Response.json(
        url.includes("view=history")
          ? {
              history: [
                {
                  publication: {
                    id: publicationId,
                    workspaceId: "workspace_history",
                    revision: 7,
                    approvalId: `approval_${"1".repeat(32)}`,
                    fingerprint: "f".repeat(64),
                    idempotencyKey: "browser-history-publication-1",
                    requestedBy: "membership-editor",
                    contributors: ["membership-editor"],
                    expectedHead: "b".repeat(40),
                    status: "verified-live",
                    detail: null,
                    commitSha: "c".repeat(40),
                    deploymentId: "build-browser-history",
                    deploymentRequestedAt:
                      "2026-07-27T10:00:30.000Z",
                    leaseToken: null,
                    leaseExpiresAt: null,
                    requestedAt: "2026-07-27T10:00:00.000Z",
                    updatedAt: "2026-07-27T10:02:00.000Z",
                  },
                  // The server writes each time as text in the site time
                  // zone (#390).
                  requestedAtText: "27 Jul 2026, 3:00 am",
                  approval: {
                    id: `approval_${"1".repeat(32)}`,
                    workspaceId: "workspace_history",
                    revision: 7,
                    fingerprint: {
                      value: "f".repeat(64),
                      channel: "site",
                      channelConfigurationHash: "channel-browser",
                      contentHash: "d".repeat(64),
                      designHash: "a".repeat(64),
                      schemaVersion: "1.0.0",
                      rendererVersion: "renderer-browser",
                      productionBase: `git:${"b".repeat(40)}@content:${"9".repeat(64)}`,
                      artifactHash: "e".repeat(64),
                      serializationVersion:
                        "foundry.site-definition.canonical-json.v1",
                    },
                    approvedBy: "membership-editor",
                    approvedAt: "2026-07-27T09:59:00.000Z",
                    invalidatedAt: null,
                  },
                  events: [
                    {
                      status: "committed",
                      detail: null,
                      commitSha: "c".repeat(40),
                      deploymentId: null,
                      approvalFingerprint: "f".repeat(64),
                      occurredAt: "2026-07-27T10:01:00.000Z",
                      occurredAtText: "27 Jul 2026, 3:01 am",
                    },
                    {
                      status: "verified-live",
                      detail: null,
                      commitSha: "c".repeat(40),
                      deploymentId: "build-browser-history",
                      approvalFingerprint: "f".repeat(64),
                      occurredAt: "2026-07-27T10:02:00.000Z",
                      occurredAtText: "27 Jul 2026, 3:02 am",
                    },
                  ],
                },
              ],
            }
          : { publication: null },
      );
    });
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    mounted.push(root);
    flushSync(() => {
      root.render(
        createElement(ContentEditor, {
          csrfToken: "csrf-history",
          initialRevision: browserRevision("workspace_history"),
          initialPreviewUrl: "/preview/history",
          activeWorkspaceUrl: "/dash?workspace=history",
        }),
      );
    });

    await enterEditMode(host);
    await openPublishingHistory(host);

    for (
      let index = 0;
      index < 20 && !host.textContent?.includes("Revision 7");
      index += 1
    ) {
      await new Promise((resolve) => window.setTimeout(resolve, 10));
    }

    expect(host.textContent).toContain("Published history");
    expect(host.textContent).toContain("Revision 7");
    expect(host.textContent).toContain("Live — your site is up to date");
    // Each time is the server's text, not the stored ISO value (#390).
    expect(host.textContent).toContain("Revision 7 · 27 Jul 2026, 3:00 am");
    expect(host.textContent).toContain("27 Jul 2026, 3:02 am");
    expect(host.textContent).not.toContain("2026-07-27T10:02:00.000Z");
    expect(
      page.getByRole("button", { name: "Restore as new draft" }),
    ).toBeDefined();
    const restoreButton = page.getByRole("button", {
      name: "Restore as new draft",
    });
    await userEvent.click(restoreButton);
    for (
      let index = 0;
      index < 20 && restoreKeys.length < 1;
      index += 1
    ) {
      await new Promise((resolve) => window.setTimeout(resolve, 10));
    }
    await userEvent.click(restoreButton);
    for (
      let index = 0;
      index < 20 && restoreKeys.length < 2;
      index += 1
    ) {
      await new Promise((resolve) => window.setTimeout(resolve, 10));
    }
    expect(restoreKeys).toHaveLength(2);
    expect(restoreKeys[1]).not.toBe(restoreKeys[0]);
    await userEvent.click(restoreButton);
    for (
      let index = 0;
      index < 20 && restoreKeys.length < 3;
      index += 1
    ) {
      await new Promise((resolve) => window.setTimeout(resolve, 10));
    }
    await userEvent.click(restoreButton);
    for (
      let index = 0;
      index < 20 && restoreKeys.length < 4;
      index += 1
    ) {
      await new Promise((resolve) => window.setTimeout(resolve, 10));
    }
    expect(restoreKeys).toHaveLength(4);
    expect(restoreKeys[3]).toBe(restoreKeys[2]);
    await userEvent.click(restoreButton);
    for (
      let index = 0;
      index < 20 && restoreKeys.length < 5;
      index += 1
    ) {
      await new Promise((resolve) => window.setTimeout(resolve, 10));
    }
    await userEvent.click(restoreButton);
    for (
      let index = 0;
      index < 20 && restoreKeys.length < 6;
      index += 1
    ) {
      await new Promise((resolve) => window.setTimeout(resolve, 10));
    }
    expect(restoreKeys).toHaveLength(6);
    expect(restoreKeys[5]).toBe(restoreKeys[4]);
    expect(restoreKeys.filter((key) => key === "")).toEqual([]);
    expect(restoreBodies).toEqual(
      Array.from({ length: 6 }, () => ({
        operation: "restore",
        sourcePublicationId: publicationId,
      })),
    );
    expect(otherPosts).toEqual([]);
  });

  it("sends the next save with a fresh key after a refused idempotency key", async () => {
    const workspaceId = "workspace_browser_idempotency_conflict";
    await clearContentEditorOutbox(workspaceId);
    const refusedMessage = "The save did not finish. Press Save to try again.";
    const saveKeys: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      const body =
        typeof init?.body === "string"
          ? (JSON.parse(init.body) as Record<string, unknown>)
          : {};
      if (
        init?.method === "POST" &&
        url.endsWith("/api/foundry-cms/revisions") &&
        !("operation" in body)
      ) {
        saveKeys.push(new Headers(init.headers).get("idempotency-key") ?? "");
        // The server already holds a receipt for this attempt, but for a
        // different request than the one being sent. Only the first attempt is
        // refused; whatever the editor sends next is accepted.
        if (saveKeys.length === 1) {
          return Response.json(
            { error: "idempotency_key_conflict" },
            { status: 409 },
          );
        }
        return Response.json({
          ...(browserRevision(workspaceId) as object),
          revision: 5,
          previewUrl: "/preview/idempotency-conflict",
        });
      }
      return Response.json({ publication: null });
    });
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    mounted.push(root);
    flushSync(() => {
      root.render(
        createElement(ContentEditor, {
          csrfToken: "csrf-idempotency-conflict",
          initialRevision: browserRevision(workspaceId),
          initialPreviewUrl: "/preview/idempotency-conflict",
          activeWorkspaceUrl: "/dash?workspace=idempotency-conflict",
        }),
      );
    });
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    });
    await enterEditMode(host);
    const siteName = Array.from(
      host.querySelectorAll<HTMLInputElement>(
        `[data-field-path="${referenceSiteDefinition.site.id}.name"] input`,
      ),
    ).at(0);
    expect(siteName).toBeDefined();
    await userEvent.fill(siteName!, "Refused idempotency key");

    for (let index = 0; index < 200 && saveKeys.length < 1; index += 1) {
      await new Promise((resolve) => window.setTimeout(resolve, 10));
    }
    expect(saveKeys).toHaveLength(1);
    expect(saveKeys[0]).not.toBe("");
    for (
      let index = 0;
      index < 200 &&
      host.querySelector(".editor-message")?.textContent !== refusedMessage;
      index += 1
    ) {
      await new Promise((resolve) => window.setTimeout(resolve, 10));
    }
    expect(host.querySelector(".editor-message")?.textContent).toBe(
      refusedMessage,
    );

    const saveButton = Array.from(
      host.querySelectorAll<HTMLButtonElement>("button"),
    ).find((button) => button.textContent === "Save");
    expect(saveButton).toBeDefined();
    expect(saveButton!.disabled).toBe(false);
    await userEvent.click(saveButton!);
    for (let index = 0; index < 200 && saveKeys.length < 2; index += 1) {
      await new Promise((resolve) => window.setTimeout(resolve, 10));
    }
    expect(saveKeys).toHaveLength(2);
    expect(saveKeys[1]).not.toBe("");
    // The refused attempt was dropped, so this save asks with its own key. A
    // retained attempt would re-send the same refused key for ever.
    expect(saveKeys[1]).not.toBe(saveKeys[0]);

    for (
      let index = 0;
      index < 200 && !host.textContent?.includes("All changes are saved.");
      index += 1
    ) {
      await new Promise((resolve) => window.setTimeout(resolve, 10));
    }
    expect(host.textContent).toContain("All changes are saved.");
    expect(host.textContent).not.toContain(refusedMessage);
    expect(
      Array.from(host.querySelectorAll<HTMLButtonElement>("button")).some(
        (button) => button.textContent === "Save",
      ),
    ).toBe(false);
    await clearContentEditorOutbox(workspaceId);
  });

  it("distinguishes unavailable publication history from an empty history", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) =>
      String(input).includes("view=history")
        ? Response.json({ error: "request_check_unavailable" }, { status: 503 })
        : Response.json({ publication: null }),
    );
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    mounted.push(root);
    flushSync(() => {
      root.render(
        createElement(ContentEditor, {
          csrfToken: "csrf-history-unavailable",
          initialRevision: browserRevision("workspace_history_unavailable"),
          initialPreviewUrl: "/preview/history-unavailable",
          activeWorkspaceUrl: "/dash?workspace=history-unavailable",
        }),
      );
    });

    await enterEditMode(host);
    await openPublishingHistory(host);

    for (
      let index = 0;
      index < 20 &&
      !host.textContent?.includes(
        "Publication history is temporarily unavailable",
      );
      index += 1
    ) {
      await new Promise((resolve) => window.setTimeout(resolve, 10));
    }

    expect(host.textContent).toContain(
      "Publication history is temporarily unavailable",
    );
    expect(host.textContent).not.toContain(
      "No publication attempts are recorded yet.",
    );
  });

  it("restores a component before applying its dependent unsaved fields", async () => {
    const workspaceId = "workspace_browser_structural_recovery";
    await clearContentEditorOutbox(workspaceId);
    const addedProof = createDefaultPageSection(
      "proof",
      "section_recovered_proof",
      {
        definition: referenceSiteDefinition,
        page: homePage(referenceSiteDefinition),
      },
    );
    await writeContentEditorOutbox({
      workspaceId,
      baseRevision: 4,
      edits: [
        {
          path: "section_recovered_proof.quote",
          baseValue: addedProof.type === "proof" ? addedProof.quote : "",
          value: "Unsaved evidence after the durable addition",
        },
        {
          path: "slot_home_sections",
          baseValue: JSON.stringify(
            toPageComposition(homePage(referenceSiteDefinition)),
          ),
          value: JSON.stringify({
            ...toPageComposition(homePage(referenceSiteDefinition)),
            components: [
              ...homePage(referenceSiteDefinition).sections,
              addedProof,
            ],
          }),
        },
      ],
    });
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    mounted.push(root);
    flushSync(() => {
      root.render(
        createElement(ContentEditor, {
          csrfToken: "csrf-structural-recovery",
          initialRevision: browserRevision(workspaceId),
          initialPreviewUrl: "/preview/structural-recovery",
          activeWorkspaceUrl: "/dash?workspace=structural-recovery",
        }),
      );
    });

    await enterEditMode(host);
    await selectEditorSection(host, addedProof.id);
    expect(
      await waitForEditorValue(
        host,
        "Unsaved evidence after the durable addition",
      ),
    ).toBe(true);
    expect(host.textContent).not.toContain("some overlap newer values");
    await clearContentEditorOutbox(workspaceId);
  });

  it("restores a migrated component before applying its dependent stale-workspace fields", async () => {
    const destinationWorkspaceId = "workspace_browser_migrated_recovery";
    const sourceWorkspaceId = "workspace_browser_legacy_recovery";
    const recoveryId = "recovery_browser_structural_dependency";
    const addedProof = createDefaultPageSection(
      "proof",
      "section_migrated_proof",
      {
        definition: referenceSiteDefinition,
        page: homePage(referenceSiteDefinition),
      },
    );
    await clearContentEditorOutbox(destinationWorkspaceId);
    await writeContentEditorOutbox({
      workspaceId: destinationWorkspaceId,
      baseRevision: 4,
      edits: [
        {
          path: "site_foundry_reference.name",
          baseValue: referenceSiteDefinition.site.name,
          value: "Destination copy survives stale recovery",
        },
      ],
    });
    expect(
      preserveStaleEdits(
        window.localStorage,
        recoveryId,
        sourceWorkspaceId,
        [
          {
            path: "section_migrated_proof.quote",
            baseValue: addedProof.type === "proof" ? addedProof.quote : "",
            value: "Unsaved evidence carried into the upgraded workspace",
          },
          {
            path: "slot_home_sections",
            baseValue: JSON.stringify(
              toPageComposition(homePage(referenceSiteDefinition)),
            ),
            value: JSON.stringify({
              ...toPageComposition(homePage(referenceSiteDefinition)),
              components: [
                ...homePage(referenceSiteDefinition).sections,
                addedProof,
              ],
            }),
          },
          {
            path: "section_contact.body",
            baseValue:
              "Bring the rough notes, the constraints, and the thing that still feels unresolved. That is enough to start.",
            value: "Recovered legacy CTA copy alongside a structural edit.",
          },
        ],
      ),
    ).toBe(true);
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    mounted.push(root);
    flushSync(() => {
      root.render(
        createElement(ContentEditor, {
          csrfToken: "csrf-migrated-structural-recovery",
          initialRevision: browserRevision(destinationWorkspaceId),
          initialPreviewUrl: "/preview/migrated-structural-recovery",
          activeWorkspaceUrl: "/dash?workspace=migrated-structural-recovery",
          staleRecovery: { id: recoveryId, sourceWorkspaceId },
        }),
      );
    });

    await enterEditMode(host);
    expect(
      await waitForEditorValue(
        host,
        "Destination copy survives stale recovery",
      ),
    ).toBe(true);
    const migratedCanvas = await selectEditorSection(host, addedProof.id);
    expect(
      await waitForEditorValue(
        host,
        "Unsaved evidence carried into the upgraded workspace",
      ),
    ).toBe(true);
    await userEvent.click(
      migratedCanvas.getElementById("section_contact")!.querySelector("h2")!,
    );
    const recoveredRichText = migratedCanvas.querySelector<HTMLElement>(
      '[id="section_contact-rendered-body-editor"]',
    );
    for (
      let index = 0;
      index < 50 &&
      !recoveredRichText?.textContent?.includes(
        "Recovered legacy CTA copy alongside a structural edit.",
      );
      index += 1
    ) {
      await new Promise((resolve) => window.setTimeout(resolve, 20));
    }
    expect(recoveredRichText?.textContent).toContain(
      "Recovered legacy CTA copy alongside a structural edit.",
    );
    expect(host.textContent).not.toContain(
      "Some unsaved edits overlap newer values",
    );
    expect(
      clearStaleEdits(
        window.localStorage,
        recoveryId,
        sourceWorkspaceId,
      ),
    ).toBe(true);
    await clearContentEditorOutbox(destinationWorkspaceId);
  });

  it("keeps duplicate workspace tabs editable while coordinating browser persistence", async () => {
    const workspaceId = "workspace_browser_lock";
    await clearContentEditorOutbox(workspaceId);

    const ownerHost = document.createElement("div");
    const duplicateHost = document.createElement("div");
    document.body.append(ownerHost, duplicateHost);
    const ownerRoot = createRoot(ownerHost);
    const duplicateRoot = createRoot(duplicateHost);
    mounted.push(ownerRoot, duplicateRoot);
    flushSync(() => {
      ownerRoot.render(
        createElement(
          StrictMode,
          null,
          createElement(ContentEditor, {
            csrfToken: "csrf-owner",
            initialRevision: browserRevision(workspaceId),
            initialPreviewUrl: "/preview/owner",
            activeWorkspaceUrl: "/dash?workspace=owner",
          }),
        ),
      );
    });
    await enterEditMode(ownerHost);
    let ownerReady = false;
    for (let index = 0; index < 10 && !ownerReady; index += 1) {
      const inputs = Array.from(ownerHost.querySelectorAll("input"));
      ownerReady =
        inputs.length > 0 && inputs.every((input) => !input.disabled);
      if (ownerReady) {
        break;
      }
      await new Promise((resolve) => window.setTimeout(resolve, 10));
    }
    expect(ownerReady).toBe(true);
    const ownerSiteName = ownerHost.querySelector<HTMLInputElement>(
      `[data-field-path="${referenceSiteDefinition.site.id}.name"] input`,
    );
    expect(ownerSiteName).toBeDefined();
    await userEvent.fill(ownerSiteName!, "Owner tab draft");
    await new Promise((resolve) => window.setTimeout(resolve, 20));
    flushSync(() => {
      duplicateRoot.render(
        createElement(
          StrictMode,
          null,
          createElement(ContentEditor, {
            csrfToken: "csrf-duplicate",
            initialRevision: browserRevision(workspaceId),
            initialPreviewUrl: "/preview/duplicate",
            activeWorkspaceUrl: "/dash?workspace=duplicate",
          }),
        ),
      );
    });
    await enterEditMode(duplicateHost);
    let duplicateReady = false;
    for (let index = 0; index < 100 && !duplicateReady; index += 1) {
      const controls = Array.from(
        duplicateHost.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
          ".editor-groups input, .editor-groups textarea",
        ),
      );
      duplicateReady =
        controls.length > 0 && controls.every((control) => !control.disabled);
      if (!duplicateReady) {
        await new Promise((resolve) => window.setTimeout(resolve, 20));
      }
    }

    expect(duplicateHost.textContent).not.toContain(
      "already open in another tab",
    );
    expect(duplicateHost.textContent).not.toContain(
      "Unsaved browser edits were recovered",
    );
    expect(duplicateReady).toBe(true);
    const duplicateSiteName = duplicateHost.querySelector<HTMLInputElement>(
      `.editor-groups [data-field-path="${referenceSiteDefinition.site.id}.name"] input`,
    );
    expect(duplicateSiteName).toBeDefined();
    await userEvent.fill(duplicateSiteName!, "Duplicate tab draft");
    let tabRecords = await listContentEditorOutboxRecords(workspaceId);
    for (
      let index = 0;
      index < 20 &&
      !tabRecords.some(
        (record) =>
          record.edits.some(
            (edit) =>
              edit.path === "site_foundry_reference.name" &&
              edit.value === "Duplicate tab draft",
          ),
      );
      index += 1
    ) {
      await new Promise((resolve) => window.setTimeout(resolve, 10));
      tabRecords = await listContentEditorOutboxRecords(workspaceId);
    }
    expect(
      tabRecords.map(({ edits }) => edits[0]?.value),
    ).toEqual(expect.arrayContaining(["Owner tab draft", "Duplicate tab draft"]));

    await clearContentEditorOutbox(workspaceId);
  });

  it("recovers a legacy plain CTA outbox record into the rich-text editor", async () => {
    const workspaceId = "workspace_browser_legacy_rich_text";
    let attemptedBody: unknown;
    vi.stubGlobal(
      "fetch",
      vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
        attemptedBody =
          typeof init?.body === "string"
            ? JSON.parse(init.body) as unknown
            : undefined;
        return new Promise<Response>(() => undefined);
      }),
    );
    await writeContentEditorOutbox({
      workspaceId,
      baseRevision: 4,
      edits: [
        {
          path: "section_contact.body",
          baseValue:
            "Bring the rough notes, the constraints, and the thing that still feels unresolved. That is enough to start.",
          value: "Recovered legacy CTA copy.",
        },
      ],
    });
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    mounted.push(root);

    flushSync(() => {
      root.render(
        createElement(ContentEditor, {
          csrfToken: "mutation-token",
          initialRevision: browserRevision(workspaceId),
          initialPreviewUrl: "/preview",
          activeWorkspaceUrl: "/dash",
        }),
      );
    });
    for (let index = 0; index < 100 && attemptedBody === undefined; index += 1) {
      await new Promise((resolve) => window.setTimeout(resolve, 20));
    }

    expect(attemptedBody).toEqual(
      expect.objectContaining({
        edits: [
          expect.objectContaining({
            path: "section_contact.body",
            format: "richText",
            value: expect.stringContaining("Recovered legacy CTA copy."),
          }),
        ],
      }),
    );
    expect(host.textContent).toContain("Recovered legacy CTA copy.");
    expect(host.textContent).toContain(
      "Unsaved browser edits were recovered.",
    );
    await enterEditMode(host);
    const recoveredCanvas = await selectEditorSection(host, "section_contact");
    const editable = recoveredCanvas.querySelector<HTMLElement>(
      '[id="section_contact-rendered-body-editor"]',
    );
    expect(editable?.closest("label")).toBeNull();
    expect(editable?.getAttribute("aria-label")).toBe("Body");
    expect(
      recoveredCanvas.querySelector(
        '[data-rendered-rich-text-editor="section_contact"] .rich-text-toolbar',
      )?.getAttribute(
        "aria-label",
      ),
    ).toBe("Text formatting for Body");
  });

  it("never sends another workspace's browser recovery record and keeps it for that workspace", async () => {
    const workspaceId = "workspace_browser_own_draft";
    const neighbourWorkspaceId = "workspace_browser_own_draft_neighbour";
    const otherWorkspaceId = "workspace_browser_other_draft";
    const siteNamePath = `${referenceSiteDefinition.site.id}.name`;
    const descriptionPath = `${referenceSiteDefinition.site.id}.description`;
    const footerPath = `${referenceSiteDefinition.site.id}.footer`;
    // Two foreign browser recovery records: one with an unanswered save
    // attempt for a workspace whose id starts with this one's, and a closed
    // tab of an unrelated workspace.
    const neighbourEdits = [
      {
        path: descriptionPath,
        baseValue: referenceSiteDefinition.site.description,
        value: "Neighbour workspace edit",
      },
    ];
    const foreignRecords = [
      {
        workspaceId: neighbourWorkspaceId,
        baseRevision: 4,
        edits: neighbourEdits,
        attempt: {
          body: JSON.stringify({
            workspaceId: neighbourWorkspaceId,
            schemaVersion: referenceSiteDefinition.schemaVersion,
            baseRevision: 4,
            edits: neighbourEdits,
          }),
          idempotencyKey: "neighbour-attempt-0001",
        },
        newerEdits: [],
      },
      {
        workspaceId: `${otherWorkspaceId}::closed-tab`,
        baseRevision: 4,
        edits: [
          {
            path: footerPath,
            baseValue: referenceSiteDefinition.site.footer,
            value: "Closed tab of another workspace",
          },
        ],
      },
    ];
    for (const record of foreignRecords) {
      await writeContentEditorOutbox(record);
    }
    await writeContentEditorOutbox({
      workspaceId,
      baseRevision: 4,
      edits: [
        {
          path: siteNamePath,
          baseValue: referenceSiteDefinition.site.name,
          value: "Own workspace edit",
        },
      ],
    });
    const sentBodies: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
        if (typeof init?.body === "string") {
          sentBodies.push(JSON.parse(init.body) as unknown);
        }
        return new Promise<Response>(() => undefined);
      }),
    );
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    mounted.push(root);

    flushSync(() => {
      root.render(
        createElement(ContentEditor, {
          csrfToken: "mutation-token",
          initialRevision: browserRevision(workspaceId),
          initialPreviewUrl: "/preview",
          activeWorkspaceUrl: "/dash",
        }),
      );
    });
    for (let index = 0; index < 100 && sentBodies.length === 0; index += 1) {
      await new Promise((resolve) => window.setTimeout(resolve, 20));
    }
    // The fetch stub never answers, so the first save stays in flight and the
    // editor sends no other request. Every record that recovery selected is
    // in that one request.

    expect(sentBodies).toEqual([
      expect.objectContaining({
        workspaceId,
        edits: [
          expect.objectContaining({
            path: siteNamePath,
            value: "Own workspace edit",
          }),
        ],
      }),
    ]);
    expect(await listContentEditorOutboxRecords(neighbourWorkspaceId)).toEqual(
      [expect.objectContaining(foreignRecords[0])],
    );
    expect(await listContentEditorOutboxRecords(otherWorkspaceId)).toEqual([
      expect.objectContaining(foreignRecords[1]),
    ]);
  });

  it("preserves an incompatible rich-text recovery conflict when use-my-value is rejected", async () => {
    const workspaceId = "workspace_browser_invalid_rich_text_recovery";
    const callToAction = homePage(referenceSiteDefinition).sections.find(
      (section) => section.type === "callToAction",
    )!;
    if (callToAction.type !== "callToAction") {
      throw new Error("expected_call_to_action_fixture");
    }
    await writeContentEditorOutbox({
      workspaceId,
      baseRevision: 4,
      edits: [
        {
          path: "section_contact.body",
          format: "plainText",
          baseValue: serializeRichTextDocument(callToAction.body),
          value: "This explicit plain-text format is incompatible.",
        },
      ],
    });
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    mounted.push(root);

    flushSync(() => {
      root.render(
        createElement(ContentEditor, {
          csrfToken: "mutation-token",
          initialRevision: browserRevision(workspaceId),
          initialPreviewUrl: "/preview",
          activeWorkspaceUrl: "/dash",
        }),
      );
    });
    for (
      let index = 0;
      index < 100 && !host.textContent?.includes("Use my value");
      index += 1
    ) {
      await new Promise((resolve) => window.setTimeout(resolve, 20));
    }

    await page.getByRole("button", { name: "Use my value" }).click();

    expect(host.textContent).toContain("Use my value");
    expect(host.textContent).toContain(
      "That recovered value no longer fits the current Site Definition.",
    );
    await enterEditMode(host);
    const conflictCanvas = await editorCanvasDocument(host);
    expect(
      conflictCanvas.querySelector('[id="section_contact-rendered-body-editor"]')
        ?.textContent,
    ).not.toContain("This explicit plain-text format is incompatible.");
    expect(await readContentEditorOutbox(workspaceId)).toEqual(
      expect.objectContaining({
        edits: [
          expect.objectContaining({
            path: "section_contact.body",
            format: "plainText",
          }),
        ],
      }),
    );
  });
});

/**
 * The journey this ticket exists for: the owner opens a page that is not the
 * home page and adds a section to it, through the real canvas.
 *
 * The installed reference site has one page and creating a page is ticket
 * #159, so the second page comes from the shared test fixture
 * `two-page-site-definition.ts`. Nothing is added to the published reference
 * content.
 */
describe("editing a page below the home page", () => {
  const mountedRoots: Array<ReturnType<typeof createRoot>> = [];

  afterEach(() => {
    while (mountedRoots.length > 0) {
      const root = mountedRoots.pop()!;
      flushSync(() => root.unmount());
    }
  });

  it("adds a section to the second page and leaves the home page alone", async () => {
    const twoPages = withSecondPage();
    const home = homePage(twoPages);
    const second = findPageById(twoPages, secondPageId)!;
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    mountedRoots.push(root);
    let latest: SiteDefinition | null = null;

    flushSync(() => {
      root.render(
        createElement(VisualComponentEditor, {
          definition: twoPages,
          page: second,
          disabled: false,
          iframeEnabled: false,
          onChange: (definition: SiteDefinition) => {
            latest = definition;
          },
        }),
      );
    });

    // The canvas draws the second page, not the home page.
    let canvasText = "";
    for (let index = 0; index < 60 && !canvasText.includes("fixture"); index += 1) {
      await new Promise((resolve) => window.setTimeout(resolve, 20));
      canvasText = host.querySelector(".editor-canvas")?.textContent ?? "";
    }
    expect(canvasText).toContain("This page proves the fixture");

    // Add a section, exactly as the owner does: open the one menu and choose.
    const addMenu = host.querySelector<HTMLDetailsElement>(".add-section-menu");
    expect(addMenu).not.toBeNull();
    addMenu!.open = true;
    const choice = [...addMenu!.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Call to action"),
    );
    expect(choice).toBeDefined();
    await userEvent.click(choice!);

    for (let index = 0; index < 100 && latest === null; index += 1) {
      await new Promise((resolve) => window.setTimeout(resolve, 20));
    }
    expect(latest).not.toBeNull();
    const changed = latest as unknown as SiteDefinition;

    // The second page gained the section.
    const changedSecond = findPageById(changed, secondPageId)!;
    expect(changedSecond.sections.length).toBe(second.sections.length + 1);
    expect(changedSecond.sections.map(({ id }) => id)).toContain(
      secondPageSectionId,
    );
    expect(
      changedSecond.sections.some(({ type }) => type === "callToAction"),
    ).toBe(true);

    // The home page is byte-for-byte what it was.
    expect(JSON.stringify(findPageById(changed, home.id)!)).toBe(
      JSON.stringify(home),
    );
  });
});

/** A save request: a revisions POST that is not a preview or other operation. */
function isSave([input, init]: [RequestInfo | URL, RequestInit?]): boolean {
  return (
    String(input).includes("/api/foundry-cms/revisions") &&
    init?.method === "POST" &&
    typeof init.body === "string" &&
    !("operation" in (JSON.parse(init.body) as object))
  );
}

/** The save requests sent so far, after waiting up to a second for one. */
async function waitForSaves(fetchMock: {
  mock: { calls: Array<[RequestInfo | URL, RequestInit?]> };
}): Promise<Array<[RequestInfo | URL, RequestInit?]>> {
  let saves = fetchMock.mock.calls.filter(isSave);
  for (let index = 0; index < 50 && saves.length === 0; index += 1) {
    await new Promise((resolve) => window.setTimeout(resolve, 20));
    saves = fetchMock.mock.calls.filter(isSave);
  }
  return saves;
}

/**
 * Finds a text on the editor canvas. The editor can draw a new canvas
 * document, so the canvas is found again on each try.
 */
async function findOnCanvas(
  host: HTMLElement,
  selector: string,
): Promise<HTMLElement> {
  for (let index = 0; index < 100; index += 1) {
    const found = (await editorCanvasDocument(host))
      .querySelector<HTMLElement>(selector);
    if (found !== null) return found;
    await new Promise((resolve) => window.setTimeout(resolve, 20));
  }
  throw new Error(`canvas_text_not_found:${selector}`);
}

/**
 * Unmounts the editors of one test, waits until no save is still in flight,
 * and then removes the stand-ins (#338).
 */
async function tearDownInlineTextEditors(
  mountedRoots: Array<ReturnType<typeof createRoot>>,
): Promise<void> {
  try {
    while (mountedRoots.length > 0) {
      const root = mountedRoots.pop()!;
      flushSync(() => root.unmount());
    }
    await waitForSavesInFlight();
  } finally {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    document.body.replaceChildren();
  }
}

/**
 * Mounts the whole editor in edit mode on a draft of `definition`. Every
 * request hangs except the publication lookup, so a save that starts is seen
 * and never finishes. The root goes into `mountedRoots` for the test's
 * afterEach to unmount.
 */
async function mountInlineTextEditor(
  workspaceId: string,
  mountedRoots: Array<ReturnType<typeof createRoot>>,
  definition: SiteDefinition = referenceSiteDefinition,
) {
  await clearContentEditorOutbox(workspaceId);
  const fetchMock = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      if (
        String(input).includes("/api/foundry-cms/publications?") &&
        init?.method === undefined
      ) {
        return new Response(JSON.stringify({ publication: null }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Promise<Response>(() => undefined);
    },
  );
  vi.stubGlobal("fetch", fetchMock);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  mountedRoots.push(root);
  flushSync(() => {
    root.render(
      createElement(ContentEditor, {
        csrfToken: "csrf-browser-test",
        initialRevision: browserRevision(workspaceId, definition),
        initialPreviewUrl: "/preview/browser",
        activeWorkspaceUrl: "/dash?workspace=browser",
      }),
    );
  });
  await enterEditMode(host);
  return { host, fetchMock };
}

/** Selects the whole text and types over it, the way the owner does. */
async function typeOver(target: HTMLElement, next: string): Promise<void> {
  target.focus();
  target.ownerDocument.getSelection()!.selectAllChildren(target);
  await userEvent.keyboard(next);
}

/** Types over the whole text, then leaves it, which commits the value. */
async function typeOverAndLeave(
  target: HTMLElement,
  next: string,
): Promise<void> {
  await typeOver(target, next);
  target.blur();
}

/**
 * The value the editor recorded for one section field, such as
 * "section_hero.eyebrow", or undefined when it recorded none within a
 * second.
 */
async function outboxValue(
  workspaceId: string,
  field = "section_hero.eyebrow",
): Promise<unknown> {
  for (let index = 0; index < 100; index += 1) {
    const record = await readContentEditorOutbox(workspaceId);
    const edit = record?.edits.find(({ path }) => path === field);
    if (edit !== undefined) return edit.value;
    await new Promise((resolve) => window.setTimeout(resolve, 10));
  }
  return undefined;
}

describe("editing a text styled in capitals (#349)", () => {
  const mountedRoots: Array<ReturnType<typeof createRoot>> = [];
  const eyebrow = "Independent work, thoughtfully made";
  const eyebrowSelector = '#section_hero [data-inline-edit="eyebrow"]';

  afterEach(() => tearDownInlineTextEditors(mountedRoots));

  /**
   * Mounts the editor and adds a style rule to its canvas that shows two texts
   * in capitals: the hero eyebrow and the services introduction. The public
   * stylesheet shows every eyebrow in capitals; the test adds the rule itself
   * so the test does not depend on that stylesheet. The introduction is a
   * multiline text.
   */
  async function mountCapitalsEditor(workspaceId: string) {
    const { host, fetchMock } = await mountInlineTextEditor(
      workspaceId,
      mountedRoots,
    );
    const canvasDocument = await editorCanvasDocument(host);
    const style = canvasDocument.createElement("style");
    style.textContent =
      ".eyebrow, .section-heading p { text-transform: uppercase; }";
    canvasDocument.head.append(style);
    const target = await findOnCanvas(host, eyebrowSelector);
    // The test is only meaningful while the text really shows in capitals.
    expect(target.ownerDocument.defaultView!.getComputedStyle(target).textTransform)
      .toBe("uppercase");
    expect(target.innerText).toBe(eyebrow.toUpperCase());
    return { host, target, fetchMock };
  }

  it("stores nothing when the caret only visits the text", async () => {
    const workspaceId = "workspace_browser_capitals_visit";
    const { host, target, fetchMock } = await mountCapitalsEditor(workspaceId);

    target.focus();
    expect(target.ownerDocument.activeElement).toBe(target);
    target.blur();
    expect(target.textContent).toBe(eyebrow);

    // A real edit to another text starts a save. That save carries every
    // edit the editor holds, so the visit must not be in it.
    const title = await findOnCanvas(
      host,
      '#section_hero [data-inline-edit="title"]',
    );
    await typeOverAndLeave(title, "A new title");
    expect(await outboxValue(workspaceId, "section_hero.title")).toBe(
      "A new title",
    );
    const saves = await waitForSaves(fetchMock);
    expect(saves).toHaveLength(1);
    const sent = JSON.parse(saves[0]![1]!.body as string) as {
      edits: Array<{ path: string; value: unknown }>;
    };
    expect(sent.edits.map(({ path }) => path)).toEqual(["section_hero.title"]);
    const record = await readContentEditorOutbox(workspaceId);
    expect(record?.edits.map(({ path }) => path)).toEqual([
      "section_hero.title",
    ]);
    await clearContentEditorOutbox(workspaceId);
  });

  it("stores the letter case as typed in a part that has its own capitals style", async () => {
    // A browser without plaintext-only editing keeps pasted markup, so a
    // part of the text can carry its own style.
    const workspaceId = "workspace_browser_capitals_child";
    const { target } = await mountCapitalsEditor(workspaceId);

    const outerStyle = target.getAttribute("style");
    target.focus();
    target.innerHTML =
      'A <b>small</b> <span style="text-transform: uppercase !important">studio</span>';
    // A paste sends an input event; setting the markup directly does not.
    target.dispatchEvent(new InputEvent("input", { bubbles: true }));
    target.blur();

    expect(await outboxValue(workspaceId)).toBe("A small studio");
    // The read put every style back: the text still shows in capitals, the
    // styled part keeps its own style, and a part with no style gets none.
    const part = target.querySelector("span")!;
    expect(target.getAttribute("style")).toBe(outerStyle);
    expect(part.getAttribute("style")).toBe(
      "text-transform: uppercase !important",
    );
    expect(target.querySelector("b")!.hasAttribute("style")).toBe(false);
    expect(target.innerText).toBe("A SMALL STUDIO");
    await clearContentEditorOutbox(workspaceId);
  });

  it("stores an edit that only changes the text to capitals", async () => {
    // The text reads the same before and after on screen; the stored value
    // still changes, because the owner typed it. The code before #349 also
    // passes this test, because it stored capitals anyway. The test fails on
    // a fix that stores nothing when the text reads the same as at focus.
    const workspaceId = "workspace_browser_capitals_upper";
    const { target } = await mountCapitalsEditor(workspaceId);

    await typeOverAndLeave(target, eyebrow.toUpperCase());

    expect(await outboxValue(workspaceId)).toBe(eyebrow.toUpperCase());
    await clearContentEditorOutbox(workspaceId);
  });

  it("stores an edit that only changes the text to small letters", async () => {
    const workspaceId = "workspace_browser_capitals_lower";
    const { target } = await mountCapitalsEditor(workspaceId);

    await typeOverAndLeave(target, eyebrow.toLowerCase());

    expect(await outboxValue(workspaceId)).toBe(eyebrow.toLowerCase());
    await clearContentEditorOutbox(workspaceId);
  });

  it("stores a normal edit as typed and Undo brings the old text back", async () => {
    const workspaceId = "workspace_browser_capitals_undo";
    const { host, target, fetchMock } = await mountCapitalsEditor(workspaceId);

    await typeOverAndLeave(target, "A small studio");

    expect(await outboxValue(workspaceId)).toBe("A small studio");
    expect(await waitForSaves(fetchMock)).toHaveLength(1);

    const undo = Array.from(
      host.querySelectorAll<HTMLButtonElement>("button"),
    ).find((button) => button.textContent === "Undo");
    expect(undo).toBeDefined();
    await userEvent.click(undo!);
    let shown: string | null | undefined = null;
    for (let index = 0; index < 100 && shown !== eyebrow; index += 1) {
      await new Promise((resolve) => window.setTimeout(resolve, 20));
      shown = (await findOnCanvas(host, eyebrowSelector)).textContent;
    }
    expect(shown).toBe(eyebrow);
    await clearContentEditorOutbox(workspaceId);
  });

  it("keeps a typed line break in a multiline text and none in a single-line text", async () => {
    const workspaceId = "workspace_browser_capitals_lines";
    const { host } = await mountCapitalsEditor(workspaceId);
    const introduction = await findOnCanvas(
      host,
      '#section_services [data-inline-edit="introduction"]',
    );
    expect(
      introduction.ownerDocument.defaultView!.getComputedStyle(introduction)
        .textTransform,
    ).toBe("uppercase");

    await typeOverAndLeave(introduction, "First line{Enter}second line");
    expect(
      await outboxValue(workspaceId, "section_services.introduction"),
    ).toBe("First line\nsecond line");

    // Enter ends a single-line text; it never becomes part of the value.
    const target = await findOnCanvas(host, eyebrowSelector);
    await typeOver(target, "One line{Enter}");
    expect(target.isConnected).toBe(true);
    expect(target.ownerDocument.activeElement).not.toBe(target);
    expect(await outboxValue(workspaceId)).toBe("One line");
    await clearContentEditorOutbox(workspaceId);
  });
});

/**
 * Chromium gives a `plaintext-only` editable text `white-space: pre-wrap`,
 * so innerText keeps its spaces and line breaks. A browser without
 * `plaintext-only` gets the fallback `contentEditable = "true"`, where the
 * text has `white-space: normal` unless the editor sets it. These tests switch
 * a text to that fallback mode, as such a browser would have it. They run in
 * Chromium only, so they prove Chromium's fallback mode. An older browser
 * that really uses the fallback can handle spaces in its own way.
 *
 * The same tests cover line breaks. They also cover each kind of input that
 * marks a text as changed. A visit with no input stores nothing.
 */
describe("editing a text with spaces the page does not show (#357)", () => {
  const mountedRoots: Array<ReturnType<typeof createRoot>> = [];
  const doubleSpaced = "Independent  work, thoughtfully made";

  afterEach(() => tearDownInlineTextEditors(mountedRoots));

  /** The reference site with these home page section texts stored instead. */
  function withSectionTexts(
    texts: ReadonlyArray<{ section: string; field: string; value: string }>,
  ): SiteDefinition {
    const definition = structuredClone(referenceSiteDefinition) as SiteDefinition;
    for (const { section, field, value } of texts) {
      const target = homePage(definition).sections.find(
        ({ id }) => id === section,
      ) as unknown as Record<string, unknown> | undefined;
      expect(target?.[field]).toBeTypeOf("string");
      target![field] = value;
    }
    return definition;
  }

  /** Finds a canvas text and switches it to the editing mode `mode`. */
  async function textInMode(
    host: HTMLElement,
    selector: string,
    mode: string,
  ): Promise<HTMLElement> {
    const target = await findOnCanvas(host, selector);
    target.contentEditable = mode;
    return target;
  }

  /**
   * Types a new services title and leaves it. Then checks that the save
   * request and the outbox hold only that title. A save carries every edit
   * the editor holds, so a visit or a removed edit that was stored would be
   * in it too.
   */
  async function expectOnlyANewTitleSaved(
    host: HTMLElement,
    fetchMock: { mock: { calls: Array<[RequestInfo | URL, RequestInit?]> } },
    workspaceId: string,
  ): Promise<void> {
    const title = await findOnCanvas(
      host,
      '#section_services [data-inline-edit="title"]',
    );
    await typeOverAndLeave(title, "A new title");
    expect(await outboxValue(workspaceId, "section_services.title")).toBe(
      "A new title",
    );
    const saves = await waitForSaves(fetchMock);
    expect(saves).toHaveLength(1);
    const sent = JSON.parse(saves[0]![1]!.body as string) as {
      edits: Array<{ path: string; value: unknown }>;
    };
    expect(sent.edits).toEqual([
      expect.objectContaining({ path: "section_services.title" }),
    ]);
    const record = await readContentEditorOutbox(workspaceId);
    expect(record?.edits.map(({ path }) => path)).toEqual([
      "section_services.title",
    ]);
  }

  /**
   * Waits up to a second until the outbox holds no edit for `field`.
   * Returns false when an edit is still there.
   */
  async function outboxHasNoEdit(
    workspaceId: string,
    field: string,
  ): Promise<boolean> {
    for (let index = 0; index < 100; index += 1) {
      const record = await readContentEditorOutbox(workspaceId);
      if (!record?.edits.some(({ path }) => path === field)) return true;
      await new Promise((resolve) => window.setTimeout(resolve, 10));
    }
    return false;
  }

  /**
   * Answers each save the way the save route does: it applies the save's
   * edits to the draft it holds and returns the next revision. It keeps
   * every value a save sent for `field`, in order. The answer to the first
   * save waits until the test calls `releaseFirstSave`, so the test can read
   * the state while that save is in flight. The other requests get no
   * answer, as in `mountInlineTextEditor` (#448).
   */
  function answerSaves(workspaceId: string, field: string) {
    let draft: SiteDefinition = referenceSiteDefinition;
    let revision = 4;
    const received: unknown[] = [];
    let saves = 0;
    let releaseFirstSave = () => undefined as void;
    const firstSaveReleased = new Promise<void>((resolve) => {
      releaseFirstSave = resolve;
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (
          String(input).includes("/api/foundry-cms/publications?") &&
          init?.method === undefined
        ) {
          return Response.json({ publication: null });
        }
        if (!isSave([input, init])) {
          return new Promise<Response>(() => undefined);
        }
        const { edits } = JSON.parse(init!.body as string) as {
          edits: SiteDefinitionEdit[];
        };
        for (const edit of edits) {
          if (edit.path === field) received.push(edit.value);
        }
        saves += 1;
        if (saves === 1) await firstSaveReleased;
        const edited = applySiteDefinitionEdits(draft, edits);
        if (!edited.ok) {
          return Response.json({ fields: edited.errors }, { status: 422 });
        }
        draft = edited.definition;
        revision += 1;
        return Response.json({
          workspaceId,
          revision,
          definition: draft,
          inputs: {
            contentHash: `browser-content-hash-${revision}`,
            schemaVersion: "1.2.0",
            rendererVersion: "renderer-browser",
            productionBase: "published-browser",
          },
          createdAt: "2026-07-27T00:00:00.000Z",
          createdBy: "membership-browser",
          previewUrl: "/preview/browser",
        });
      }),
    );
    return {
      received,
      releaseFirstSave,
      /** The text the server's draft holds for `field` now. */
      text: () =>
        listEditableSiteFields(draft).find(({ path }) => path === field)
          ?.value,
    };
  }

  /** Waits up to two seconds for `check`, and fails with `what` if not. */
  async function waitUntil(check: () => boolean, what: string): Promise<void> {
    for (let index = 0; index < 100; index += 1) {
      if (check()) return;
      await new Promise((resolve) => window.setTimeout(resolve, 20));
    }
    throw new Error(`timed out waiting for ${what}`);
  }

  /** Puts the caret at `offset` in the text's only text node. */
  function placeCaret(target: HTMLElement, offset: number): void {
    selectText(target, offset, offset);
  }

  /** Selects from `start` to `end` in the text's only text node. */
  function selectText(target: HTMLElement, start: number, end: number): void {
    target.focus();
    const range = target.ownerDocument.createRange();
    range.setStart(target.firstChild!, start);
    range.setEnd(target.firstChild!, end);
    const selection = target.ownerDocument.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
  }

  it("stores nothing when the caret only visits texts with double, leading or trailing spaces or line breaks", async () => {
    const workspaceId = "workspace_browser_spaces_visit";
    const stored: Array<{
      section: string;
      field: string;
      value: string;
      text?: string;
    }> = [
      { section: "section_hero", field: "eyebrow", value: doubleSpaced },
      {
        section: "section_hero",
        field: "title",
        value: "Turn a good idea into something people can use. ",
      },
      {
        section: "section_services",
        field: "eyebrow",
        value: " A practical studio model",
      },
      {
        section: "section_services",
        field: "introduction",
        value:
          "Small teams do their best work\nwhen strategy, design, and engineering stay in the same conversation.\n",
        // A last line break does not show, so the editor holds one more to
        // show the empty last line.
        text: "Small teams do their best work\nwhen strategy, design, and engineering stay in the same conversation.\n\n",
      },
      {
        section: "section_proof",
        field: "attribution",
        value: "A studio partner\nFoundry Reference",
      },
    ];
    const { host, fetchMock } = await mountInlineTextEditor(
      workspaceId,
      mountedRoots,
      withSectionTexts(stored),
    );

    // Each text is visited in Chromium's own mode and in the fallback mode.
    for (const mode of ["plaintext-only", "true"]) {
      for (const { section, field, value, text = value } of stored) {
        const target = await findOnCanvas(
          host,
          `#${section} [data-inline-edit="${field}"]`,
        );
        target.contentEditable = mode;
        expect(target.textContent).toBe(text);
        target.focus();
        expect(target.ownerDocument.activeElement).toBe(target);
        target.blur();
        expect(target.isConnected).toBe(true);
        expect(target.contentEditable).toBe(mode);
        expect(target.textContent).toBe(text);
      }
    }

    await expectOnlyANewTitleSaved(host, fetchMock, workspaceId);
    await clearContentEditorOutbox(workspaceId);
  });

  // The tests below run in Chromium's own mode and in the fallback mode.
  for (const mode of ["plaintext-only", "true"]) {
    const modeName = mode === "true" ? "fallback" : mode;

    it(`keeps a double space when the owner types elsewhere in the text (${modeName})`, async () => {
      const workspaceId = `workspace_browser_spaces_elsewhere_${modeName}`;
      const { host } = await mountInlineTextEditor(
        workspaceId,
        mountedRoots,
        withSectionTexts([
          { section: "section_hero", field: "eyebrow", value: doubleSpaced },
        ]),
      );
      const target = await textInMode(
        host,
        '#section_hero [data-inline-edit="eyebrow"]',
        mode,
      );

      placeCaret(target, doubleSpaced.length);
      await userEvent.keyboard("!");
      target.blur();
      expect(target.isConnected).toBe(true);
      expect(target.contentEditable).toBe(mode);

      expect(await outboxValue(workspaceId)).toBe(`${doubleSpaced}!`);
      await clearContentEditorOutbox(workspaceId);
    });

    it(`stores spaces the owner types as spaces (${modeName})`, async () => {
      const workspaceId = `workspace_browser_spaces_typed_${modeName}`;
      const { host } = await mountInlineTextEditor(workspaceId, mountedRoots);
      const target = await textInMode(
        host,
        '#section_hero [data-inline-edit="eyebrow"]',
        mode,
      );
      const stored = target.textContent!;

      placeCaret(target, stored.length);
      await userEvent.keyboard("  now ");
      target.blur();
      expect(target.isConnected).toBe(true);
      expect(target.contentEditable).toBe(mode);

      expect(await outboxValue(workspaceId)).toBe(`${stored}  now `);
      await clearContentEditorOutbox(workspaceId);
    });

    it(`stores the removal of one space of a double space (${modeName})`, async () => {
      // The published page shows one space either way. The stored value
      // still changes, because the owner deleted a space.
      const workspaceId = `workspace_browser_spaces_remove_${modeName}`;
      const { host } = await mountInlineTextEditor(
        workspaceId,
        mountedRoots,
        withSectionTexts([
          { section: "section_hero", field: "eyebrow", value: doubleSpaced },
        ]),
      );
      const target = await textInMode(
        host,
        '#section_hero [data-inline-edit="eyebrow"]',
        mode,
      );

      placeCaret(target, "Independent  ".length);
      await userEvent.keyboard("{Backspace}");
      target.blur();
      expect(target.isConnected).toBe(true);
      expect(target.contentEditable).toBe(mode);

      expect(await outboxValue(workspaceId)).toBe(
        "Independent work, thoughtfully made",
      );
      await clearContentEditorOutbox(workspaceId);
    });

    it(`stores the deletion of the trailing line breaks of a multiline text (${modeName})`, async () => {
      const workspaceId = `workspace_browser_breaks_delete_${modeName}`;
      const stored = "Small teams do their best work.\n\n";
      const { host } = await mountInlineTextEditor(
        workspaceId,
        mountedRoots,
        withSectionTexts([
          { section: "section_services", field: "introduction", value: stored },
        ]),
      );
      const target = await textInMode(
        host,
        '#section_services [data-inline-edit="introduction"]',
        mode,
      );

      // The editor shows the two empty lines with three line breaks. The
      // owner selects from the end of the words to the end of the text.
      expect(target.textContent).toBe(`${stored}\n`);
      selectText(target, "Small teams do their best work.".length, stored.length + 1);
      await userEvent.keyboard("{Backspace}");
      target.blur();
      expect(target.contentEditable).toBe(mode);

      expect(
        await outboxValue(workspaceId, "section_services.introduction"),
      ).toBe("Small teams do their best work.");
      await clearContentEditorOutbox(workspaceId);
    });

    it(`keeps a trailing line break when the owner changes the words before it (${modeName})`, async () => {
      const workspaceId = `workspace_browser_breaks_keep_${modeName}`;
      const stored = "First words.\n";
      const { host } = await mountInlineTextEditor(
        workspaceId,
        mountedRoots,
        withSectionTexts([
          { section: "section_services", field: "introduction", value: stored },
        ]),
      );
      const target = await textInMode(
        host,
        '#section_services [data-inline-edit="introduction"]',
        mode,
      );

      // The stored line break shows as an empty last line.
      expect(target.textContent).toBe("First words.\n\n");
      selectText(target, 0, "First words.".length);
      await userEvent.keyboard("Second words.");
      target.blur();
      expect(target.contentEditable).toBe(mode);

      expect(
        await outboxValue(workspaceId, "section_services.introduction"),
      ).toBe("Second words.\n");
      await clearContentEditorOutbox(workspaceId);
    });

    it(`stores a line break the owner adds at the end of a multiline text (${modeName})`, async () => {
      const workspaceId = `workspace_browser_breaks_add_${modeName}`;
      const stored = "Small teams do their best work.";
      const { host } = await mountInlineTextEditor(
        workspaceId,
        mountedRoots,
        withSectionTexts([
          { section: "section_services", field: "introduction", value: stored },
        ]),
      );
      const target = await textInMode(
        host,
        '#section_services [data-inline-edit="introduction"]',
        mode,
      );

      placeCaret(target, stored.length);
      await userEvent.keyboard("{Enter}");
      target.blur();
      expect(target.contentEditable).toBe(mode);

      // Chromium writes two line breaks for one Enter at the end. A last
      // line break does not show, so the second one makes the new empty line
      // show. The value holds the one line break the owner typed.
      expect(target.textContent).toBe(`${stored}\n\n`);
      expect(
        await outboxValue(workspaceId, "section_services.introduction"),
      ).toBe(`${stored}\n`);
      await clearContentEditorOutbox(workspaceId);
    });

    it(`stores nothing when the owner types and then removes what they typed (${modeName})`, async () => {
      const workspaceId = `workspace_browser_spaces_revert_${modeName}`;
      const { host, fetchMock } = await mountInlineTextEditor(
        workspaceId,
        mountedRoots,
        withSectionTexts([
          { section: "section_hero", field: "eyebrow", value: doubleSpaced },
        ]),
      );
      const target = await textInMode(
        host,
        '#section_hero [data-inline-edit="eyebrow"]',
        mode,
      );

      placeCaret(target, doubleSpaced.length);
      await userEvent.keyboard("x{Backspace}");
      target.blur();
      expect(target.contentEditable).toBe(mode);
      expect(target.textContent).toBe(doubleSpaced);

      await expectOnlyANewTitleSaved(host, fetchMock, workspaceId);
      await clearContentEditorOutbox(workspaceId);
    });

    // The tests below prove that each kind of input the owner can make
    // marks the text as changed, so its value is stored.

    it(`stores text the owner pastes (${modeName})`, async () => {
      const workspaceId = `workspace_browser_input_paste_${modeName}`;
      const { host } = await mountInlineTextEditor(workspaceId, mountedRoots);
      const target = await textInMode(
        host,
        '#section_services [data-inline-edit="title"]',
        mode,
      );
      const stored = target.textContent!;
      const source = document.createElement("textarea");
      source.value = " and more";
      document.body.append(source);
      source.select();
      await userEvent.copy();

      placeCaret(target, stored.length);
      await userEvent.paste();
      target.blur();
      expect(target.contentEditable).toBe(mode);

      expect(await outboxValue(workspaceId, "section_services.title")).toBe(
        `${stored} and more`,
      );
      await clearContentEditorOutbox(workspaceId);
    });

    it(`stores an undo the owner makes from the keyboard (${modeName})`, async () => {
      const workspaceId = `workspace_browser_input_undo_${modeName}`;
      const field = "section_services.title";
      const { host } = await mountInlineTextEditor(workspaceId, mountedRoots);
      const server = answerSaves(workspaceId, field);
      const target = await textInMode(
        host,
        '#section_services [data-inline-edit="title"]',
        mode,
      );
      const stored = target.textContent!;
      placeCaret(target, stored.length);
      await userEvent.keyboard("!");
      target.blur();

      // The "!" save reaches the server before the undo. So the test takes
      // the same path every run, whatever the autosave wait (#448). The
      // server holds its answer until both checks are done, so the outbox
      // still holds the edit while the test reads it.
      await waitUntil(
        () => server.received.at(-1) === `${stored}!`,
        "the server to receive the typed text",
      );
      expect(await outboxValue(workspaceId, field)).toBe(`${stored}!`);
      server.releaseFirstSave();

      // The undo is the only input of the second visit.
      target.focus();
      // ControlOrMeta is Meta on macOS and Control elsewhere.
      await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
      expect(target.textContent).toBe(stored);
      target.blur();
      expect(target.contentEditable).toBe(mode);

      // The text is back to its stored value. A save of it follows the "!"
      // save, and when no save is in flight, the server holds the stored
      // text and the outbox holds no edit for the field.
      await waitUntil(
        () =>
          server.received.at(-1) === stored &&
          host.querySelector("[data-status]")?.getAttribute("data-status") ===
            "saved",
        "the stored text to be saved",
      );
      expect(server.received).toEqual([`${stored}!`, stored]);
      expect(server.text()).toBe(stored);
      expect(await outboxHasNoEdit(workspaceId, field)).toBe(true);
      await clearContentEditorOutbox(workspaceId);
    });

    it(`stores text the owner writes with an input method (${modeName})`, async () => {
      // An input method (IME) first shows a composition and then commits
      // the chosen text. Chromium's DevTools protocol drives both steps.
      const workspaceId = `workspace_browser_input_ime_${modeName}`;
      const { host } = await mountInlineTextEditor(workspaceId, mountedRoots);
      const target = await textInMode(
        host,
        '#section_services [data-inline-edit="title"]',
        mode,
      );
      const stored = target.textContent!;
      const compositions: string[] = [];
      target.addEventListener("compositionend", (event) => {
        compositions.push(event.data);
      });

      placeCaret(target, stored.length);
      await cdp().send("Input.imeSetComposition", {
        text: "にほん",
        selectionStart: 3,
        selectionEnd: 3,
      });
      await cdp().send("Input.insertText", { text: "日本" });
      expect(compositions).toEqual(["日本"]);
      target.blur();
      expect(target.contentEditable).toBe(mode);

      expect(await outboxValue(workspaceId, "section_services.title")).toBe(
        `${stored}日本`,
      );
      await clearContentEditorOutbox(workspaceId);
    });

    it(`turns the line break of a single-line text into a space when the owner edits it (${modeName})`, async () => {
      // A single-line text has no line breaks once the owner edits it. A
      // visit alone keeps the stored line break; see the first test.
      const workspaceId = `workspace_browser_breaks_single_${modeName}`;
      const stored = "A studio partner\nFoundry Reference";
      const { host } = await mountInlineTextEditor(
        workspaceId,
        mountedRoots,
        withSectionTexts([
          { section: "section_proof", field: "attribution", value: stored },
        ]),
      );
      const target = await textInMode(
        host,
        '#section_proof [data-inline-edit="attribution"]',
        mode,
      );

      placeCaret(target, stored.length);
      await userEvent.keyboard("!");
      target.blur();
      expect(target.contentEditable).toBe(mode);

      expect(
        await outboxValue(workspaceId, "section_proof.attribution"),
      ).toBe("A studio partner Foundry Reference!");
      await clearContentEditorOutbox(workspaceId);
    });
  }
});

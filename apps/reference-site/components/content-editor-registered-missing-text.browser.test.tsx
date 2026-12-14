import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import {
  homePage,
  setTranslation,
  type PageComponentField,
  type PageSection,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

// The stylesheets the dashboard loads (app/layout.tsx and
// app/dash/layout.tsx), so the canvas looks as it does for the owner.
import "../app/globals.css";
import "../app/dash/dashboard.css";
import "../app/public.css";
import "@puckeditor/core/no-external.css";

import { ContentEditor } from "./content-editor";
import { clearContentEditorOutbox } from "../src/content-editor-outbox";
import { listEditorPages } from "../src/editor-page-selection";
import { installedPageComponentRegistry } from "../foundry/page-components";
import { installedSiteDefinition } from "../foundry/site-definition";
import { waitForSavesInFlight } from "../src/test-support/wait-for-saves-in-flight";

/**
 * Issue #341 in a real browser: on a page shown in French, the untranslated
 * text of every registered section shows dimmed on the canvas with the
 * "needs French" mark, as built-in section text does.
 */

const registry = installedPageComponentRegistry;

/** Every registered section type in the installed registry. */
const registeredTypes = Object.keys(registry.components).filter(
  (type) => registry.createDefault(type, "section_probe").type === "registered",
);

function sectionIdFor(type: string): string {
  return `section_m341_${type.replace(/[A-Z]/gu, (letter) => `_${letter.toLowerCase()}`)}`;
}

/**
 * The French texts the test gives: one text drawn by a section's own
 * markup, and one drawn by a form component.
 */
const translated: Readonly<Record<string, string>> = {
  [`${sectionIdFor("imageCopyStory")}.props.title`]:
    "Faire de la place à une meilleure question",
  [`${sectionIdFor("contactForm")}.props.title`]: "Envoyer un message",
};

/**
 * The installed site in English and French, with one section of each
 * registered type after the hero. Two texts have French: the title of the
 * image and copy story, and the title of the contact form.
 */
function siteWithEveryRegisteredSection(): SiteDefinition {
  const home = homePage(installedSiteDefinition);
  const added = registeredTypes.map((type) =>
    registry.createDefault(type, sectionIdFor(type)),
  );
  const base: SiteDefinition = {
    ...installedSiteDefinition,
    site: {
      ...installedSiteDefinition.site,
      languages: { default: "en", available: ["en", "fr"], addressMode: "single" },
    },
    pages: installedSiteDefinition.pages.map((candidate) =>
      candidate.id === home.id
        ? {
            ...candidate,
            sections: [candidate.sections[0]!, ...added, ...candidate.sections.slice(1)],
          }
        : candidate,
    ),
  };
  let site = base;
  for (const [path, value] of Object.entries(translated)) {
    site = setTranslation(site, "fr", path, value, registry);
  }
  return site;
}

/**
 * The texts of a registered section that show on the canvas as text: each
 * text prop the owner edits, with list items, except an image description,
 * which is the photo's `alt`.
 */
function visibleTexts(
  fields: Readonly<Record<string, PageComponentField>>,
  props: Record<string, unknown>,
  prefix: string,
): Array<Readonly<{ path: string; value: string }>> {
  const found: Array<Readonly<{ path: string; value: string }>> = [];
  for (const [key, field] of Object.entries(fields)) {
    if (field.editable === false) continue;
    const isImageAlt = Object.entries(fields).some(
      ([other, candidate]) =>
        candidate.control === "image" && key === other.replace(/Src$/u, "Alt"),
    );
    if ((field.control === "text" || field.control === "textarea") && !isImageAlt) {
      found.push({ path: `${prefix}${key}`, value: props[key] as string });
    } else if (field.control === "array") {
      for (const item of props[key] as ReadonlyArray<Record<string, unknown>>) {
        found.push(
          ...visibleTexts(field.fields, item, `${prefix}${key}.${String(item.id)}.`),
        );
      }
    }
  }
  return found;
}

function revisionOf(workspaceId: string, definition: SiteDefinition) {
  return {
    workspaceId,
    revision: 2,
    definition,
    inputs: {
      contentHash: "missing-text-hash-2",
      schemaVersion: "1.8.0",
      rendererVersion: "renderer-missing-text",
      productionBase: "published-missing-text",
    },
    createdAt: "2026-12-14T00:00:00.000Z",
    createdBy: "membership-missing-text",
  };
}

const mounted: Array<{ host: HTMLElement; root: ReturnType<typeof createRoot> }> =
  [];

function mount(workspaceId: string, definition: SiteDefinition, language: string) {
  // The editor asks for the publication state. Nothing else answers, and no
  // test here saves.
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) =>
      String(input).includes("/api/foundry-cms/publications")
        ? Response.json({ publication: null })
        : new Promise<Response>(() => undefined),
    ),
  );
  const host = document.createElement("div");
  host.className = "dashboard";
  document.body.append(host);
  const root = createRoot(host);
  flushSync(() => {
    root.render(
      createElement(ContentEditor, {
        csrfToken: "csrf-missing-text-test",
        initialRevision: revisionOf(workspaceId, definition) as never,
        initialPreviewUrl: "/preview/missing-text",
        activeWorkspaceUrl: `/dash/pages?workspace=${workspaceId}`,
        heading: "Pages",
        fieldGroups: ["Page", "Navigation", "Footer", "SEO"],
        showComposition: true,
        selectedPageId: homePage(definition).id,
        pages: listEditorPages(definition),
        selectedLanguage: language,
        initialStale: false,
      }),
    );
  });
  mounted.push({ host, root });
  return host;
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

/** Opens Edit mode and waits until every added section is on the canvas. */
async function openCanvas(host: HTMLElement): Promise<Document> {
  const edit = [...host.querySelectorAll<HTMLButtonElement>(".mode-toggle button")]
    .find((button) => button.textContent === "Edit");
  expect(edit).toBeDefined();
  edit!.click();
  await waitFor(
    () =>
      registeredTypes.every(
        (type) => canvasOf(host)?.getElementById(sectionIdFor(type)) != null,
      ),
    "every registered section on the canvas",
  );
  return canvasOf(host)!;
}

/** The element on the canvas that holds exactly this text, dimmed or not. */
function textOnCanvas(
  canvas: Document,
  sectionId: string,
  value: string,
): HTMLElement | undefined {
  const section = canvas.getElementById(sectionId)!;
  return [...section.querySelectorAll<HTMLElement>("*")].find(
    (element) =>
      element.textContent === value &&
      [...element.children].every((child) => child.textContent !== value),
  );
}

function opacityOf(element: HTMLElement): number {
  return Number(element.ownerDocument.defaultView!.getComputedStyle(element).opacity);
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

describe("untranslated text of a registered section on the canvas (#341)", () => {
  it("dims each untranslated text in every registered section and marks it 'needs French'", async () => {
    const workspaceId = "workspace_missing_text_french";
    await clearContentEditorOutbox(workspaceId);
    const site = siteWithEveryRegisteredSection();
    const canvas = await openCanvas(mount(workspaceId, site, "fr"));

    const unmarked: string[] = [];
    let checked = 0;
    for (const type of registeredTypes) {
      const sectionId = sectionIdFor(type);
      const section = homePage(site).sections.find(({ id }) => id === sectionId) as
        PageSection & Readonly<{ props: Record<string, unknown> }>;
      for (const { path, value } of visibleTexts(
        registry.components[type]!.fields,
        section.props,
        `${sectionId}.props.`,
      )) {
        if (path in translated) continue;
        checked += 1;
        const element = textOnCanvas(canvas, sectionId, value);
        const marked =
          element !== undefined &&
          element.classList.contains("inline-text-missing") &&
          opacityOf(element) < 1 &&
          element.nextElementSibling?.classList.contains("needs-translation-mark") ===
            true &&
          element.nextElementSibling.textContent === "needs French";
        if (!marked) unmarked.push(path);
      }
    }
    expect(checked, "the texts checked").toBeGreaterThan(20);
    expect(unmarked, "untranslated texts with no mark").toEqual([]);
  });

  it("shows a translated text with no mark, in a section and in a form", async () => {
    const workspaceId = "workspace_missing_text_translated";
    await clearContentEditorOutbox(workspaceId);
    const canvas = await openCanvas(
      mount(workspaceId, siteWithEveryRegisteredSection(), "fr"),
    );
    for (const [path, value] of Object.entries(translated)) {
      const title = textOnCanvas(canvas, path.split(".")[0]!, value);
      expect(title, path).toBeDefined();
      expect(title!.classList.contains("inline-text-missing"), path).toBe(false);
      expect(opacityOf(title!), path).toBe(1);
      expect(
        title!.nextElementSibling?.classList.contains("needs-translation-mark") ?? false,
        path,
      ).toBe(false);
    }
  });

  it("marks and dims nothing in the default language, and adds no editable text", async () => {
    const workspaceId = "workspace_missing_text_english";
    await clearContentEditorOutbox(workspaceId);
    const canvas = await openCanvas(
      mount(workspaceId, siteWithEveryRegisteredSection(), "en"),
    );
    for (const type of registeredTypes) {
      const section = canvas.getElementById(sectionIdFor(type))!;
      expect(section.querySelector(".needs-translation-mark"), type).toBeNull();
      expect(section.querySelector(".inline-text-missing"), type).toBeNull();
    }
    // Only the attention story edits its text in place, as before.
    const editable = registeredTypes.filter(
      (type) =>
        canvas.getElementById(sectionIdFor(type))!.querySelector("[data-inline-edit]") !==
        null,
    );
    expect(editable).toEqual(["attentionStory"]);
  });
});

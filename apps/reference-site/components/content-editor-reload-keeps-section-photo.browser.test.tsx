import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";

import { homePage, type SiteDefinition } from "@humber-foundry/site-definition";

import { ContentEditor } from "./content-editor";
import { clearContentEditorOutbox } from "../src/content-editor-outbox";
import { listEditorPages } from "../src/editor-page-selection";
import {
  enterEditMode,
  fakeRevisionsRoute,
  waitFor,
  type FakeRevisionsRoute,
} from "../src/test-support/page-field-harness";
import { waitForSavesInFlight } from "../src/test-support/wait-for-saves-in-flight";
import { installedSiteDefinition } from "../foundry/site-definition";

/**
 * Issue #576: the Owner changes only the photo of a registered section, and
 * the page is loaded again before the save is answered. The photo must still
 * be the one the Owner chose.
 */

const storyId = "section_story";
const storyTitle = `${storyId}.props.title`;
const startPhoto = "/foundry-workshop.svg";
const chosenPhoto = "/foundry-gathering.svg";
const alreadyInDraft = "Your last unsaved edits were already in this draft.";

/** The installed site with a registered story section that draws a photo. */
function withStory(site: SiteDefinition): SiteDefinition {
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
      notes: [{ id: "note_space", body: "the space between people", tone: "green" }],
      quote: "That is not accidental.",
      imageSrc: startPhoto,
      imageAlt: "A presenter writing on a whiteboard.",
    },
  } as unknown as SiteDefinition["pages"][number]["sections"][number];
  const home = homePage(site);
  return {
    ...site,
    pages: site.pages.map((candidate) =>
      candidate.id === home.id
        ? { ...candidate, sections: [candidate.sections[0]!, story, ...candidate.sections.slice(1)] }
        : candidate,
    ),
  };
}

const roots: Array<{ root: Root; host: HTMLElement }> = [];
let route: FakeRevisionsRoute | undefined;

/** Opens the editor on the home page, as the dashboard does after a load. */
function open(workspaceId: string, definition: SiteDefinition): HTMLElement {
  const host = document.createElement("div");
  host.className = "dashboard";
  document.body.append(host);
  const root = createRoot(host);
  roots.push({ root, host });
  flushSync(() =>
    root.render(
      createElement(ContentEditor, {
        csrfToken: "csrf-reload-photo",
        initialRevision: {
          workspaceId,
          revision: 2,
          definition,
          inputs: {
            contentHash: "reload-photo-hash-2",
            schemaVersion: "1.8.0",
            rendererVersion: "renderer-reload-photo",
            productionBase: "published-reload-photo",
          },
          createdAt: "2026-12-25T00:00:00.000Z",
          createdBy: "membership-reload-photo",
        } as never,
        initialPreviewUrl: "/preview/reload-photo",
        activeWorkspaceUrl: `/dash/pages?workspace=${workspaceId}`,
        heading: "Pages",
        fieldGroups: ["Page", "Navigation", "Footer", "SEO"] as const,
        showComposition: true,
        selectedPageId: homePage(definition).id,
        pages: listEditorPages(definition),
        initialStale: false,
        siteImages: [
          { src: startPhoto, name: "foundry-workshop.svg" },
          { src: chosenPhoto, name: "foundry-gathering.svg" },
        ],
      }),
    ),
  );
  return host;
}

/** Closes every open editor, as a reload does. */
async function closeAll(): Promise<void> {
  while (roots.length > 0) {
    const { root, host } = roots.pop()!;
    flushSync(() => root.unmount());
    host.remove();
  }
  await waitForSavesInFlight();
}

function canvasOf(host: HTMLElement): Document | null {
  return host.querySelector("iframe")?.contentDocument ?? null;
}

/** The photo the story section shows on the canvas. */
function storyPhoto(host: HTMLElement): string | null {
  return (
    canvasOf(host)
      ?.querySelector<HTMLImageElement>(`[data-puck-component="${storyId}"] figure.lh-bare-photo img`)
      ?.getAttribute("src") ?? null
  );
}

/** The "Change photo" controls on the canvas. Their text is an icon, then "Change photo". */
function photoControls(host: HTMLElement): HTMLButtonElement[] {
  return [...(canvasOf(host)?.querySelectorAll<HTMLButtonElement>("button") ?? [])].filter(
    (button) => button.textContent?.trim().endsWith("Change photo") === true,
  );
}

afterEach(async () => {
  try {
    route?.release();
    await closeAll();
  } finally {
    route = undefined;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }
});

describe("a section photo changed before a reload (#576)", () => {
  it("shows the Owner's photo after the editor is loaded again while the save waits", async () => {
    const workspaceId = "workspace_reload_keeps_section_photo";
    await clearContentEditorOutbox(workspaceId);
    const start = withStory(installedSiteDefinition);
    route = fakeRevisionsRoute(start);
    const first = open(workspaceId, start);
    await enterEditMode(first);
    await waitFor(
      () => (canvasOf(first)?.querySelector(`[data-field-path="${storyTitle}"][data-inline-edit]`) ?? null) !== null,
      "the story on the canvas",
    );
    expect(storyPhoto(first), "the photo before the change").toBe(startPhoto);

    // The Owner selects the story and picks another photo. Its save waits.
    route.holdAnswers();
    await userEvent.click(
      canvasOf(first)!.querySelector<HTMLElement>(`[data-field-path="${storyTitle}"][data-inline-edit]`)!,
    );
    await waitFor(() => photoControls(first).length === 1, "the Change photo control");
    await userEvent.click(photoControls(first)[0]!);
    const chosenTile = () =>
      [...document.querySelectorAll<HTMLButtonElement>("dialog[open] button.media-gallery-tile-site")].find(
        (button) => button.textContent?.includes("foundry-gathering.svg") === true,
      );
    await waitFor(() => chosenTile() !== undefined, "the built-in photo in the picker");
    const tile = chosenTile()!;
    await userEvent.click(tile);
    const use = [...document.querySelectorAll<HTMLButtonElement>("dialog[open] button")].find(
      (button) => button.textContent === "Use this photo",
    );
    expect(use, "the Use this photo button").toBeDefined();
    await userEvent.click(use!);
    await waitFor(() => storyPhoto(first) === chosenPhoto, "the chosen photo on the canvas");
    await waitFor(() => route!.bodies().length > 0, "the held save");

    // The page is loaded again on the stored draft, which does not have the
    // photo yet.
    await closeAll();
    const again = open(workspaceId, route.stored());
    await enterEditMode(again);
    await waitFor(() => storyPhoto(again) !== null, "the story's photo after the reload");
    await waitFor(
      () => again.textContent?.includes(alreadyInDraft) === true || storyPhoto(again) === chosenPhoto,
      "the end of the recovery",
    );
    const said = again.textContent?.includes(alreadyInDraft) === true;

    expect(storyPhoto(again), `the photo after the reload (the page says "${alreadyInDraft}": ${said})`).toBe(
      chosenPhoto,
    );
    await clearContentEditorOutbox(workspaceId);
  });
});

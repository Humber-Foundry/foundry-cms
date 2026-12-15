import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import {
  homePage,
  PageLifecycleError,
  referenceSiteDefinition,
  removeRepeatedSectionCopy,
  repeatedSectionIdSentence,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import "../app/globals.css";
import "../app/dash/dashboard.css";
import "../app/public.css";
import "@puckeditor/core/no-external.css";

import { ContentEditor } from "./content-editor";
import { listEditorPages } from "../src/editor-page-selection";
import { waitForSavesInFlight } from "../src/test-support/wait-for-saves-in-flight";

/**
 * A stored draft that holds one section id twice on one page (#434).
 *
 * The site definition check refuses such a draft, but a draft written by
 * hand can hold one. The editor must still open it, name the id and the page,
 * and let the Owner remove a copy (ADR-0072).
 */

const workspaceId = "workspace_repeated_section_id_test";
const home = homePage(referenceSiteDefinition);
const callToAction = home.sections.find(({ type }) => type === "callToAction")!;
const repeating = {
  ...referenceSiteDefinition,
  pages: [
    { ...home, sections: [...home.sections, structuredClone(callToAction)] },
  ],
} as SiteDefinition;
const sentence = `Section id ${callToAction.id} is on the home page twice. Remove one of these sections, then save again.`;
const mounted: Array<{ host: HTMLElement; root: ReturnType<typeof createRoot> }> =
  [];

function revisionOf(definition: SiteDefinition, revision: number) {
  return {
    workspaceId,
    revision,
    definition,
    inputs: {
      contentHash: `repeated-section-id-hash-${revision}`,
      schemaVersion: "1.8.0",
      rendererVersion: "renderer-repeated-section-id",
      productionBase: "published-repeated-section-id",
    },
    createdAt: "2026-12-15T00:00:00.000Z",
    createdBy: "membership-repeated-section-id",
  };
}

type RemovalBody = Readonly<{
  operation: "remove_repeated_section";
  baseRevision: number;
  pageId: string;
  position: number;
  sectionId: string;
}>;

/**
 * A stand-in for the revisions route. It refuses every save while the stored
 * draft repeats a section id, as the server does, and runs a removal with the
 * server's own step.
 */
function stubSaves(): {
  saves: unknown[];
  removals: RemovalBody[];
  stored: () => SiteDefinition;
} {
  const saves: unknown[] = [];
  const removals: RemovalBody[] = [];
  let stored = repeating;
  let revision = 2;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (
        url.endsWith("/api/foundry-cms/revisions") &&
        init?.method === "POST" &&
        typeof init.body === "string"
      ) {
        const body = JSON.parse(init.body) as { operation?: string };
        if (body.operation === "remove_repeated_section") {
          const removal = body as RemovalBody;
          removals.push(removal);
          if (removal.baseRevision !== revision) {
            return Response.json({ error: "revision_conflict" }, { status: 409 });
          }
          try {
            stored = removeRepeatedSectionCopy(
              stored,
              removal.pageId,
              removal.position,
              removal.sectionId,
            );
          } catch (error) {
            if (!(error instanceof PageLifecycleError)) throw error;
            return Response.json({ fields: error.fields }, { status: 422 });
          }
          revision += 1;
          return Response.json(
            {
              ...revisionOf(stored, revision),
              previewUrl: "/preview/repeated-section-id",
            },
            { status: 201 },
          );
        }
        if (body.operation !== undefined) {
          return new Promise<Response>(() => undefined);
        }
        saves.push(body);
        return Response.json(
          { fields: { sections: repeatedSectionIdSentence(stored) } },
          { status: 422 },
        );
      }
      return new Promise<Response>(() => undefined);
    }),
  );
  return { saves, removals, stored: () => stored };
}

function mount(): HTMLElement {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  flushSync(() => {
    root.render(
      createElement(ContentEditor, {
        csrfToken: "csrf-repeated-section-id-test",
        initialRevision: revisionOf(repeating, 2) as never,
        initialPreviewUrl: "/preview/repeated-section-id",
        activeWorkspaceUrl: `/dash/pages?workspace=${workspaceId}`,
        heading: "Pages",
        fieldGroups: ["Page", "Navigation", "Footer", "SEO"],
        showComposition: true,
        showPublicationHistory: false,
        selectedPageId: home.id,
        pages: listEditorPages(repeating),
      }),
    );
  });
  mounted.push({ host, root });
  return host;
}

/** The copies of the repeated section the canvas draws, in page order. */
function copiesOnCanvas(host: HTMLElement): HTMLElement[] {
  return [
    ...(host
      .querySelector("iframe")
      ?.contentDocument?.querySelectorAll<HTMLElement>(
        `section[id="${callToAction.id}"]`,
      ) ?? []),
  ];
}

async function waitFor(check: () => boolean, what: string): Promise<void> {
  for (let index = 0; index < 250; index += 1) {
    if (check()) return;
    await new Promise((resolve) => window.setTimeout(resolve, 20));
  }
  throw new Error(`timed out waiting for ${what}`);
}

beforeEach(async () => {
  // A desktop window, where the editor shows its toolbar and side panel.
  await page.viewport(1440, 900);
});

afterEach(async () => {
  try {
    while (mounted.length > 0) {
      const { host, root } = mounted.pop()!;
      flushSync(() => root.unmount());
      host.remove();
    }
    // A save that started before unmount must finish while this test's
    // fetch stand-in is still in place (#338).
    await waitForSavesInFlight();
  } finally {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }
});

describe("a draft that holds one section id twice on one page (#434)", () => {
  it("opens, names the id and the page, and lets the Owner remove one copy and save", async () => {
    const server = stubSaves();
    const host = mount();

    // The draft opens, and the sentence is at the top.
    const alert = page.getByRole("alert").filter({ hasText: sentence });
    await expect.element(alert).toBeVisible();
    // The copies list no fields, so no path has to guess a copy.
    const paths = [...host.querySelectorAll("[data-field-path]")].map(
      (element) => element.getAttribute("data-field-path") ?? "",
    );
    expect(paths.filter((path) => path.startsWith(`${callToAction.id}.`))).toEqual(
      [],
    );

    // Edit opens the canvas. The Owner selects the second copy and removes it.
    const edit = [...host.querySelectorAll<HTMLButtonElement>(".mode-toggle button")]
      .find((button) => button.textContent === "Edit");
    expect(edit).toBeDefined();
    await userEvent.click(edit!);
    await waitFor(() => copiesOnCanvas(host).length === 2, "both copies on the canvas");
    const second = copiesOnCanvas(host)[1]!;
    await userEvent.click(second.querySelector<HTMLElement>("h1, h2") ?? second);
    await waitFor(
      () => host.querySelector(".section-actions") !== null,
      "the selected section's controls",
    );
    await page.getByRole("button", { name: "Remove section" }).click();

    // The editor sends one removal for the second copy, at its place on the
    // page. The stored draft holds the call to action once, as it was.
    await waitFor(() => server.removals.length > 0, "the removal");
    expect(server.removals).toEqual([
      expect.objectContaining({
        baseRevision: 2,
        pageId: home.id,
        position: home.sections.length,
        sectionId: callToAction.id,
      }),
    ]);
    expect(
      homePage(server.stored()).sections.filter(({ id }) => id === callToAction.id),
    ).toEqual([callToAction]);

    // One copy is left on the canvas, and the sentence is gone.
    await waitFor(() => copiesOnCanvas(host).length === 1, "one copy on the canvas");
    await expect.element(alert).not.toBeInTheDocument();
    expect(server.saves).toEqual([]);

    // The navigation links to this section. With one copy left, it cannot be
    // removed, as on any linked section.
    const last = copiesOnCanvas(host)[0]!;
    await userEvent.click(last.querySelector<HTMLElement>("h1, h2") ?? last);
    await waitFor(
      () => host.querySelector(".section-actions") !== null,
      "the selected section's controls",
    );
    await expect
      .element(page.getByRole("button", { name: "Remove section" }))
      .toBeDisabled();
  });

  it("waits until the Owner undoes the other changes on the page", async () => {
    const server = stubSaves();
    const host = mount();
    const edit = [...host.querySelectorAll<HTMLButtonElement>(".mode-toggle button")]
      .find((button) => button.textContent === "Edit");
    await userEvent.click(edit!);
    await waitFor(() => copiesOnCanvas(host).length === 2, "both copies on the canvas");

    // The Owner moves the first copy up. That change cannot be saved while
    // the id repeats.
    const first = copiesOnCanvas(host)[0]!;
    await userEvent.click(first.querySelector<HTMLElement>("h1, h2") ?? first);
    await waitFor(
      () => host.querySelector(".section-actions") !== null,
      "the selected section's controls",
    );
    await page.getByRole("button", { name: "Move section up" }).click();

    // The second copy cannot be removed until that change is undone.
    const second = copiesOnCanvas(host)[1]!;
    await userEvent.click(second.querySelector<HTMLElement>("h1, h2") ?? second);
    await expect
      .element(page.getByText("Undo your other changes on this page first."))
      .toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Remove section" }))
      .toBeDisabled();
    expect(server.removals).toEqual([]);
  });
});

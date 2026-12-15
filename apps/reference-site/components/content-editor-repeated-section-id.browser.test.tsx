import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import {
  homePage,
  referenceSiteDefinition,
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
 * and list no fields for the copies. Every save of it is refused with the
 * sentence (ADR-0072).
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

/**
 * A stand-in for the revisions route. It refuses every save while the stored
 * draft repeats a section id, as the server does.
 */
function stubSaves(): { saves: unknown[] } {
  const saves: unknown[] = [];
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
        if (body.operation !== undefined) {
          return new Promise<Response>(() => undefined);
        }
        saves.push(body);
        return Response.json(
          {
            error: "validation_failed",
            fields: { sections: repeatedSectionIdSentence(repeating) },
          },
          { status: 422 },
        );
      }
      return new Promise<Response>(() => undefined);
    }),
  );
  return { saves };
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
  it("opens, names the id and the page, and lists no fields for the copies", async () => {
    stubSaves();
    const host = mount();

    // The draft opens, and the sentence is at the top.
    const alert = page.getByRole("alert").filter({ hasText: sentence });
    await expect.element(alert).toBeVisible();
    // The copies list no fields, so no path has to guess a copy.
    const paths = [...host.querySelectorAll("[data-field-path]")].map(
      (element) => element.getAttribute("data-field-path") ?? "",
    );
    expect(paths.length).toBeGreaterThan(0);
    expect(paths.filter((path) => path.startsWith(`${callToAction.id}.`))).toEqual(
      [],
    );

    // Edit opens the canvas, and it draws both copies.
    const edit = [...host.querySelectorAll<HTMLButtonElement>(".mode-toggle button")]
      .find((button) => button.textContent === "Edit");
    expect(edit).toBeDefined();
    await userEvent.click(edit!);
    await waitFor(() => copiesOnCanvas(host).length === 2, "both copies on the canvas");
    await expect.element(alert).toBeVisible();
  });

  it("sends a field edit, and the save is refused with the sentence", async () => {
    const server = stubSaves();
    const host = mount();
    const siteName = () =>
      host.querySelector<HTMLInputElement>(
        `[data-field-path="${referenceSiteDefinition.site.id}.name"] input`,
      );
    await waitFor(() => siteName() !== null, "the site name field");

    await userEvent.fill(siteName()!, "A new site name");

    await waitFor(() => server.saves.length > 0, "the save");
    // The editor keeps the typed text and still names the repeat.
    await expect
      .element(page.getByRole("alert").filter({ hasText: sentence }))
      .toBeVisible();
    expect(siteName()!.value).toBe("A new site name");
  });
});

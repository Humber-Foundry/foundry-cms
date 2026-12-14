import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import {
  applySiteDefinitionEdits,
  homePage,
  isSiteDefinitionWithPageComponents,
  listTranslatableSiteFields,
  setTranslation,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import "../app/globals.css";
import "../app/dash/dashboard.css";

import { PagesList } from "./pages-list";
import { installedPageComponentRegistry } from "../foundry/page-components";
import { listPageActions } from "../src/page-lifecycle-view";
import {
  secondPageId,
  withSecondPage,
} from "../src/test-support/two-page-site-definition";

/**
 * Issue #300 in a real browser: the Pages list shows each page once, with its
 * languages and, for French, the texts to write and the texts to check. The
 * page settings dialog holds "This page in: English, French".
 *
 * The demo content is the neutral reference site with a second page. A
 * screenshot of the list goes under `__screenshots__/cms-300-evidence/`,
 * which Git ignores.
 */

const registry = installedPageComponentRegistry;
const evidence = "__screenshots__/cms-300-evidence";
const workspaceUrl = "/dash/pages?workspace=workspace_pages_languages";

/**
 * The reference site with a second page, in English and French. The home
 * page has every text in French except two, and one French text whose
 * English changed. The second page has no French yet.
 */
function twoLanguageSite(): SiteDefinition {
  let site: SiteDefinition = {
    ...withSecondPage(),
    site: {
      ...withSecondPage().site,
      languages: { default: "en", available: ["en", "fr"], addressMode: "prefixed" },
    },
  };
  const homeId = homePage(site).id;
  for (const field of listTranslatableSiteFields(site, registry)) {
    if (
      field.value === "" ||
      field.path === "section_hero.summary" ||
      field.path === "section_proof.quote" ||
      (field.owner.kind === "page" && field.owner.pageId !== homeId)
    ) {
      continue;
    }
    site = setTranslation(site, "fr", field.path, field.value, registry);
  }
  const edited = applySiteDefinitionEdits(
    site,
    [{ path: "section_hero.title", value: "A site you can grow, now and later" }],
    (value): value is SiteDefinition => isSiteDefinitionWithPageComponents(value, registry),
    registry,
  );
  if (!edited.ok) throw new Error("expected the English edit to apply");
  return edited.definition;
}

const mounted: Array<{ host: HTMLElement; root: ReturnType<typeof createRoot> }> = [];

function mount(definition: SiteDefinition) {
  const host = document.createElement("div");
  host.className = "dashboard";
  document.body.append(host);
  const root = createRoot(host);
  flushSync(() => {
    root.render(
      createElement(
        "main",
        { className: "dashboard-main" },
        createElement(PagesList, {
          pages: listPageActions(definition, workspaceUrl),
          workspaceUrl,
          workspaceId: "workspace_pages_languages",
          schemaVersion: "1.8.0",
          baseRevision: 3,
          csrfToken: "csrf-pages-languages",
        }),
      ),
    );
  });
  mounted.push({ host, root });
  return host;
}

beforeEach(async () => {
  await page.viewport(1440, 900);
});

afterEach(() => {
  for (const { host, root } of mounted.splice(0)) {
    flushSync(() => root.unmount());
    host.remove();
  }
  vi.unstubAllGlobals();
});

function rowNamed(host: HTMLElement, title: string): HTMLElement {
  const row = [...host.querySelectorAll<HTMLElement>(".dash-row")].find(
    (candidate) => candidate.querySelector(".dash-row-title")?.textContent === title,
  );
  if (row === undefined) throw new Error(`no_row_named:${title}`);
  return row;
}

function countLines(row: HTMLElement): string[] {
  return [...row.querySelectorAll(".page-language-count")].map(
    (line) => line.textContent ?? "",
  );
}

describe("the Pages list on a two-language site (#300)", () => {
  it("lists each page once, with its languages and the French texts to write and to check", async () => {
    const site = twoLanguageSite();
    const host = mount(site);
    const rows = [...host.querySelectorAll(".dash-row")];
    expect(rows).toHaveLength(site.pages.length);

    const home = rowNamed(host, homePage(site).title);
    expect(home.querySelector(".dash-row-note")?.textContent).toMatch(
      /^Address: \/ · In English and French/u,
    );
    expect(countLines(home)).toEqual(["French: 2 to write, 1 to check"]);

    const second = rowNamed(
      host,
      site.pages.find(({ id }) => id === secondPageId)!.title,
    );
    expect(countLines(second)[0]).toMatch(/^French: \d+ to write$/u);
    await page.screenshot({ path: `${evidence}/07-pages-list-counts.png` });
  });

  it("says when a page is not shown in French", () => {
    const site = twoLanguageSite();
    const englishOnly: SiteDefinition = {
      ...site,
      pages: site.pages.map((sitePage) =>
        sitePage.id === secondPageId ? { ...sitePage, languages: ["en"] } : sitePage,
      ),
    };
    const host = mount(englishOnly);
    const second = rowNamed(
      host,
      site.pages.find(({ id }) => id === secondPageId)!.title,
    );
    expect(second.querySelector(".dash-row-note")?.textContent).toMatch(
      /· In English/u,
    );
    expect(countLines(second)).toEqual(["Not shown in French"]);
  });

  it("sends the page's languages from 'This page in' in the page settings", async () => {
    const site = twoLanguageSite();
    const bodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return new Promise<Response>(() => undefined);
      }),
    );
    const host = mount(site);
    const title = site.pages.find(({ id }) => id === secondPageId)!.title;
    flushSync(() =>
      [...rowNamed(host, title).querySelectorAll("button")]
        .find((button) => button.getAttribute("aria-label") === `Actions for ${title}`)!
        .click(),
    );
    flushSync(() =>
      [...host.querySelectorAll<HTMLButtonElement>(".dash-action-menu-list button")]
        .find((button) => button.textContent?.trim() === "Page settings")!
        .click(),
    );
    const dialog = host.querySelector<HTMLElement>(".page-lifecycle-dialog")!;
    expect(dialog.querySelector("h2")?.textContent).toBe("Page settings");
    const french = dialog.querySelector<HTMLInputElement>(
      'input[name="languages"][value="fr"]',
    )!;
    expect(french.checked).toBe(true);
    await page.screenshot({ path: `${evidence}/08-page-settings-languages.png` });

    flushSync(() => french.click());
    expect(french.checked).toBe(false);
    flushSync(() =>
      dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!.click(),
    );
    await expect.poll(() => bodies.length).toBe(1);
    expect(bodies[0]).toMatchObject({
      operation: "rename_page",
      pageId: secondPageId,
      languages: ["en"],
    });
  });

  it("keeps the home page in every language", () => {
    const site = twoLanguageSite();
    const host = mount(site);
    const title = homePage(site).title;
    flushSync(() =>
      [...rowNamed(host, title).querySelectorAll("button")]
        .find((button) => button.getAttribute("aria-label") === `Actions for ${title}`)!
        .click(),
    );
    flushSync(() =>
      [...host.querySelectorAll<HTMLButtonElement>(".dash-action-menu-list button")]
        .find((button) => button.textContent?.trim() === "Page settings")!
        .click(),
    );
    const boxes = [
      ...host.querySelectorAll<HTMLInputElement>('.page-lifecycle-dialog input[name="languages"]'),
    ];
    expect(boxes.map((input) => [input.value, input.checked, input.disabled])).toEqual([
      ["en", true, true],
      ["fr", true, true],
    ]);
    expect(host.querySelector("#page-languages-hint")?.textContent).toBe(
      "The home page is shown in every language.",
    );
  });
});

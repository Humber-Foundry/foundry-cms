import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { commands, page } from "vitest/browser";

import {
  applyPageComposition,
  homePage,
  listEditableSiteFields,
  toPageComposition,
  type RegisteredPageSection,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import { VisualComponentEditor } from "./visual-component-editor";
import {
  connectorCardsComponent,
  installedPageComponentRegistry,
} from "../foundry/page-components";
import { installedSiteDefinition } from "../foundry/site-definition";

/**
 * Criterion 2 of #294: reordering two cards on the canvas keeps each card's
 * field path. In the visual editor, the owner drags a card handle in the
 * section's side panel with a real mouse, and the canvas draws the cards in
 * the new order. The test then applies the page composition with
 * `applyPageComposition`, the composition step of the save, and reads the
 * field list of the result. `content-revisions.test.ts` sends a reordered
 * composition through the save command itself.
 *
 * The test saves a screenshot of the cards before and after the drag, under
 * `__screenshots__/cms-294-evidence/` beside this file. Git ignores that
 * folder.
 */

declare module "vitest/browser" {
  interface BrowserCommands {
    dragByMouse(
      selector: string,
      fromIndex: number,
      toIndex: number,
    ): Promise<void>;
  }
}

const sectionId = "section_connector_cards";
const cardHandles = '[class*="ArrayFieldItem-summary"]';

function withConnectorCards(): SiteDefinition {
  const home = homePage(installedSiteDefinition);
  return {
    ...installedSiteDefinition,
    pages: installedSiteDefinition.pages.map((page) =>
      page.id !== home.id
        ? page
        : {
            ...page,
            sections: [
              connectorCardsComponent.createDefault(sectionId),
              ...page.sections,
            ],
          },
    ),
  };
}

function cardsOf(definition: SiteDefinition) {
  const section = homePage(definition).sections.find(
    ({ id }) => id === sectionId,
  ) as RegisteredPageSection;
  return section.props.cards as ReadonlyArray<
    Readonly<{ id: string; title: string; body: string }>
  >;
}

/** The text at each card path of the saved definition. */
function cardTextByPath(definition: SiteDefinition) {
  return Object.fromEntries(
    listEditableSiteFields(definition, installedPageComponentRegistry)
      .filter(({ path }) => path.startsWith(`${sectionId}.props.cards.`))
      .map(({ path, value }) => [path, value]),
  );
}

async function settle(milliseconds = 100) {
  await new Promise((resolve) => window.setTimeout(resolve, milliseconds));
}

/** Save one picture of the cards in the side panel and one of the canvas. */
async function screenshot(host: HTMLElement, name: string) {
  const panel = host.querySelector<HTMLElement>('[class*="_ArrayField_"]');
  const canvas = host.querySelector<HTMLElement>(`#${sectionId}`);
  expect(panel).not.toBeNull();
  expect(canvas).not.toBeNull();
  for (const [part, element] of [
    ["panel", panel!],
    ["canvas", canvas!],
  ] as const) {
    element.scrollIntoView();
    await page.screenshot({
      element,
      path: `__screenshots__/cms-294-evidence/${name}-${part}.png`,
    });
  }
}

describe("reordering the cards of a registered section on the canvas", () => {
  const mounted: Array<ReturnType<typeof createRoot>> = [];

  afterEach(() => {
    for (const root of mounted.splice(0)) {
      flushSync(() => root.unmount());
    }
    document.body.replaceChildren();
  });

  it("keeps each card's field path on its card", async () => {
    const definition = withConnectorCards();
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    mounted.push(root);
    let latest = definition;
    flushSync(() => {
      root.render(
        createElement(VisualComponentEditor, {
          definition,
          page: homePage(definition),
          disabled: false,
          iframeEnabled: false,
          onChange: (next) => {
            latest = next;
          },
        }),
      );
    });
    await settle();

    // Select the section on the canvas, so its fields open in the side panel.
    await page
      .getByRole("heading", { name: "Bring the right people into the room" })
      .click();
    const summaries = () =>
      Array.from(
        host.querySelectorAll<HTMLElement>(cardHandles),
      );
    for (let index = 0; index < 100 && summaries().length < 3; index += 1) {
      await settle(20);
    }
    expect(summaries().map(({ textContent }) => textContent)).toEqual([
      "Ideas to people",
      "People to purpose",
      "Purpose to practice",
    ]);
    const before = cardTextByPath(definition);
    expect(before).toEqual({
      [`${sectionId}.props.cards.${sectionId}_item_1.title`]: "Ideas to people",
      [`${sectionId}.props.cards.${sectionId}_item_1.body`]:
        "Find the collaborators who can move an idea into useful action.",
      [`${sectionId}.props.cards.${sectionId}_item_2.title`]: "People to purpose",
      [`${sectionId}.props.cards.${sectionId}_item_2.body`]:
        "Create the conditions for a group to work with trust and direction.",
      [`${sectionId}.props.cards.${sectionId}_item_3.title`]:
        "Purpose to practice",
      [`${sectionId}.props.cards.${sectionId}_item_3.body`]:
        "Turn shared intent into habits that can last beyond one gathering.",
    });
    await screenshot(host, "01-before-reorder");

    // Drag the first card below the second, by its handle, with the mouse.
    await commands.dragByMouse(cardHandles, 0, 1);
    for (
      let index = 0;
      index < 100 && cardsOf(latest)[0]!.title !== "People to purpose";
      index += 1
    ) {
      await settle(20);
    }

    // The editor holds the two cards in their new order, each with its id.
    expect(cardsOf(latest).map(({ id, title }) => [id, title])).toEqual([
      [`${sectionId}_item_2`, "People to purpose"],
      [`${sectionId}_item_1`, "Ideas to people"],
      [`${sectionId}_item_3`, "Purpose to practice"],
    ]);
    const canvasTitles = Array.from(
      host.querySelectorAll<HTMLElement>(`#${sectionId} h3`),
    ).map(({ textContent }) => textContent);
    expect(canvasTitles.slice(0, 2)).toEqual([
      "People to purpose",
      "Ideas to people",
    ]);
    await screenshot(host, "02-after-reorder");

    // Apply the page's composition to the stored draft, as the save's
    // composition step does.
    const saved = applyPageComposition(
      definition,
      homePage(definition),
      toPageComposition(homePage(latest)),
      installedPageComponentRegistry,
    );
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    expect(cardsOf(saved.definition).map(({ id }) => id)).toEqual([
      `${sectionId}_item_2`,
      `${sectionId}_item_1`,
      `${sectionId}_item_3`,
    ]);
    // Every card path still names the same card's text.
    expect(cardTextByPath(saved.definition)).toEqual(before);
  });
});

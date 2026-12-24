import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  homePage,
  referenceSiteDefinition,
  type PageSection,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import { SiteSection } from "./site-renderer";
import { waitFor } from "../src/test-support/wait-for";

/**
 * Issue #522 in a real browser: on an editing surface, a section that fails
 * its check draws a placeholder instead of throwing. Before #522 the throw
 * reached the root, React removed the whole tree, and the root recorded the
 * error. Each test records the root's uncaught errors, so a crash fails the
 * test at `expect(uncaught).toEqual([])`.
 *
 * A stored draft can hold a section that fails its check: a draft in the
 * installed schema version is loaded with no section check, so a section
 * that was valid when it was saved fails after a developer changes its
 * component's registration. The tests build the failing sections by hand
 * to stand for that case.
 */

const unavailable =
  "This section cannot be shown. Something in it is missing or not allowed. The rest of the page still works.";

const home = homePage(referenceSiteDefinition);
const hero = home.sections.find((section) => section.id === "section_hero");
if (hero === undefined || hero.type !== "hero") {
  throw new Error("The reference home page has no hero section.");
}
const heroSection = hero;
/** A second hero, so two sections can fail at the same time. */
const otherHero: PageSection = { ...heroSection, id: "section_hero_other" };

function blankTitle(section: PageSection): PageSection {
  return { ...section, title: "   " } as PageSection;
}

function withSections(sections: ReadonlyArray<PageSection>): SiteDefinition {
  return {
    ...referenceSiteDefinition,
    pages: referenceSiteDefinition.pages.map((page) =>
      page.id === home.id ? { ...page, sections: [...sections] } : page,
    ),
  };
}

type Mounted = Readonly<{
  host: HTMLElement;
  root: Root;
  uncaught: unknown[];
}>;

const mounted: Mounted[] = [];

function mount(): Mounted {
  const host = document.createElement("div");
  document.body.append(host);
  const uncaught: unknown[] = [];
  const root = createRoot(host, {
    onUncaughtError: (error) => uncaught.push(error),
  });
  const result = { host, root, uncaught };
  mounted.push(result);
  return result;
}

function draw(
  { root }: Mounted,
  sections: ReadonlyArray<PageSection>,
): void {
  const definition = withSections(sections);
  flushSync(() =>
    root.render(
      <div className="site-canvas">
        {sections.map((section) => (
          <SiteSection
            key={section.id}
            section={section}
            definition={definition}
            editingSurface
          />
        ))}
      </div>,
    ),
  );
}

afterEach(() => {
  for (const { root, host } of mounted.splice(0)) {
    root.unmount();
    host.remove();
  }
  vi.restoreAllMocks();
});

describe("a section that fails its check on an editing surface", () => {
  it("draws the placeholder, and draws the section again when its data is valid", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const target = mount();
    draw(target, [blankTitle(heroSection)]);

    expect(target.uncaught).toEqual([]);
    const placeholder = target.host.querySelector(
      '[data-section-unavailable="section_hero"]',
    );
    expect(placeholder).not.toBeNull();
    expect(placeholder!.textContent).toBe(unavailable);
    // The placeholder keeps the section id, so the canvas still finds it.
    expect(placeholder!.id).toBe("section_hero");
    // The technical reason goes to the console only.
    const heroReason =
      'page_component_renderer_unregistered:{"section_hero.title":"Enter at least one visible character."}';
    await waitFor(
      () => consoleError.mock.calls.some(([first]) => first === heroReason),
      "the hero's reason in the console",
    );
    expect(consoleError).toHaveBeenCalledWith(heroReason);
    expect(target.host.textContent).not.toContain("Enter at least one visible character.");

    // The same root draws the valid section. Nothing is loaded again.
    draw(target, [heroSection]);
    expect(target.uncaught).toEqual([]);
    expect(target.host.querySelector("[data-section-unavailable]")).toBeNull();
    expect(target.host.textContent).toContain(heroSection.title);
  });

  it("logs the reason once for each failing section", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const target = mount();
    const failing = [blankTitle(heroSection), blankTitle(otherHero)];
    draw(target, failing);

    expect(target.uncaught).toEqual([]);
    expect(
      target.host.querySelectorAll("[data-section-unavailable]"),
    ).toHaveLength(2);
    const reasons = () =>
      consoleError.mock.calls.filter(([first]) =>
        String(first).startsWith("page_component_renderer_unregistered:"),
      );
    await waitFor(() => reasons().length >= 2, "two reasons in the console");
    expect(reasons().map(([first]) => first)).toEqual([
      'page_component_renderer_unregistered:{"section_hero.title":"Enter at least one visible character."}',
      'page_component_renderer_unregistered:{"section_hero_other.title":"Enter at least one visible character."}',
    ]);

    // A new draw of the same data logs nothing more.
    draw(target, failing.map((section) => ({ ...section }) as PageSection));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(reasons()).toHaveLength(2);
  });
});

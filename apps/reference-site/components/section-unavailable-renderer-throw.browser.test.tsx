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
 * Issue #522 in a real browser: on an editing surface, an error that a
 * section's own renderer throws is held to that one section.
 *
 * The section passes its check. The hero renderer below throws only for the
 * title `throwingTitle`; for any other title it draws the real hero. Before
 * #522 the throw reached the root, React removed the whole tree, and the
 * root recorded the error, so the test fails at
 * `expect(uncaught).toEqual([])`.
 */

const throwingTitle = "A title the test renderer refuses";

vi.mock("@/foundry/page-components", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/foundry/page-components")>();
  const registry = actual.installedPageComponentRegistry;
  const hero = registry.components.hero!;
  return {
    ...actual,
    installedPageComponentRegistry: {
      ...registry,
      components: {
        ...registry.components,
        hero: {
          ...hero,
          renderer: (context: Parameters<typeof hero.renderer>[0]) => {
            if (
              context.section.type === "hero" &&
              context.section.title === throwingTitle
            ) {
              throw new Error("hero_renderer_failed_in_test");
            }
            return hero.renderer(context);
          },
        },
      },
    },
  };
});

const unavailable =
  "This section cannot be shown. Something in it is missing or not allowed. The rest of the page still works.";

const home = homePage(referenceSiteDefinition);
const heroSection = home.sections.find((section) => section.id === "section_hero");
const neighbour = home.sections.find((section) => section.type === "services");
if (heroSection?.type !== "hero" || neighbour === undefined) {
  throw new Error("The reference home page has no hero or services section.");
}
const hero = heroSection;
const throwingHero: PageSection = { ...hero, title: throwingTitle };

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
  caught: unknown[];
}>;

const mounted: Mounted[] = [];

function mount(): Mounted {
  const host = document.createElement("div");
  document.body.append(host);
  const uncaught: unknown[] = [];
  const caught: unknown[] = [];
  const root = createRoot(host, {
    onUncaughtError: (error) => uncaught.push(error),
    onCaughtError: (error) => caught.push(error),
  });
  const result = { host, root, uncaught, caught };
  mounted.push(result);
  return result;
}

function draw({ root }: Mounted, sections: ReadonlyArray<PageSection>): void {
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

describe("a section renderer that throws on an editing surface", () => {
  it("draws the placeholder in that section only, and draws it again when its data changes", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const target = mount();
    draw(target, [throwingHero, neighbour]);

    expect(target.uncaught).toEqual([]);
    const placeholders = target.host.querySelectorAll("[data-section-unavailable]");
    expect(placeholders).toHaveLength(1);
    expect(placeholders[0]!.getAttribute("data-section-unavailable")).toBe(
      "section_hero",
    );
    expect(placeholders[0]!.textContent).toBe(unavailable);
    // The section beside it is drawn.
    expect(target.host.querySelector(`[id="${neighbour.id}"]`)).not.toBeNull();
    // The technical reason goes to the console only.
    const reasonLogged = () =>
      consoleError.mock.calls.some(([first]) =>
        String(first instanceof Error ? first.message : first).includes(
          "hero_renderer_failed_in_test",
        ),
      );
    await waitFor(reasonLogged, "the renderer's error in the console");
    expect(reasonLogged()).toBe(true);
    expect(target.host.textContent).not.toContain("hero_renderer_failed_in_test");

    // The same root draws the changed section. Nothing is loaded again.
    draw(target, [hero, neighbour]);
    expect(target.uncaught).toEqual([]);
    expect(target.host.querySelector("[data-section-unavailable]")).toBeNull();
    expect(target.host.textContent).toContain(hero.title);
  });
});

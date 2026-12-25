import { describe, expect, it, vi } from "vitest";

import {
  homePage,
  referenceSiteDefinition,
  updateEditableSiteField,
  type SiteDefinition,
  type SitePage,
} from "@humber-foundry/site-definition";

import { installedPageComponentRegistry } from "../foundry/page-components";
import {
  contentEditorReducer,
  createContentEditorState,
  type ContentEditorAction,
  type ContentEditorState,
} from "./content-editor-history";

/**
 * The number of translatable field lists that one merge of another tab's
 * save builds for each Undo step (#539). Each list holds every field of the
 * site, so a list built again for each field made one merge take seconds on
 * a site with many pages.
 *
 * The count is taken, not the time, so the test does not depend on the
 * machine. The limit is the count measured for the walk that reads each
 * translation from its field's owner: 7 lists for each added step, on a
 * site of 10 pages in English and French with a history of text edits.
 * Before that change, it was 1,072.
 */
const builds = vi.hoisted(() => ({ count: 0 }));

vi.mock("../../../packages/site-definition/src/editable-fields", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../packages/site-definition/src/editable-fields")>();
  return {
    ...actual,
    listTranslatableSiteFields: (
      ...args: Parameters<typeof actual.listTranslatableSiteFields>
    ) => {
      builds.count += 1;
      return actual.listTranslatableSiteFields(...args);
    },
  };
});

const registry = installedPageComponentRegistry;
const LISTS_PER_ADDED_STEP = 7;

function pageLike(id: string, slug: string): SitePage {
  const home = homePage(referenceSiteDefinition);
  return {
    ...structuredClone(home),
    id,
    slug,
    title: id,
    sections: structuredClone(home.sections).map((section) => ({
      ...section,
      id: `${id}_${section.id}`,
    })),
  } as SitePage;
}

function siteWithPages(count: number): SiteDefinition {
  const extra = count - referenceSiteDefinition.pages.length;
  return {
    ...referenceSiteDefinition,
    site: {
      ...referenceSiteDefinition.site,
      languages: { default: "en", available: ["en", "fr"], addressMode: "single" },
    },
    pages: [
      ...referenceSiteDefinition.pages,
      ...Array.from({ length: extra }, (_, index) =>
        pageLike(`page_${index}`, `page-${index}`),
      ),
    ],
  };
}

/** An editor state with `steps` text edits, each one Undo step. */
function editedState(
  base: SiteDefinition,
  steps: number,
  pageIds: ReadonlyArray<string>,
): ContentEditorState {
  let state = createContentEditorState({ definition: base, revision: 1 });
  for (let step = 0; step < steps; step += 1) {
    const pageId = pageIds[step % pageIds.length]!;
    state = contentEditorReducer(state, {
      type: "edit",
      path: `${pageId}.${pageId}_section_hero.title`,
      value: `Title ${step}`,
    });
  }
  expect(state.past).toHaveLength(steps);
  return state;
}

describe("the merge of another tab's save", () => {
  it("builds at most 7 translatable field lists for each Undo step", () => {
    const base = siteWithPages(10);
    const pageIds = base.pages
      .slice(referenceSiteDefinition.pages.length)
      .map(({ id }) => id);
    const otherTab = updateEditableSiteField(
      base,
      { path: "section_hero.eyebrow", value: "From another tab" },
      registry,
    )!;
    // The incoming draft is parsed JSON, as a revision from the server is.
    const action: Extract<ContentEditorAction, Readonly<{ type: "externalRevision" }>> = {
      type: "externalRevision",
      definition: JSON.parse(JSON.stringify(otherTab)) as SiteDefinition,
      revision: 2,
    };
    const listsBuilt = (state: ContentEditorState) => {
      builds.count = 0;
      const merged = contentEditorReducer(state, action);
      expect(merged.status).not.toBe("conflict");
      expect(merged.past).toHaveLength(state.past.length);
      return builds.count;
    };
    const oneStep = listsBuilt(editedState(base, 1, pageIds));
    const tenSteps = listsBuilt(editedState(base, 10, pageIds));
    // The count tells the mock caught the merge's calls at all.
    expect(oneStep).toBeGreaterThan(0);
    expect((tenSteps - oneStep) / 9).toBeLessThanOrEqual(LISTS_PER_ADDED_STEP);
  });
});

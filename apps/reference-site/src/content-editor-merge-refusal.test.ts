import { describe, expect, it } from "vitest";

import {
  homePage,
  isSiteDefinitionWithPageComponents,
  referenceSiteDefinition,
  setTranslation,
  updateEditableSiteField,
  type SiteDefinition,
  type SitePage,
} from "@humber-foundry/site-definition";

import { installedPageComponentRegistry } from "../foundry/page-components";
import {
  contentEditorReducer,
  createContentEditorState,
  type ContentEditorState,
} from "./content-editor-history";

/**
 * A merge of another tab's save, when a local value no longer fits beside
 * it (#525). The merged draft keeps the other tab's value for that field,
 * passes the save's final check, and the editor state names the value left
 * out, with its reason.
 */

const passesFinalCheck = (definition: SiteDefinition) =>
  isSiteDefinitionWithPageComponents(definition, installedPageComponentRegistry);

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

/** The reference site in English and French with pages in this order. */
function site(pages: ReadonlyArray<readonly [string, string]>): SiteDefinition {
  const definition: SiteDefinition = {
    ...referenceSiteDefinition,
    site: {
      ...referenceSiteDefinition.site,
      languages: { default: "en", available: ["en", "fr"], addressMode: "single" },
    },
    pages: [
      ...referenceSiteDefinition.pages,
      ...pages.map(([id, slug]) => pageLike(id, slug)),
    ],
  };
  expect(passesFinalCheck(definition)).toBe(true);
  return definition;
}

function edited(
  definition: SiteDefinition,
  edits: ReadonlyArray<Readonly<{ path: string; value: string; language?: string }>>,
): ContentEditorState {
  return edits.reduce(
    (state, edit) => {
      const next = contentEditorReducer(state, { type: "edit", ...edit });
      expect(next, JSON.stringify(edit)).not.toBe(state);
      return next;
    },
    createContentEditorState({ definition, revision: 1 }),
  );
}

function saved(
  definition: SiteDefinition,
  path: string,
  value: string,
  language?: string,
): SiteDefinition {
  const next =
    language === undefined
      ? updateEditableSiteField(definition, { path, value }, installedPageComponentRegistry)
      : setTranslation(definition, language, path, value, installedPageComponentRegistry);
  expect(next).not.toBeNull();
  return next!;
}

const merge = (state: ContentEditorState, incoming: SiteDefinition) =>
  contentEditorReducer(state, { type: "externalRevision", definition: incoming, revision: 2 });

const slugOf = (definition: SiteDefinition, pageId: string) =>
  definition.pages.find(({ id }) => id === pageId)!.slug;

describe("a merge with a local value that no longer fits (#525)", () => {
  it("leaves out an English page address that the other tab's save took, with the reason", () => {
    const base = site([["page_a", "alpha"], ["page_b", "beta"]]);
    const state = edited(base, [{ path: "page_b.slug", value: "about" }]);
    const merged = merge(state, saved(base, "page_a.slug", "about"));

    expect(merged.refusedByMerge).toEqual([
      {
        key: "page_b.slug",
        path: "page_b.slug",
        text: "about",
        reason: "Another page already sits at /about.",
      },
    ]);
    expect(slugOf(merged.workingDefinition, "page_a")).toBe("about");
    expect(slugOf(merged.workingDefinition, "page_b")).toBe("beta");
    expect(passesFinalCheck(merged.workingDefinition)).toBe(true);
    // The other tab did not change page B, so there is no conflict.
    expect(merged.status).not.toBe("conflict");
  });

  it("leaves out a French page address, so the merged draft still passes", () => {
    const base = site([["page_a", "alpha"], ["page_b", "beta"]]);
    const state = edited(base, [{ path: "page_b.slug", value: "a-propos", language: "fr" }]);
    const merged = merge(state, saved(base, "page_a.slug", "a-propos", "fr"));

    expect(passesFinalCheck(merged.workingDefinition)).toBe(true);
    expect(merged.refusedByMerge).toEqual([
      expect.objectContaining({
        path: "page_b.slug",
        language: "fr",
        text: "a-propos",
        reason: "Another page already sits at /a-propos in French.",
      }),
    ]);
  });

  it("keeps two local addresses that fit only together, whatever their order", () => {
    // Page B comes before page A, so the passes meet B's new address before
    // A has left it.
    const base = site([["page_b", "beta"], ["page_a", "alpha"]]);
    const state = edited(base, [
      { path: "page_a.slug", value: "x" },
      { path: "page_b.slug", value: "alpha" },
      { path: "page_b.slug", value: "zeta", language: "fr" },
    ]);
    // The other tab's save makes B's French address refused, so the merge
    // puts the local values back one at a time.
    const merged = merge(state, saved(base, "page_a.slug", "zeta", "fr"));

    expect(slugOf(merged.workingDefinition, "page_a")).toBe("x");
    expect(slugOf(merged.workingDefinition, "page_b")).toBe("alpha");
    expect(merged.refusedByMerge?.map(({ path, language }) => [path, language])).toEqual([
      ["page_b.slug", "fr"],
    ]);
    expect(passesFinalCheck(merged.workingDefinition)).toBe(true);
  });

  it("never brings back a draft that fails the final check with Undo or Redo", () => {
    const base = site([["page_a", "alpha"], ["page_b", "beta"]]);
    const typed = edited(base, [{ path: "page_b.slug", value: "about" }]);
    const merged = merge(typed, saved(base, "page_a.slug", "about"));
    for (const step of [...merged.past, ...merged.future, merged.workingDefinition]) {
      expect(passesFinalCheck(step)).toBe(true);
    }
    const undone = contentEditorReducer(merged, { type: "undo" });
    const redone = contentEditorReducer(undone, { type: "redo" });
    expect(passesFinalCheck(undone.workingDefinition)).toBe(true);
    expect(passesFinalCheck(redone.workingDefinition)).toBe(true);

    // Undo first, then the merge: the redo step holds B at "about", which
    // the merge would leave out, so the step is dropped with the notice.
    const undoneFirst = contentEditorReducer(typed, { type: "undo" });
    const mergedAfterUndo = merge(undoneFirst, saved(base, "page_a.slug", "about"));
    expect(mergedAfterUndo.future).toEqual([]);
    expect(mergedAfterUndo.historyNotice).toBe(
      "Another tab saved changes to your draft. Some changes you undid cannot be redone, because the other tab changed the same part of the page.",
    );
  });

  it("takes a left-out value off the list when the owner edits the field again", () => {
    const base = site([["page_a", "alpha"], ["page_b", "beta"]]);
    const merged = merge(
      edited(base, [{ path: "page_b.slug", value: "about" }]),
      saved(base, "page_a.slug", "about"),
    );
    const typedAgain = contentEditorReducer(merged, {
      type: "edit",
      path: "page_b.slug",
      value: "about-us",
    });
    expect(typedAgain.refusedByMerge).toEqual([]);
  });
});

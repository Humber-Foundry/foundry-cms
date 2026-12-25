import { describe, expect, it } from "vitest";

import {
  clearTranslation,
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
import { applyRecoveredFieldEdit, noTranslation } from "./content-editor-recovery";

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

const frenchSlugOf = (definition: SiteDefinition, pageId: string) =>
  definition.pages.find(({ id }) => id === pageId)!.translations?.fr?.[`${pageId}.slug`]
    ?.value;

/** The owner takes out a French page address, so it falls back to the English one. */
function clearedFrench(state: ContentEditorState, pageId: string): ContentEditorState {
  return contentEditorReducer(state, {
    type: "compose",
    definition: clearTranslation(state.workingDefinition, "fr", `${pageId}.slug`),
  });
}

const start = (definition: SiteDefinition) =>
  createContentEditorState({ definition, revision: 1 });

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
        label: "Web address",
        pageId: "page_b",
        pageName: "page_b",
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

  it("leaves out a cleared French address that the other tab's save took", () => {
    const base = saved(
      site([["page_a", "alpha"], ["page_b", "contact"]]),
      "page_b.slug",
      "kontakt",
      "fr",
    );
    const state = clearedFrench(start(base), "page_b");
    const merged = merge(state, saved(base, "page_a.slug", "contact", "fr"));

    // The draft keeps the French address that the other tab's save holds.
    expect(frenchSlugOf(merged.workingDefinition, "page_b")).toBe("kontakt");
    expect(frenchSlugOf(merged.workingDefinition, "page_a")).toBe("contact");
    expect(passesFinalCheck(merged.workingDefinition)).toBe(true);
    expect(merged.refusedByMerge).toEqual([
      expect.objectContaining({
        path: "page_b.slug",
        language: "fr",
        text: "",
        reason: "Another page already sits at /contact in French.",
      }),
    ]);
  });

  it("keeps a French address and a clear that fit only together", () => {
    const base = saved(
      site([
        ["page_a", "alpha"],
        ["page_b", "beta"],
        ["page_c", "gamma"],
        ["page_d", "delta"],
      ]),
      "page_b.slug",
      "x",
      "fr",
    );
    // The owner takes out B's French address, then gives A that address.
    const owner = [
      { path: "page_a.slug", value: "x", language: "fr" },
      { path: "page_c.slug", value: "zeta", language: "fr" },
    ].reduce((state, edit) => {
      const next = contentEditorReducer(state, { type: "edit", ...edit });
      expect(next, JSON.stringify(edit)).not.toBe(state);
      return next;
    }, clearedFrench(start(base), "page_b"));
    // The other tab's save makes C's French address refused, so the merge
    // puts the local values back one at a time. A's address comes before
    // the clear, so it fits only in the next pass.
    const merged = merge(owner, saved(base, "page_d.slug", "zeta", "fr"));

    expect(frenchSlugOf(merged.workingDefinition, "page_a")).toBe("x");
    expect(frenchSlugOf(merged.workingDefinition, "page_b")).toBeUndefined();
    expect(merged.refusedByMerge?.map(({ path, language }) => [path, language])).toEqual([
      ["page_c.slug", "fr"],
    ]);
    expect(passesFinalCheck(merged.workingDefinition)).toBe(true);
  });

  it("gives drafts that pass the final check whenever the other tab's save passes it", () => {
    const base = saved(
      site([["page_a", "alpha"], ["page_b", "beta"]]),
      "page_b.slug",
      "kontakt",
      "fr",
    );
    type Step =
      | Readonly<{ path: string; value: string; language?: string }>
      | Readonly<{ clear: string }>;
    const fields = [
      { path: "page_a.slug" },
      { path: "page_b.slug" },
      { path: "page_a.slug", language: "fr" },
      { path: "page_b.slug", language: "fr" },
    ];
    const singles = fields.flatMap((field) =>
      ["about", "beta", "kontakt"].map((value) => ({ ...field, value })),
    );
    const owners: ReadonlyArray<ReadonlyArray<Step>> = [
      ...singles.map((step) => [step]),
      [{ clear: "page_b" }],
      [{ clear: "page_b" }, { path: "page_a.slug", value: "beta", language: "fr" }],
      [{ path: "page_a.slug", value: "about" }, { path: "page_b.slug", value: "alpha" }],
    ];
    let checked = 0;
    let withLeftOut = 0;
    /** Merges, and returns whether every draft passes. A must-pass pair asserts it. */
    const check = (
      owner: ContentEditorState,
      incoming: SiteDefinition,
      label: string,
      mustPass = true,
    ): boolean => {
      const merged = merge(owner, incoming);
      const drafts = [merged.workingDefinition, ...merged.past, ...merged.future];
      if (mustPass) {
        for (const draft of drafts) expect(passesFinalCheck(draft), label).toBe(true);
      }
      checked += 1;
      if ((merged.refusedByMerge ?? []).length > 0) withLeftOut += 1;
      return drafts.every(passesFinalCheck);
    };
    for (const steps of owners) {
      const owner = steps.reduce(
        (state, step) =>
          "clear" in step
            ? clearedFrench(state, step.clear)
            : contentEditorReducer(state, { type: "edit", ...step }),
        start(base),
      );
      for (const save of singles) {
        const incoming =
          save.language === undefined
            ? updateEditableSiteField(base, save, installedPageComponentRegistry)
            : setTranslation(
                base,
                save.language,
                save.path,
                save.value,
                installedPageComponentRegistry,
              );
        if (incoming === null || !passesFinalCheck(incoming)) continue;
        check(owner, incoming, JSON.stringify({ steps, save }));
      }
    }

    // Sections the owner added and has not saved go into the merge whole.
    const sections = site([["page_a", "alpha"], ["page_b", "beta"], ["page_p", "pi"]]);
    const withSection = (definition: SiteDefinition, pageId: string, id: string, href?: string) => {
      const page = definition.pages.find((candidate) => candidate.id === pageId)!;
      type Hero = Extract<SitePage["sections"][number], Readonly<{ type: "hero" }>>;
      const hero = page.sections.find((section): section is Hero => section.type === "hero");
      expect(hero, "the page has a hero to copy").toBeDefined();
      const copy = {
        ...structuredClone(hero!),
        id,
        primaryAction: {
          ...hero!.primaryAction,
          id: `${id}_primary`,
          ...(href === undefined ? {} : { href }),
        },
        secondaryAction: { ...hero!.secondaryAction, id: `${id}_secondary` },
      } as SitePage["sections"][number];
      const next = {
        ...definition,
        pages: definition.pages.map((candidate) =>
          candidate.id === pageId
            ? { ...candidate, sections: [...candidate.sections, copy] }
            : candidate,
        ),
      } as SiteDefinition;
      expect(passesFinalCheck(next), `section ${id} on ${pageId}`).toBe(true);
      return next;
    };
    const composed = (definition: SiteDefinition) =>
      contentEditorReducer(start(sections), { type: "compose", definition });
    // Cases a and b run and print their result, but they are not in the
    // must-pass set.
    // a. The owner adds a section on page A whose button links to page P,
    // and the other tab's save takes page P away. The Owner can reach this
    // through Undo of a saved section deletion. #525 does not fix it; #543
    // does.
    const withoutP = {
      ...sections,
      pages: sections.pages.filter(({ id }) => id !== "page_p"),
    } as SiteDefinition;
    expect(passesFinalCheck(withoutP)).toBe(true);
    const caseA = check(
      composed(withSection(sections, "page_a", "page_a_hero_local", "page:page_p")),
      withoutP,
      "a local section links to a page the other tab took away",
      false,
    );
    // b. The owner adds a section on page A, and the other tab's save adds
    // one on page B with the same id. The editor cannot make this pair:
    // newEditorSectionId and editorSectionId make each new section id from
    // the page id and a random part.
    const caseB = check(
      composed(withSection(sections, "page_a", "page_shared_hero")),
      withSection(sections, "page_b", "page_shared_hero"),
      "a local section has the id of a section the other tab added",
      false,
    );
    const result = (passes: boolean) => (passes ? "passes" : "fails");
    console.info(`merge check, case a (#543): ${result(caseA)}; case b: ${result(caseB)}`);

    console.info(`merge check: ${checked} pairs checked, ${withLeftOut} with a left-out value`);
    expect(checked).toBeGreaterThan(100);
    // Without left-out values, the check never reaches the passes.
    expect(withLeftOut).toBeGreaterThan(0);
  }, 60_000);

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

  it("keeps a left-out value through a later merge that leaves nothing out", () => {
    const base = site([["page_a", "alpha"], ["page_b", "beta"], ["page_c", "gamma"]]);
    const firstSave = saved(base, "page_a.slug", "about");
    const first = merge(edited(base, [{ path: "page_b.slug", value: "about" }]), firstSave);
    const second = contentEditorReducer(first, {
      type: "externalRevision",
      definition: saved(firstSave, "page_c.slug", "delta"),
      revision: 3,
    });

    expect(slugOf(second.workingDefinition, "page_c")).toBe("delta");
    expect(second.refusedByMerge).toEqual(first.refusedByMerge);
    expect(second.refusedByMerge?.map(({ path }) => path)).toEqual(["page_b.slug"]);
  });

  it("keeps the values that two merges left out, in field order", () => {
    const base = site([
      ["page_a", "alpha"],
      ["page_b", "beta"],
      ["page_c", "gamma"],
      ["page_d", "delta"],
    ]);
    const owner = edited(base, [
      { path: "page_b.slug", value: "about" },
      { path: "page_c.slug", value: "contact" },
    ]);
    // The first merge leaves out C's address, and the second leaves out B's.
    const firstSave = saved(base, "page_d.slug", "contact");
    const first = merge(owner, firstSave);
    expect(first.refusedByMerge?.map(({ path }) => path)).toEqual(["page_c.slug"]);
    const second = contentEditorReducer(first, {
      type: "externalRevision",
      definition: saved(firstSave, "page_a.slug", "about"),
      revision: 3,
    });

    expect(second.refusedByMerge?.map(({ path, text }) => [path, text])).toEqual([
      ["page_b.slug", "about"],
      ["page_c.slug", "contact"],
    ]);
    expect(passesFinalCheck(second.workingDefinition)).toBe(true);
  });

  it("keeps a left-out value through Undo and Redo", () => {
    const base = site([["page_a", "alpha"], ["page_b", "beta"], ["page_c", "gamma"]]);
    const owner = edited(base, [
      { path: "page_c.slug", value: "delta" },
      { path: "page_b.slug", value: "about" },
    ]);
    const merged = merge(owner, saved(base, "page_a.slug", "about"));
    expect(merged.refusedByMerge).toHaveLength(1);

    const undone = contentEditorReducer(merged, { type: "undo" });
    expect(undone.workingDefinition).not.toBe(merged.workingDefinition);
    expect(undone.refusedByMerge).toEqual(merged.refusedByMerge);
    const redone = contentEditorReducer(undone, { type: "redo" });
    expect(redone.refusedByMerge).toEqual(merged.refusedByMerge);
  });

  it("keeps a left-out value beside a conflict on another field", () => {
    const base = site([["page_a", "alpha"], ["page_b", "beta"], ["page_c", "gamma"]]);
    const owner = edited(base, [
      { path: "page_b.slug", value: "about" },
      { path: "page_c.slug", value: "mine" },
    ]);
    const incoming = saved(saved(base, "page_a.slug", "about"), "page_c.slug", "theirs");
    const merged = merge(owner, incoming);

    expect(merged.status).toBe("conflict");
    expect(merged.errors["page_c.slug"]).toBe(
      "This field changed elsewhere. Reload latest to reconcile your unsaved value.",
    );
    expect(merged.refusedByMerge?.map(({ path, text }) => [path, text])).toEqual([
      ["page_b.slug", "about"],
    ]);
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

  it("keeps the same entry, so it is not announced again, when a later merge comes while a save runs", () => {
    // Guards existing behaviour: the screen announces an entry once, by
    // object, so a later merge must give back the same entry object.
    const base = site([["page_a", "alpha"], ["page_b", "beta"]]);
    const state = edited(base, [{ path: "page_b.slug", value: "about" }]);
    const sent = state.workingDefinition;
    const first = saved(base, "page_a.slug", "about");
    const merged = contentEditorReducer(state, {
      type: "externalRevision",
      definition: first,
      revision: 2,
      sent,
    });
    expect(merged.refusedByMerge).toHaveLength(1);
    const later = contentEditorReducer(merged, {
      type: "externalRevision",
      definition: saved(first, `${first.site.id}.name`, "A later name"),
      revision: 3,
      sent,
    });

    expect(later.status).not.toBe("conflict");
    expect(later.refusedByMerge).toHaveLength(1);
    expect(later.refusedByMerge![0]).toBe(merged.refusedByMerge![0]);
  });

  it("names the page of a left-out address on a page that is not open, after recovery", () => {
    const named = site([["page_a", "alpha"], ["page_b", "beta"]]);
    const base: SiteDefinition = {
      ...named,
      pages: named.pages.map((page) => (page.id === "page_b" ? { ...page, title: "Team" } : page)),
    };
    // After a reload the editor opens on page A. Recovery puts every unsaved
    // edit back into the draft, on every page, the way the editor does it:
    // applyRecoveredFieldEdit, then one "compose" for a translation.
    const recovered = applyRecoveredFieldEdit(base, {
      path: "page_b.slug",
      language: "fr",
      value: "a-propos",
      baseValue: noTranslation,
    });
    if (recovered.kind !== "applied") throw new Error(`recovery: ${recovered.kind}`);
    const state = contentEditorReducer(start(base), {
      type: "compose",
      definition: recovered.definition,
      refreshProjection: true,
    });
    const merged = merge(state, saved(base, "page_a.slug", "a-propos", "fr"));

    expect(merged.refusedByMerge).toEqual([
      expect.objectContaining({
        path: "page_b.slug",
        language: "fr",
        text: "a-propos",
        pageId: "page_b",
        pageName: "Team",
      }),
    ]);
    expect(passesFinalCheck(merged.workingDefinition)).toBe(true);
  });
});

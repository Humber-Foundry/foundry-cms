import { describe, expect, it } from "vitest";

import {
  clearTranslation,
  homePage,
  isSiteDefinitionWithPageComponents,
  listEditableSiteFields,
  pruneTranslations,
  remapPageSectionNestedIds,
  referenceSiteDefinition,
  setTranslation,
  setTranslationEntry,
  updateEditableSiteField,
  type SiteDefinition,
  type SitePage,
} from "@humber-foundry/site-definition";

import { installedPageComponentRegistry } from "../foundry/page-components";
import {
  concurrentConflicts,
  contentEditorReducer,
  createContentEditorState,
  definitionsAreEqual,
  mergeSectionLanguagesForTest,
  type ContentEditorAction,
  type ContentEditorState,
} from "./content-editor-history";
import {
  concurrentConflicts as referenceConcurrentConflicts,
  mergeSectionLanguagesForTest as referenceMergeSectionLanguages,
  referenceExternalRevision,
} from "./test-support/content-merge-reference";

/**
 * The old/new comparison for the content merge walk (ADR-0076). The walk
 * adds no rule, so for every case the reducer's merge of another tab's save
 * gives the same editor state as the merge before the walk, which
 * `test-support/content-merge-reference.ts` keeps. Only its imports
 * changed: it calls the shared `withSiteHiddenLanguages`, as the editor's
 * browser recovery did before. The
 * state holds the merged draft, every Undo and Redo step, the notice, the
 * conflicts and the left-out values. When the old merge throws, the walk
 * throws the same error.
 *
 * Each case is one small test: one merge, and at most one later merge.
 *
 * Two sets. The default set runs in `npm test` and in CI: every #525 pair,
 * the X/Y/Z case, and each generated history with one save in turn, plus
 * the saves of its own change, so every kind of Owner change and every save
 * runs at least once. The full set runs every generated pair (1,073 merge
 * cases with the #525 pairs at the first full run). It runs once on the last
 * head before each merge-walk pull request is pushed:
 *
 *     MERGE_COMPARISON=full npx vitest run apps/reference-site/src/content-merge-comparison.test.ts
 *
 * The first test prints the count of each set.
 */

const registry = installedPageComponentRegistry;
const passesFinalCheck = (definition: SiteDefinition) =>
  isSiteDefinitionWithPageComponents(definition, registry);

type Outcome = Readonly<{ state: ContentEditorState }> | Readonly<{ error: string }>;

function outcome(run: () => ContentEditorState): Outcome {
  try {
    return { state: run() };
  } catch (error) {
    return {
      error: `${(error as Error).constructor.name}: ${(error as Error).message}`,
    };
  }
}

function resultOrError(run: () => unknown): unknown {
  try {
    return run();
  } catch (error) {
    return { error: (error as Error).constructor.name };
  }
}

/**
 * Merges `incoming` with the walk and with the old merge, and expects the
 * same result, as data and as JSON text, so the order of keys is the same
 * too. Returns the walk's state, or `undefined` when both threw.
 */
function expectSameMerge(
  state: ContentEditorState,
  incoming: SiteDefinition,
  sent?: SiteDefinition,
): ContentEditorState | undefined {
  const action: Extract<ContentEditorAction, Readonly<{ type: "externalRevision" }>> = {
    type: "externalRevision",
    definition: incoming,
    revision: state.persistedRevision + 1,
    ...(sent === undefined ? {} : { sent }),
  };
  const now = outcome(() => contentEditorReducer(state, action));
  const before = outcome(() => referenceExternalRevision(state, action));
  expect(now).toEqual(before);
  expect(JSON.stringify(now)).toBe(JSON.stringify(before));
  expect(resultOrError(() => concurrentConflicts(state, incoming, sent))).toEqual(
    resultOrError(() => referenceConcurrentConflicts(state, incoming, sent)),
  );
  expect(resultOrError(() => mergeSectionLanguagesForTest(state, incoming, sent))).toEqual(
    resultOrError(() => referenceMergeSectionLanguages(state, incoming, sent)),
  );
  return "state" in now ? now.state : undefined;
}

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

/** The reference site in these languages, with these pages added. */
function siteWith(
  available: ReadonlyArray<string>,
  pages: ReadonlyArray<readonly [string, string]>,
): SiteDefinition {
  const definition: SiteDefinition = {
    ...referenceSiteDefinition,
    site: {
      ...referenceSiteDefinition.site,
      languages: { default: "en", available: [...available], addressMode: "single" },
    },
    pages: [
      ...referenceSiteDefinition.pages,
      ...pages.map(([id, slug]) => pageLike(id, slug)),
    ],
  };
  if (!passesFinalCheck(definition)) throw new Error("the test site fails the final check");
  return definition;
}

const start = (definition: SiteDefinition) =>
  createContentEditorState({ definition, revision: 1 });

const compose = (state: ContentEditorState, definition: SiteDefinition) =>
  contentEditorReducer(state, { type: "compose", definition });

function withPage(
  definition: SiteDefinition,
  pageId: string,
  change: (page: SitePage) => SitePage,
): SiteDefinition {
  return {
    ...definition,
    pages: definition.pages.map((page) => (page.id === pageId ? change(page) : page)),
  } as SiteDefinition;
}

/** A copy of the page's hero with new ids, at the end of the page. */
function withSection(
  definition: SiteDefinition,
  pageId: string,
  id: string,
  href?: string,
): SiteDefinition {
  const page = definition.pages.find((candidate) => candidate.id === pageId)!;
  type Hero = Extract<SitePage["sections"][number], Readonly<{ type: "hero" }>>;
  const hero = page.sections.find((section): section is Hero => section.type === "hero")!;
  const copy = {
    ...structuredClone(hero),
    id,
    primaryAction: {
      ...hero.primaryAction,
      id: `${id}_primary`,
      ...(href === undefined ? {} : { href }),
    },
    secondaryAction: { ...hero.secondaryAction, id: `${id}_secondary` },
  } as SitePage["sections"][number];
  return withPage(definition, pageId, (candidate) => ({
    ...candidate,
    sections: [...candidate.sections, copy],
  }));
}

type MergeCase = Readonly<{
  name: string;
  /** Whether the default set holds this case. The full set holds every case. */
  inDefault?: boolean;
  state: ContentEditorState;
  incoming: SiteDefinition;
  sent?: SiteDefinition;
  /** A later save of the other tab, merged onto the first merge's result. */
  later?: SiteDefinition;
}>;

/** The pairs of the #525 general check (content-editor-merge-refusal.test.ts). */
function generalCheckCases() {
  const base = setTranslation(
    siteWith(["en", "fr"], [["page_a", "alpha"], ["page_b", "beta"]]),
    "fr",
    "page_b.slug",
    "kontakt",
    registry,
  );
  const clearedFrench = (state: ContentEditorState, pageId: string) =>
    compose(state, clearTranslation(state.workingDefinition, "fr", `${pageId}.slug`));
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
  const cases: MergeCase[] = [];
  // A save that the edit or the final check refuses makes no case. Each one is named here,
  // so none is left out without a word.
  const dropped: string[] = [];
  for (const steps of owners) {
    const state = steps.reduce(
      (current, step) =>
        "clear" in step
          ? clearedFrench(current, step.clear)
          : contentEditorReducer(current, { type: "edit", ...step }),
      start(base),
    );
    for (const save of singles) {
      const incoming =
        save.language === undefined
          ? updateEditableSiteField(base, save, registry)
          : setTranslation(base, save.language, save.path, save.value, registry);
      const name = JSON.stringify({ steps, save });
      if (incoming === null || !passesFinalCheck(incoming)) {
        dropped.push(name);
        continue;
      }
      cases.push({ name, state, incoming });
    }
  }
  const sections = siteWith(["en", "fr"], [
    ["page_a", "alpha"],
    ["page_b", "beta"],
    ["page_p", "pi"],
  ]);
  cases.push(
    {
      name: "case a: a local section links to a page the other tab took away",
      state: compose(
        start(sections),
        withSection(sections, "page_a", "page_a_hero_local", "page:page_p"),
      ),
      incoming: {
        ...sections,
        pages: sections.pages.filter(({ id }) => id !== "page_p"),
      } as SiteDefinition,
    },
    {
      name: "case b: a local section has the id of a section the other tab added",
      state: compose(start(sections), withSection(sections, "page_a", "page_shared_hero")),
      incoming: withSection(sections, "page_b", "page_shared_hero"),
    },
  );
  return { cases, dropped, histories: owners };
}

/**
 * Generated pairs: each of the Owner's histories against each save of the
 * other tab. French with a basis is on page A's title; home's title has
 * French with no basis, so a "Still correct" there changes only the basis.
 */
function generatedCases() {
  const pageA = "page_a";
  const pageB = "page_b";
  const heroA = `${pageA}_section_hero`;
  // A page other than home puts its page id in front of each field path.
  const titleA = `${pageA}.${heroA}.title`;
  const eyebrowA = `${pageA}.${heroA}.eyebrow`;
  const base = setTranslationEntry(
    setTranslation(
      siteWith(["en", "fr", "es"], [[pageA, "alpha"], [pageB, "beta"]]),
      "fr",
      titleA,
      "Titre A",
      registry,
    ),
    "fr",
    "section_hero.title",
    { value: "Titre" },
    registry,
  );
  const text = (definition: SiteDefinition, path: string, value: string) =>
    updateEditableSiteField(definition, { path, value }, registry);
  const homeTitle = (definition: SiteDefinition) => {
    const hero = homePage(definition).sections.find(({ id }) => id === "section_hero");
    return (hero as Readonly<{ title?: string }> | undefined)?.title ?? "";
  };
  const toggleHidden = (definition: SiteDefinition, language: string) =>
    withPage(definition, pageA, (page) => ({
      ...page,
      sections: page.sections.map((section) => {
        if (section.id !== heroA) return section;
        const hidden = section.hiddenIn ?? [];
        const next = hidden.includes(language)
          ? hidden.filter((candidate) => candidate !== language)
          : [...hidden, language];
        const { hiddenIn: _hidden, ...rest } = section;
        return (next.length === 0 ? rest : { ...rest, hiddenIn: next }) as typeof section;
      }),
    }));
  // The product has no move between pages: the Owner removes the section on
  // page A and adds it on page B. The editor gives a section it adds as a
  // copy its own nested ids (remapPageSectionNestedIds), so page B does not
  // hold the same button id twice; a repeated field path is refused.
  const moved = (definition: SiteDefinition) => {
    const section = remapPageSectionNestedIds(
      definition.pages.find(({ id }) => id === pageA)!.sections.at(-1)!,
    );
    return withPage(
      withPage(definition, pageA, (page) => ({
        ...page,
        sections: page.sections.filter(({ id }) => id !== section.id),
      })),
      pageB,
      (page) => ({ ...page, sections: [...page.sections, section] }),
    );
  };
  // The product takes out the translations of a removed section or page
  // when the draft is saved (pruneTranslations). The fixture does the same,
  // or the final check refuses the draft and the change makes no case.
  const withoutRemovedTranslations = (definition: SiteDefinition) =>
    pruneTranslations(definition, registry);
  type Change = Readonly<{
    name: string;
    /** Whether the value depends on the tab, so "mine" and "theirs" differ. */
    tagged?: boolean;
    /** The field that a field edit writes. */
    path?: string;
    apply: (definition: SiteDefinition, tag: string) => SiteDefinition | null;
  }>;
  const changes: ReadonlyArray<Change> = [
    {
      name: "English title",
      tagged: true,
      path: titleA,
      apply: (d, tag) => text(d, titleA, `Title ${tag}`),
    },
    {
      name: "English eyebrow",
      tagged: true,
      path: eyebrowA,
      apply: (d, tag) => text(d, eyebrowA, `Eyebrow ${tag}`),
    },
    { name: "navigation label", tagged: true, apply: (d, tag) => text(d, "nav_work.label", `Work ${tag}`) },
    { name: "page address", apply: (d) => text(d, `${pageB}.slug`, "about") },
    { name: "other page's address", apply: (d) => text(d, `${pageA}.slug`, "about") },
    {
      name: "French title",
      tagged: true,
      apply: (d, tag) => setTranslation(d, "fr", titleA, `Titre ${tag}`, registry),
    },
    {
      name: "Still correct",
      apply: (d) =>
        setTranslationEntry(d, "fr", "section_hero.title", { value: "Titre", basis: homeTitle(d) }, registry),
    },
    { name: "French clear", apply: (d) => clearTranslation(d, "fr", titleA) },
    { name: "hide in French", apply: (d) => toggleHidden(d, "fr") },
    { name: "hide in Spanish", apply: (d) => toggleHidden(d, "es") },
    { name: "section moved to another page", apply: (d) => moved(d) },
    {
      name: "sections reordered",
      apply: (d) => withPage(d, pageA, (page) => ({ ...page, sections: [...page.sections].reverse() })),
    },
    {
      name: "section removed",
      apply: (d) =>
        withoutRemovedTranslations(
          withPage(d, pageA, (page) => ({
            ...page,
            sections: page.sections.filter(({ id }) => id !== heroA),
          })),
        ),
    },
    { name: "section added", tagged: true, apply: (d, tag) => withSection(d, pageB, `${pageB}_hero_${tag}`) },
    {
      name: "page removed",
      apply: (d) =>
        withoutRemovedTranslations({
          ...d,
          pages: d.pages.filter(({ id }) => id !== pageB),
        } as SiteDefinition),
    },
  ];
  // The second step of a history, and the later save after a save.
  const eyebrowEdit = changes[1]!;
  const titleEdit = changes[0]!;
  const fieldIsGone = (definition: SiteDefinition, path: string | undefined) =>
    path !== undefined &&
    !listEditableSiteFields(definition, registry).some((field) => field.path === path);
  // Why a change gives no draft, by the name of what it was applied to.
  const reasons: Record<string, string> = {};
  const applied = (definition: SiteDefinition, change: Change, tag: string, name: string) => {
    try {
      const next = change.apply(definition, tag);
      if (next === null) {
        reasons[name] = fieldIsGone(definition, change.path)
          ? "the edited field is gone"
          : "the edit is refused";
      } else if (!passesFinalCheck(next)) reasons[name] = "the final check refuses it";
      else return next;
    } catch (error) {
      reasons[name] = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    }
    return null;
  };
  // The Owner's histories: one change; one change and then an English
  // eyebrow edit; the same with one Undo; and the same while a save sent
  // after the first change runs.
  type Owner = Readonly<{
    name: string;
    /** The Owner's first change, for a one-change history only. */
    change?: string;
    state: ContentEditorState;
    sent?: SiteDefinition;
  }>;
  const owners: Owner[] = [];
  // What each change gives, so the count test can name every change that
  // makes no history, no second step, no save or no change at all.
  const report = {
    histories: [] as string[],
    noSecondStep: [] as string[],
    noChange: [] as string[],
    savesPerChange: {} as Record<string, number>,
    savesWithNoLater: [] as string[],
  };
  for (const change of changes) {
    const once = applied(base, change, "mine", change.name);
    if (once === null) continue;
    report.histories.push(change.name);
    const theirs = applied(base, change, "theirs", `${change.name} (theirs)`);
    if (definitionsAreEqual(once, base) || (theirs !== null && definitionsAreEqual(theirs, base))) {
      report.noChange.push(change.name);
    }
    const one = compose(start(base), once);
    owners.push({ name: change.name, change: change.name, state: one });
    const twice = applied(once, eyebrowEdit, "later", `${change.name}, eyebrow`);
    if (twice === null) {
      report.noSecondStep.push(change.name);
      continue;
    }
    const two = compose(one, twice);
    owners.push({ name: `${change.name}, eyebrow`, state: two });
    owners.push({
      name: `${change.name}, eyebrow, Undo`,
      state: contentEditorReducer(two, { type: "undo" }),
    });
    owners.push({ name: `${change.name}, eyebrow, sent after the first`, state: two, sent: once });
  }
  // The other tab's saves: each change with the other tab's values, and
  // each tagged change with the Owner's values too, so both sides agree.
  const saves = changes.flatMap((change) =>
    (change.tagged === true ? ["theirs", "mine"] : ["theirs"]).flatMap((tag) => {
      const name = `${change.name} (${tag})`;
      const incoming = applied(base, change, tag, name);
      if (incoming === null) return [];
      // A later save of an English title, after this save.
      const later = applied(incoming, titleEdit, "later", `${name}, later`);
      return [{ name, change: change.name, incoming, later }];
    }),
  );
  for (const save of saves) {
    report.savesPerChange[save.change] = (report.savesPerChange[save.change] ?? 0) + 1;
    if (save.later === null) report.savesWithNoLater.push(save.name);
  }
  // The default set: each history meets one save, in turn, so every save
  // is met too; and each one-change history meets the saves of its own
  // change, so both tabs change the same part.
  const cases: MergeCase[] = [];
  for (const [ownerIndex, owner] of owners.entries()) {
    for (const [saveIndex, save] of saves.entries()) {
      // With no save running, a later save of an English title follows,
      // so a value an earlier merge took from the other tab meets it (the
      // X/Y/Z case).
      const later = owner.sent === undefined ? save.later : null;
      cases.push({
        name: `${owner.name} / ${save.name}`,
        inDefault: saveIndex === ownerIndex % saves.length || owner.change === save.change,
        state: owner.state,
        incoming: save.incoming,
        ...(owner.sent === undefined ? {} : { sent: owner.sent }),
        ...(later === null ? {} : { later }),
      });
    }
  }
  return {
    cases,
    owners: owners.length,
    saves: saves.length,
    changes: changes.map(({ name, tagged }) => ({ name, saves: tagged === true ? 2 : 1 })),
    report,
    reasons,
  };
}

/** X: a save runs; merge 1 leaves X out and keeps Y; the other tab saves Z. */
function xyzCase(): MergeCase {
  const base = siteWith(["en", "fr"], [["page_a", "alpha"], ["page_b", "beta"]]);
  const owner = contentEditorReducer(start(base), {
    type: "edit",
    path: "page_b.slug",
    value: "about",
  });
  const takenY = updateEditableSiteField(base, { path: "page_a.slug", value: "about" }, registry)!;
  return {
    name: "X/Y/Z: a value merge 1 took from the other tab meets a later save",
    state: contentEditorReducer(owner, { type: "saving" }),
    incoming: takenY,
    sent: owner.workingDefinition,
    later: updateEditableSiteField(takenY, { path: "page_b.slug", value: "zeta" }, registry)!,
  };
}

const fullSet = process.env.MERGE_COMPARISON === "full";
const {
  cases: generalCheck,
  dropped: generalCheckDropped,
  histories: generalCheckHistories,
} = generalCheckCases();
const generated = generatedCases();
const generatedToRun = fullSet
  ? generated.cases
  : generated.cases.filter(({ inDefault }) => inDefault === true);

function compare({ state, incoming, sent, later }: MergeCase) {
  const merged = expectSameMerge(state, incoming, sent);
  if (merged !== undefined && later !== undefined) expectSameMerge(merged, later, sent);
}

describe("the content merge walk gives the old merge's results (ADR-0076)", () => {
  it("has every pair of the #525 general check and the generated pairs", () => {
    console.info(
      `content merge comparison (${fullSet ? "full" : "default"} set): ` +
        `${generalCheck.length} general-check cases; ${generated.owners} histories x ` +
        `${generated.saves} saves = ${generated.cases.length} generated cases, ` +
        `${generatedToRun.length} of them run`,
    );
    expect(generalCheck.length).toBeGreaterThan(100);
    // Each list below is checked with expect.soft, so one run shows them all.
    // The general check leaves out exactly 3 saves for each history. The
    // stored draft already holds these addresses: page B's address is
    // "beta", and page B's French address is "kontakt", which the one
    // address mode makes the address of every language. So the edit or the
    // final check refuses them on the stored draft, and the other tab can
    // never send them.
    const refusedSaves = [
      { path: "page_a.slug", value: "beta" },
      { path: "page_a.slug", value: "kontakt" },
      { path: "page_a.slug", language: "fr", value: "kontakt" },
    ];
    expect.soft(generalCheckHistories).toHaveLength(15);
    expect.soft(generalCheckDropped).toEqual(
      generalCheckHistories.flatMap((steps) =>
        refusedSaves.map((save) => JSON.stringify({ steps, save })),
      ),
    );
    // Each change gives a one-change history, and a draft that differs from
    // the stored draft. Each change gives one save, and a change with a
    // value of each tab gives two. Only the removed section's field is gone,
    // so only it has no second step and no later save.
    const { report, reasons } = generated;
    const why = `why a change gives no draft: ${JSON.stringify(reasons, null, 2)}`;
    const names = generated.changes.map(({ name }) => name);
    expect.soft(report.histories, why).toEqual(names);
    expect.soft(report.noChange, why).toEqual([]);
    expect.soft(report.savesPerChange, why).toEqual(
      Object.fromEntries(generated.changes.map(({ name, saves }) => [name, saves])),
    );
    expect.soft(report.noSecondStep, why).toEqual(["section removed"]);
    expect.soft(report.savesWithNoLater, why).toEqual(["section removed (theirs)"]);
    // Each draft that is not given has a true reason: the removed section
    // held the edited field.
    expect.soft(reasons).toEqual({
      "section removed, eyebrow": "the edited field is gone",
      "section removed (theirs), later": "the edited field is gone",
    });
    // The default set meets every history and every save at least once.
    const run = generatedToRun.map(({ name }) => name);
    expect(new Set(run.map((name) => name.split(" / ")[0])).size).toBe(generated.owners);
    expect(new Set(run.map((name) => name.split(" / ")[1])).size).toBe(generated.saves);
  });

  describe("the #525 general check", () => {
    it.each(generalCheck)("$name", compare);
  });

  describe("generated pairs of the Owner's changes and the other tab's saves", () => {
    it.each(generatedToRun)("$name", compare);
  });

  it("keeps today's result in the X/Y/Z case", () => compare(xyzCase()));
});

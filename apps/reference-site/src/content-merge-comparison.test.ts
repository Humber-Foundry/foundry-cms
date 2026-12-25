import { afterAll, describe, expect, it } from "vitest";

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
 * From #547 the walk keeps a registered section's photo, url, choice and
 * list, which the old merge lost. The cases where it differs on purpose are
 * named: the X/Y/Z case, and the rows of the second set's table. Each named
 * case must differ from the old merge and pass its row's check. Every other
 * case gives the old merge's result.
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
  { now, before } = bothMerges(state, incoming, sent),
): ContentEditorState | undefined {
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

/** The walk's merge and the old merge of `incoming`. */
function bothMerges(state: ContentEditorState, incoming: SiteDefinition, sent?: SiteDefinition) {
  const action: Extract<ContentEditorAction, Readonly<{ type: "externalRevision" }>> = {
    type: "externalRevision",
    definition: incoming,
    revision: state.persistedRevision + 1,
    ...(sent === undefined ? {} : { sent }),
  };
  return {
    now: outcome(() => contentEditorReducer(state, action)),
    before: outcome(() => referenceExternalRevision(state, action)),
  };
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
  /** For a generated pair: the Owner's first change, and the other tab's save. */
  history?: string;
  save?: string;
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

type Change = Readonly<{
  name: string;
  /** Whether the value depends on the tab, so "mine" and "theirs" differ. */
  tagged?: boolean;
  /** The field that a field edit writes. */
  path?: string;
  apply: (definition: SiteDefinition, tag: string) => SiteDefinition | null;
}>;

/** The changes the generated sets share, on page A and page B. */
function changeTools(pageA: string, pageB: string) {
  const heroA = `${pageA}_section_hero`;
  const text = (definition: SiteDefinition, path: string, value: string) =>
    updateEditableSiteField(definition, { path, value }, registry);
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
  return { text, toggleHidden, moved, withoutRemovedTranslations };
}

/**
 * Each history of the Owner against each save of the other tab. A history
 * is one change; the change and then `eyebrowEdit`; the same with one Undo;
 * and the same while a save sent after the first change runs. With
 * `titleEdit`, a later save of the other tab follows each save.
 */
function pairsOf(
  base: SiteDefinition,
  changes: ReadonlyArray<Change>,
  eyebrowEdit: Change,
  titleEdit?: Change,
) {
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
    /** The Owner's first change, for each history. */
    history: string;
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
    owners.push({ name: change.name, change: change.name, history: change.name, state: one });
    const twice = applied(once, eyebrowEdit, "later", `${change.name}, eyebrow`);
    if (twice === null) {
      report.noSecondStep.push(change.name);
      continue;
    }
    const two = compose(one, twice);
    const history = change.name;
    owners.push({ name: `${change.name}, eyebrow`, history, state: two });
    owners.push({
      name: `${change.name}, eyebrow, Undo`,
      history,
      state: contentEditorReducer(two, { type: "undo" }),
    });
    owners.push({
      name: `${change.name}, eyebrow, sent after the first`,
      history,
      state: two,
      sent: once,
    });
  }
  // The other tab's saves: each change with the other tab's values, and
  // each tagged change with the Owner's values too, so both sides agree.
  const saves = changes.flatMap((change) =>
    (change.tagged === true ? ["theirs", "mine"] : ["theirs"]).flatMap((tag) => {
      const name = `${change.name} (${tag})`;
      const incoming = applied(base, change, tag, name);
      if (incoming === null) return [];
      // A later save of an English title, after this save.
      const later =
        titleEdit === undefined ? null : applied(incoming, titleEdit, "later", `${name}, later`);
      return [{ name, change: change.name, incoming, later }];
    }),
  );
  for (const save of saves) {
    report.savesPerChange[save.change] = (report.savesPerChange[save.change] ?? 0) + 1;
    if (save.later === null && titleEdit !== undefined) report.savesWithNoLater.push(save.name);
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
        history: owner.history,
        save: save.name,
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
  const { text, toggleHidden, moved, withoutRemovedTranslations } = changeTools(pageA, pageB);
  const homeTitle = (definition: SiteDefinition) => {
    const hero = homePage(definition).sections.find(({ id }) => id === "section_hero");
    return (hero as Readonly<{ title?: string }> | undefined)?.title ?? "";
  };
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
  return pairsOf(base, changes, changes[1]!, changes[0]!);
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

/**
 * The second generated set (#547): a registered section's photo, url,
 * choice and list, on a base of its own. Page A holds an attention story
 * with four notes and an invitation. The eyebrow edit is the second step of
 * each history; no later save follows.
 */
const storyId = "page_a_story";
const invitationId = "page_a_invitation";
const storyProps = `page_a.${storyId}.props`;
const photoPath = `${storyProps}.imageSrc`;
const urlPath = `page_a.${invitationId}.props.actionHref`;
const notesPath = `${storyProps}.notes`;
const [note1, note4] = [`${storyId}_item_1`, `${storyId}_item_4`];
const tonePath = `${notesPath}.${note1}.tone`;
const bodyPath = `${notesPath}.${note1}.body`;
const addedNote = (tag: string) => `${storyId}_note_${tag}`;
const item = (at: number) => `${storyId}_item_${at}`;

type Props = Readonly<Record<string, unknown>>;
type Note = Readonly<{ id: string; body: string; tone: string }>;

function sectionProps(definition: SiteDefinition, sectionId: string): Props | undefined {
  const section = definition.pages
    .find(({ id }) => id === "page_a")
    ?.sections.find(({ id }) => id === sectionId);
  return section?.type === "registered" ? section.props : undefined;
}

function withProps(
  definition: SiteDefinition,
  sectionId: string,
  change: (props: Props) => Props,
): SiteDefinition {
  return withPage(definition, "page_a", (page) => ({
    ...page,
    sections: page.sections.map((section) =>
      section.id === sectionId && section.type === "registered"
        ? { ...section, props: change(section.props) }
        : section,
    ),
  }));
}

const notesOf = (definition: SiteDefinition) =>
  (sectionProps(definition, storyId)?.notes ?? []) as ReadonlyArray<Note>;
const noteIds = (definition: SiteDefinition) => notesOf(definition).map(({ id }) => id);
const withNotes = (
  definition: SiteDefinition,
  change: (notes: ReadonlyArray<Note>) => ReadonlyArray<Note>,
) =>
  withProps(definition, storyId, (props) => ({
    ...props,
    notes: change(props.notes as ReadonlyArray<Note>),
  }));

function propCases() {
  const pageA = "page_a";
  const pageB = "page_b";
  const heroA = `${pageA}_section_hero`;
  const eyebrowA = `${pageA}.${heroA}.eyebrow`;
  const plain = siteWith(["en", "fr"], [[pageA, "alpha"], [pageB, "beta"]]);
  const base = withPage(plain, pageA, (page) => ({
    ...page,
    sections: [
      page.sections[0]!,
      registry.createDefault("attentionStory", storyId),
      registry.createDefault("invitationNewsletter", invitationId),
      ...page.sections.slice(1),
    ],
  }));
  if (!passesFinalCheck(base)) throw new Error("the second set's site fails the final check");
  const { text, toggleHidden, moved, withoutRemovedTranslations } = changeTools(pageA, pageB);
  const without = (definition: SiteDefinition, sectionId: string) =>
    withoutRemovedTranslations(
      withPage(definition, pageA, (page) => ({
        ...page,
        sections: page.sections.filter(({ id }) => id !== sectionId),
      })),
    );
  const changes: ReadonlyArray<Change> = [
    {
      name: "note 1 text",
      tagged: true,
      path: bodyPath,
      apply: (d, tag) => text(d, bodyPath, `Note ${tag}`),
    },
    {
      name: "photo",
      tagged: true,
      apply: (d, tag) =>
        withProps(d, storyId, (props) => ({ ...props, imageSrc: `/photo-${tag}.svg` })),
    },
    {
      name: "url",
      tagged: true,
      apply: (d, tag) =>
        withProps(d, invitationId, (props) => ({
          ...props,
          actionHref: `https://example.com/${tag}`,
        })),
    },
    {
      name: "note paper choice",
      tagged: true,
      apply: (d, tag) =>
        withNotes(d, (notes) =>
          notes.map((note) =>
            note.id === note1
              ? { ...note, tone: tag === "mine" ? "periwinkle" : "yellow" }
              : note,
          ),
        ),
    },
    {
      name: "note added",
      tagged: true,
      apply: (d, tag) =>
        withNotes(d, (notes) => [
          ...notes,
          { id: addedNote(tag), body: `Note ${tag}`, tone: "green" },
        ]),
    },
    {
      name: "note removed",
      apply: (d) => withNotes(d, (notes) => notes.filter(({ id }) => id !== note4)),
    },
    { name: "notes reordered", apply: (d) => withNotes(d, (notes) => [...notes].reverse()) },
    {
      name: "note 1 removed",
      apply: (d) => withNotes(d, (notes) => notes.filter(({ id }) => id !== note1)),
    },
    { name: "hide in French", apply: (d) => toggleHidden(d, "fr") },
    {
      name: "sections reordered",
      apply: (d) =>
        withPage(d, pageA, (page) => ({ ...page, sections: [...page.sections].reverse() })),
    },
    { name: "section moved to another page", apply: (d) => moved(d) },
    { name: "section removed", apply: (d) => without(d, heroA) },
    { name: "story section removed", apply: (d) => without(d, storyId) },
    {
      name: "page removed",
      apply: (d) =>
        withoutRemovedTranslations({
          ...d,
          pages: d.pages.filter(({ id }) => id !== pageB),
        } as SiteDefinition),
    },
  ];
  const eyebrowEdit: Change = {
    name: "English eyebrow",
    tagged: true,
    path: eyebrowA,
    apply: (d, tag) => text(d, eyebrowA, `Eyebrow ${tag}`),
  };
  const saveNames = changes.flatMap(({ name, tagged }) =>
    (tagged === true ? ["theirs", "mine"] : ["theirs"]).map((tag) => `${name} (${tag})`),
  );
  return { ...pairsOf(base, changes, eyebrowEdit), saveNames };
}

/** What one listed case gives: the merged state and the walk's field conflicts. */
type Merged = Readonly<{
  state: ContentEditorState;
  fields: ReadonlyArray<string>;
  save: string;
}>;

/**
 * One row of the table of the cases where the walk differs from the old
 * merge (#547): the Owner's first change (in each of its four histories),
 * the other tab's saves, and the check of what the walk gives. A row that
 * lists "every save except" some names says how many saves it covers.
 */
type Row = Readonly<{
  kind: string;
  history: string;
  saves: ReadonlyArray<string>;
  covers: number;
  check: ((merged: Merged) => void) &
    Partial<Readonly<{ draft: (definition: SiteDefinition, save: string) => void }>>;
}>;

const conflictOn =
  (path: string | ((save: string) => string)) =>
  ({ state, fields, save }: Merged) => {
    expect(state.status, "a conflict").toBe("conflict");
    expect(fields, "the conflict's field").toContain(
      typeof path === "string" ? path : path(save),
    );
  };

/**
 * No conflict, and `check` holds for the merged draft. The draft check is
 * kept on the result as `draft`, so a K14 case can use it with a conflict.
 */
const merges = (check: (definition: SiteDefinition, save: string) => void) =>
  Object.assign(
    ({ state, save }: Merged) => {
      expect(state.status, "no conflict").not.toBe("conflict");
      check(state.workingDefinition, save);
    },
    { draft: check },
  );

function propTable(saveNames: ReadonlyArray<string>): ReadonlyArray<Row> {
  const every = (...except: ReadonlyArray<string>) =>
    saveNames.filter((name) => !except.includes(name));
  const kept = (sectionId: string, key: string, value: string) =>
    merges((definition) =>
      expect(sectionProps(definition, sectionId)?.[key], "the Owner's value").toBe(value),
    );
  const absent = (id: string) =>
    merges((definition) =>
      expect(noteIds(definition), "the item stays removed").not.toContain(id),
    );
  const storyGone = "story section removed (theirs)";
  return [
    {
      kind: "K2",
      history: "photo",
      saves: ["photo (theirs)"],
      covers: 1,
      check: conflictOn(photoPath),
    },
    { kind: "K8", history: "photo", saves: [storyGone], covers: 1, check: conflictOn(photoPath) },
    {
      kind: "K1",
      history: "photo",
      saves: every("photo (theirs)", "photo (mine)", storyGone),
      covers: 16,
      check: kept(storyId, "imageSrc", "/photo-mine.svg"),
    },
    {
      kind: "K2",
      history: "url",
      saves: ["url (theirs)"],
      covers: 1,
      check: conflictOn(urlPath),
    },
    {
      kind: "K1",
      history: "url",
      saves: every("url (theirs)", "url (mine)"),
      covers: 17,
      check: kept(invitationId, "actionHref", "https://example.com/mine"),
    },
    {
      kind: "K2",
      history: "note paper choice",
      saves: ["note paper choice (theirs)"],
      covers: 1,
      check: conflictOn(tonePath),
    },
    {
      kind: "K7",
      history: "note paper choice",
      saves: ["note 1 removed (theirs)"],
      covers: 1,
      check: conflictOn(tonePath),
    },
    {
      kind: "K8",
      history: "note paper choice",
      saves: [storyGone],
      covers: 1,
      check: conflictOn(tonePath),
    },
    {
      kind: "K1",
      history: "note paper choice",
      saves: every(
        "note paper choice (theirs)",
        "note paper choice (mine)",
        "note 1 removed (theirs)",
        storyGone,
      ),
      covers: 15,
      check: merges((definition) => {
        const tone = notesOf(definition).find(({ id }) => id === note1)?.tone;
        expect(tone, "the Owner's choice").toBe("periwinkle");
      }),
    },
    {
      kind: "K5",
      history: "note added",
      saves: [
        "photo (theirs)",
        "photo (mine)",
        "note paper choice (theirs)",
        "note paper choice (mine)",
        "note added (theirs)",
        "note removed (theirs)",
        "notes reordered (theirs)",
        "note 1 removed (theirs)",
      ],
      covers: 8,
      check: merges((definition, save) => {
        const ids = noteIds(definition);
        expect(ids, "the Owner's new item").toContain(addedNote("mine"));
        const [first, second, third, fourth] = [1, 2, 3, 4].map(item);
        if (save === "note added (theirs)") {
          expect(ids, "both new items, the other tab's first").toEqual([
            first,
            second,
            third,
            fourth,
            addedNote("theirs"),
            addedNote("mine"),
          ]);
        }
        if (save === "notes reordered (theirs)") {
          expect(ids, "after the item before it").toEqual([
            fourth,
            addedNote("mine"),
            third,
            second,
            first,
          ]);
        }
        if (save === "note removed (theirs)") {
          expect(ids, "the removed item stays removed").not.toContain(note4);
        }
      }),
    },
    {
      kind: "K9",
      history: "note added",
      saves: [storyGone],
      covers: 1,
      check: conflictOn(`${notesPath}.${addedNote("mine")}`),
    },
    {
      kind: "K3",
      history: "note removed",
      saves: every("note removed (theirs)", storyGone),
      covers: 17,
      check: absent(note4),
    },
    {
      kind: "K4",
      history: "notes reordered",
      saves: every("notes reordered (theirs)", storyGone),
      covers: 17,
      check: merges((definition) => {
        const ids = noteIds(definition);
        const owners = [4, 3, 2, 1].map(item);
        expect(ids.filter((id) => owners.includes(id)), "the Owner's order").toEqual(
          owners.filter((id) => ids.includes(id)),
        );
      }),
    },
    {
      kind: "K9",
      history: "notes reordered",
      saves: [storyGone],
      covers: 1,
      check: conflictOn(notesPath),
    },
    {
      kind: "K7",
      history: "note 1 removed",
      saves: ["note paper choice (theirs)", "note paper choice (mine)"],
      covers: 2,
      check: conflictOn(tonePath),
    },
    {
      // The old merge brings the removed item back without a message.
      kind: "K7-text",
      history: "note 1 removed",
      saves: ["note 1 text (theirs)", "note 1 text (mine)"],
      covers: 2,
      check: (merged) => {
        conflictOn(bodyPath)(merged);
        expect(noteIds(merged.state.workingDefinition), "the item stays removed").not.toContain(
          note1,
        );
      },
    },
    {
      kind: "K3",
      history: "note 1 removed",
      saves: every(
        "note paper choice (theirs)",
        "note paper choice (mine)",
        "note 1 text (theirs)",
        "note 1 text (mine)",
        "note 1 removed (theirs)",
        storyGone,
      ),
      covers: 13,
      check: absent(note1),
    },
    {
      kind: "K8",
      history: "story section removed",
      saves: ["photo (theirs)", "photo (mine)"],
      covers: 2,
      check: conflictOn(photoPath),
    },
    {
      kind: "K8",
      history: "story section removed",
      saves: ["note paper choice (theirs)", "note paper choice (mine)"],
      covers: 2,
      check: conflictOn(tonePath),
    },
    {
      kind: "K9",
      history: "story section removed",
      saves: ["note added (theirs)", "note added (mine)"],
      covers: 2,
      check: conflictOn((save) =>
        `${notesPath}.${addedNote(save === "note added (mine)" ? "mine" : "theirs")}`,
      ),
    },
    {
      kind: "K9",
      history: "story section removed",
      saves: ["notes reordered (theirs)"],
      covers: 1,
      check: conflictOn(notesPath),
    },
  ];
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

/** The names of the K11 to K14 cases met in this run, for the counts printed at the end. */
const namedCases: Record<"K11" | "K12" | "K13" | "K14", string[]> = {
  K11: [],
  K12: [],
  K13: [],
  K14: [],
};

const sentAfterFirst = (change: string, save: string) =>
  `${change}, eyebrow, sent after the first / ${save}`;

/**
 * K12: the other tab saves the same value as this tab's first change, which
 * a save of this tab still carries. Both merges give the same draft with no
 * conflict. The walk keeps the Undo step back to the value before that
 * change; the old merge loses it (#547).
 */
const sameValueSaved = [
  sentAfterFirst("photo", "photo (mine)"),
  sentAfterFirst("url", "url (mine)"),
  sentAfterFirst("note paper choice", "note paper choice (mine)"),
  sentAfterFirst("note added", "note added (mine)"),
  sentAfterFirst("notes reordered", "notes reordered (theirs)"),
];

/**
 * K13: this tab reorders page A, and the other tab moves a section of page
 * A to page B. Both merges give a page structure conflict, and the locked
 * draft holds the section twice. On a later save, the walk's conflicts say
 * "conflict" for that draft and the old merge's do not; the state is the
 * same, because it is already locked (#547, #540).
 */
const movedFromReorderedPage = ["", ", eyebrow", ", eyebrow, Undo"].map(
  (steps) => `sections reordered${steps} / section moved to another page (theirs)`,
);

/**
 * K14: the other tab removes the section that holds this tab's unsaved
 * eyebrow. Both merges name the eyebrow a conflict; the walk's draft keeps
 * this tab's value as the row says (#547).
 */
const eyebrowPath = "page_a.page_a_section_hero.eyebrow";
const eyebrowSectionRemoved = [
  "photo",
  "url",
  "note paper choice",
  "note removed",
  "notes reordered",
  "note 1 removed",
].flatMap((change) => [
  `${change}, eyebrow / section removed (theirs)`,
  sentAfterFirst(change, "section removed (theirs)"),
]);

/** K12: the same draft and status; only the Undo history differs. */
function expectSameValueSaved(state: ContentEditorState, merges: ReturnType<typeof bothMerges>) {
  const { now, before } = merges;
  if (!("state" in now) || !("state" in before)) throw new Error("K12: a merge threw");
  expect(now.state.status, "K12: no conflict").not.toBe("conflict");
  expect(now.state.status, "K12: the same status").toBe(before.state.status);
  expect(
    definitionsAreEqual(now.state.workingDefinition, before.state.workingDefinition),
    "K12: the same working draft",
  ).toBe(true);
  const history = ["past", "future", "historyNotice"];
  const differs = Object.keys(now.state).filter(
    (key) =>
      JSON.stringify(now.state[key as keyof ContentEditorState]) !==
      JSON.stringify(before.state[key as keyof ContentEditorState]),
  );
  const onlyHistory = "K12: only the history differs";
  expect(differs.filter((key) => !history.includes(key)), onlyHistory).toEqual([]);
  let undone = now.state;
  for (let step = 0; step < now.state.past.length; step += 1) {
    undone = contentEditorReducer(undone, { type: "undo" });
  }
  expect(
    definitionsAreEqual(undone.workingDefinition, state.past[0]!),
    "K12: the last Undo gives the draft from before this tab's first change",
  ).toBe(true);
}

/** K13: a locked structure conflict, and a later save onto it. */
function expectMovedFromReorderedPage({ state, incoming, sent, later }: MergeCase) {
  const locked = expectSameMerge(state, incoming, sent);
  if (locked === undefined || later === undefined) throw new Error("K13: no locked state");
  expect(locked.status, "K13: the first merge is a conflict").toBe("conflict");
  expect(
    concurrentConflicts(state, incoming, sent).compositionConflicts.length,
    "K13: a page structure conflict",
  ).toBeGreaterThan(0);
  const { now, before } = bothMerges(locked, later, sent);
  expect(JSON.stringify(now), "K13: the later save gives the same state").toBe(
    JSON.stringify(before),
  );
  if (!("state" in now)) throw new Error(now.error);
  expect(now.state.status, "K13: the state stays locked").toBe("conflict");
  expect(concurrentConflicts(locked, later, sent).hasConflict, "K13: the walk's conflict").toBe(
    true,
  );
  expect(
    referenceConcurrentConflicts(locked, later, sent).hasConflict,
    "K13: the old merge's conflicts say none",
  ).toBe(false);
  expect(
    passesFinalCheck(now.state.workingDefinition),
    "K13: the locked draft fails the final check",
  ).toBe(false);
}

/**
 * A case of the first set's generated pairs. K13 names cases of this set
 * only: the second set has cases with the same names and no later save.
 */
function compareFirstSet(mergeCase: MergeCase) {
  if (!movedFromReorderedPage.includes(mergeCase.name)) return compare(mergeCase);
  expectMovedFromReorderedPage(mergeCase);
  namedCases.K13.push(mergeCase.name);
}

/**
 * A case gives the old merge's result, or it is of a named kind: K12
 * above, or K11, the safety net (#543): the old merge kept a draft that
 * fails the final check and gave no conflict, and the walk gives a
 * conflict. A case that differs in any other way fails.
 */
function compare(mergeCase: MergeCase) {
  const { name, state, incoming, sent, later } = mergeCase;
  const merges = bothMerges(state, incoming, sent);
  if (sameValueSaved.includes(name)) {
    expectSameValueSaved(state, merges);
    namedCases.K12.push(name);
    return;
  }
  const { now, before } = merges;
  if (JSON.stringify(now) !== JSON.stringify(before) && "state" in before) {
    const old = before.state;
    const oldFails = "K11: the old draft fails the final check";
    expect(passesFinalCheck(old.workingDefinition), oldFails).toBe(false);
    expect(old.status, "K11: the old merge gives no conflict").not.toBe("conflict");
    expect("state" in now && now.state.status, "K11: the walk gives a conflict").toBe("conflict");
    // No field is named, so the walk names the page this tab restructured
    // (#543). Each K11 case restructures page A only.
    expect(
      concurrentConflicts(state, incoming, sent).compositionConflicts.map(({ id }) => id),
      "K11: the walk names page A",
    ).toEqual(["page_a"]);
    namedCases.K11.push(name);
    return;
  }
  const merged = expectSameMerge(state, incoming, sent, merges);
  if (merged !== undefined && later !== undefined) expectSameMerge(merged, later, sent);
}

afterAll(() => {
  for (const [kind, names] of Object.entries(namedCases)) {
    console.info(
      `content merge comparison (${fullSet ? "full" : "default"} set): ` +
        `${kind}: ${names.length} cases ${JSON.stringify(names)}`,
    );
  }
});

const propSet = propCases();
const propsToRun = fullSet
  ? propSet.cases
  : propSet.cases.filter(({ inDefault }) => inDefault === true);
const propRows = propTable(propSet.saveNames);

/**
 * A case of the second set: a case in a row of the table differs from the
 * old merge and passes the row's check. Every other case gives the old
 * merge's result.
 */
function compareWithTable(mergeCase: MergeCase) {
  const { name, state, incoming, sent, history, save = "" } = mergeCase;
  const rows = propRows.filter((row) => row.history === history && row.saves.includes(save));
  expect(rows.length, "at most one row").toBeLessThanOrEqual(1);
  const row = rows[0];
  if (row === undefined) return compare(mergeCase);
  const { now, before } = bothMerges(state, incoming, sent);
  expect(JSON.stringify(now), `${row.kind}: the walk differs from the old merge`).not.toBe(
    JSON.stringify(before),
  );
  if (!("state" in now)) throw new Error(now.error);
  const fields = concurrentConflicts(state, incoming, sent).fieldConflicts;
  if (!eyebrowSectionRemoved.includes(name)) return row.check({ state: now.state, fields, save });
  // K14: the eyebrow is a conflict, and the row's value is in the draft.
  expect(now.state.status, "K14: a conflict").toBe("conflict");
  expect(fields, "K14: the conflict's field").toContain(eyebrowPath);
  if (row.check.draft === undefined) throw new Error(`K14: ${row.kind} has no draft check`);
  row.check.draft(now.state.workingDefinition, save);
  namedCases.K14.push(name);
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
    // Each case that K13 names is a real case.
    expect
      .soft(generated.cases.map(({ name }) => name), "K13: real cases")
      .toEqual(expect.arrayContaining(movedFromReorderedPage));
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
    for (const mergeCase of generalCheck) it(mergeCase.name, () => compare(mergeCase));
  });

  describe("generated pairs of the Owner's changes and the other tab's saves", () => {
    for (const mergeCase of generatedToRun) {
      it(mergeCase.name, () => compareFirstSet(mergeCase));
    }
  });

  // K0: a value merge 1 left out is compared with the stored draft only, so
  // the other tab's later value is not a conflict (#547).
  it("takes the other tab's later value in the X/Y/Z case", () => {
    const { state, incoming, sent, later } = xyzCase();
    const merged = expectSameMerge(state, incoming, sent)!;
    const { now, before } = bothMerges(merged, later!, sent);

    expect(JSON.stringify(now), "K0: the walk differs from the old merge").not.toBe(
      JSON.stringify(before),
    );
    if (!("state" in now)) throw new Error(now.error);
    expect(now.state.status, "no conflict").not.toBe("conflict");
    const slug = listEditableSiteFields(now.state.workingDefinition, registry).find(
      ({ path }) => path === "page_b.slug",
    );
    expect(slug?.value).toBe("zeta");
  });
});

describe("the second set: a registered section's photo, url, choice and list (#547)", () => {
  it("has every pair, and each row of the table covers the saves it names", () => {
    console.info(
      `content merge comparison, second set: ${propSet.owners} histories x ` +
        `${propSet.saves} saves = ${propSet.cases.length} generated cases, ` +
        `${propsToRun.length} of them run`,
    );
    const { report, reasons } = propSet;
    const why = `why a change gives no draft: ${JSON.stringify(reasons, null, 2)}`;
    expect.soft(report.histories, why).toEqual(propSet.changes.map(({ name }) => name));
    expect.soft(report.noChange, why).toEqual([]);
    expect.soft(report.savesPerChange, why).toEqual(
      Object.fromEntries(propSet.changes.map(({ name, saves }) => [name, saves])),
    );
    // Only the removed section held the eyebrow.
    expect.soft(report.noSecondStep, why).toEqual(["section removed"]);
    expect.soft(reasons).toEqual({ "section removed, eyebrow": "the edited field is gone" });
    expect.soft(propSet.owners).toBe(53);
    expect.soft(propSet.saves).toBe(19);
    expect.soft(propSet.cases).toHaveLength(53 * 19);
    // Each case that K12 or K14 names is a real case.
    expect
      .soft(propSet.cases.map(({ name }) => name), "K12 and K14: real cases")
      .toEqual(expect.arrayContaining([...sameValueSaved, ...eyebrowSectionRemoved]));
    for (const row of propRows) {
      const name = `${row.kind} ${row.history}`;
      expect.soft(row.saves, `${name}: the saves it covers`).toHaveLength(row.covers);
      expect
        .soft(propSet.saveNames, `${name}: real saves`)
        .toEqual(expect.arrayContaining([...row.saves]));
    }
    const pairs = propRows.flatMap(({ history, saves }) =>
      saves.map((save) => `${history} / ${save}`),
    );
    expect.soft(new Set(pairs).size, "no pair in two rows").toBe(pairs.length);
    // The default set meets every history and every save at least once.
    const run = propsToRun.map(({ name }) => name);
    expect(new Set(run.map((name) => name.split(" / ")[0])).size).toBe(propSet.owners);
    expect(new Set(run.map((name) => name.split(" / ")[1])).size).toBe(propSet.saves);
  });

  for (const mergeCase of propsToRun) it(mergeCase.name, () => compareWithTable(mergeCase));

  // K10: two removals that leave a list under its smallest number of items
  // fail the final check together. The walk names the list a conflict; the
  // old merge kept the other tab's list with no message (#547).
  it("names the list a conflict when the two tabs' removals leave it too short", () => {
    const plain = siteWith(["en", "fr"], [["page_a", "alpha"]]);
    const story = withPage(plain, "page_a", (page) => ({
      ...page,
      sections: [...page.sections, registry.createDefault("attentionStory", storyId)],
    }));
    const base = withNotes(story, (notes) => notes.slice(0, 2));
    const [first, second] = noteIds(base) as [string, string];
    const without = (id: string) => withNotes(base, (notes) => notes.filter((n) => n.id !== id));
    const state = compose(start(base), without(first));
    const { now, before } = bothMerges(state, without(second));

    expect(JSON.stringify(now), "K10: the walk differs from the old merge").not.toBe(
      JSON.stringify(before),
    );
    if (!("state" in now)) throw new Error(now.error);
    if (!("state" in before)) throw new Error(before.error);
    expect(before.state.status, "the old merge: no conflict").not.toBe("conflict");
    expect(noteIds(before.state.workingDefinition), "the old merge: the other tab's list").toEqual(
      [first],
    );
    expect(now.state.status, "a conflict").toBe("conflict");
    expect(concurrentConflicts(state, without(second)).fieldConflicts, "the list").toEqual([
      notesPath,
    ]);
    expect(noteIds(now.state.workingDefinition), "this tab's own list").toEqual([second]);
    expect(passesFinalCheck(now.state.workingDefinition), "the draft passes the final check").toBe(
      true,
    );
  });
});

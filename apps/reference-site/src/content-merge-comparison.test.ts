import { describe, expect, it } from "vitest";

import {
  clearTranslation,
  homePage,
  isSiteDefinitionWithPageComponents,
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
  mergeSectionLanguagesForTest,
  type ContentEditorAction,
  type ContentEditorState,
} from "./content-editor-history";
import {
  referenceConcurrentConflicts,
  referenceExternalRevision,
  referenceMergeSectionLanguages,
} from "./test-support/content-merge-reference";

/**
 * The old/new comparison for the content merge walk (ADR-0075). The walk
 * adds no rule, so for every case the reducer's merge of another tab's save
 * gives the same editor state as the merge before the walk, which
 * `test-support/content-merge-reference.ts` keeps without a change. The
 * state holds the merged draft, every Undo and Redo step, the notice, the
 * conflicts and the left-out values. When the old merge throws, the walk
 * throws the same error.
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

let compared = 0;

/**
 * Merges `incoming` with the walk and with the old merge, and expects the
 * same result, as data and as JSON text, so the order of keys is the same
 * too. Returns the walk's state, or `undefined` when both threw.
 */
function expectSameMerge(
  state: ContentEditorState,
  incoming: SiteDefinition,
  label: string,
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
  expect(now, label).toEqual(before);
  expect(JSON.stringify(now), label).toBe(JSON.stringify(before));
  expect(
    resultOrError(() => concurrentConflicts(state, incoming, sent)),
    label,
  ).toEqual(
    resultOrError(() => referenceConcurrentConflicts(state, incoming, sent)),
  );
  expect(
    resultOrError(() => mergeSectionLanguagesForTest(state, incoming, sent)),
    label,
  ).toEqual(
    resultOrError(() => referenceMergeSectionLanguages(state, incoming, sent)),
  );
  compared += 1;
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
  expect(passesFinalCheck(definition)).toBe(true);
  return definition;
}

const start = (definition: SiteDefinition) =>
  createContentEditorState({ definition, revision: 1 });

const compose = (state: ContentEditorState, definition: SiteDefinition) =>
  contentEditorReducer(state, { type: "compose", definition });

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

describe("the content merge walk gives the old merge's results (ADR-0075)", () => {
  it("for every pair of the #525 general check, and its cases a and b", () => {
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
    const first = compared;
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
            ? updateEditableSiteField(base, save, registry)
            : setTranslation(base, save.language, save.path, save.value, registry);
        if (incoming === null || !passesFinalCheck(incoming)) continue;
        expectSameMerge(owner, incoming, JSON.stringify({ steps, save }));
      }
    }

    const sections = siteWith(["en", "fr"], [
      ["page_a", "alpha"],
      ["page_b", "beta"],
      ["page_p", "pi"],
    ]);
    const withoutP = {
      ...sections,
      pages: sections.pages.filter(({ id }) => id !== "page_p"),
    } as SiteDefinition;
    expectSameMerge(
      compose(start(sections), withSection(sections, "page_a", "page_a_hero_local", "page:page_p")),
      withoutP,
      "case a: a local section links to a page the other tab took away",
    );
    expectSameMerge(
      compose(start(sections), withSection(sections, "page_a", "page_shared_hero")),
      withSection(sections, "page_b", "page_shared_hero"),
      "case b: a local section has the id of a section the other tab added",
    );
    console.info(`content merge comparison, #525 general check: ${compared - first} cases`);
    expect(compared - first).toBeGreaterThan(100);
  }, 60_000);

  it("for generated pairs of the Owner's changes and the other tab's changes", () => {
    const pageA = "page_a";
    const pageB = "page_b";
    const heroA = `${pageA}_section_hero`;
    const titleA = `${heroA}.title`;
    const eyebrowA = `${heroA}.eyebrow`;
    // French with a basis on page A's title. Home's title has French with
    // no basis, so a "Still correct" there changes only the basis.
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
    const text = (path: string, value: string) => (definition: SiteDefinition) =>
      updateEditableSiteField(definition, { path, value }, registry);
    const french = (path: string, value: string) => (definition: SiteDefinition) =>
      setTranslation(definition, "fr", path, value, registry);
    const sectionsOf = (definition: SiteDefinition, pageId: string) =>
      definition.pages.find(({ id }) => id === pageId)!.sections;
    const toggleHidden = (language: string) => (definition: SiteDefinition) =>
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
    const moved = (definition: SiteDefinition) => {
      const section = sectionsOf(definition, pageA).at(-1)!;
      return withPage(
        withPage(definition, pageA, (page) => ({
          ...page,
          sections: page.sections.filter(({ id }) => id !== section.id),
        })),
        pageB,
        (page) => ({ ...page, sections: [...page.sections, section] }),
      );
    };
    type Change = Readonly<{
      name: string;
      apply: (definition: SiteDefinition, tag: string) => SiteDefinition | null;
    }>;
    const changes: ReadonlyArray<Change> = [
      { name: "English title", apply: (d, tag) => text(titleA, `Title ${tag}`)(d) },
      { name: "English eyebrow", apply: (d, tag) => text(eyebrowA, `Eyebrow ${tag}`)(d) },
      { name: "navigation label", apply: (d, tag) => text("nav_work.label", `Work ${tag}`)(d) },
      { name: "page address", apply: (d) => text(`${pageB}.slug`, "about")(d) },
      { name: "other page address", apply: (d) => text(`${pageA}.slug`, "about")(d) },
      { name: "French title", apply: (d, tag) => french(titleA, `Titre ${tag}`)(d) },
      {
        name: "Still correct",
        apply: (d) =>
          setTranslationEntry(
            d,
            "fr",
            "section_hero.title",
            { value: "Titre", basis: homeTitle(d) },
            registry,
          ),
      },
      { name: "French clear", apply: (d) => clearTranslation(d, "fr", titleA) },
      { name: "hide in French", apply: (d) => toggleHidden("fr")(d) },
      { name: "hide in Spanish", apply: (d) => toggleHidden("es")(d) },
      { name: "section moved to another page", apply: (d) => moved(d) },
      {
        name: "sections reordered",
        apply: (d) =>
          withPage(d, pageA, (page) => ({ ...page, sections: [...page.sections].reverse() })),
      },
      {
        name: "section removed",
        apply: (d) =>
          withPage(d, pageA, (page) => ({
            ...page,
            sections: page.sections.filter(({ id }) => id !== heroA),
          })),
      },
      { name: "section added", apply: (d, tag) => withSection(d, pageB, `${pageB}_hero_${tag}`) },
      {
        name: "page removed",
        apply: (d) => ({ ...d, pages: d.pages.filter(({ id }) => id !== pageB) }) as SiteDefinition,
      },
    ];
    function homeTitle(definition: SiteDefinition): string {
      const hero = homePage(definition).sections.find(({ id }) => id === "section_hero");
      return (hero as Readonly<{ title?: string }> | undefined)?.title ?? "";
    }
    const applied = (definition: SiteDefinition, change: Change, tag: string) => {
      try {
        const next = change.apply(definition, tag);
        return next !== null && passesFinalCheck(next) ? next : null;
      } catch {
        return null;
      }
    };

    // The Owner's histories: one change; one change and then an English
    // eyebrow edit; the same with one Undo; and the same while a save sent
    // after the first change runs.
    type Owner = Readonly<{ label: string; state: ContentEditorState; sent?: SiteDefinition }>;
    const owners: Owner[] = [];
    for (const change of changes) {
      const once = applied(base, change, "mine");
      if (once === null) continue;
      const one = compose(start(base), once);
      owners.push({ label: change.name, state: one });
      const twice = applied(once, changes[1]!, "later");
      if (twice === null) continue;
      const two = compose(one, twice);
      owners.push({ label: `${change.name}, eyebrow`, state: two });
      owners.push({
        label: `${change.name}, eyebrow, Undo`,
        state: contentEditorReducer(two, { type: "undo" }),
      });
      owners.push({ label: `${change.name}, eyebrow, sent after the first`, state: two, sent: once });
    }
    const incomings = changes.flatMap((change) =>
      ["theirs", "mine"].flatMap((tag) => {
        const incoming = applied(base, change, tag);
        return incoming === null ? [] : [{ label: `${change.name} (${tag})`, incoming }];
      }),
    );
    const first = compared;
    for (const owner of owners) {
      for (const { label, incoming } of incomings) {
        const name = `${owner.label} / ${label}`;
        const merged = expectSameMerge(owner.state, incoming, name, owner.sent);
        // A second merge on the first one's result, so a value an earlier
        // merge took from the other tab meets a later save (the X/Y/Z case).
        if (merged === undefined || owner.sent !== undefined) continue;
        const later = applied(incoming, changes[0]!, "later");
        if (later === null) continue;
        expectSameMerge(merged, later, `${name} / English title (later)`);
      }
    }
    console.info(
      `content merge comparison, generated: ${owners.length} histories, ${incomings.length} saves, ${compared - first} cases`,
    );
    expect(owners.length).toBeGreaterThan(40);
    expect(incomings.length).toBeGreaterThan(14);
  }, 120_000);

  it("for the X/Y/Z case, which keeps today's result", () => {
    const base = siteWith(["en", "fr"], [["page_a", "alpha"], ["page_b", "beta"]]);
    const owner = contentEditorReducer(start(base), {
      type: "edit",
      path: "page_b.slug",
      value: "about",
    });
    const sentX = owner.workingDefinition;
    const savingX = contentEditorReducer(owner, { type: "saving" });
    const takenY = updateEditableSiteField(base, { path: "page_a.slug", value: "about" }, registry)!;
    const first = expectSameMerge(savingX, takenY, "merge 1 leaves X out", sentX)!;
    const savedZ = updateEditableSiteField(takenY, { path: "page_b.slug", value: "zeta" }, registry)!;
    expectSameMerge(first, savedZ, "merge 2 meets Z", sentX);
  });
});

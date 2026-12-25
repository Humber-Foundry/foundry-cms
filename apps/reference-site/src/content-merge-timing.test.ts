import { describe, expect, it } from "vitest";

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
  definitionsAreEqual,
  type ContentEditorAction,
  type ContentEditorState,
} from "./content-editor-history";
import { referenceExternalRevision } from "./test-support/content-merge-reference";

/**
 * The Node measurement of one merge of another tab's save (ADR-0076). It is
 * a report, not a gate, so it runs only with `MERGE_TIMING=1`:
 *
 *     MERGE_TIMING=1 npx vitest run apps/reference-site/src/content-merge-timing.test.ts
 *
 * For 10 pages with 50 and 100 Undo steps, and 30 pages with 100 steps, and
 * for two histories (text edits only, and every step a web address edit),
 * it prints the median time of:
 *
 * - one merge with the walk, and with the old merge;
 * - `definitionsAreEqual` for every step, as `rebaseSteps` calls it;
 * - one compare of the incoming draft with the stored draft by value, page
 *   by page and section by section, by id. The walk does not do this yet;
 *   it is measured because a later pull request adds it once for each merge.
 *
 * The incoming draft is parsed JSON, as a revision from the server is, so it
 * shares no object with the stored draft.
 */

const registry = installedPageComponentRegistry;
const RUNS = 3;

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

type History = "text" | "address";

/** An editor state with `steps` edits, each one Undo step. */
function editedState(
  base: SiteDefinition,
  steps: number,
  history: History,
  pageIds: ReadonlyArray<string>,
): ContentEditorState {
  let state = createContentEditorState({ definition: base, revision: 1 });
  for (let step = 0; step < steps; step += 1) {
    const pageId = pageIds[step % pageIds.length]!;
    const edit =
      history === "text"
        ? { path: `${pageId}.${pageId}_section_hero.title`, value: `Title ${step}` }
        : { path: `${pageId}.slug`, value: `address-${step}` };
    const next = contentEditorReducer(state, { type: "edit", ...edit });
    expect(next, JSON.stringify(edit)).not.toBe(state);
    state = next;
  }
  expect(state.past).toHaveLength(steps);
  return state;
}

function median(times: ReadonlyArray<number>): number {
  const sorted = [...times].sort((first, second) => first - second);
  return sorted[Math.floor(sorted.length / 2)]!;
}

function timed(run: () => unknown): number {
  const started = performance.now();
  run();
  return performance.now() - started;
}

/** The incoming draft compared with the stored draft by value, by id. */
function changedParts(stored: SiteDefinition, incoming: SiteDefinition): number {
  let changed = JSON.stringify(stored.site) === JSON.stringify(incoming.site) ? 0 : 1;
  const storedPages = new Map(stored.pages.map((page) => [page.id, page]));
  for (const page of incoming.pages) {
    const before = storedPages.get(page.id);
    const sections = new Map((before?.sections ?? []).map((section) => [section.id, section]));
    const { sections: _sections, ...rest } = page;
    const { sections: _before, ...restBefore } = before ?? page;
    if (before === undefined || JSON.stringify(rest) !== JSON.stringify(restBefore)) {
      changed += 1;
    }
    for (const section of page.sections) {
      if (JSON.stringify(section) !== JSON.stringify(sections.get(section.id))) changed += 1;
    }
  }
  return changed;
}

const measure = process.env.MERGE_TIMING === "1";

describe.skipIf(!measure)("content merge timing (a report, not a gate)", () => {
  it("reports the median times at 50 and 100 steps", () => {
    const rows: string[] = [];
    const cases = [
      { pages: 10, steps: 50 },
      { pages: 10, steps: 100 },
      { pages: 30, steps: 100 },
    ];
    for (const { pages, steps } of cases) {
      const base = siteWithPages(pages);
      const pageIds = base.pages.slice(referenceSiteDefinition.pages.length).map(({ id }) => id);
      for (const history of ["text", "address"] as const) {
        const state = editedState(base, steps, history, pageIds);
        const otherTab = updateEditableSiteField(
          base,
          { path: "section_hero.eyebrow", value: "From another tab" },
          registry,
        )!;
        const incoming = JSON.parse(JSON.stringify(otherTab)) as SiteDefinition;
        const action: Extract<ContentEditorAction, Readonly<{ type: "externalRevision" }>> = {
          type: "externalRevision",
          definition: incoming,
          revision: 2,
        };
        const walk = median(
          Array.from({ length: RUNS }, () => timed(() => contentEditorReducer(state, action))),
        );
        const old = median(
          Array.from({ length: RUNS }, () => timed(() => referenceExternalRevision(state, action))),
        );
        const merged = contentEditorReducer(state, action);
        expect(merged.status).not.toBe("conflict");
        const equal = median(
          Array.from({ length: RUNS }, () =>
            timed(() => {
              let previous = merged.workingDefinition;
              for (const step of [...merged.past].reverse()) {
                definitionsAreEqual(step, previous);
                previous = step;
              }
            }),
          ),
        );
        const compare = median(
          Array.from({ length: RUNS }, () => timed(() => changedParts(base, incoming))),
        );
        expect(changedParts(base, incoming)).toBeGreaterThan(0);
        rows.push(
          `| ${pages} | ${steps} | ${history} | ${walk.toFixed(0)} ms | ${old.toFixed(0)} ms | ${equal.toFixed(1)} ms | ${compare.toFixed(1)} ms |`,
        );
      }
    }
    console.info(
      [
        "| Pages | Steps | History | Merge, walk | Merge, old | definitionsAreEqual, all steps | Value compare, once |",
        "|---|---|---|---|---|---|---|",
        ...rows,
      ].join("\n"),
    );
  }, 1_800_000);
});

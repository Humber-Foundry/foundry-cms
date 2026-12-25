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
 *     MERGE_TIMING=1 npx vitest run \
 *       apps/reference-site/src/content-merge-timing.test.ts --reporter=default
 *
 * `--reporter=default` is needed when an AI agent runs the command: Vitest
 * then picks its agent reporter, which does not show the console output of
 * a test that passes, so the rows are not shown.
 *
 * The cases go from small to large: 10 pages with 10, 50 and 100 Undo steps,
 * then 30 pages with 100 steps. Each has two histories: text edits only, and
 * every step a web address edit. For each case it prints one row at once:
 *
 * - one merge with the walk, and with the old merge, and the walk time
 *   divided by the number of steps. That number also holds the merge of the
 *   Owner's draft and its final check, so for few steps it is more than the
 *   cost of one step;
 * - `definitionsAreEqual` for every step, as `rebaseSteps` calls it;
 * - one compare of the incoming draft with the stored draft by value, page
 *   by page and section by section, by id. The walk does not do this yet;
 *   it is measured because a later pull request adds it once for each merge;
 * - the time to build the edited state, when it is more than the walk merge.
 *
 * A time is measured once. When that run takes less than 1 s, two more runs
 * are added and the row gives the median. The row gives the number of runs.
 *
 * The file has a budget of 60 s. Before each case, when the budget is used,
 * the rest of the cases are printed as "not measured". Set
 * `MERGE_TIMING_BUDGET_MS` to give a larger budget.
 *
 * The incoming draft is parsed JSON, as a revision from the server is, so it
 * shares no object with the stored draft.
 */

const registry = installedPageComponentRegistry;
const ONE_RUN_IS_ENOUGH_MS = 1_000;
const budgetMs = Number(process.env.MERGE_TIMING_BUDGET_MS ?? 60_000);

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

type Measured = Readonly<{ ms: number; runs: number }>;

/** One run; two more and the median when the first run is under 1 s. */
function measured(run: () => unknown): Measured {
  const first = timed(run);
  if (first >= ONE_RUN_IS_ENOUGH_MS) return { ms: first, runs: 1 };
  return { ms: median([first, timed(run), timed(run)]), runs: 3 };
}

function shown({ ms, runs }: Measured, digits = 0): string {
  return `${ms.toFixed(digits)} ms (${runs})`;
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
  it("prints one row for each case, from small to large, inside the budget", () => {
    const started = performance.now();
    const cases = [
      { pages: 10, steps: 10 },
      { pages: 10, steps: 50 },
      { pages: 10, steps: 100 },
      { pages: 30, steps: 100 },
    ].flatMap((size) => (["text", "address"] as const).map((history) => ({ ...size, history })));
    console.info(
      [
        `Budget ${budgetMs} ms. The number in brackets is the number of runs.`,
        "| Pages | Steps | History | Merge, walk | Walk ÷ steps | Merge, old |" +
          " definitionsAreEqual, all steps | Value compare, once | Build state |",
        "|---|---|---|---|---|---|---|---|---|",
      ].join("\n"),
    );
    for (const [index, { pages, steps, history }] of cases.entries()) {
      if (performance.now() - started > budgetMs) {
        for (const rest of cases.slice(index)) {
          console.info(`| ${rest.pages} | ${rest.steps} | ${rest.history} | not measured |`);
        }
        return;
      }
      const base = siteWithPages(pages);
      const pageIds = base.pages.slice(referenceSiteDefinition.pages.length).map(({ id }) => id);
      let state = createContentEditorState({ definition: base, revision: 1 });
      const build = timed(() => {
        state = editedState(base, steps, history, pageIds);
      });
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
      const walk = measured(() => contentEditorReducer(state, action));
      const old = measured(() => referenceExternalRevision(state, action));
      const merged = contentEditorReducer(state, action);
      expect(merged.status).not.toBe("conflict");
      const equal = measured(() => {
        let previous = merged.workingDefinition;
        for (const step of [...merged.past].reverse()) {
          definitionsAreEqual(step, previous);
          previous = step;
        }
      });
      const compare = measured(() => changedParts(base, incoming));
      expect(changedParts(base, incoming)).toBeGreaterThan(0);
      const buildShown = build > walk.ms ? `${build.toFixed(0)} ms` : "less than the merge";
      console.info(
        `| ${pages} | ${steps} | ${history} | ${shown(walk)} | ` +
          `${(walk.ms / steps).toFixed(1)} ms | ${shown(old)} | ${shown(equal, 1)} | ` +
          `${shown(compare, 1)} | ${buildShown} |`,
      );
    }
  }, 180_000);
});

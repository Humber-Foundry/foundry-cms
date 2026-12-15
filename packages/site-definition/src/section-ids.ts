import type { SiteDefinition } from "./index";
import {
  repeatedSectionIds,
  repeatedSectionIdSentence,
} from "./section-ids-core.mjs";

/**
 * A section id is unique across the whole site (ADR-0072).
 *
 * Field paths, translations and the editor's merge of another tab's save all
 * find a section by its id. Two sections with one id would let an edit or a
 * translation reach the wrong section. The rule and its sentence live in
 * `section-ids-core.mjs`, so `scripts/check-section-ids.mjs` uses the same
 * ones.
 */
export {
  isRepeatedSectionIdSentence,
  repeatedSectionIdSentence,
} from "./section-ids-core.mjs";

/**
 * The key a save refusal puts a repeated section id sentence under. The
 * sentence names no single field, so it has a key of its own. The editor does
 * not read this key: it finds the sentence with isRepeatedSectionIdSentence.
 */
export const repeatedSectionIdRefusalKey = "sections";

export class RepeatedSectionIdError extends Error {
  /** The first section id that is used more than once. */
  readonly sectionId: string;
  /** The sentence for the Owner. It names every repeated id and its pages. */
  readonly sentence: string;

  constructor(sectionId: string, sentence: string) {
    super("site_section_id_repeated");
    this.name = "RepeatedSectionIdError";
    this.sectionId = sectionId;
    this.sentence = sentence;
  }
}

/**
 * Throws `RepeatedSectionIdError` when a section id is used more than once on
 * the site. A save, a page operation and a publish call this before any other
 * check, so the Owner reads which id and which pages to fix.
 */
export function requireUniqueSectionIds(definition: SiteDefinition): void {
  const sentence = repeatedSectionIdSentence(definition);
  if (sentence === null) return;
  throw new RepeatedSectionIdError(
    repeatedSectionIds(definition)[0]!.sectionId,
    sentence,
  );
}

/**
 * The error a module load throws when the installed site definition fails the
 * site definition check. When a section id is used more than once, the
 * message names the id, every page that holds it with its page id, and asks
 * for a fix before deploy. The reader of this message edits the JSON file.
 */
export function installedSiteDefinitionError(value: unknown): TypeError {
  let sentence: string | null = null;
  try {
    sentence = repeatedSectionIdSentence(value as SiteDefinition, {
      installed: true,
    });
  } catch {
    // A definition this malformed has no sections to name.
  }
  return new TypeError(
    sentence === null
      ? "installed_site_definition_invalid"
      : `installed_site_definition_invalid: ${sentence}`,
  );
}

/**
 * The sentence for a page save whose submitted sections repeat `sectionId`,
 * on this page or with another page. `submittedIds` is every submitted
 * section id in order, with its repeats, so the sentence counts each copy:
 * "twice" for two copies on this page, "Remove all but one" for three or more
 * copies on the site (ADR-0072).
 *
 * Returns null when the save gives the id no more copies on the site than
 * the stored draft has, or than one. So a draft that already repeats the id
 * can still save a page that keeps or removes copies; `sectionIdRepairRefusal`
 * judges the whole save.
 */
export function repeatedSubmittedSectionIdSentence(
  definition: SiteDefinition,
  pageId: string,
  submittedIds: ReadonlyArray<string>,
  sectionId: string,
): string | null {
  const pages = definition.pages.map((page) => ({
    ...page,
    sections:
      page.id === pageId
        ? submittedIds.filter((id) => id === sectionId).map((id) => ({ id }))
        : page.sections.filter(({ id }) => id === sectionId),
  }));
  const copiesAfter = sectionIdCopies({ pages }).get(sectionId) ?? 0;
  const copiesBefore = sectionIdCopies(definition).get(sectionId) ?? 0;
  return copiesAfter <= Math.max(copiesBefore, 1)
    ? null
    : repeatedSectionIdSentence({ pages });
}

/**
 * The refusal for a save that turns the draft `stored` into `result`, judged
 * by the section id rule alone (ADR-0072). Returns null when the save may go
 * on.
 *
 * A result whose section ids are all unique may go on. A result that repeats
 * a section id is refused, with one exception. When the stored draft already
 * repeats a section id, a repair is accepted: every section id has no more
 * copies than before, one repeated id has fewer, and the save `carriesEdits`
 * is false. So the Owner can remove the copies one page save at a time, and
 * every other change waits until no section id is repeated.
 */
export function sectionIdRepairRefusal(
  stored: SiteDefinition,
  result: SiteDefinition,
  carriesEdits: boolean,
): RepeatedSectionIdError | null {
  const sentence = repeatedSectionIdSentence(result);
  if (sentence === null) return null;
  const refusal = new RepeatedSectionIdError(
    repeatedSectionIds(result)[0]!.sectionId,
    sentence,
  );
  if (carriesEdits) return refusal;
  const before = sectionIdCopies(stored);
  const after = sectionIdCopies(result);
  const noIdGains = [...after].every(
    ([id, copies]) => copies <= Math.max(before.get(id) ?? 0, 1),
  );
  const oneRepeatShrinks = [...before].some(
    ([id, copies]) => copies > 1 && (after.get(id) ?? 0) < copies,
  );
  return noIdGains && oneRepeatShrinks ? null : refusal;
}

/** How many sections on the site hold each section id. */
function sectionIdCopies(
  definition: Readonly<{
    pages: ReadonlyArray<Readonly<{ sections: ReadonlyArray<{ id: string }> }>>;
  }>,
): Map<string, number> {
  const copies = new Map<string, number>();
  for (const { sections } of definition.pages) {
    for (const { id } of sections) copies.set(id, (copies.get(id) ?? 0) + 1);
  }
  return copies;
}

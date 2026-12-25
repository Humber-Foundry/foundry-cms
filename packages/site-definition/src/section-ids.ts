import type { SiteDefinition } from "./index";
import { failingInstalledSiteSentence } from "./installed-site-check";
import type { PageComponentRegistry } from "./page-component-registry";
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
 * The same check as `requireUniqueSectionIds`, for a stored draft that can
 * have the wrong shape. A draft stored in the pre-1.7.0 `home` shape, for
 * example, has no `pages` list, so its section ids cannot be read.
 *
 * It throws `RepeatedSectionIdError` when a section id is used more than
 * once, so the Owner still reads which id and which pages to fix (ADR-0072).
 * It returns false, and does not throw, for any other fault. Such a fault is
 * a shape fault. Each caller refuses it with its own existing refusal.
 * Publish refuses it later, through the site definition check
 * (isDefinition), as `revision_stale` (#459). A write refuses it at once as
 * a stale draft (#481). It returns true when every section id is used once.
 */
export function requireUniqueSectionIdsIfReadable(
  definition: SiteDefinition,
): boolean {
  try {
    requireUniqueSectionIds(definition);
    return true;
  } catch (error) {
    if (error instanceof RepeatedSectionIdError) throw error;
    return false;
  }
}

/**
 * The error a module load throws when the installed site definition fails the
 * site definition check. When a section id is used more than once, the
 * message names the id, every page that holds it with its page id, and asks
 * for a fix before deploy. The reader of this message edits the JSON file.
 *
 * Give `pageComponents`, the installation's component registry, and the
 * message also names the first section that fails its component check: its
 * page, its component and its fields (#546). When there is also a repeated
 * section id, that sentence comes first. Without the registry, only a
 * repeated section id is named.
 */
export function installedSiteDefinitionError(
  value: unknown,
  pageComponents?: PageComponentRegistry,
): TypeError {
  let sentence: string | null = null;
  try {
    sentence = repeatedSectionIdSentence(value as SiteDefinition, {
      installed: true,
    });
  } catch {
    // A definition this malformed has no sections to name.
  }
  if (pageComponents !== undefined) {
    const parts = [sentence, failingInstalledSiteSentence(value, pageComponents)];
    sentence = parts.filter((part) => part !== null).join(" ") || null;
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
 * copies on the site (ADR-0072). Returns null when the id is not repeated.
 */
export function repeatedSubmittedSectionIdSentence(
  definition: SiteDefinition,
  pageId: string,
  submittedIds: ReadonlyArray<string>,
  sectionId: string,
): string | null {
  return repeatedSectionIdSentence({
    pages: definition.pages.map((page) => ({
      ...page,
      sections:
        page.id === pageId
          ? submittedIds.filter((id) => id === sectionId).map((id) => ({ id }))
          : page.sections.filter(({ id }) => id === sectionId),
    })),
  });
}

import {
  applyPageComposition,
  clearTranslation,
  findPageByCompositionSlotId,
  listEditableSiteFields,
  pruneTranslations,
  type PageComponentRegistry,
  type PageComposition,
  type PageSection,
  type SiteDefinition,
  type SitePage,
  type SiteDefinitionEdit,
  type TranslationClear,
} from "@humber-foundry/site-definition";

/** The parts of a save body that change the stored draft. */
export type FakeSaveBody = Readonly<{
  edits: ReadonlyArray<SiteDefinitionEdit>;
  compositions?: ReadonlyArray<PageComposition>;
  clearedTranslations?: ReadonlyArray<TranslationClear>;
}>;

export type FakeCompositionResult =
  | Readonly<{ ok: true; definition: SiteDefinition }>
  | Readonly<{ ok: false; errors: Readonly<Record<string, string>> }>;

/**
 * A save body's page compositions and cleared translations, put on the
 * stored draft in the order the real save command uses: the compositions,
 * then the translations that no longer have a field are taken out, then the
 * cleared translations. The field edits come after this; the caller applies
 * them.
 *
 * A save sends the default-language text of a registered section in its
 * composition, not in its field edits, because the composition carries the
 * whole section (`pageCompositionChanged`). A fake route that reads only the
 * field edits loses that text (#488).
 */
export function applySaveCompositions(
  stored: SiteDefinition,
  body: FakeSaveBody,
  registry: PageComponentRegistry,
  history: ReadonlyArray<SiteDefinition> = [stored],
): FakeCompositionResult {
  let next = stored;
  for (const composition of body.compositions ?? []) {
    const target = findPageByCompositionSlotId(next, composition.slotId);
    if (target === undefined) {
      return { ok: false, errors: { [composition.slotId]: "No page has this slot." } };
    }
    const composed = applyPageComposition(next, target, composition, registry, {
      originals: storedOriginals(history, target, composition),
    });
    if (!composed.ok) return { ok: false, errors: composed.errors };
    next = composed.definition;
  }
  if ((body.compositions ?? []).length > 0) {
    next = pruneTranslations(next, registry);
  }
  for (const { language, path } of body.clearedTranslations ?? []) {
    next = clearTranslation(next, language, path);
  }
  return { ok: true, definition: next };
}

/**
 * How many of the newest stored drafts the search reads, besides the first:
 * the number the real save reads (`sectionOriginalSearchLength`). It is
 * written here, and not imported, so this fake also runs on the code before
 * #548, where a test of #548 must fail at its own check.
 */
const searchLength = 200;

/**
 * The stored original of each section of `composition` that `page` does not
 * hold, found as the real save finds it (#548): the same page, the same id,
 * the same type and component. `history` holds the stored drafts, the oldest
 * first: the first is revision 0. The search reads the newest drafts, then
 * the first.
 */
function storedOriginals(
  history: ReadonlyArray<SiteDefinition>,
  page: SitePage,
  composition: PageComposition,
): Map<string, PageSection> {
  const searched = [...history.slice(1).slice(-searchLength).reverse(), ...history.slice(0, 1)];
  const held = new Set(page.sections.map(({ id }) => id));
  const originals = new Map<string, PageSection>();
  for (const candidate of composition.components) {
    if (held.has(candidate.id)) continue;
    const original = searched
      .map((definition) =>
        definition.pages
          .find(({ id }) => id === page.id)
          ?.sections.find(
            (section) =>
              section.id === candidate.id &&
              section.type === candidate.type &&
              (section.type !== "registered" ||
                (candidate.type === "registered" && section.component === candidate.component)),
          ),
      )
      .find((section) => section !== undefined);
    if (original !== undefined) originals.set(candidate.id, original);
  }
  return originals;
}

/**
 * What a save's compositions do to the stored draft, for a save count.
 *
 * `paths` holds the field paths whose default-language text the compositions
 * change, compared with the stored draft just before the route applies the
 * save. A composition carries the whole page, so a path it carries with the
 * same text is not in the set. Translations are not compared: a save sends
 * them as field edits.
 *
 * `texts` holds, for each path in `paths`, the default-language text the
 * compositions give it, so a test can show what each save carried (#506).
 *
 * `refused` holds the errors when the compositions cannot be applied. Such a
 * save must never count as "no save of this path": the refused composition
 * may hold the very text a test counts (#488).
 */
export type CompositionCount = Readonly<{
  paths: ReadonlySet<string>;
  texts: ReadonlyMap<string, string>;
  refused: Readonly<Record<string, string>> | null;
}>;

/** The count of a save that the route did not apply. */
export const noCompositionCount: CompositionCount = {
  paths: new Set(),
  texts: new Map(),
  refused: null,
};

/**
 * The count of a save from `composed`, the result of
 * `applySaveCompositions` on `stored`. The compositions are applied once,
 * by the caller, so the count and the stored draft come from the same
 * apply.
 */
export function countCompositions(
  stored: SiteDefinition,
  body: FakeSaveBody,
  composed: FakeCompositionResult,
  registry: PageComponentRegistry,
): CompositionCount {
  if (!composed.ok) return { paths: new Set(), texts: new Map(), refused: composed.errors };
  if ((body.compositions ?? []).length === 0) return noCompositionCount;
  const before = new Map(
    listEditableSiteFields(stored, registry).map((field) => [field.path, field.value]),
  );
  const changed = listEditableSiteFields(composed.definition, registry).filter(
    (field) => before.get(field.path) !== field.value,
  );
  return {
    paths: new Set(changed.map((field) => field.path)),
    texts: new Map(changed.map((field) => [field.path, field.value])),
    refused: null,
  };
}

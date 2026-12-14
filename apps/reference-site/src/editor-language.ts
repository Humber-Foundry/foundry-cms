import {
  listEditableSiteFields,
  listTranslatableSiteFields,
  pageFieldPath,
  serializeRichTextDocument,
  translationChanges,
  type PageSection,
  type RichTextDocument,
  type SiteDefinition,
  type SiteDefinitionEdit,
  type SitePage,
  type TranslationClear,
} from "@humber-foundry/site-definition";

import { installedPageComponentRegistry } from "../foundry/page-components";
import { fieldsForEditorPage } from "./editor-page-selection";

/**
 * The editor's rules for working in a site language (spec #291 sections 4.1,
 * 4.2 and 4.6). The language view itself, and the rule that turns a change
 * made in a language back into the stored draft, are in the
 * `site-definition` package (`editorLanguageView`,
 * `applyLanguageViewChange`).
 */

const languageNames = new Intl.DisplayNames(["en"], { type: "language" });

/**
 * The English name of a language, such as "French" for `fr`. The dashboard
 * is English only in v1 (decision 10), so the name is always in English.
 */
export function languageName(tag: string): string {
  return languageNames.of(tag) ?? tag;
}

const languageList = new Intl.ListFormat("en", { type: "conjunction" });

/**
 * The sentence a recovery message adds when some recovered texts are in
 * another language, such as " Some are in French." An edit carries a
 * language only when it is not in the default language (#299).
 */
export function recoveredLanguagesNote(
  edits: ReadonlyArray<Readonly<{ path: string; language?: string }>>,
): string {
  const languages = [
    ...new Set(edits.flatMap(({ language }) => (language === undefined ? [] : [language]))),
  ];
  return languages.length === 0
    ? ""
    : ` Some are in ${languageList.format(languages.map(languageName))}.`;
}

/**
 * The translations a save must carry. The ordinary field edits carry only
 * default-language text, so each translation `working` writes becomes an edit
 * that names its language, and each translation it takes out is listed in
 * `cleared`. The server sets each `basis` again when it writes.
 */
export function translationSaveChanges(
  persisted: SiteDefinition,
  working: SiteDefinition,
): Readonly<{
  edits: ReadonlyArray<SiteDefinitionEdit>;
  cleared: ReadonlyArray<TranslationClear>;
}> {
  const formats = new Map(
    listTranslatableSiteFields(working, installedPageComponentRegistry).map(
      (field) => [field.path, field.format],
    ),
  );
  const { written, cleared } = translationChanges(persisted, working);
  return {
    edits: written.flatMap(({ language, path, value }): SiteDefinitionEdit[] => {
      const format = formats.get(path);
      if (format === undefined) return [];
      return [
        format === "richText"
          ? {
              path,
              format,
              value: serializeRichTextDocument(value as RichTextDocument),
              language,
            }
          : { path, format, value: value as string, language },
      ];
    }),
    cleared,
  };
}

/**
 * The field path of a text the canvas edits in place.
 *
 * The canvas names a text by its place inside the section, such as `title`,
 * or `cards.1.title` inside a registered section's props. The field path names
 * a list item by its id, not by its position (ADR-0059), and a page below the
 * home page puts its page id in front (ADR-0017).
 */
export function inlineFieldPath(
  page: SitePage,
  section: PageSection,
  placeInSection: string,
): string {
  if (section.type !== "registered") {
    return pageFieldPath(page, `${section.id}.${placeInSection}`);
  }
  const named: string[] = [];
  let value: unknown = section.props;
  for (const segment of placeInSection.split(".")) {
    if (Array.isArray(value)) {
      const item: unknown = value[Number(segment)];
      const id =
        typeof item === "object" && item !== null && "id" in item
          ? item.id
          : undefined;
      named.push(typeof id === "string" ? id : segment);
      value = item;
    } else {
      named.push(segment);
      value =
        typeof value === "object" && value !== null
          ? (value as Record<string, unknown>)[segment]
          : undefined;
    }
  }
  return pageFieldPath(page, `${section.id}.props.${named.join(".")}`);
}

function nestedIds(value: unknown, found: Set<string>): Set<string> {
  if (Array.isArray(value)) {
    value.forEach((item) => nestedIds(item, found));
  } else if (typeof value === "object" && value !== null) {
    for (const [key, nested] of Object.entries(value)) {
      if (key === "id" && typeof nested === "string") found.add(nested);
      else nestedIds(nested, found);
    }
  }
  return found;
}

/**
 * The id of the section on `page` that holds a field, or `undefined` for a
 * field of the page itself or of the whole site.
 *
 * A field path starts with the id of the thing it belongs to: the section,
 * or an item or button inside it (`action_start.label`).
 */
export function sectionIdOfFieldPath(
  page: SitePage,
  path: string,
): string | undefined {
  const inPage = pageFieldPath(page, "");
  if (inPage !== "" && !path.startsWith(inPage)) return undefined;
  const first = path.slice(inPage.length).split(".")[0]!;
  return page.sections.find((section) =>
    nestedIds(section, new Set()).has(first),
  )?.id;
}

/**
 * The field paths of one page in field-list order: the page's own fields, the
 * texts the canvas edits, and the fields of the whole site.
 */
function pageFieldOrder(definition: SiteDefinition, pageId: string): string[] {
  return fieldsForEditorPage(
    listEditableSiteFields(definition, installedPageComponentRegistry),
    pageId,
  ).map(({ path }) => path);
}

/**
 * The texts that need a translation on one page, in the order the field list
 * shows them: the page's own texts and the texts of the whole site, which
 * show on every page. "Next missing text" walks this list.
 */
export function missingTranslationsInFieldOrder(
  definition: SiteDefinition,
  pageId: string,
  missingPaths: ReadonlySet<string>,
): string[] {
  return pageFieldOrder(definition, pageId).filter((path) =>
    missingPaths.has(path),
  );
}

/**
 * The missing text "Next missing text" goes to: the first one after `after`
 * in field-list order, else the first one on the page. `after` may be a text
 * that is no longer missing, because the owner has just translated it.
 */
export function nextMissingTranslation(
  definition: SiteDefinition,
  pageId: string,
  missingPaths: ReadonlySet<string>,
  after: string | undefined,
): string | undefined {
  const order = pageFieldOrder(definition, pageId);
  const missing = order.filter((path) => missingPaths.has(path));
  const from = after === undefined ? -1 : order.indexOf(after);
  return (
    missing.find((path) => order.indexOf(path) > from) ?? missing[0]
  );
}

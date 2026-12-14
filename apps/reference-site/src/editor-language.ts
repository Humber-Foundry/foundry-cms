import {
  listEditableSiteFields,
  pageFieldPath,
  type PageSection,
  type SiteDefinition,
  type SitePage,
} from "@humber-foundry/site-definition";

import { installedPageComponentRegistry } from "../foundry/page-components";
import { parseRecoveryEditKey } from "./content-editor-recovery";
import { fieldsForEditorPage } from "./editor-page-selection";

/**
 * The editor's rules for working in a site language (spec #291 sections 4.1,
 * 4.2 and 4.6). The language view itself, the rule that turns a change made
 * in a language back into the stored draft, and the translations a save
 * carries are in the `site-definition` package (`editorLanguageView`,
 * `applyLanguageViewChange`, `translationSaveChanges`).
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
 * The note a conflict shows when some of the texts that changed elsewhere
 * are in another language. Each language view marks only its own fields, so
 * without this note an owner in the English view would not see a French
 * conflict. A conflict in the default language alone adds no note.
 */
export function conflictNote(
  errors: Readonly<Record<string, string>>,
): string {
  const languages = [
    ...new Set(
      Object.keys(errors).flatMap((key) => {
        const { language } = parseRecoveryEditKey(key);
        return language === undefined ? [] : [language];
      }),
    ),
  ];
  return languages.length === 0
    ? ""
    : `Text you have not saved was changed elsewhere. Some of it is in ${languageList.format(languages.map(languageName))}.`;
}

/**
 * The field errors to show while the owner edits in `language`, keyed by
 * field path. An error on a translation is keyed by language and path (as
 * `recoveryEditKey` writes it), so each language view shows only its own
 * errors, under the path of the field it belongs to.
 */
export function errorsInLanguage(
  errors: Readonly<Record<string, string>>,
  language: string,
  defaultLanguage: string,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(errors).flatMap(([key, message]) => {
      const { language: keyLanguage = defaultLanguage, path } =
        parseRecoveryEditKey(key);
      return keyLanguage === language ? [[path, message]] : [];
    }),
  );
}

/**
 * The field path of a text on the canvas or in the side panel.
 *
 * The canvas names a text by its place inside the section, such as `title`,
 * `items.1.title`, or `cards.1.title` inside a registered section's props. A
 * page below the home page puts its page id in front (ADR-0017).
 *
 * A built-in section names a text by the id of the nearest thing that holds
 * it and has an id: `section_hero.title`, or `action_start.label` for the
 * hero's primary action. A registered section names a list item by its id,
 * not by its position (ADR-0059).
 */
export function inlineFieldPath(
  page: SitePage,
  section: PageSection,
  placeInSection: string,
): string {
  if (section.type !== "registered") {
    let owner = section.id;
    let rest: string[] = [];
    let value: unknown = section;
    for (const segment of placeInSection.split(".")) {
      value = childOf(value, segment);
      const id = idOf(value);
      if (id !== undefined) {
        owner = id;
        rest = [];
      } else {
        rest.push(segment);
      }
    }
    return pageFieldPath(page, [owner, ...rest].join("."));
  }
  const named: string[] = [];
  let value: unknown = section.props;
  for (const segment of placeInSection.split(".")) {
    if (Array.isArray(value)) {
      const item: unknown = value[Number(segment)];
      named.push(idOf(item) ?? segment);
      value = item;
    } else {
      named.push(segment);
      value = childOf(value, segment);
    }
  }
  return pageFieldPath(page, `${section.id}.props.${named.join(".")}`);
}

/** The `id` of an object, or `undefined` when it has no string id. */
function idOf(value: unknown): string | undefined {
  const id =
    typeof value === "object" && value !== null && "id" in value
      ? value.id
      : undefined;
  return typeof id === "string" ? id : undefined;
}

/** One property of an object or one item of a list, by its key. */
function childOf(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)[key]
    : undefined;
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

import {
  editorPageFieldPaths,
  languageName,
  pageCompositionSlotId,
  pageFieldPath,
  setSectionHiddenIn,
  type PageSection,
  type SiteDefinition,
  type SiteLanguages,
  type SitePage,
  type Translations,
} from "@humber-foundry/site-definition";

import { installedPageComponentRegistry } from "../foundry/page-components";
import { parseRecoveryEditKey } from "./content-editor-recovery";
import { recoveredBlankTextMessage } from "./refused-text-messages";

/**
 * The editor's rules for working in a site language (spec #291 sections 4.1,
 * 4.2 and 4.6). The language view itself, the rule that turns a change made
 * in a language back into the stored draft, and the translations a save
 * carries are in the `site-definition` package (`editorLanguageView`,
 * `applyLanguageViewChange`, `translationSaveChanges`).
 */

const languageList = new Intl.ListFormat("en", { type: "conjunction" });

/** The English names of some languages as one list, such as "English and French". */
export function listOfLanguageNames(tags: ReadonlyArray<string>): string {
  return languageList.format(tags.map(languageName));
}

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
    : ` Some are in ${listOfLanguageNames(languages)}.`;
}

/**
 * The sentence a recovery message adds when recovered rich texts with no
 * visible text were not saved (#516), or "" when there are none. A field
 * says it only in its own language view. So when any of the texts is in
 * another language, the sentence names every language that has one, the
 * default language too. The browser recovery record no longer holds these
 * texts, so this is the only place the Owner learns of a text in another
 * language.
 */
export function recoveredBlankTextsNote(
  blank: ReadonlyArray<Readonly<{ edit: Readonly<{ language?: string }> }>>,
  defaultLanguage: string,
): string {
  if (blank.length === 0) return "";
  const inAnotherLanguage = blank.some(({ edit }) => edit.language !== undefined);
  const languages = [
    ...new Set(blank.map(({ edit }) => edit.language ?? defaultLanguage)),
  ].sort((first, second) =>
    first === defaultLanguage ? -1 : second === defaultLanguage ? 1 : 0,
  );
  return ` ${recoveredBlankTextMessage(
    inAnotherLanguage ? listOfLanguageNames(languages) : "",
  )}`;
}

/**
 * The note a conflict shows. It says that something the owner has not saved
 * was changed elsewhere: a text, or a photo, link, choice or list (#547). The
 * status ("Out of date") and the "Reload latest" button alone do not say that
 * (#456). When some of the texts are in
 * another language, the note names it: each language view marks only its
 * own fields, so without that an owner in the English view would not see a
 * French conflict. When the sections of a page changed, the note names
 * that page from `pages`, the working draft's pages (#543).
 */
export function conflictNote(
  errors: Readonly<Record<string, string>>,
  pages: ReadonlyArray<SitePage> = [],
): string {
  const languages = [
    ...new Set(
      Object.keys(errors).flatMap((key) => {
        const { language } = parseRecoveryEditKey(key);
        return language === undefined ? [] : [language];
      }),
    ),
  ];
  const note =
    languages.length === 0
      ? "Something you have not saved was changed elsewhere."
      : `Something you have not saved was changed elsewhere. Some of it is in ${listOfLanguageNames(languages)}.`;
  // A page structure conflict is keyed by the page's slot id (#543).
  const titles = pages
    .filter((page) => errors[pageCompositionSlotId(page)] !== undefined)
    .map(({ title }) => `“${title}”`);
  if (titles.length === 0) return note;
  const which = titles.length === 1 ? "page" : "pages";
  return `${note} It is about the sections on the ${which} ${languageList.format(titles)}.`;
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
 * The field paths a page's count covers, in field-list order: the page's own
 * fields, the texts the canvas edits, and the fields of the whole site. MCP
 * and the Pages list count a page's translations from the same list. A post's
 * fields are not in it (issue #300).
 */
function pageFieldOrder(definition: SiteDefinition, pageId: string): string[] {
  return editorPageFieldPaths(definition, pageId, installedPageComponentRegistry);
}

/**
 * The text "Next missing text" (or "Next text to check") goes to: the first
 * one of `paths` after `after` in the page's field-list order, else the first
 * one. `after` may be a text that is no longer in `paths`, because the owner
 * has just translated it.
 */
export function nextMissingTranslation(
  definition: SiteDefinition,
  pageId: string,
  paths: ReadonlySet<string>,
  after: string | undefined,
): string | undefined {
  const order = pageFieldOrder(definition, pageId);
  const candidates = order.filter((path) => paths.has(path));
  const from = after === undefined ? -1 : order.indexOf(after);
  return (
    candidates.find((path) => order.indexOf(path) > from) ?? candidates[0]
  );
}

/**
 * For each field path, the languages that hold a translation of it, in the
 * order of the site's languages. The page editor uses it in the default
 * language, to say that a change will mark those translations for checking
 * (spec #291 section 4.3).
 */
export function translatedLanguagesByPath(
  definition: SiteDefinition,
): ReadonlyMap<string, ReadonlyArray<string>> {
  const found = new Map<string, string[]>();
  const owners: ReadonlyArray<Readonly<{ translations?: Translations }>> = [
    definition.site,
    ...definition.pages,
    ...definition.blog.posts,
  ];
  for (const language of definition.site.languages.available) {
    for (const owner of owners) {
      for (const path of Object.keys(owner.translations?.[language] ?? {})) {
        const languages = found.get(path) ?? [];
        if (!languages.includes(language)) languages.push(language);
        found.set(path, languages);
      }
    }
  }
  return found;
}

/**
 * The hint on a default-language text that has a translation, for example
 * "French exists for this text. It will be marked for checking."
 */
export function translationExistsHint(languages: ReadonlyArray<string>): string {
  const names = listOfLanguageNames(languages);
  return languages.length === 1
    ? `${names} exists for this text. It will be marked for checking.`
    : `${names} exist for this text. They will be marked for checking.`;
}

/**
 * The definition with one section hidden in every site language except
 * `language`. A section added while the owner edits a language that is not
 * the default starts like this, so the other languages do not publish its
 * placeholder text (decision 13).
 */
export function hideOutsideLanguage(
  definition: SiteDefinition,
  pageId: string,
  sectionId: string,
  language: string,
): SiteDefinition {
  return definition.site.languages.available.reduce(
    (result, tag) =>
      setSectionHiddenIn(result, pageId, sectionId, tag, tag !== language),
    definition,
  );
}

/**
 * Where a section is shown, when some language hides it: for example "Shown
 * in French only". `undefined` when every language shows it.
 */
export function sectionShownOnlyNote(
  section: PageSection,
  languages: SiteLanguages,
): string | undefined {
  const hidden = section.hiddenIn ?? [];
  if (hidden.length === 0) return undefined;
  const shown = languages.available.filter((tag) => !hidden.includes(tag));
  return shown.length === 0
    ? "Hidden in every language"
    : `Shown in ${listOfLanguageNames(shown)} only`;
}

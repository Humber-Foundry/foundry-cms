import {
  findPageById,
  findPageHrefReferences,
  homePage,
  homePageSlug,
  isShownInLanguage,
  pageLinkReferenceName,
  suggestPageSlug,
  translationCounts,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import { installedPageComponentRegistry } from "../foundry/page-components";
import { languageName } from "./editor-language";

import {
  editorPageHref,
  listEditorPages,
  type EditorPageSummary,
} from "./editor-page-selection";

/**
 * One link that must change before a page can be deleted.
 *
 * `name` is what the owner reads. `href` opens the screen where that link is
 * edited: the page that holds the button, or the home page for a navigation
 * item, because navigation is edited on every page.
 */
export type PageDeleteBlocker = Readonly<{
  name: string;
  href: string;
}>;

/**
 * One site language on one row of the Pages list (spec #291 section 4.1).
 * The default language has no counts: its text is the text. Another language
 * the page is shown in has the count of texts to write (missing translations)
 * and texts to check (out-of-date translations), from the page editor's own
 * count (`translationCounts`).
 */
export type PageLanguageSummary = Readonly<{
  tag: string;
  /** The English name, such as "French". */
  name: string;
  shown: boolean;
  missing?: number;
  outOfDate?: number;
}>;

/**
 * The line a page row shows for one language, for example "French: 12 to
 * write, 2 to check".
 */
export function pageLanguageCountLine(language: PageLanguageSummary): string {
  if (!language.shown) return `Not shown in ${language.name}`;
  const parts = [
    ...((language.missing ?? 0) > 0 ? [`${language.missing} to write`] : []),
    ...((language.outOfDate ?? 0) > 0 ? [`${language.outOfDate} to check`] : []),
  ];
  return `${language.name}: ${parts.length === 0 ? "all written" : parts.join(", ")}`;
}

/**
 * One row of the Pages list, with what the owner may do to it.
 *
 * `blockedBy` is empty when nothing points at the page. It is worked out on
 * the server from the draft, so the list can name the blocking links before
 * the owner presses anything. The application refuses the delete as well, so
 * this is a courtesy and never the only guard. See ADR-0033.
 */
export type PageActionSummary = EditorPageSummary &
  Readonly<{
    /** The web address without the leading slash; empty for the home page. */
    slug: string;
    /** `true` when this page is already on the live site. */
    isPublished: boolean;
    canDelete: boolean;
    blockedBy: ReadonlyArray<PageDeleteBlocker>;
    /** The name and address the Duplicate dialog opens with. */
    duplicateTitle: string;
    duplicateSlug: string;
    /**
     * Every site language, in the site's order, the default language first.
     * A one-language site has one entry and the row shows no language line.
     */
    languages: ReadonlyArray<PageLanguageSummary>;
  }>;

/**
 * Every page of the draft as a row the owner can act on.
 *
 * `workspaceUrl` is the Pages address with the workspace it already carries,
 * so each blocking link can be turned into an address that opens the right
 * page in the editor.
 */
export function listPageActions(
  definition: SiteDefinition,
  workspaceUrl: string,
  publishedDefinition?: SiteDefinition,
): PageActionSummary[] {
  const home = homePage(definition);
  const siteLanguages = definition.site.languages;
  // One count per language, read once for every row.
  const countsByLanguage = new Map(
    siteLanguages.available
      .filter((tag) => tag !== siteLanguages.default)
      .map((tag) => [
        tag,
        translationCounts(definition, tag, installedPageComponentRegistry),
      ]),
  );
  return listEditorPages(definition, publishedDefinition).map((summary) => {
    const page = findPageById(definition, summary.id)!;
    // The name comes from `pageLinkReferenceName`, the same one the refused
    // delete puts in its sentence, so the owner reads the same words here as
    // in the refusal and an MCP caller reads them too. See ADR-0033.
    const blockedBy = findPageHrefReferences(definition, summary.id).map(
      (reference) => ({
        name: pageLinkReferenceName(definition, reference),
        href: editorPageHref(workspaceUrl, reference.pageId ?? home.id),
      }),
    );
    const duplicate = suggestDuplicatePage(definition, summary.id);
    return {
      ...summary,
      slug: page.slug,
      isPublished: summary.publishedState !== "not-published",
      canDelete: !summary.isHome && blockedBy.length === 0,
      blockedBy,
      duplicateTitle: duplicate.title,
      duplicateSlug: duplicate.slug,
      languages: [
        siteLanguages.default,
        ...siteLanguages.available.filter((tag) => tag !== siteLanguages.default),
      ].map((tag): PageLanguageSummary => {
        const shown = isShownInLanguage(page, tag);
        const counts = countsByLanguage.get(tag)?.page(page.id);
        return counts === undefined || !shown
          ? { tag, name: languageName(tag), shown }
          : {
              tag,
              name: languageName(tag),
              shown,
              missing: counts.missing,
              outOfDate: counts.outOfDate,
            };
      }),
    };
  });
}

/**
 * The name and web address to offer for a copy of one page.
 *
 * The copy is named after the page it came from so the owner can see which is
 * which in the list, and its address is suggested from that name. A site that
 * already holds the suggested address gets the next free number, so pressing
 * Duplicate twice never opens a dialog the owner has to correct.
 */
export function suggestDuplicatePage(
  definition: SiteDefinition,
  pageId: string,
): Readonly<{ title: string; slug: string }> {
  const page = findPageById(definition, pageId);
  const title = `${page?.title ?? "Page"} copy`;
  const taken = new Set(
    definition.pages.map(({ slug }) => slug).filter((slug) => slug !== homePageSlug),
  );
  const base = suggestPageSlug(title);
  let slug = base;
  let next = 2;
  while (taken.has(slug)) {
    slug = `${base}-${next}`;
    next += 1;
  }
  return { title, slug };
}

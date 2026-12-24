import {
  isSiteDefinition,
  type PageSection,
  type SiteDefinition,
  type SiteHref,
  type SiteMediaOccurrence,
  type SitePage,
} from "./index";
import { requireUniqueSiteFieldPaths } from "./editable-fields";
import {
  foundationPageComponentRegistry,
  type PageComponentRegistry,
} from "./page-component-registry";
import {
  createDefaultPageSection,
  remapPageSectionNestedIds,
} from "./component-composition";
import {
  findPageById,
  homePageSlug,
  pageMediaOccurrenceId,
  pageMediaSlots,
  pageSlugMaxLength,
  reservedPageSlugs,
} from "./pages";
import { findPageHrefReferences, parseSiteHref } from "./site-href";
import { pagePath } from "./seo";
import { designContract } from "./design-tokens";
import { blogWordPageClash } from "./blog-words";
import { languageName } from "./language-settings";
import {
  isShownInLanguage,
  pageSlugInLanguage,
  usesLanguageAddresses,
  withSectionHiddenIn,
} from "./languages";

/**
 * Why a page operation was refused.
 *
 * `code` is the stable word a program reads. `fields` holds the sentence a site
 * owner reads, one per thing that was wrong, keyed by the field it belongs to.
 * Both travel together so the dashboard and the MCP page tools (#161) refuse
 * for the same reason in the same words.
 */
export class PageLifecycleError extends Error {
  readonly code: PageLifecycleErrorCode;
  readonly fields: Readonly<Record<string, string>>;
  /**
   * The links that still point at the page a delete was refused for. Empty for
   * every other refusal. The dashboard names these and offers to open them.
   */
  readonly references: ReadonlyArray<PageLinkReference>;

  constructor(
    code: PageLifecycleErrorCode,
    fields: Readonly<Record<string, string>>,
    references: ReadonlyArray<PageLinkReference> = [],
  ) {
    super(code);
    this.name = "PageLifecycleError";
    this.code = code;
    this.fields = fields;
    this.references = references;
  }
}

export type PageLifecycleErrorCode =
  | "page_not_found"
  | "page_id_taken"
  | "page_id_reserved"
  | "page_slug_refused"
  | "page_title_refused"
  | "page_starting_layout_unknown"
  | "page_is_home"
  | "page_still_linked"
  | "page_section_not_found"
  | "page_section_type_unknown"
  | "page_section_position_invalid"
  | "page_section_variant_unknown"
  | "page_section_language_unknown"
  | "page_language_unknown"
  | "schema_invalid";

/** One link that still points at a page, named the way its owner reads it. */
export type PageLinkReference = Readonly<{
  location: "navigation" | "page";
  label: string;
  pageId?: string;
}>;

/**
 * The first part of every page id this product mints.
 *
 * The prefix does two jobs. It marks an id as minted rather than hand-written,
 * and it makes the id `home` impossible: `home` has no prefix, so no minted id
 * can ever equal it. Two pages that both claimed the section slot
 * `slot_home_sections` would leave the editor with no single right page to
 * write to. See ADR-0032.
 */
export const mintedPageIdPrefix = "page_";

/**
 * How many hexadecimal characters of the digest a minted page id carries.
 *
 * Twenty characters is eighty bits. A page id is part of every field path of
 * its page, of its section slot id and of its published rich-text file names,
 * so a shorter id keeps those readable, and eighty random bits are far more
 * than a site with a handful of pages ever needs to stay unique.
 */
export const mintedPageIdDigestLength = 20;

/**
 * A page id built from a digest.
 *
 * The caller hashes something that is unique to the one request that mints the
 * page — its idempotency key — so retrying that exact request mints the same
 * id and never a second page. The id is never built from the title or the
 * slug, because both of those change and a page id never does. See ADR-0016.
 */
export function mintedPageId(digestHex: string): string {
  const body = digestHex.slice(0, mintedPageIdDigestLength);
  if (!/^[0-9a-f]+$/u.test(body) || body.length < mintedPageIdDigestLength) {
    throw new TypeError("page_id_digest_invalid");
  }
  return `${mintedPageIdPrefix}${body}`;
}

/** Whether this id has the shape `mintedPageId` produces. */
export function isMintedPageId(value: string): boolean {
  return new RegExp(
    `^${mintedPageIdPrefix}[0-9a-f]{${mintedPageIdDigestLength}}$`,
    "u",
  ).test(value);
}

/**
 * The web address to offer for a page with this name.
 *
 * The owner may change it. This only saves them typing: it lowercases the
 * name, drops accents and punctuation, and joins the remaining words with
 * single hyphens. A name with nothing usable in it, such as a name written
 * entirely in punctuation, falls back to `page`.
 */
export function suggestPageSlug(title: string): string {
  const words = title
    .normalize("NFKD")
    .replace(/[̀-ͯ]/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
  if (words === "") {
    return "page";
  }
  if (words.length <= pageSlugMaxLength) {
    return words;
  }
  const cut = words.slice(0, pageSlugMaxLength);
  const lastHyphen = cut.lastIndexOf("-");
  return (lastHyphen > 0 ? cut.slice(0, lastHyphen) : cut).replace(
    /-+$/u,
    "",
  );
}

const pageSlugShape = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;

/**
 * Why this web address cannot be used, or `null` when it can.
 *
 * `pageId` names the page the address is for, or `null` when the page does not
 * exist yet. This is the one place the page address rules are written as
 * sentences. The editable "Web address" field, the create operation and the
 * rename operation all read them, so an owner reads the same refusal wherever
 * they type the address.
 *
 * It is the rules for the value alone (`pageSlugValueRefusal`), then the
 * rules that compare it with the rest of the site (`pageSlugSiteRefusal`).
 */
export function pageSlugRefusal(
  definition: SiteDefinition,
  slug: string,
  pageId: string | null,
): string | null {
  return (
    pageSlugValueRefusal(definition, slug, pageId) ??
    pageSlugSiteRefusal(definition, slug, pageId)
  );
}

/**
 * Why this web address cannot be used by its value alone, or `null` when it
 * can: the home page, the length, the shape and the reserved words (#525).
 * A field checks these on each edit, in any order of edits.
 */
export function pageSlugValueRefusal(
  definition: SiteDefinition,
  slug: string,
  pageId: string | null,
): string | null {
  const existing = pageId === null ? undefined : findPageById(definition, pageId);
  const isHomePage = existing !== undefined && existing.slug === homePageSlug;
  if (isHomePage && slug !== homePageSlug) {
    return "The home page always sits at the top of the site, so its web address cannot change.";
  }
  if (!isHomePage && slug === homePageSlug) {
    return "Only the home page can sit at the top of the site. Give this page a web address.";
  }
  if (isHomePage) {
    return null;
  }
  if (slug.length > pageSlugMaxLength) {
    return `Use at most ${pageSlugMaxLength} characters.`;
  }
  if (!pageSlugShape.test(slug)) {
    return "Use lowercase letters, numbers and single hyphens, like about-us.";
  }
  if ((reservedPageSlugs as ReadonlyArray<string>).includes(slug)) {
    return `The site already uses /${slug} for something else. Choose another web address.`;
  }
  return null;
}

/**
 * Why this web address cannot be used beside the rest of the site, or
 * `null` when it can (#525): another page at the same address, the blog's
 * word, or a language tag. Each page's address is read from `definition` in
 * each language, and the page itself is left out. So the answer is right on
 * a draft that already holds the edit, and on a stored draft for a page that
 * does not exist yet.
 *
 * `language` is the language of the edit. An address in another language
 * than the default is compared with that language's addresses. A
 * default-language address is compared with the default addresses, and with
 * each other language in which the page has no address of its own, because
 * there the page uses the default address.
 *
 * A save judges these rules on its draft with every edit of the batch, so
 * two pages can swap addresses in one save.
 */
export function pageSlugSiteRefusal(
  definition: SiteDefinition,
  slug: string,
  pageId: string | null,
  language?: string,
): string | null {
  if (slug === homePageSlug) return null;
  const { languages } = definition.site;
  const page = pageId === null ? undefined : findPageById(definition, pageId);
  const editLanguage = language ?? languages.default;
  const compared =
    editLanguage !== languages.default
      ? [editLanguage]
      : languages.available.filter(
          (other) =>
            other === languages.default ||
            page === undefined ||
            page.translations?.[other]?.[`${page.id}.slug`] === undefined,
        );
  const inLanguage = (other: string) =>
    other === languages.default ? "" : ` in ${languageName(other)}`;
  if (
    usesLanguageAddresses(definition) &&
    languages.available.some((tag) => tag.toLowerCase() === slug)
  ) {
    return `The site already uses /${slug} for a language. Choose another web address.`;
  }
  const blogClash = blogWordPageClash(definition, (other) =>
    compared.includes(other) &&
    (page === undefined || isShownInLanguage(page, other))
      ? new Set([slug])
      : new Set(),
  );
  if (blogClash !== null) {
    return `The blog already uses /${slug} in ${languageName(blogClash.language)}. Choose another web address.`;
  }
  for (const other of compared) {
    const taken = definition.pages.some(
      (candidate) =>
        candidate.id !== pageId &&
        pageSlugInLanguage(definition, candidate, other) === slug,
    );
    if (taken) return `Another page already sits at /${slug}${inLanguage(other)}.`;
  }
  return null;
}

/** Why this page name cannot be used, or `null` when it can. */
export function pageTitleRefusal(title: string): string | null {
  return title.trim() === "" ? "Give this page a name." : null;
}

/**
 * A starting point a new page can be built from.
 *
 * `components` names registered sections only, so a starting point can never
 * put a section on a page that the editor cannot then edit or the renderer
 * cannot draw. `label` and `description` are the words the owner reads.
 */
export type PageStartingLayout = Readonly<{
  id: string;
  label: string;
  description: string;
  components: ReadonlyArray<string>;
}>;

/**
 * The starting points a new page may be built from.
 *
 * Only MCP `foundry.page.create` offers these now. The dashboard has no
 * control that adds a page. See ADR-0041.
 *
 * Three is enough to be useful without becoming a catalogue the owner has to
 * read. Every layout below is built from foundation sections that are already
 * registered, so nothing here needs its own renderer.
 */
export const pageStartingLayouts: ReadonlyArray<PageStartingLayout> =
  Object.freeze([
    Object.freeze({
      id: "blank",
      label: "Blank",
      description: "An empty page. You add the sections yourself.",
      components: Object.freeze([]),
    }),
    Object.freeze({
      id: "introduction",
      label: "Introduction",
      description: "An opening banner, then a place to ask for the next step.",
      components: Object.freeze(["hero", "callToAction"]),
    }),
    Object.freeze({
      id: "what_you_offer",
      label: "What you offer",
      description:
        "An opening banner, a list of what you do, then a place to ask for the next step.",
      components: Object.freeze(["hero", "services", "callToAction"]),
    }),
  ]);

/** The starting point with this id, or `undefined` when there is no such one. */
export function findPageStartingLayout(
  id: string,
): PageStartingLayout | undefined {
  return pageStartingLayouts.find((layout) => layout.id === id);
}

/**
 * Turn a registered component name into the readable part of a section id.
 *
 * `callToAction` becomes `call_to_action`, so a section id reads as words and
 * still matches the identifier shape the schema requires.
 */
function sectionIdWord(componentKey: string): string {
  const word = componentKey
    .replace(/([a-z0-9])([A-Z])/gu, "$1_$2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "_")
    .replace(/^_+|_+$/gu, "");
  return word === "" ? "section" : word;
}

/**
 * A section id for one page, built from that page's own id.
 *
 * Every section id starts with the page id. `taken` holds every section id
 * already on the site (`siteSectionIds`) and every id given out so far, so two
 * sections of the same kind get `..._hero` and `..._hero_2`, and no id is the
 * same as a section id on another page. A section id is unique across the
 * whole site (ADR-0072).
 */
export function freshSectionId(
  pageId: string,
  componentKey: string,
  taken: Set<string>,
): string {
  const base = `${pageId}_${sectionIdWord(componentKey)}`;
  let candidate = base;
  let suffix = 2;
  while (taken.has(candidate)) {
    candidate = `${base}_${suffix}`;
    suffix += 1;
  }
  taken.add(candidate);
  return candidate;
}

/**
 * The stored id of a section the visual editor made: "Add section", a Puck
 * duplicate, or a section dragged in from the Puck drawer.
 *
 * `candidate` is the id the editor sent. An id that is already a well-formed
 * section id is kept as it is. Any other id, such as Puck's own
 * `hero-<uuid>`, becomes the page id, the section kind and the candidate's
 * letters and digits. The result depends only on its inputs: Puck keeps its
 * own id until the page reloads and sends it again on every change, so a rule
 * that counted the ids already taken would give a new id on every save and cut
 * the section off from its field paths and translations (ADR-0072).
 *
 * Returns `null` when the candidate has no letter or digit to keep.
 */
export function editorSectionId(
  pageId: string,
  componentKey: string,
  candidate: unknown,
): string | null {
  if (typeof candidate === "string" && sectionIdPattern.test(candidate)) {
    return candidate;
  }
  const suffix =
    typeof candidate === "string"
      ? candidate
          .toLowerCase()
          .replace(/[^a-z0-9]+/gu, "_")
          .replace(/^_+|_+$/gu, "")
      : "";
  return suffix === ""
    ? null
    : `${pageId}_${sectionIdWord(componentKey)}_${suffix}`;
}

// The same pattern as `$defs.id` in the Site Definition schema (index.ts) and
// the id check of `applyPageComposition`. Change one and change the others.
const sectionIdPattern = /^[a-z][a-z0-9_]*$/u;

/**
 * The id "Add section" in the visual editor gives a new section: the page id,
 * the section kind and a random part. The random part keeps it free without
 * the browser reading every other page, and the page id in front keeps it
 * apart from every other page's ids (ADR-0072).
 */
export function newEditorSectionId(
  pageId: string,
  componentKey: string,
): string {
  return `${pageId}_${sectionIdWord(componentKey)}_${crypto
    .randomUUID()
    .replaceAll("-", "")}`;
}

/**
 * Every section id the site already holds, on every page.
 *
 * A page operation seeds `freshSectionId` with this set, so an id it makes is
 * free across the whole site and not only on its own page (ADR-0072). The page
 * prefix alone does not ensure that: a hand-written section id on another page
 * can be the same text.
 */
function siteSectionIds(definition: SiteDefinition): Set<string> {
  return new Set(
    definition.pages.flatMap(({ sections }) => sections.map(({ id }) => id)),
  );
}

/**
 * The page a `create` builds, before it is added to the definition.
 *
 * The sections are scaffolded one at a time against the page as it stands so
 * far, because a default section may link to a section already on the page.
 * See ADR-0032.
 */
function buildStartingSections(
  definition: SiteDefinition,
  page: SitePage,
  layout: PageStartingLayout,
  registry: PageComponentRegistry,
): ReadonlyArray<PageSection> {
  const taken = siteSectionIds(definition);
  let built: SitePage = page;
  for (const componentKey of layout.components) {
    if (!Object.hasOwn(registry.components, componentKey)) {
      throw new PageLifecycleError("page_starting_layout_unknown", {
        startingLayout: "That starting point is not available.",
      });
    }
    const section = createDefaultPageSection(
      componentKey,
      freshSectionId(page.id, componentKey, taken),
      { definition, page: built },
      registry,
    );
    built = { ...built, sections: [...built.sections, section] };
  }
  return built.sections;
}

function emptySeo() {
  return { title: "", description: "", keywords: [], shareImage: null };
}

function requireValid(
  definition: SiteDefinition,
  isDefinition: (value: unknown) => value is SiteDefinition,
  registry?: PageComponentRegistry,
): SiteDefinition {
  // A duplicate field path is refused with its name (ADR-0056 section 9).
  // The registry adds the field paths of installation-registered sections.
  requireUniqueSiteFieldPaths(definition, registry);
  if (!isDefinition(definition)) {
    throw new PageLifecycleError("schema_invalid", {
      page: "This page does not match the current Site Definition.",
    });
  }
  return definition;
}

function requirePageId(definition: SiteDefinition, pageId: string): void {
  if (pageId === "home" || !isMintedPageId(pageId)) {
    // `home` would collide with the home page's own section slot, and a page
    // id this product did not mint has no guarantee of being free. See
    // ADR-0032.
    throw new PageLifecycleError("page_id_reserved", {
      pageId: "That page identifier cannot be used.",
    });
  }
  if (findPageById(definition, pageId) !== undefined) {
    throw new PageLifecycleError("page_id_taken", {
      pageId: "That page identifier is already in use.",
    });
  }
}

export type CreatePageInput = Readonly<{
  pageId: string;
  title: string;
  slug: string;
  startingLayout: string;
  /** The languages the page is shown in. Absent means every site language. */
  languages?: ReadonlyArray<string>;
}>;

/**
 * The `languages` a new page or a copy stores. Each one must be a site
 * language, and a language may be named once. Absent stays absent, which
 * means every site language (ADR-0056).
 */
function pageLanguages(
  definition: SiteDefinition,
  languages: ReadonlyArray<string> | undefined,
): Readonly<{ languages?: ReadonlyArray<string> }> {
  if (languages === undefined) return {};
  const { available } = definition.site.languages;
  if (
    languages.length === 0 ||
    new Set(languages).size !== languages.length ||
    languages.some((language) => !available.includes(language))
  ) {
    throw new PageLifecycleError("page_language_unknown", {
      languages: "Name one or more of this site's languages, each once.",
    });
  }
  return { languages: [...languages] };
}

/**
 * The same definition with one new page added at the end of the page list.
 *
 * The new page is never the home page: `pageSlugRefusal` refuses the root slug
 * for any page that is not already the home page, so creating a page can never
 * make a site with two home pages or move the home page role. Making another
 * page the home page is not part of this operation; see ADR-0033.
 */
export function addPageToDefinition(
  definition: SiteDefinition,
  input: CreatePageInput,
  isDefinition: (value: unknown) => value is SiteDefinition = isSiteDefinition,
  registry: PageComponentRegistry = foundationPageComponentRegistry,
): SiteDefinition {
  requirePageId(definition, input.pageId);
  const titleRefusal = pageTitleRefusal(input.title);
  if (titleRefusal !== null) {
    throw new PageLifecycleError("page_title_refused", { title: titleRefusal });
  }
  const slugRefusal = pageSlugRefusal(definition, input.slug, null);
  if (slugRefusal !== null) {
    throw new PageLifecycleError("page_slug_refused", { slug: slugRefusal });
  }
  const layout = findPageStartingLayout(input.startingLayout);
  if (layout === undefined) {
    throw new PageLifecycleError("page_starting_layout_unknown", {
      startingLayout: "Choose one of the starting points offered.",
    });
  }
  const bare: SitePage = {
    id: input.pageId,
    slug: input.slug,
    title: input.title.trim(),
    seo: emptySeo(),
    sections: [],
    ...pageLanguages(definition, input.languages),
  };
  const page: SitePage = {
    ...bare,
    sections: buildStartingSections(definition, bare, layout, registry),
  };
  return requireValid(
    { ...definition, pages: [...definition.pages, page] },
    isDefinition,
    registry,
  );
}

/**
 * Copy one link from a duplicated section onto the copy's own page.
 *
 * A link to a section of the page being copied must follow the copy, or the
 * button on the new page would send a visitor to the old page. Both
 * stored forms are handled: the bare `#section` shorthand, which always means
 * the home page, and `page:<pageId>#<section>`. Every other link — an email
 * address, the blog, another page — is copied exactly as it was. See ADR-0022.
 */
function copyHref(
  href: SiteHref,
  sourcePage: SitePage,
  newPageId: string,
  sectionIdsBySource: ReadonlyMap<string, string>,
): SiteHref {
  const parsed = parseSiteHref(href);
  if (parsed.kind === "anchor") {
    const copied = sectionIdsBySource.get(parsed.anchor);
    return copied === undefined || sourcePage.slug !== homePageSlug
      ? href
      : (`page:${newPageId}#${copied}` as SiteHref);
  }
  if (parsed.kind === "page" && parsed.pageId === sourcePage.id) {
    if (parsed.anchor === null) {
      return `page:${newPageId}` as SiteHref;
    }
    const copied = sectionIdsBySource.get(parsed.anchor);
    return copied === undefined
      ? (`page:${newPageId}` as SiteHref)
      : (`page:${newPageId}#${copied}` as SiteHref);
  }
  return href;
}

function copySectionLinks(
  section: PageSection,
  sourcePage: SitePage,
  newPageId: string,
  sectionIdsBySource: ReadonlyMap<string, string>,
): PageSection {
  const rewrite = (href: SiteHref) =>
    copyHref(href, sourcePage, newPageId, sectionIdsBySource);
  if (section.type === "hero") {
    return {
      ...section,
      primaryAction: {
        ...section.primaryAction,
        href: rewrite(section.primaryAction.href),
      },
      secondaryAction: {
        ...section.secondaryAction,
        href: rewrite(section.secondaryAction.href),
      },
    };
  }
  if (section.type === "callToAction") {
    return {
      ...section,
      action: { ...section.action, href: rewrite(section.action.href) },
    };
  }
  return section;
}

/**
 * The photos of the copied page, pointing at the same stored pictures.
 *
 * A copy shares its pictures with the page it came from: only the occurrence
 * id changes, because an occurrence id names the page that holds it. Nothing
 * is uploaded again, and deleting either page leaves the other's photo alone.
 * See ADR-0026.
 */
function copyMedia(
  sourcePage: SitePage,
  newPage: SitePage,
): ReadonlyArray<SiteMediaOccurrence> {
  const slotOfOccurrence = new Map(
    pageMediaSlots.map((slot) => [
      pageMediaOccurrenceId(sourcePage, slot),
      slot,
    ]),
  );
  return (sourcePage.media ?? []).flatMap((occurrence) => {
    const slot = slotOfOccurrence.get(occurrence.occurrenceId);
    return slot === undefined
      ? []
      : [
          {
            ...occurrence,
            occurrenceId: pageMediaOccurrenceId(newPage, slot),
          },
        ];
  });
}

export type DuplicatePageInput = Readonly<{
  sourcePageId: string;
  pageId: string;
  title: string;
  slug: string;
  /**
   * The languages the copy is shown in. Absent keeps the languages of the
   * page it came from.
   */
  languages?: ReadonlyArray<string>;
}>;

/**
 * The same definition with a copy of one page added after it.
 *
 * The copy gets a new page id and a fresh id for every section it holds, so no
 * two pages ever share a section id or a field path. Its words, its design
 * choices and its photos are the same: a photo is copied by reference, so the
 * two pages show the same stored picture. Its SEO block is copied too, because
 * an owner who duplicates a page expects the copy to read the same.
 */
export function duplicatePageInDefinition(
  definition: SiteDefinition,
  input: DuplicatePageInput,
  isDefinition: (value: unknown) => value is SiteDefinition = isSiteDefinition,
  registry: PageComponentRegistry = foundationPageComponentRegistry,
): SiteDefinition {
  const source = findPageById(definition, input.sourcePageId);
  if (source === undefined) {
    throw new PageLifecycleError("page_not_found", {
      pageId: "That page is not in this draft any more.",
    });
  }
  requirePageId(definition, input.pageId);
  const titleRefusal = pageTitleRefusal(input.title);
  if (titleRefusal !== null) {
    throw new PageLifecycleError("page_title_refused", { title: titleRefusal });
  }
  const slugRefusal = pageSlugRefusal(definition, input.slug, null);
  if (slugRefusal !== null) {
    throw new PageLifecycleError("page_slug_refused", { slug: slugRefusal });
  }
  const taken = siteSectionIds(definition);
  const sectionIdsBySource = new Map(
    source.sections.map((section) => [
      section.id,
      freshSectionId(input.pageId, registry.keyFor(section), taken),
    ]),
  );
  const sections = source.sections.map((section) =>
    remapPageSectionNestedIds(
      copySectionLinks(
        { ...section, id: sectionIdsBySource.get(section.id)! },
        source,
        input.pageId,
        sectionIdsBySource,
      ),
    ),
  );
  // The copy takes no translation: its sections have new ids, so a
  // translation of the source would name fields the copy does not have
  // (ADR-0056 "Consequences").
  const copy: SitePage = {
    id: input.pageId,
    slug: input.slug,
    title: input.title.trim(),
    seo: structuredClone(source.seo),
    sections: structuredClone(sections) as PageSection[],
    ...pageLanguages(definition, input.languages ?? source.languages),
  };
  const media = copyMedia(source, copy);
  const withMedia: SitePage =
    media.length === 0 ? copy : { ...copy, media };
  const sourceIndex = definition.pages.findIndex(
    ({ id }) => id === source.id,
  );
  const pages = [...definition.pages];
  pages.splice(sourceIndex + 1, 0, withMedia);
  return requireValid({ ...definition, pages }, isDefinition, registry);
}

/**
 * The same definition without one page.
 *
 * Two things refuse a delete. The home page cannot go, because every site
 * serves something at the top. A page that a navigation item or a button still
 * links to cannot go either, because the link would be left pointing at
 * nothing; the refusal names each link so the owner can open it and change it
 * first. See ADR-0022.
 *
 * A delete is a draft change like any other. It becomes a new revision, it
 * appears in the review summary, and publishing it is a separate act. An
 * earlier published revision still holds the page.
 */
export function removePageFromDefinition(
  definition: SiteDefinition,
  pageId: string,
  isDefinition: (value: unknown) => value is SiteDefinition = isSiteDefinition,
): SiteDefinition {
  const page = findPageById(definition, pageId);
  if (page === undefined) {
    throw new PageLifecycleError("page_not_found", {
      pageId: "That page is not in this draft any more.",
    });
  }
  if (page.slug === homePageSlug) {
    throw new PageLifecycleError("page_is_home", {
      pageId: "The home page cannot be deleted. Every site needs a home page.",
    });
  }
  const references = findPageHrefReferences(definition, pageId);
  if (references.length > 0) {
    throw new PageLifecycleError(
      "page_still_linked",
      { pageId: pageDeleteBlockedMessage(definition, page, references) },
      references,
    );
  }
  return requireValid(
    {
      ...definition,
      pages: definition.pages.filter(({ id }) => id !== pageId),
    },
    isDefinition,
  );
}

/**
 * What one blocking link is called wherever it is shown.
 *
 * A navigation item is site-wide, so it is named after the Navigation group. A
 * button is named after the page it sits on. This is the only place those
 * names are written: the refusal sentence below and the Pages list both read
 * them from here, so an owner and an MCP caller read the same words. See
 * ADR-0033.
 */
export function pageLinkReferenceName(
  definition: SiteDefinition,
  reference: PageLinkReference,
): string {
  if (reference.location === "navigation") {
    return `Navigation — ${reference.label}`;
  }
  const host =
    reference.pageId === undefined
      ? undefined
      : findPageById(definition, reference.pageId);
  return `${host?.title ?? "Another page"} — ${reference.label}`;
}

/**
 * The sentence shown when a delete is refused because links still point at the
 * page. It names every link, so the owner knows exactly what to change.
 */
export function pageDeleteBlockedMessage(
  definition: SiteDefinition,
  page: SitePage,
  references: ReadonlyArray<PageLinkReference>,
): string {
  const names = references.map((reference) =>
    pageLinkReferenceName(definition, reference),
  );
  return `${page.title} at ${pagePath(page)} is still linked from: ${names.join(", ")}. Change those links first, then delete the page.`;
}

/**
 * One change to the sections of one page.
 *
 * The five operations are the whole vocabulary: put a registered section on
 * the page, take one off, move one, copy one, and choose the section style a
 * section is drawn in. There is no operation that writes a section's words,
 * because a section's words are editable fields and are written the same way
 * every other field is.
 *
 * `position` is a place in the section list as it stands at that step, counted
 * from zero. Operations are carried out in the order they are given, so a
 * caller can add a section and then move it in one request.
 */
export type PageSectionOperation =
  | Readonly<{
      op: "add";
      sectionType: string;
      position: number;
      variant?: string;
    }>
  | Readonly<{ op: "remove"; sectionId: string }>
  | Readonly<{ op: "move"; sectionId: string; position: number }>
  | Readonly<{ op: "duplicate"; sectionId: string }>
  | Readonly<{ op: "set_variant"; sectionId: string; variant: string }>
  /**
   * Show or hide one section in one site language. The layout is shared, so
   * a section hidden in French stays in every other language (spec #291
   * section 4.5).
   */
  | Readonly<{ op: "show_in"; sectionId: string; language: string }>
  | Readonly<{ op: "hide_in"; sectionId: string; language: string }>;

/**
 * What one page will hold after a restructure, and which of the sections it
 * already held were given a different section style.
 *
 * They are answered as two separate fields because two different checks write
 * them. The section list is a structure change, which the page composition
 * boundary checks. A style on a section the page already held is a design
 * value, which that section's own editable field checks. See ADR-0035.
 */
export type PageRestructurePlan = Readonly<{
  sections: ReadonlyArray<PageSection>;
  variantChanges: Readonly<Record<string, string>>;
}>;

/**
 * The section styles this kind of section offers. A section the installation
 * registers itself has none, because a style is chosen from the design
 * contract and that contract covers the foundation sections only.
 */
function sectionVariantValues(
  section: PageSection,
): ReadonlyArray<string> {
  return section.type === "registered"
    ? []
    : designContract.variants[section.type].values;
}

function withSectionVariant(
  section: PageSection,
  variant: string,
): PageSection {
  if (!sectionVariantValues(section).includes(variant)) {
    throw new PageLifecycleError("page_section_variant_unknown", {
      variant: "That section style is not offered for this kind of section.",
    });
  }
  return { ...section, variant } as PageSection;
}

/**
 * The definition with one page shown in `languages` (spec #291 section 4.5,
 * "This page in: English, French"). The list is stored in the site's order.
 * A list of every site language is stored as no list, because "every
 * language" has one stored form (ADR-0056 section 5).
 *
 * The home page is shown in every language, because each language needs a
 * home page at `/<lang>/` (ADR-0056 section 4), so a shorter list for it is
 * refused.
 */
export function setPageLanguages(
  definition: SiteDefinition,
  pageId: string,
  languages: ReadonlyArray<string>,
): SiteDefinition {
  const page = definition.pages.find(({ id }) => id === pageId);
  if (page === undefined) {
    throw new PageLifecycleError("page_not_found", {
      pageId: "That page is not in this draft any more.",
    });
  }
  pageLanguages(definition, languages);
  const { available } = definition.site.languages;
  const ordered = available.filter((tag) => languages.includes(tag));
  if (page.slug === homePageSlug && ordered.length !== available.length) {
    throw new PageLifecycleError("page_is_home", {
      languages: "The home page is shown in every language.",
    });
  }
  const { languages: _previous, ...rest } = page;
  const next: SitePage =
    ordered.length === available.length ? rest : { ...rest, languages: ordered };
  return {
    ...definition,
    pages: definition.pages.map((candidate) =>
      candidate.id === pageId ? next : candidate,
    ),
  };
}

/**
 * The sections one page will hold after a list of operations, without writing
 * anything.
 *
 * This is the one place the section operations are written. It builds a new
 * section only through `createDefaultPageSection` and copies one only through
 * `remapPageSectionNestedIds`, so a section this plan produces is the same
 * section the visual editor produces. Whether the result is allowed is decided
 * afterwards by `applyPageComposition`, which is the boundary the dashboard
 * goes through as well; nothing here repeats one of its rules.
 *
 * A new section is scaffolded against the page as it stands before the whole
 * request, which is the page `applyPageComposition` compares the scaffold
 * against.
 */
export function planPageSectionRestructure(
  definition: SiteDefinition,
  page: SitePage,
  operations: ReadonlyArray<PageSectionOperation>,
  registry: PageComponentRegistry = foundationPageComponentRegistry,
): PageRestructurePlan {
  const taken = siteSectionIds(definition);
  for (const { id } of page.sections) taken.add(id);
  const sections: PageSection[] = [...page.sections];
  const indexOf = (sectionId: string): number => {
    const index = sections.findIndex(({ id }) => id === sectionId);
    if (index < 0) {
      throw new PageLifecycleError("page_section_not_found", {
        sectionId: "That section is not on this page.",
      });
    }
    return index;
  };
  const requirePosition = (position: number, highest: number): void => {
    if (
      !Number.isSafeInteger(position) ||
      position < 0 ||
      position > highest
    ) {
      throw new PageLifecycleError("page_section_position_invalid", {
        position: `Give a position between 0 and ${Math.max(highest, 0)}.`,
      });
    }
  };
  for (const operation of operations) {
    if (operation.op === "add") {
      if (!Object.hasOwn(registry.components, operation.sectionType)) {
        throw new PageLifecycleError("page_section_type_unknown", {
          sectionType: "That kind of section is not registered for this site.",
        });
      }
      requirePosition(operation.position, sections.length);
      const built = createDefaultPageSection(
        operation.sectionType,
        freshSectionId(page.id, operation.sectionType, taken),
        { definition, page },
        registry,
      );
      sections.splice(
        operation.position,
        0,
        operation.variant === undefined
          ? built
          : withSectionVariant(built, operation.variant),
      );
      continue;
    }
    if (operation.op === "remove") {
      sections.splice(indexOf(operation.sectionId), 1);
      continue;
    }
    if (operation.op === "move") {
      const index = indexOf(operation.sectionId);
      requirePosition(operation.position, sections.length - 1);
      const [moved] = sections.splice(index, 1);
      sections.splice(operation.position, 0, moved!);
      continue;
    }
    if (operation.op === "duplicate") {
      // The copy goes straight after the section it came from, the same way a
      // duplicated page goes straight after the page it came from.
      const index = indexOf(operation.sectionId);
      const source = sections[index]!;
      const copy = remapPageSectionNestedIds({
        ...structuredClone(source),
        id: freshSectionId(page.id, registry.keyFor(source), taken),
      });
      sections.splice(index + 1, 0, copy);
      continue;
    }
    if (operation.op === "show_in" || operation.op === "hide_in") {
      if (!definition.site.languages.available.includes(operation.language)) {
        throw new PageLifecycleError("page_section_language_unknown", {
          language: "This site has no such language.",
        });
      }
      const index = indexOf(operation.sectionId);
      sections[index] = withSectionHiddenIn(
        sections[index]!,
        operation.op === "hide_in",
        operation.language,
      );
      continue;
    }
    const index = indexOf(operation.sectionId);
    sections[index] = withSectionVariant(
      sections[index]!,
      operation.variant,
    );
  }
  // A variant on a section the page already held is a design value of a record
  // both revisions hold, so it is written as an edit to that section's own
  // field rather than through the composition. A section this request added
  // carries its variant in the composition, because there is nothing to
  // compare it with. See ADR-0035.
  const existingById = new Map(
    page.sections.map((section) => [section.id, section]),
  );
  const variantChanges: Record<string, string> = {};
  for (const section of sections) {
    const existing = existingById.get(section.id);
    if (
      existing === undefined ||
      existing.type === "registered" ||
      section.type === "registered" ||
      existing.variant === section.variant
    ) {
      continue;
    }
    variantChanges[section.id] = section.variant;
  }
  return Object.freeze({
    sections: Object.freeze(sections),
    variantChanges: Object.freeze(variantChanges),
  });
}

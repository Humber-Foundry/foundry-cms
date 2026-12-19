export const projectedRichTextVersion = "1.0.0";
export const projectedSiteDefinitionVersion = "1.8.0";

const projectedSupportedStoredVersions = Object.freeze([
  "1.0.0",
  "1.1.0",
  "1.2.0",
  "1.3.0",
  "1.4.0",
  "1.5.0",
  "1.6.0",
  "1.7.0",
]);

/**
 * The slug of the home page.
 *
 * This is a second copy of `homePageSlug` in pages.ts, because this file is
 * plain JavaScript and cannot import TypeScript. It is exported so a test can
 * pin the two values equal.
 */
export const projectedHomePageSlug = "";

/**
 * The slugs a page may not take, in sorted order.
 *
 * Most are the first path segment of a route the installation already
 * serves: the preview routes, the HTTP API, the blog, the dashboard and the
 * newsletter. A page with one of these slugs could never be reached, because
 * the fixed route wins. Two are static files (#314, ADR-0056): with the home
 * page served as `index.html`, `/index` redirects to `/`, and `/404` serves
 * the site's not-found page, `404.html`.
 *
 * This is the one list. `reservedPageSlugs` in pages.ts is this value, so the
 * JSON Schema, the page lifecycle and every projection step read the same
 * words. A site language tag may not be one of them either (ADR-0056).
 *
 * The 1.8.0 projection refuses a stored page that has one of these slugs, with
 * a `ReservedPageSlugError` that names the page. A slug added here later must
 * ship in the same schema step.
 */
export const projectedReservedPageSlugs = Object.freeze([
  "404",
  "__foundry",
  "api",
  "blog",
  "dash",
  "index",
  "newsletter",
]);

/**
 * The 1.8.0 upgrade refuses a stored page whose web address is reserved. The
 * message names the page and tells the owner what to do.
 */
export class ReservedPageSlugError extends TypeError {
  constructor(page) {
    super(
      `"${page.title}" (${page.id}) uses the web address /${page.slug}, which the site keeps for itself from Site Definition 1.8.0. Give the page another web address, then upgrade again.`,
    );
    this.name = "ReservedPageSlugError";
    this.code = "site_page_slug_reserved";
    this.pageId = page.id;
    this.slug = page.slug;
  }
}

/**
 * The language settings every site stored before 1.8.0 gets: one language,
 * `en`, and today's addresses.
 *
 * Every site rendered `<html lang="en">` before 1.8.0, so `en` keeps the
 * output the same. The value is fixed. A projection must give the same result
 * for a D1 revision row and a published file in every runtime, so it never
 * reads the environment. See spec #291 section 2.5 and ADR-0052.
 */
export const projectedSingleLanguageSite = Object.freeze({
  default: "en",
  available: Object.freeze(["en"]),
  addressMode: "single",
});

const projectedDefaultSiteDesign = Object.freeze({
  typography: Object.freeze({ heading: "editorial", body: "modern" }),
  colour: Object.freeze({ accent: "moss", neutral: "warm" }),
  spacing: Object.freeze({ section: "relaxed" }),
  layout: Object.freeze({ contentWidth: "standard" }),
});

const projectedDefaultComponentVariants = Object.freeze({
  hero: "editorial",
  services: "list",
  proof: "panel",
  callToAction: "moss",
});

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The pages of a definition, whichever shape it is stored in.
 *
 * A definition stored before 1.7.0 has one `home` object. A definition stored
 * at 1.7.0 or later has a `pages` array. The steps that fill older fields run
 * before the page-collection step, so they must read both shapes.
 */
function projectedPages(projected) {
  if (isRecord(projected.home)) {
    return [projected.home];
  }
  return Array.isArray(projected.pages) ? projected.pages.filter(isRecord) : [];
}

export function projectPlainTextRichTextDocument(value) {
  return {
    version: projectedRichTextVersion,
    type: "document",
    children: value.split(/\r\n?|\n/u).map((text) => ({
      type: "paragraph",
      children:
        text === ""
          ? []
          : [{ type: "text", text, marks: [] }],
    })),
  };
}

/**
 * Fill the 1.4.0 sharing fields on a definition stored under an older schema.
 *
 * A definition written before 1.4.0 has no canonical origin, no keywords and
 * no share image. Each one projects to the value that means "not set", so an
 * upgraded definition renders exactly what it rendered before until an owner
 * fills the new fields.
 */
function projectSeoMetadata(projected) {
  if (isRecord(projected.site)) {
    projected.site.canonicalOrigin ??= "";
  }
  const seoBlocks = [];
  for (const page of projectedPages(projected)) {
    if (isRecord(page.seo)) {
      seoBlocks.push(page.seo);
    }
  }
  if (isRecord(projected.blog) && Array.isArray(projected.blog.posts)) {
    for (const post of projected.blog.posts) {
      if (isRecord(post) && isRecord(post.seo)) {
        seoBlocks.push(post.seo);
      }
    }
  }
  for (const seo of seoBlocks) {
    seo.keywords ??= [];
    seo.shareImage ??= null;
  }
}

/**
 * Fill the 1.6.0 blog main image on posts stored under an older schema.
 *
 * A post written before 1.6.0 has no header image. It projects to `null`,
 * which means "no main image", so an upgraded post renders exactly as before
 * until an owner sets one. See ADR-0013.
 */
function projectBlogMainImage(projected) {
  if (!isRecord(projected.blog) || !Array.isArray(projected.blog.posts)) {
    return;
  }
  for (const post of projected.blog.posts) {
    if (isRecord(post)) {
      post.mainImage ??= null;
    }
  }
}

/**
 * Turn the 1.6.0 `home` object into the 1.7.0 `pages` collection.
 *
 * The one page keeps the id, the media, the SEO block and the sections it
 * already had, byte for byte. It gains the root slug, so it is still served at
 * `/`, and a title, which the Pages list needs. The title is the site name,
 * because that is what a blank home SEO title already falls back to, so the
 * upgraded site renders exactly what it rendered before.
 *
 * See ADR-0016.
 */
function projectPageCollection(projected) {
  if (!isRecord(projected.home)) {
    return;
  }
  const { home } = projected;
  // A definition with no site name is invalid under every schema version, so
  // the empty title it projects to is refused by the validator rather than
  // hidden behind an invented word.
  const siteName =
    isRecord(projected.site) && typeof projected.site.name === "string"
      ? projected.site.name
      : "";
  const page = {
    id: home.id,
    slug: projectedHomePageSlug,
    title: siteName,
    ...(home.media === undefined ? {} : { media: home.media }),
    seo: home.seo,
    sections: home.sections,
  };
  delete projected.home;
  projected.pages = [page];
}

/**
 * The items of every array in a registered section's props, in one fixed
 * order. The walk goes depth first: the keys of each object in sorted order,
 * and each item before the arrays inside it.
 *
 * An array has items only when every entry is an object. An array of strings
 * has nothing to name. An object prop and an item are walked for more arrays.
 * A rich-text document is not walked, because it holds arrays of nodes that
 * are not items.
 *
 * The order sorts keys, so a D1 revision row (canonical JSON, keys sorted) and
 * a published file (keys as written) give the same items in the same order.
 */
export function registeredArrayItems(props) {
  const items = [];
  collectArrayItems(props, items);
  return items;
}

function isRichTextDocumentValue(value) {
  return isRecord(value) && value.type === "document" && "version" in value;
}

function collectArrayItems(record, items) {
  if (!isRecord(record) || isRichTextDocumentValue(record)) {
    return;
  }
  for (const key of Object.keys(record).sort()) {
    const value = record[key];
    if (Array.isArray(value)) {
      if (value.length > 0 && value.every(isRecord)) {
        for (const item of value) {
          items.push(item);
          collectArrayItems(item, items);
        }
      }
    } else if (isRecord(value)) {
      collectArrayItems(value, items);
    }
  }
}

/**
 * The stable id of the item at `position` (counted from 1) in a section. It is
 * the same rule the built-in sections use for their nested items
 * (`remapPageSectionNestedIds`), so one rule names every nested item.
 */
export function sectionItemId(sectionId, position) {
  return `${sectionId}_item_${position}`;
}

/** The shape of an item id. The validator and the registry use this one rule. */
export const projectedItemIdPattern = /^[a-z][a-z0-9_]*$/u;

/**
 * Give every item of an array in a registered section's props an `id`.
 *
 * An item that already has a well-formed id that no earlier item of the same
 * section uses keeps it. Every other item gets the first free
 * `<sectionId>_item_<n>`, counting from its own position. So a stored item
 * keeps its id forever, and a new or copied item gets a fresh one.
 *
 * This writes into `section`. The 1.8.0 projection, a new registered section
 * and the visual editor's save all use it, so one rule mints every id.
 */
export function assignRegisteredItemIds(section) {
  if (!isRecord(section) || section.type !== "registered") {
    return section;
  }
  const items = registeredArrayItems(section.props);
  const taken = new Set();
  const keeps = items.map((item) => {
    const keep =
      typeof item.id === "string" &&
      projectedItemIdPattern.test(item.id) &&
      !taken.has(item.id);
    if (keep) {
      taken.add(item.id);
    }
    return keep;
  });
  items.forEach((item, index) => {
    if (keeps[index]) {
      return;
    }
    let position = index + 1;
    while (taken.has(sectionItemId(section.id, position))) {
      position += 1;
    }
    const id = sectionItemId(section.id, position);
    taken.add(id);
    // The id goes first, so a new item reads the same way a built-in item
    // does. Key order does not change any stored digest, because every digest
    // sorts keys first.
    const fields = { ...item };
    delete fields.id;
    for (const key of Object.keys(item)) {
      delete item[key];
    }
    Object.assign(item, { id }, fields);
  });
  return section;
}

/**
 * Fill the 1.8.0 language fields on a definition stored under an older schema.
 *
 * The site gets one language and today's addresses. No page, section or post
 * gets a language list or a translation, because "absent" means "shown in
 * every site language" and "no translations". Every item of an array in a
 * registered section's props gets a stable id. See ADR-0052 and ADR-0056.
 */
function projectSiteLanguages(projected) {
  if (isRecord(projected.site)) {
    projected.site.languages ??= structuredClone(projectedSingleLanguageSite);
  }
  for (const page of projectedPages(projected)) {
    if (Array.isArray(page.sections)) {
      page.sections.forEach(assignRegisteredItemIds);
    }
  }
}

export function projectSiteDefinitionSchema(value) {
  const storedAsOnePage =
    isRecord(value) &&
    isRecord(value.home) &&
    Array.isArray(value.home.sections);
  const storedAsPageCollection =
    isRecord(value) && !isRecord(value.home) && Array.isArray(value.pages);
  if (!storedAsOnePage && !storedAsPageCollection) {
    throw new TypeError("site_definition_invalid");
  }
  if (
    value.definitionVersion === projectedSiteDefinitionVersion &&
    value.schemaVersion === projectedSiteDefinitionVersion
  ) {
    // The current schema holds pages. No release writes one `home` object
    // with the current version, so only a hand-made value holds it, and no
    // step can upgrade it (#493).
    if (storedAsOnePage) {
      throw new TypeError("site_definition_invalid");
    }
    return value;
  }
  if (
    value.definitionVersion !== value.schemaVersion ||
    !projectedSupportedStoredVersions.includes(value.schemaVersion)
  ) {
    throw new TypeError("site_definition_version_unsupported");
  }
  const projected = structuredClone(value);
  const needsDesignProjection = projected.schemaVersion === "1.0.0";
  projected.definitionVersion = projectedSiteDefinitionVersion;
  projected.schemaVersion = projectedSiteDefinitionVersion;
  projected.blog ??= { id: "blog", posts: [] };
  // The sharing fields arrived with 1.4.0. Fill them first, so a definition
  // stored before 1.4.0 gains the "not set" values it would have had.
  projectSeoMetadata(projected);
  // The blog main image arrived with 1.6.0. A post stored before it gains the
  // "no main image" value it would have had.
  projectBlogMainImage(projected);
  if (needsDesignProjection) {
    // A clone, never the frozen constant itself: the design step below writes
    // into this object, and writing into a frozen one throws.
    projected.design ??= structuredClone(projectedDefaultSiteDesign);
  }
  // Body font and page tone arrived with 1.5.0, after the sharing fields, so
  // this step runs after the sharing step. Every definition stored before
  // 1.5.0 kept the sans body text and the warm paper the stylesheet used
  // before them, so the projected site looks exactly as it did.
  if (isRecord(projected.design)) {
    if (isRecord(projected.design.typography)) {
      projected.design.typography.body ??=
        projectedDefaultSiteDesign.typography.body;
    }
    if (isRecord(projected.design.colour)) {
      projected.design.colour.neutral ??=
        projectedDefaultSiteDesign.colour.neutral;
    }
  }
  for (const page of projectedPages(projected)) {
    if (!Array.isArray(page.sections)) {
      throw new TypeError("site_definition_invalid");
    }
    page.sections = page.sections.map((section) => {
      if (!isRecord(section) || typeof section.type !== "string") {
        return section;
      }
      if (
        needsDesignProjection &&
        section.type in projectedDefaultComponentVariants
      ) {
        section.variant ??=
          projectedDefaultComponentVariants[section.type];
      }
      if (section.type !== "callToAction") {
        return section;
      }
      if (typeof section.body === "string") {
        return {
          ...section,
          body: projectPlainTextRichTextDocument(section.body),
        };
      }
      if (!isRecord(section.body)) {
        throw new TypeError("site_definition_legacy_rich_text_invalid");
      }
      return section;
    });
  }
  // The page collection arrived with 1.7.0, after every field step above.
  // Each step above reads whichever shape the definition is stored in through
  // `projectedPages`.
  projectPageCollection(projected);
  // The reserved slugs grew in 1.8.0. A stored page at one of them cannot be
  // moved for the owner, so the upgrade stops and names it.
  for (const page of projectedPages(projected)) {
    if (projectedReservedPageSlugs.includes(page.slug)) {
      throw new ReservedPageSlugError(page);
    }
  }
  // The language settings and the registered item ids arrived with 1.8.0,
  // after the page collection, so this step runs last.
  projectSiteLanguages(projected);
  // Every projected page gets an explicit media list. A D1 revision row and a
  // published file then upgrade to the same definition (ADR-0056).
  for (const page of projectedPages(projected)) {
    page.media ??= [];
  }
  return projected;
}

/**
 * Project the published Site Definition file. It is the same projection as a
 * D1 revision row gets, so both read paths give the same definition.
 */
export function projectPublishedSiteDefinition(value) {
  return projectSiteDefinitionSchema(value);
}

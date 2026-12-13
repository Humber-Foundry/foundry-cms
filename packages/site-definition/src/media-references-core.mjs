/**
 * Shared by TypeScript renderers and the Node static copy step. Keep this
 * module free of runtime imports so both use the same published-photo set.
 */

/** A stored gallery reference is a site-relative path, never an external URL. */
const publishedMediaPattern = /^\/api\/media\/([^/?#]+)$/u;

/** The asset id a published media path names, or null if it is not one. */
export function mediaAssetIdFromPublishedPath(src) {
  const match = publishedMediaPattern.exec(src);
  if (match === null) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
}

function collectMediaAssetIds(value, into) {
  if (typeof value === "string") {
    const assetId = mediaAssetIdFromPublishedPath(value);
    if (assetId !== null) into.add(assetId);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectMediaAssetIds(item, into);
    return;
  }
  if (typeof value === "object" && value !== null) {
    for (const item of Object.values(value)) collectMediaAssetIds(item, into);
  }
}

/**
 * Every gallery media asset the site references: photos placed as media
 * occurrences, photos chosen for a page-component image field, and the main
 * image, thumbnail and inline images of every published blog post. It also
 * includes the photos in the translated text of every page and every
 * published post (ADR-0056). It is the set copied into static public output
 * and allowed by the public media route; authenticated preview capabilities
 * cover this set for a draft definition.
 *
 * Only content that at least one site language shows contributes (ADR-0056).
 * A translation counts only in a language its page or post shows, and only
 * when that language shows the section the translated field belongs to. A
 * section's own photos count when at least one of its page's languages shows
 * the section.
 *
 * Every page contributes, not only the home page, so a photo placed on any
 * page keeps the asset servable and protected from deletion. See ADR-0026.
 *
 * Only published posts (`targetVisibility === "public"`) contribute, so an
 * unpublished post's photos are not made publicly serveable by its presence in
 * the stored definition. See ADR-0013.
 */
export function siteDefinitionMediaAssetIds(definition) {
  const ids = new Set();
  const available = definition.site?.languages?.available;
  for (const page of definition.pages) {
    const pageLanguages = shownLanguages(page.languages, available);
    if (pageLanguages !== null && pageLanguages.length === 0) continue;
    for (const occurrence of page.media ?? []) {
      ids.add(occurrence.asset.assetId);
    }
    const sections = [];
    for (const section of page.sections ?? []) {
      const languages =
        pageLanguages === null
          ? null
          : pageLanguages.filter(
              (language) => !(section.hiddenIn ?? []).includes(language),
            );
      sections.push({ section, languages });
      if (languages === null || languages.length > 0) {
        collectMediaAssetIds(section, ids);
      }
    }
    const shows = (languages, language) =>
      languages === null || languages.includes(language);
    forEachShownTranslation(page.translations, pageLanguages, (language, path, value) => {
      const pathInPage = path.startsWith(`${page.id}.`)
        ? path.slice(page.id.length + 1)
        : path;
      const [owner, ...property] = pathInPage.split(".");
      // The sections that hold this field. A translated field holds a photo
      // only when it is rich text, and today the only rich-text field a page
      // translation can name is a built-in section's own field, such as a
      // call to action's `body` (ADR-0056). So a holder is a built-in section
      // with a record (the section or an item in it) that has the owner's id
      // and a rich-text document at the rest of the path. A registered
      // section has no translatable field yet, so it holds none, even when
      // one of its items has the same id. Ids alone can clash, because the
      // validator does not require section ids, or item ids in different
      // sections, to be different. A path that no section holds is not a
      // rich-text field, so no language shows a photo from it. When more than
      // one section holds a field, every one of them must be shown, so a
      // photo that may be hidden is never published.
      const holders = sections.filter(
        ({ section }) =>
          section.type !== "registered" &&
          recordsWithId(section, owner).some((record) =>
            isRichTextDocumentValue(valueAt(record, property)),
          ),
      );
      const shown =
        holders.length > 0 &&
        holders.every(({ languages }) => shows(languages, language));
      if (shown) collectMediaAssetIds(value, ids);
    });
  }
  for (const post of definition.blog?.posts ?? []) {
    if (post.targetVisibility !== "public") continue;
    const postLanguages = shownLanguages(post.languages, available);
    if (postLanguages !== null && postLanguages.length === 0) continue;
    collectMediaAssetIds(post.mainImage, ids);
    collectMediaAssetIds(post.seo?.shareImage, ids);
    collectMediaAssetIds(post.body, ids);
    // A post translation shows a photo only through the post body, the one
    // rich-text field a post has. A plain-text field such as the title is
    // text, even when it holds a media address.
    forEachShownTranslation(post.translations, postLanguages, (_language, path, value) => {
      if (path === `${post.id}.body` && isRichTextDocumentValue(value)) {
        collectMediaAssetIds(value, ids);
      }
    });
  }
  return ids;
}

/**
 * The site languages a page or post is shown in. An absent list means every
 * site language. `null` means the definition has no language settings (it is
 * older than schema 1.8.0), so nothing is filtered by language.
 */
function shownLanguages(languages, available) {
  if (!Array.isArray(available)) return null;
  return Array.isArray(languages)
    ? available.filter((language) => languages.includes(language))
    : available;
}

/** The section and every record nested in it whose `id` is `id`. */
function recordsWithId(value, id, into = []) {
  if (Array.isArray(value)) {
    for (const item of value) recordsWithId(item, id, into);
  } else if (typeof value === "object" && value !== null) {
    if (value.id === id) into.push(value);
    for (const item of Object.values(value)) recordsWithId(item, id, into);
  }
  return into;
}

/**
 * Whether a value is a rich-text document. It is the same check as the one in
 * `site-definition-projection.mjs`. Each module keeps its own copy, because
 * neither may import the other.
 */
function isRichTextDocumentValue(value) {
  return (
    typeof value === "object" &&
    value !== null &&
    value.type === "document" &&
    "version" in value
  );
}

/** The value at a property path inside a record, or `undefined`. */
function valueAt(record, property) {
  let value = record;
  for (const key of property) {
    if (typeof value !== "object" || value === null || !Object.hasOwn(value, key)) {
      return undefined;
    }
    value = value[key];
  }
  return value;
}

/**
 * Call `visit` with each translation `value` of a page or post in a language
 * the page or post is shown in (ADR-0056). A translated rich-text field can
 * hold a photo that no default-language field uses. Only the `value` counts:
 * the `basis` is the default-language text the translation was made from, and
 * no page shows it. Site-level translations are not read, because every site
 * field is plain text and holds no photo.
 */
function forEachShownTranslation(translations, languages, visit) {
  if (typeof translations !== "object" || translations === null) return;
  for (const [language, entries] of Object.entries(translations)) {
    if (languages !== null && !languages.includes(language)) continue;
    if (typeof entries !== "object" || entries === null) continue;
    for (const [path, entry] of Object.entries(entries)) {
      if (typeof entry === "object" && entry !== null) {
        visit(language, path, entry.value);
      }
    }
  }
}

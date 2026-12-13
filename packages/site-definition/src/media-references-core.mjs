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
    // The languages that show each section, found by the section's own id,
    // and by the id of each item inside it. Section ids are unique on a page.
    // An item id is unique only inside its section, so it can name more than
    // one section.
    const sectionLanguages = new Map();
    const itemSectionLanguages = new Map();
    for (const section of page.sections ?? []) {
      const languages =
        pageLanguages === null
          ? null
          : pageLanguages.filter(
              (language) => !(section.hiddenIn ?? []).includes(language),
            );
      sectionLanguages.set(section.id, languages);
      for (const id of recordIds(section)) {
        if (id === section.id) continue;
        const owners = itemSectionLanguages.get(id) ?? [];
        owners.push(languages);
        itemSectionLanguages.set(id, owners);
      }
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
      const owner = pathInPage.split(".")[0];
      // A section id always names its own section, even when an item in
      // another section has the same id. An item id names every section that
      // holds it, because the language view writes the translation into each
      // of them. A path that names no section belongs to the page.
      const shown = sectionLanguages.has(owner)
        ? shows(sectionLanguages.get(owner), language)
        : itemSectionLanguages.has(owner)
          ? itemSectionLanguages
              .get(owner)
              .some((languages) => shows(languages, language))
          : shows(pageLanguages, language);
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
    forEachShownTranslation(post.translations, postLanguages, (_language, _path, value) =>
      collectMediaAssetIds(value, ids),
    );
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

/** The `id` of a section and of every record nested in it. */
function recordIds(value, into = []) {
  if (Array.isArray(value)) {
    for (const item of value) recordIds(item, into);
  } else if (typeof value === "object" && value !== null) {
    if (typeof value.id === "string") into.push(value.id);
    for (const item of Object.values(value)) recordIds(item, into);
  }
  return into;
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

/**
 * The rule that a section id is unique across the whole site (ADR-0072), and
 * the sentence that names a repeat. Shared by the TypeScript check
 * (`section-ids.ts`) and `scripts/check-section-ids.mjs`. Keep this module
 * free of runtime imports, so the script can load it in plain Node.
 */

/** The words every repeated section id sentence starts with. */
const sentenceStart = "Section id ";

/** The slug of the home page. The same value as `homePageSlug` in pages.ts. */
const homePageSlug = "";

/**
 * Every section id that more than one section holds, in site page order, with
 * every page that holds it and its number of copies there.
 */
export function repeatedSectionIds(definition) {
  const byId = new Map();
  for (const page of definition.pages) {
    for (const { id } of page.sections) {
      const pages = byId.get(id) ?? new Map();
      pages.set(page, (pages.get(page) ?? 0) + 1);
      byId.set(id, pages);
    }
  }
  return [...byId]
    .map(([sectionId, pages]) => ({
      sectionId,
      pages: [...pages].map(([page, copies]) => ({ page, copies })),
    }))
    .filter(({ pages }) =>
      pages.reduce((total, { copies }) => total + copies, 0) > 1,
    );
}

/**
 * How a sentence names one page: its name and its address in the site's
 * default language, so an Owner can find it. The reader of the installed
 * site definition edits the JSON file, so that sentence adds the page id.
 */
function pageLabel(page, installed) {
  const address = `/${page.slug}`;
  const where = installed ? `${address}, ${page.id}` : address;
  if (page.slug === homePageSlug) {
    return installed ? `the home page (${where})` : "the home page";
  }
  const name = typeof page.title === "string" ? page.title.trim() : "";
  if (name === "") {
    return installed ? `page ${address} (${page.id})` : `page ${address}`;
  }
  return `page "${name}" (${where})`;
}

function copiesWord(copies) {
  if (copies === 1) return "";
  if (copies === 2) return " twice";
  return ` ${copies} times`;
}

/** "A", "A and B", or "A, B and C". */
function listed(items) {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/** The sentence for one repeated section id. */
function repeatedSectionIdEntrySentence(repeated, installed) {
  const where = listed(
    repeated.pages.map(
      ({ page, copies }) => `${pageLabel(page, installed)}${copiesWord(copies)}`,
    ),
  );
  const total = repeated.pages.reduce((sum, { copies }) => sum + copies, 0);
  const remove =
    total === 2
      ? "Remove one of these sections"
      : "Remove all but one of these sections";
  const next = installed
    ? `${remove}. Fix the installed site definition before you deploy.`
    : `${remove}, then save again.`;
  return `${sentenceStart}${repeated.sectionId} is on ${where}. ${next}`;
}

/**
 * The sentence that tells an Owner which section ids are used more than once
 * and on which pages, or `null` when every section id is used once. With
 * `installed`, the sentence is for the reader of the installed site
 * definition: it adds each page id and asks for a fix before deploy.
 */
export function repeatedSectionIdSentence(definition, { installed = false } = {}) {
  const repeated = repeatedSectionIds(definition);
  if (repeated.length === 0) return null;
  return repeated
    .map((entry) => repeatedSectionIdEntrySentence(entry, installed))
    .join(" ");
}

/**
 * Whether a refusal text is a repeated section id sentence. Such a sentence
 * is already written for the Owner, so the editor shows it as it is.
 */
export function isRepeatedSectionIdSentence(text) {
  return typeof text === "string" && text.startsWith(sentenceStart);
}

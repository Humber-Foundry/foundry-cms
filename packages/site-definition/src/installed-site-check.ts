import type { PageSection, SiteDefinition, SitePage } from "./index";
import { translatedDefinition } from "./languages";
import { requireTranslationType } from "./translation-type";
import { listTranslatableSiteFields } from "./editable-fields";
import {
  hasImplicitItemId,
  type PageComponentField,
  type PageComponentRegistry,
} from "./page-component-registry";
import { findPageById, pageFieldPath } from "./pages";
import { languagePagePath, pagePath } from "./seo";

/**
 * Why the installed site definition fails the component check, in words for
 * the developer who reads the build log (#546).
 *
 * The sentence names a page by its address and its page id only. These
 * are enough to find the page in `published-site.json`.
 * It names the first section that fails, with its component and the fields
 * that fail, and counts the other sections that fail. When no section fails
 * in the stored text, it names the first translation that makes a section
 * fail. It returns `null` when it finds no such section or translation.
 */
export function failingInstalledSiteSentence(
  definition: unknown,
  pageComponents: PageComponentRegistry,
): string | null {
  if (!isRecord(definition) || !Array.isArray(definition.pages)) return null;
  const site = definition as SiteDefinition;
  try {
    return (
      failingSectionsSentence(site, pageComponents) ??
      translationAtUnregisteredPathSentence(site, pageComponents) ??
      failingTranslationSentence(site, pageComponents)
    );
  } catch {
    // A definition this malformed has no sections to name.
    return null;
  }
}

type FailingSection = Readonly<{
  page: SitePage;
  section: PageSection;
  errors: Readonly<Record<string, string>>;
}>;

/**
 * The sections of `checked` that fail their check. Each is named with its
 * page as `stored` holds it, so a translated view gives the stored address.
 */
function failingSections(
  checked: SiteDefinition,
  pageComponents: PageComponentRegistry,
  stored: SiteDefinition = checked,
): FailingSection[] {
  const failing: FailingSection[] = [];
  for (const page of checked.pages) {
    if (!isRecord(page) || !Array.isArray(page.sections)) continue;
    for (const section of page.sections) {
      const result = pageComponents.validate(section);
      if (!result.ok) {
        const named = findPageById(stored, page.id) ?? page;
        failing.push({ page: named, section, errors: result.errors });
      }
    }
  }
  return failing;
}

function failingSectionsSentence(
  definition: SiteDefinition,
  pageComponents: PageComponentRegistry,
): string | null {
  const failing = failingSections(definition, pageComponents);
  if (failing.length === 0) return null;
  const others = failing.length - 1;
  const more =
    others === 0
      ? " fails its check."
      : `, and ${others} more ${others === 1 ? "section" : "sections"}, fail their check.`;
  return `${sectionLabel(definition, failing[0]!, pageComponents)}${more} ${faultSentences(
    failing[0]!,
    pageComponents,
  )} ${fixSentence}`;
}

/**
 * A translation stored at the path of a field the component no longer has,
 * or that is no longer text, or whose value or basis has the wrong text type.
 */
function translationAtUnregisteredPathSentence(
  definition: SiteDefinition,
  pageComponents: PageComponentRegistry,
): string | null {
  const fields = new Map(
    listTranslatableSiteFields(definition, pageComponents).map((field) => [field.path, field]),
  );
  for (const page of definition.pages) {
    for (const [language, entries] of Object.entries(page.translations ?? {})) {
      for (const [path, translation] of Object.entries(entries)) {
        const section = page.sections.find(
          (candidate) =>
            candidate.type === "registered" &&
            path.startsWith(pageFieldPath(page, `${candidate.id}.props.`)),
        );
        if (section === undefined) continue;
        const field = fields.get(path);
        if (field === undefined) {
          return `The ${language} translation at ${path} is not at a registered text field of section "${section.id}" (component ${pageComponents.keyFor(section)}) on ${pageLabel(definition, page)}. ${fixSentence}`;
        }
        try {
          requireTranslationType(field, translation);
        } catch {
          return `The ${language} translation at ${path} of section "${section.id}" (component ${pageComponents.keyFor(section)}) on ${pageLabel(definition, page)} is not valid. Its value and its basis must be ${field.format === "plainText" ? "plain text" : "valid rich-text documents"}. ${fixSentence}`;
        }
      }
    }
  }
  return null;
}

/**
 * A section that fails its check only with a language's translations in it.
 * The translations are written in as the check writes them, also into a
 * section hidden in that language.
 */
function failingTranslationSentence(
  definition: SiteDefinition,
  pageComponents: PageComponentRegistry,
): string | null {
  const { default: defaultLanguage, available } = definition.site.languages;
  for (const language of available) {
    if (language === defaultLanguage) continue;
    const translated = translatedDefinition(definition, language, pageComponents);
    const [first] = failingSections(translated, pageComponents, definition);
    if (first === undefined) continue;
    return `With its ${language} translation, ${sectionLabel(definition, first, pageComponents)} fails its check. ${faultSentences(
      first,
      pageComponents,
    )} ${fixSentence}`;
  }
  return null;
}

const fixSentence = "Fix the installed site definition before you deploy.";

function sectionLabel(
  definition: SiteDefinition,
  { page, section }: FailingSection,
  pageComponents: PageComponentRegistry,
): string {
  const key = pageComponents.keyFor(section);
  return `Section "${section.id}" (component ${key}) on ${pageLabel(definition, page)}`;
}

/**
 * A page by its public address in the default language and its id: never by
 * its title. On a `prefixed` site the address has the language in it.
 */
function pageLabel(definition: SiteDefinition, page: SitePage): string {
  const { addressMode, default: language } = definition.site.languages;
  const address =
    addressMode === "prefixed" ? languagePagePath(language, page.slug) : pagePath(page);
  return `page ${address} (${page.id})`;
}

/**
 * The faults of one section. Fields that are not registered at a place, or
 * registered fields that a place does not hold, are named by their keys: in
 * the props, in an object, or in a list item. Every other fault gives its
 * path inside the section and the check's own sentence.
 */
function faultSentences(
  { section, errors }: FailingSection,
  pageComponents: PageComponentRegistry,
): string {
  const registration = pageComponents.components[pageComponents.keyFor(section)];
  const keyed = new Map<string, ReturnType<typeof keyFaults>>();
  const inSection = (path: string) =>
    path.startsWith(`${section.id}.`) ? path.slice(section.id.length + 1) : path;
  for (const path of Object.keys(errors).map(inSection)) {
    if (registration === undefined || section.type !== "registered") break;
    const [head, ...segments] = path.split(".");
    if (head !== "props") continue;
    const faults = keyFaults(registration.fields, false, section.props, segments);
    if (faults.sentences.length > 0) keyed.set(path, faults);
  }
  // The props come first, as the props are the first place a reader looks.
  const sentences = [...(keyed.get("props")?.sentences ?? [])];
  for (const [path, message] of Object.entries(errors)) {
    const place = inSection(path);
    if (place === "props" && keyed.has(place)) continue;
    const faults = keyed.get(place);
    if (faults !== undefined) {
      sentences.push(...faults.sentences.map((sentence) => `${place}: ${sentence}`));
      continue;
    }
    // A missing field is named above. The check's own sentence for it
    // ("Enter at least one visible character.") reads as if it were blank.
    const parent = place.slice(0, place.lastIndexOf("."));
    if (keyed.get(parent)?.missing.includes(place.slice(parent.length + 1))) continue;
    sentences.push(`${place}: ${message}`);
  }
  return sentences.join(" ");
}

/**
 * The keys at `segments` inside `value` that its registered `fields` do not
 * have, and the registered keys that it does not hold. A list item may also
 * hold its `id` when the list registers none.
 */
function keyFaults(
  fields: Readonly<Record<string, PageComponentField>>,
  allowsId: boolean,
  value: unknown,
  segments: ReadonlyArray<string>,
): Readonly<{ sentences: string[]; missing: string[] }> {
  if (segments.length > 0) {
    const field = fields[segments[0]!];
    const next = isRecord(value) ? value[segments[0]!] : undefined;
    if (field?.control === "object") {
      return keyFaults(field.fields, false, next, segments.slice(1));
    }
    if (field?.control === "array" && Array.isArray(next) && segments.length > 1) {
      const item = next[Number(segments[1])];
      return keyFaults(field.fields, hasImplicitItemId(field), item, segments.slice(2));
    }
    return { sentences: [], missing: [] };
  }
  if (!isRecord(value)) return { sentences: [], missing: [] };
  const stored = Object.keys(value);
  const extra = stored.filter(
    (key) => !Object.hasOwn(fields, key) && !(allowsId && key === "id"),
  );
  const missing = Object.keys(fields).filter((key) => !stored.includes(key));
  const sentences = [
    ...(extra.length > 0 ? [`Fields that are not registered: ${extra.join(", ")}.`] : []),
    ...(missing.length > 0 ? [`Registered fields that are missing: ${missing.join(", ")}.`] : []),
  ];
  return { sentences, missing };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

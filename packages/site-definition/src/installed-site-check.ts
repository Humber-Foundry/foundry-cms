import type { PageSection, SiteDefinition } from "./index";
import { languageView } from "./languages";
import { listTranslatableSiteFields } from "./editable-fields";
import type {
  PageComponentRegistry,
  PageComponentRegistration,
} from "./page-component-registry";
import { pageFieldPath } from "./pages";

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
  page: Readonly<{ id: string; slug: string }>;
  section: PageSection;
  errors: Readonly<Record<string, string>>;
}>;

function failingSections(
  definition: SiteDefinition,
  pageComponents: PageComponentRegistry,
): FailingSection[] {
  const failing: FailingSection[] = [];
  for (const page of definition.pages) {
    if (!isRecord(page) || !Array.isArray(page.sections)) continue;
    for (const section of page.sections) {
      const result = pageComponents.validate(section);
      if (!result.ok) {
        failing.push({ page, section, errors: result.errors });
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
  return `${sectionLabel(failing[0]!, pageComponents)}${more} ${faultSentences(
    failing[0]!,
    pageComponents,
  )} ${fixSentence}`;
}

/**
 * A translation stored at the path of a field the component no longer has,
 * or that is no longer text.
 */
function translationAtUnregisteredPathSentence(
  definition: SiteDefinition,
  pageComponents: PageComponentRegistry,
): string | null {
  const fields = new Set(
    listTranslatableSiteFields(definition, pageComponents).map(({ path }) => path),
  );
  for (const page of definition.pages) {
    for (const [language, entries] of Object.entries(page.translations ?? {})) {
      for (const path of Object.keys(entries)) {
        const section = page.sections.find(
          (candidate) =>
            candidate.type === "registered" &&
            path.startsWith(pageFieldPath(page, `${candidate.id}.props.`)),
        );
        if (section !== undefined && !fields.has(path)) {
          return `The ${language} translation at ${path} is not at a registered text field of section "${section.id}" (component ${pageComponents.keyFor(section)}) on ${pageLabel(page)}. ${fixSentence}`;
        }
      }
    }
  }
  return null;
}

/** A section that fails its check only with a language's translations in it. */
function failingTranslationSentence(
  definition: SiteDefinition,
  pageComponents: PageComponentRegistry,
): string | null {
  const { default: defaultLanguage, available } = definition.site.languages;
  for (const language of available) {
    if (language === defaultLanguage) continue;
    const view = languageView(definition, language, pageComponents).definition;
    const [first] = failingSections(view, pageComponents);
    if (first === undefined) continue;
    return `With its ${language} translation, ${sectionLabel(first, pageComponents)} fails its check. ${faultSentences(
      first,
      pageComponents,
    )} ${fixSentence}`;
  }
  return null;
}

const fixSentence = "Fix the installed site definition before you deploy.";

function sectionLabel(
  { page, section }: FailingSection,
  pageComponents: PageComponentRegistry,
): string {
  const key = pageComponents.keyFor(section);
  return `Section "${section.id}" (component ${key}) on ${pageLabel(page)}`;
}

/** A page by its address and its id: never by its title. */
function pageLabel(page: Readonly<{ id: string; slug: string }>): string {
  return `page /${page.slug} (${page.id})`;
}

/**
 * The faults of one section. Fields the component does not register, or
 * registered fields the section does not hold, are named by their keys. Every
 * other fault gives its path inside the section and the check's own sentence.
 */
function faultSentences(
  { section, errors }: FailingSection,
  pageComponents: PageComponentRegistry,
): string {
  const sentences: string[] = [];
  const registration: PageComponentRegistration | undefined =
    pageComponents.components[pageComponents.keyFor(section)];
  const propsKey = `${section.id}.props`;
  let keysNamed = false;
  let missingKeys: string[] = [];
  if (
    registration !== undefined &&
    section.type === "registered" &&
    isRecord(section.props)
  ) {
    const stored = Object.keys(section.props);
    const registered = Object.keys(registration.fields);
    const extra = stored.filter((key) => !registered.includes(key));
    missingKeys = registered.filter((key) => !stored.includes(key));
    if (extra.length > 0) {
      sentences.push(`Fields that are not registered: ${extra.join(", ")}.`);
    }
    if (missingKeys.length > 0) {
      sentences.push(`Registered fields that are missing: ${missingKeys.join(", ")}.`);
    }
    keysNamed = extra.length > 0 || missingKeys.length > 0;
  }
  const missingPaths = new Set(missingKeys.map((key) => `${propsKey}.${key}`));
  for (const [path, message] of Object.entries(errors)) {
    if (keysNamed && path === propsKey) continue;
    // A missing field is named above. The check's own sentence for it
    // ("Enter at least one visible character.") reads as if it were blank.
    if (missingPaths.has(path)) continue;
    const inSection = path.startsWith(`${section.id}.`)
      ? path.slice(section.id.length + 1)
      : path;
    sentences.push(`${inSection}: ${message}`);
  }
  return sentences.join(" ");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

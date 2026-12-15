import {
  isSectionShownInLanguage,
  isShownInLanguage,
  languageName,
  pageFieldPath,
  translationCounts,
  listEditableSiteFields,
  pageDisplayTitle,
  pagePath,
  pageSectionLabel,
  type EditableSiteField,
  type PageComponentRegistry,
  type PageSection,
  type SiteDefinition,
  type SitePage,
} from "@humber-foundry/site-definition";

/**
 * What happened to one page between the published site and the draft.
 *
 * `created` and `removed` are structural: the page list itself changed.
 * `changed` means the page still exists and at least one of its fields, its
 * sections, its name or its web address is different.
 */
export type ContentPageChangeState = "created" | "changed" | "removed";

/**
 * One page the reviewer must look at, named the way the site owner names it.
 *
 * `title` is the page name the owner typed, never the page id. `path` is the
 * web address a visitor uses. `changedFields` holds the field names the owner
 * reads in the editor, and it is empty for a created or a removed page,
 * because the whole page is the change.
 */
export type ContentPageChange = Readonly<{
  pageId: string;
  title: string;
  path: string;
  state: ContentPageChangeState;
  changedFields: ReadonlyArray<string>;
}>;

/**
 * The texts one page still needs in one language (spec #291 section 5.1):
 * `missing` texts to write and `outOfDate` texts to check. The counts are the
 * ones the page list and the page editor show (`translationCounts`).
 */
export type ContentTranslationNeed = Readonly<{
  pageId: string;
  title: string;
  language: string;
  missing: number;
  outOfDate: number;
  /**
   * The consent sentences this page shows in the default language in
   * `language`, because they have no translation there. Each one is also
   * counted in `missing`. Absent when there are none (#303).
   */
  consentInDefaultLanguage?: Readonly<{ count: number; language: string }>;
}>;

/**
 * The review summary a person reads before they approve a draft.
 *
 * `changedDocuments` and `designChanges` are short lines of plain words: one
 * per page, one for the blog and one for the settings that belong to the whole
 * site. They name every changed, created and removed page. `publicEffect` says
 * what a visitor will see after publication, and always ends by saying that
 * reading this review neither approves nor publishes anything.
 */
export type ContentChangeSummary = Readonly<{
  pages: ReadonlyArray<ContentPageChange>;
  changedDocuments: ReadonlyArray<string>;
  designChanges: ReadonlyArray<string>;
  publicEffect: string;
  /**
   * For each page and each language other than the default, the texts to
   * write and the texts to check, when there are any. A page not shown in a
   * language has none there. Absent when no page needs a text, so the
   * summary of a one-language site does not change (#301).
   */
  translationNeeds?: ReadonlyArray<ContentTranslationNeed>;
}>;

/** "1 text to write", "12 texts to check". */
function textCountPhrase(count: number, words: string) {
  return `${count} ${count === 1 ? "text" : "texts"} ${words}`;
}

/** One line for one page in one language: "About us (French) — 12 texts to write, 2 texts to check". */
export function translationNeedLine(need: ContentTranslationNeed): string {
  const parts = [
    ...(need.missing > 0 ? [textCountPhrase(need.missing, "to write")] : []),
    ...(need.outOfDate > 0 ? [textCountPhrase(need.outOfDate, "to check")] : []),
  ];
  const consentNeed = need.consentInDefaultLanguage;
  const consent =
    consentNeed === undefined
      ? ""
      : `. ${consentNeed.count} consent ${
          consentNeed.count === 1 ? "sentence is" : "sentences are"
        } in ${languageName(consentNeed.language)}.`;
  return `${need.title} (${languageName(need.language)}) — ${parts.join(", ")}${consent}`;
}

/**
 * How many consent sentences `page` shows in the default language in
 * `language`: a field marked `consent` in a registered section that is shown
 * there, with default-language text and no translation (#303).
 */
function consentSentencesInDefaultLanguage(
  page: SitePage,
  language: string,
  pageComponents: PageComponentRegistry | undefined,
): number {
  if (pageComponents === undefined) return 0;
  const translations = page.translations?.[language];
  let count = 0;
  for (const section of page.sections) {
    if (section.type !== "registered" || !isSectionShownInLanguage(section, language)) {
      continue;
    }
    const fields = pageComponents.components[section.component]?.fields ?? {};
    for (const [key, field] of Object.entries(fields)) {
      if (field.consent !== true) continue;
      const value = (section.props as Record<string, unknown>)[key];
      if (typeof value !== "string" || value.trim() === "") continue;
      if (translations?.[`${pageFieldPath(page, section.id)}.props.${key}`] === undefined) {
        count += 1;
      }
    }
  }
  return count;
}

/**
 * The texts each page of `definition` still needs in each language other
 * than the default, in page order, then site language order. A page with
 * nothing to write and nothing to check is not listed. Empty on a
 * one-language site.
 *
 * The review screen and the page editor's Publish panel both warn with this
 * list. A missing or out-of-date translation does not stop a publish
 * (spec #291 decision 6).
 */
export function contentTranslationNeeds(
  definition: SiteDefinition,
  pageComponents?: PageComponentRegistry,
): ReadonlyArray<ContentTranslationNeed> {
  const counts = otherLanguages(definition).map(
    (language) =>
      [language, translationCounts(definition, language, pageComponents)] as const,
  );
  const needs: ContentTranslationNeed[] = [];
  for (const page of definition.pages) {
    for (const [language, count] of counts) {
      if (!isShownInLanguage(page, language)) continue;
      const { missing, outOfDate } = count.page(page.id);
      if (missing === 0 && outOfDate === 0) continue;
      const consent = consentSentencesInDefaultLanguage(page, language, pageComponents);
      needs.push({
        pageId: page.id,
        title: pageDisplayTitle(page),
        language,
        missing,
        outOfDate,
        ...(consent === 0
          ? {}
          : {
              consentInDefaultLanguage: {
                count: consent,
                language: definition.site.languages.default,
              },
            }),
      });
    }
  }
  return needs;
}

/** The heading for settings that belong to no single page. */
const siteSettingsTitle = "Site settings";
/** The heading for the blog, which is a post list and not a page. */
const blogTitle = "Blog";

const reviewDisclaimer = "This review does not approve or publish anything.";

/**
 * The language settings lines under "Site settings" (#376): each added or
 * removed site language, a new default language and a new address mode.
 */
function languageSettingsChanges(
  base: SiteDefinition,
  draft: SiteDefinition,
): string[] {
  const before = base.site.languages;
  const after = draft.site.languages;
  const lines: string[] = [];
  for (const language of after.available) {
    if (!before.available.includes(language)) {
      lines.push(`${languageName(language)} added`);
    }
  }
  for (const language of before.available) {
    if (!after.available.includes(language)) {
      lines.push(`${languageName(language)} removed`);
    }
  }
  if (before.default !== after.default) {
    lines.push(`Default language: ${languageName(after.default)}`);
  }
  if (before.addressMode !== after.addressMode) {
    lines.push(
      after.addressMode === "prefixed"
        ? "Language addresses turned on"
        : "Language addresses turned off",
    );
  }
  return lines;
}

/** One place to collect what changed under one heading. */
type ChangeBucket = { content: string[]; design: string[] };

function fieldValueKey(field: EditableSiteField) {
  return JSON.stringify(field.value);
}

/** The name the editor shows for one field, with its card heading. */
function fieldName(field: EditableSiteField) {
  return field.section === undefined
    ? field.label
    : `${field.section}: ${field.label}`;
}

/**
 * The name for something the draft no longer holds. A removed section takes
 * its card heading, so one gone section reads as one line and not as a list of
 * every field it used to hold.
 */
function removedName(field: EditableSiteField) {
  return `${field.section ?? field.label} removed`;
}

/**
 * The lines for one section's languages: "Hero hidden in French" for each
 * language the draft hides it in that the base did not, and "Hero shown in
 * French" for each language it is shown in again (spec #291 section 5.1).
 */
function sectionLanguageLines(
  label: string,
  before: ReadonlyArray<string>,
  after: ReadonlyArray<string>,
) {
  return [
    ...after
      .filter((tag) => !before.includes(tag))
      .map((tag) => `${label} hidden in ${languageName(tag)}`),
    ...before
      .filter((tag) => !after.includes(tag))
      .map((tag) => `${label} shown in ${languageName(tag)}`),
  ];
}

/** The site languages other than the default language, in site order. */
function otherLanguages(definition: SiteDefinition): string[] {
  const { languages } = definition.site;
  return languages.available.filter((tag) => tag !== languages.default);
}

/**
 * The stored translations of one language, by field path, as text a
 * comparison can use. A site that does not have the language has none.
 */
function storedTranslationValues(
  definition: SiteDefinition,
  language: string,
): Map<string, string> {
  const values = new Map<string, string>();
  const owners = [definition.site, ...definition.pages, ...definition.blog.posts];
  for (const owner of owners) {
    for (const [path, translation] of Object.entries(
      owner.translations?.[language] ?? {},
    )) {
      values.set(path, JSON.stringify(translation.value));
    }
  }
  return values;
}

function uniqueInOrder(values: ReadonlyArray<string>) {
  return [...new Set(values)];
}

function summaryLine(title: string, entries: ReadonlyArray<string>) {
  return `${title} — ${entries.join(", ")}`;
}

/** The bucket key of the changes to one language's text under one heading. */
function languageBucketKey(key: string, language: string) {
  return `${key}@${language}`;
}

function bucket(buckets: Map<string, ChangeBucket>, key: string) {
  const found = buckets.get(key);
  if (found !== undefined) return found;
  const created: ChangeBucket = { content: [], design: [] };
  buckets.set(key, created);
  return created;
}

/** The heading one field belongs under: its page, the blog, or the settings. */
function bucketKey(field: EditableSiteField) {
  if (field.group === "Blog") return blogTitle;
  return field.pageId === undefined ? siteSettingsTitle : `page:${field.pageId}`;
}

/**
 * Only the sentences about what a visitor will see.
 *
 * `publicEffect` ends by saying that reading the review neither approves nor
 * publishes anything. That sentence is true on a screen that only shows the
 * change, and wrong on a screen that carries an Approve control, so a screen
 * that can approve reads the visitor sentences through this function.
 */
export function contentChangeVisitorEffect(
  summary: ContentChangeSummary,
): string {
  return summary.publicEffect.endsWith(reviewDisclaimer)
    ? summary.publicEffect
        .slice(0, summary.publicEffect.length - reviewDisclaimer.length)
        .trim()
    : summary.publicEffect;
}

/**
 * Compare the published definition with the draft definition and describe the
 * difference in the words a site owner uses.
 *
 * Every page is covered, not only the home page: a change on any page, a new
 * page, a removed page, a removed section and a reordered page all appear in
 * the result.
 */
export function createContentChangeSummary(input: {
  base: SiteDefinition;
  draft: SiteDefinition;
  /**
   * The installation's section registry. With it, a changed text inside an
   * installation-registered section is named by its section and field, and
   * the section by its own label.
   */
  pageComponents?: PageComponentRegistry;
}): ContentChangeSummary {
  const { pageComponents } = input;
  const baseFields = listEditableSiteFields(input.base, pageComponents);
  const draftFields = listEditableSiteFields(input.draft, pageComponents);
  const sectionLabel = (section: PageSection) =>
    pageSectionLabel(section, pageComponents);
  const baseValues = new Map(
    baseFields.map((field) => [field.path, fieldValueKey(field)]),
  );
  const draftPaths = new Set(draftFields.map(({ path }) => path));
  const basePages = new Map(input.base.pages.map((page) => [page.id, page]));
  const draftPages = new Map(input.draft.pages.map((page) => [page.id, page]));
  const createdPageIds = new Set(
    input.draft.pages
      .filter((page) => !basePages.has(page.id))
      .map((page) => page.id),
  );
  const basePosts = input.base.blog?.posts ?? [];
  const draftPosts = input.draft.blog?.posts ?? [];
  const basePostIds = new Set(basePosts.map(({ id }) => id));
  const draftPostIds = new Set(draftPosts.map(({ id }) => id));
  // A blog field's path starts with its post id, and a new post is reported as
  // one whole post, so its fields are left out the way a new page's are.
  const newPostPrefixes = draftPosts
    .filter(({ id }) => !basePostIds.has(id))
    .map(({ id }) => `${id}.`);
  const buckets = new Map<string, ChangeBucket>();

  for (const field of draftFields) {
    // A new page is reported as one whole page, not as a list of every field
    // it happens to contain.
    if (field.pageId !== undefined && createdPageIds.has(field.pageId)) continue;
    if (
      field.group === "Blog" &&
      newPostPrefixes.some((prefix) => field.path.startsWith(prefix))
    ) {
      continue;
    }
    if (baseValues.get(field.path) === fieldValueKey(field)) continue;
    const entries = bucket(buckets, bucketKey(field));
    (field.group === "Design" ? entries.design : entries.content).push(
      fieldName(field),
    );
  }

  // The text of each other language (#301). A translation that was written,
  // changed or taken out is a change in that language. A change to the
  // default-language text alone is not: the translation did not change, and
  // the "to check" count says that it needs a look.
  const draftFieldsByPath = new Map(draftFields.map((field) => [field.path, field]));
  const draftLanguages = otherLanguages(input.draft);
  /** Whether a heading has a change in the default or any other language. */
  const changedInAnyLanguage = (key: string) =>
    buckets.has(key) ||
    draftLanguages.some((tag) => buckets.has(languageBucketKey(key, tag)));
  for (const language of draftLanguages) {
    const before = storedTranslationValues(input.base, language);
    const after = storedTranslationValues(input.draft, language);
    for (const path of new Set([...after.keys(), ...before.keys()])) {
      if (before.get(path) === after.get(path)) continue;
      const field = draftFieldsByPath.get(path);
      // A field the draft no longer has went with its section, its page or
      // its post, and that has a line of its own.
      if (field === undefined) continue;
      if (field.pageId !== undefined && createdPageIds.has(field.pageId)) continue;
      if (newPostPrefixes.some((prefix) => path.startsWith(prefix))) continue;
      bucket(buckets, languageBucketKey(bucketKey(field), language)).content.push(
        fieldName(field),
      );
    }
  }

  // A page's sections and the order of the pages are not editable fields, so
  // compare them here. A visitor sees both. The page name and the web address
  // are editable fields, so the loop above already reported them; see
  // ADR-0033.
  //
  // `goneSections` holds the card heading of every section the draft dropped,
  // so the loop over the base fields below can leave those fields out: one
  // gone section reads as one line, not as a list of every field it held.
  const goneSections = new Map<string, Set<string>>();
  for (const page of input.draft.pages) {
    const before = basePages.get(page.id);
    if (before === undefined) continue;
    const entries = bucket(buckets, `page:${page.id}`);
    const draftSectionIds = new Set(page.sections.map(({ id }) => id));
    const beforeSectionIds = new Set(before.sections.map(({ id }) => id));
    const gone = new Set<string>();
    for (const section of before.sections) {
      if (draftSectionIds.has(section.id)) continue;
      entries.content.push(`${sectionLabel(section)} removed`);
      gone.add(sectionLabel(section));
    }
    goneSections.set(page.id, gone);
    for (const section of page.sections) {
      const previous = before.sections.find(({ id }) => id === section.id);
      if (previous === undefined) {
        entries.content.push(`${sectionLabel(section)} added`);
      }
      // A section hidden in a language, or shown in it again (#300). A new
      // section that starts hidden in some languages says so too.
      entries.content.push(
        ...sectionLanguageLines(
          sectionLabel(section),
          previous?.hiddenIn ?? [],
          section.hiddenIn ?? [],
        ),
      );
    }
    // The languages the page is shown in ("This page in", #300).
    for (const tag of input.draft.site.languages.available) {
      const was = isShownInLanguage(before, tag);
      const is = isShownInLanguage(page, tag);
      if (was === is) continue;
      entries.content.push(
        is
          ? `Page now shown in ${languageName(tag)}`
          : `Page no longer shown in ${languageName(tag)}`,
      );
    }
    // Order is only a change when the same sections are in a new order. A
    // section that came or went is already one line of its own.
    const keptBefore = before.sections
      .filter(({ id }) => draftSectionIds.has(id))
      .map(({ id }) => id);
    const keptDraft = page.sections
      .filter(({ id }) => beforeSectionIds.has(id))
      .map(({ id }) => id);
    if (keptBefore.join(",") !== keptDraft.join(",")) {
      entries.design.push("Section order");
    }
  }
  const basePageOrder = input.base.pages
    .filter(({ id }) => draftPages.has(id))
    .map(({ id }) => id);
  const draftPageOrder = input.draft.pages
    .filter(({ id }) => basePages.has(id))
    .map(({ id }) => id);
  if (basePageOrder.join(",") !== draftPageOrder.join(",")) {
    bucket(buckets, siteSettingsTitle).content.push("Page order");
  }
  const languageLines = languageSettingsChanges(input.base, input.draft);
  if (languageLines.length > 0) {
    bucket(buckets, siteSettingsTitle).content.push(...languageLines);
  }

  for (const field of baseFields) {
    if (draftPaths.has(field.path)) continue;
    // A removed page is reported as one whole page for the same reason.
    if (field.pageId !== undefined && !draftPages.has(field.pageId)) continue;
    // A design choice cannot disappear on its own: it goes when its section
    // goes, and that section's own line already says so.
    if (field.group === "Design") continue;
    if (
      field.pageId !== undefined &&
      field.section !== undefined &&
      goneSections.get(field.pageId)?.has(field.section) === true
    ) {
      continue;
    }
    // A blog post that is gone is reported as one post below.
    if (field.group === "Blog") continue;
    // Something gone is a content change, even when it held a design choice.
    bucket(buckets, bucketKey(field)).content.push(removedName(field));
  }

  // Posts are not pages, so they get their own lines under the blog heading.
  for (const post of basePosts) {
    if (draftPostIds.has(post.id)) continue;
    bucket(buckets, blogTitle).content.push(`${post.title} removed`);
  }
  for (const post of draftPosts) {
    if (basePostIds.has(post.id)) continue;
    bucket(buckets, blogTitle).content.push(`${post.title} added`);
  }
  // The languages a post is shown in ("This post in", #398), named the way
  // a page's languages are.
  for (const post of draftPosts) {
    const before = basePosts.find(({ id }) => id === post.id);
    if (before === undefined) continue;
    for (const tag of input.draft.site.languages.available) {
      const was = isShownInLanguage(before, tag);
      const is = isShownInLanguage(post, tag);
      if (was === is) continue;
      bucket(buckets, blogTitle).content.push(
        is
          ? `${post.title} now shown in ${languageName(tag)}`
          : `${post.title} no longer shown in ${languageName(tag)}`,
      );
    }
  }

  const pages: ContentPageChange[] = [];
  for (const page of input.draft.pages) {
    const created = createdPageIds.has(page.id);
    const entries = buckets.get(`page:${page.id}`) ?? {
      content: [],
      design: [],
    };
    const languageFields = draftLanguages.flatMap((language) => {
      const found = buckets.get(languageBucketKey(`page:${page.id}`, language));
      return found === undefined
        ? []
        : found.content.map((name) => `${name} (${languageName(language)})`);
    });
    const fields = uniqueInOrder([
      ...entries.content,
      ...entries.design,
      ...languageFields,
    ]);
    if (!created && fields.length === 0) continue;
    pages.push({
      pageId: page.id,
      title: pageDisplayTitle(page),
      path: pagePath(page),
      state: created ? "created" : "changed",
      changedFields: created ? [] : fields,
    });
  }
  for (const page of input.base.pages) {
    if (draftPages.has(page.id)) continue;
    pages.push({
      pageId: page.id,
      title: pageDisplayTitle(page),
      path: pagePath(page),
      state: "removed",
      changedFields: [],
    });
  }

  const changedDocuments: string[] = [];
  const designChanges: string[] = [];
  /** Turn one heading's collected entries into at most two summary lines. */
  function emit(title: string, key: string) {
    const entries = buckets.get(key);
    if (entries === undefined) return;
    if (entries.content.length > 0) {
      changedDocuments.push(summaryLine(title, uniqueInOrder(entries.content)));
    }
    if (entries.design.length > 0) {
      designChanges.push(summaryLine(title, uniqueInOrder(entries.design)));
    }
  }
  /** The lines of one heading, then one line for each other language. */
  function emitWithLanguages(title: string, key: string) {
    emit(title, key);
    for (const language of draftLanguages) {
      emit(
        `${title} (${languageName(language)})`,
        languageBucketKey(key, language),
      );
    }
  }
  for (const page of pages) {
    if (page.state === "created") {
      changedDocuments.push(`${page.title} — new page at ${page.path}`);
      continue;
    }
    if (page.state === "removed") {
      changedDocuments.push(`${page.title} — page removed`);
      continue;
    }
    emitWithLanguages(page.title, `page:${page.pageId}`);
  }
  emitWithLanguages(blogTitle, blogTitle);
  emitWithLanguages(siteSettingsTitle, siteSettingsTitle);

  const effects: string[] = [];
  for (const page of pages) {
    if (page.state !== "created") continue;
    effects.push(`Visitors get a new page at ${page.path}.`);
  }
  for (const page of pages) {
    if (page.state !== "removed") continue;
    effects.push(`The page at ${page.path} is gone.`);
  }
  // A page that moves needs its own sentence. This summary is what a draft an
  // agent wrote is reviewed against before it is approved, so a move the agent
  // made is named here rather than left to be noticed. The owner's own two
  // ways of changing an address say it where they are: the Rename control,
  // which knows what is published, and the hint on the Web address field. See
  // ADR-0033.
  for (const page of input.draft.pages) {
    const before = basePages.get(page.id);
    if (before === undefined || before.slug === page.slug) continue;
    effects.push(
      `The page at ${pagePath(before)} moves to ${pagePath(page)}, and the old address stops working.`,
    );
  }
  for (const page of pages) {
    if (page.state !== "changed") continue;
    effects.push(`The page at ${page.path} changes.`);
  }
  if (changedInAnyLanguage(blogTitle)) {
    effects.push("The blog changes.");
  }
  // A new address mode moves every page. Redirects are out of scope for v1
  // (spec #291 section 8), so the old addresses stop working.
  const addressMode = input.draft.site.languages.addressMode;
  if (input.base.site.languages.addressMode !== addressMode) {
    effects.push(
      addressMode === "prefixed"
        ? `Every page moves to an address that starts with its language, such as /${input.draft.site.languages.default}/. The old page addresses stop working. Blog addresses do not change.`
        : "Pages go back to addresses without a language. Every address that starts with a language stops working. Blog addresses do not change.",
    );
  }
  if (changedInAnyLanguage(siteSettingsTitle)) {
    effects.push("Settings that every page shares change.");
  }
  if (effects.length === 0) {
    effects.push("Nothing on the public site changes.");
  }
  const translationNeeds = contentTranslationNeeds(input.draft, pageComponents);
  return Object.freeze({
    pages: Object.freeze(pages),
    changedDocuments: Object.freeze(changedDocuments),
    designChanges: Object.freeze(designChanges),
    publicEffect: [...effects, reviewDisclaimer].join(" "),
    ...(translationNeeds.length === 0
      ? {}
      : { translationNeeds: Object.freeze(translationNeeds) }),
  });
}

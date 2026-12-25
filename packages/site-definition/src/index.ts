import {
  installedSiteDefinitionError,
  requireUniqueSectionIds,
} from "./section-ids";
import { blogPostDatePattern, isBlogPostDate } from "./blog-post-date";
import {
  RICH_TEXT_VERSION,
  SAFE_RICH_TEXT_LINK_PATTERN,
  validateRichTextDocument,
  type RichTextDocument,
} from "./rich-text";
import type {
  CallToActionVariant,
  HeroVariant,
  ProofVariant,
  ServicesVariant,
  SiteDesign,
} from "./design-tokens";
import { designContract } from "./design-tokens";
export { designContract } from "./design-tokens";
import publishedSite from "./published-site.json";
import {
  projectPublishedSiteDefinition,
  projectSiteDefinitionSchema,
  projectedItemIdPattern,
  registeredArrayItems,
} from "./site-definition-projection.mjs";
import { assertSiteLanguagesValid } from "./languages";
import { languageTagPattern } from "./language-tag";
import validateSiteDefinition from "./site-definition-validator.mjs";
import {
  isSiteDefinitionWithPageComponents,
  type PageComponentRegistry,
} from "./page-component-registry";
import { withoutRefusedTranslationBases } from "./editable-fields";
import {
  homePageSlug,
  pageMediaOccurrenceId,
  pageMediaOccurrenceIdPattern,
  pageMediaSlots,
  pageSlugMaxLength,
  pageSlugPattern,
  reservedPageSlugs,
  type PageMediaSlot,
} from "./pages";
import {
  canonicalOriginMaxLength,
  canonicalOriginPattern,
  seoDescriptionMaxLength,
  seoKeywordLimit,
  seoKeywordMaxLength,
  seoShareImageAltMaxLength,
  seoShareImageUrlMaxLength,
  seoShareImageUrlPattern,
  seoTitleMaxLength,
} from "./seo";
import {
  everySiteLink,
  siteHrefMailtoPattern,
  siteHrefPageId,
} from "./site-href";

export * from "./rich-text";

declare const siteIdBrand: unique symbol;

export {
  bindSiteMediaOccurrence,
  SiteMediaOccurrencePageError,
} from "./media";
export {
  mediaAssetIdFromImageAddress,
  mediaAssetIdFromPublishedPath,
  mediaImageSrc,
  resolveMediaImageSrc,
  siteDefinitionMediaAssetIds,
  siteDefinitionReferencedMediaAssetIds,
  type MediaImageDelivery,
} from "./media-references";

export type SiteId = string & {
  readonly [siteIdBrand]: "SiteId";
};

export function createSiteId(value: string): SiteId {
  if (!/^site_[a-z0-9_]+$/.test(value)) {
    throw new TypeError(
      `Site IDs must start with "site_" and contain lowercase letters, numbers, or underscores: ${value}`,
    );
  }

  return value as SiteId;
}

/**
 * Where a link goes.
 *
 * - `#anchor` jumps to a section on the home page. This is the original
 *   shorthand, kept exactly as every stored definition already wrote it, and
 *   it always means the home page even when it is read on another page. See
 *   ADR-0022.
 * - `mailto:` opens a mail client addressed to the written address.
 * - `page:<pageId>` opens a page in this site, referenced by its stable id so
 *   a slug rename (#159) does not break the link.
 * - `page:<pageId>#<anchor>` opens a section on a page in this site.
 * - `blog` opens the Blog.
 *
 * Read a stored value with `parseSiteHref`; turn one into the address a
 * browser follows with `resolveSiteHref`. Both live in `site-href.ts`.
 */
export type SiteHref =
  | `#${string}`
  | `mailto:${string}`
  | `page:${string}`
  | "blog";

declare const blogPostIdBrand: unique symbol;
export type BlogPostId = string & {
  readonly [blogPostIdBrand]: "BlogPostId";
};

export function createBlogPostId(value: string): BlogPostId {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(
      value,
    )
  ) {
    throw new TypeError("blog_post_id_invalid");
  }
  return value as BlogPostId;
}

/**
 * A picture used when a page, post or campaign is shared as a link.
 *
 * `url` is either a path on this site, such as `/api/media/asset_hero`, or an
 * absolute `https://` address. Relative paths become absolute at render time
 * using the site's canonical origin, because link previews and email clients
 * cannot resolve a path.
 */
export type SeoShareImage = Readonly<{
  url: string;
  alt: string;
}>;

/**
 * The owner-filled metadata that decides how one piece of content looks in
 * search results and in link previews. Every field may be left blank; the
 * renderer supplies a fallback. See `seo.ts` for the fallback rules.
 *
 * Site pages, blog posts and newsletter campaigns all use this same field set,
 * so one drafting tool can fill any of the three.
 */
export type SeoMetadata = Readonly<{
  title: string;
  description: string;
  keywords: ReadonlyArray<string>;
  shareImage: SeoShareImage | null;
}>;

/**
 * The languages a site serves. See ADR-0052 and ADR-0053.
 *
 * - `default` is the default language, as a BCP 47 tag. Its text is stored in
 *   the ordinary fields.
 * - `available` lists every site language, the default language included.
 * - `addressMode` is `single` (today's addresses, with no language in them) or
 *   `prefixed` (`/<lang>/`, `/<lang>/<slug>`).
 * - `blogWords` holds the word of the blog addresses in a language, for
 *   example `{ "fr": "blogue" }` for `/fr/blogue/<slug>`. A language with no
 *   word uses `blog`. Only a `prefixed` site uses it: a `single` site always
 *   serves `/blog` (decision 5, ADR-0065).
 */
export type SiteLanguages = Readonly<{
  default: string;
  available: ReadonlyArray<string>;
  addressMode: "single" | "prefixed";
  blogWords?: Readonly<Record<string, string>>;
}>;

/** The text of a translatable field: a string, or a rich-text document. */
export type TranslationText = string | RichTextDocument;

/**
 * The text of one field in one non-default site language.
 *
 * `basis` is a copy of the default-language value when the translation was
 * written or last confirmed. The translation is out of date when the
 * default-language value no longer matches it. It is never published as a
 * rich-text file. See ADR-0052 section 4 (decision 14).
 *
 * An absent `basis` means the translation was not checked against any
 * default-language text, so it is out of date. Load, upgrade, restore and
 * recovery remove a stored basis that the field would refuse as its text
 * (#391, ADR-0069).
 */
export type Translation = Readonly<{
  value: TranslationText;
  basis?: TranslationText;
}>;

/**
 * The translations held by one owner (the site, a page or a post): keyed by
 * language, then by the full editable field path. See ADR-0052 section 3.
 */
export type Translations = Readonly<
  Record<string, Readonly<Record<string, Translation>>>
>;

/**
 * The languages a page or a post is shown in. Absent means every site
 * language.
 */
export type ShownInLanguages = Readonly<{
  languages?: ReadonlyArray<string>;
  translations?: Translations;
}>;

/** The languages a section is hidden in. Absent means shown everywhere. */
type SectionLanguageVisibility = Readonly<{
  hiddenIn?: ReadonlyArray<string>;
}>;

export type BlogPost = ShownInLanguages & Readonly<{
  id: BlogPostId;
  revision: number;
  collectionState: "active";
  targetVisibility: "public" | "unpublished";
  slug: string;
  title: string;
  excerpt: string;
  seo: SeoMetadata;
  /**
   * The large picture the post leads with, chosen through the shared media
   * picker and stored as its public media path `/api/media/<assetId>`, an
   * address and an alt text like a share image. `null` means the post has no
   * header image. See ADR-0013.
   */
  mainImage: SeoShareImage | null;
  body: RichTextDocument;
  /**
   * The date shown on the post: `YYYY-MM-DD`, or `YYYY-MM` for a month and
   * year only. One date for every language. Absent, the post shows no date
   * (ADR-0077).
   */
  publishedOn?: string;
}>;

export type SiteLink = Readonly<{
  id: string;
  label: string;
  href: SiteHref;
}>;

export type SiteMediaCrop = Readonly<{
  x: number;
  y: number;
  width: number;
  height: number;
}>;

export type SiteMediaOccurrence = Readonly<{
  /**
   * A page's hero or detail media slot. The home page keeps its two
   * historical ids, `occurrence_home_hero` and `occurrence_home_detail`; any
   * other page's id is built from its own page id. See
   * `pageMediaOccurrenceId` in `pages.ts` and ADR-0026.
   */
  occurrenceId: `occurrence_${string}_${PageMediaSlot}`;
  revision: number;
  asset: Readonly<{
    assetId: string;
    width: number;
    height: number;
    contentType: "image/jpeg" | "image/png" | "image/webp" | "image/avif";
  }>;
  crop: SiteMediaCrop | null;
}>;

export type HeroSection = SectionLanguageVisibility & Readonly<{
  id: string;
  type: "hero";
  variant: HeroVariant;
  eyebrow: string;
  title: string;
  summary: string;
  primaryAction: SiteLink;
  secondaryAction: SiteLink;
}>;

export type ServicesSection = SectionLanguageVisibility & Readonly<{
  id: string;
  type: "services";
  variant: ServicesVariant;
  eyebrow: string;
  title: string;
  introduction: string;
  items: ReadonlyArray<
    Readonly<{
      id: string;
      number: string;
      title: string;
      description: string;
    }>
  >;
}>;

export type ProofSection = SectionLanguageVisibility & Readonly<{
  id: string;
  type: "proof";
  variant: ProofVariant;
  quote: string;
  attribution: string;
  metrics: ReadonlyArray<
    Readonly<{
      id: string;
      value: string;
      label: string;
    }>
  >;
}>;

export type CallToActionSection = SectionLanguageVisibility & Readonly<{
  id: string;
  type: "callToAction";
  variant: CallToActionVariant;
  eyebrow: string;
  title: string;
  body: RichTextDocument;
  action: SiteLink;
}>;

/**
 * Installation-defined components use one stable envelope so adopting a site
 * never requires adding its private component names to the foundation union.
 * The installation registry owns the schema for `props`.
 */
export type RegisteredPageSection = SectionLanguageVisibility & Readonly<{
  id: string;
  type: "registered";
  component: string;
  props: Readonly<Record<string, unknown>>;
  variant?: undefined;
}>;

export type PageSection =
  | HeroSection
  | ServicesSection
  | ProofSection
  | CallToActionSection
  | RegisteredPageSection;

/**
 * One page of the site.
 *
 * A page is served at `/<slug>`. The home page has the root slug, an empty
 * string, so it is served at `/`. `id` never changes once a page is created,
 * so a renamed slug keeps every link and every stored field path working.
 *
 * See ADR-0016.
 */
export type SitePage = ShownInLanguages & Readonly<{
  id: string;
  slug: string;
  /** What the Pages list calls this page, and its SEO title fallback. */
  title: string;
  media?: ReadonlyArray<SiteMediaOccurrence>;
  seo: SeoMetadata;
  sections: ReadonlyArray<PageSection>;
}>;

export type SiteDefinition = Readonly<{
  definitionVersion: "1.8.0";
  schemaVersion: "1.8.0";
  design: SiteDesign;
  site: Readonly<{
    id: SiteId;
    name: string;
    description: string;
    /**
     * The public address this site serves from, such as
     * `https://example.com`, with no trailing slash. It is the base for every
     * canonical and share URL the public pages emit. An empty string means the
     * installation has not set it yet, and the renderer then emits no
     * canonical or share URL rather than a wrong one.
     */
    canonicalOrigin: string;
    navigation: ReadonlyArray<SiteLink>;
    footer: string;
    languages: SiteLanguages;
    translations?: Translations;
  }>;
  /**
   * Every page of the site. Exactly one of them has the root slug: that one is
   * the home page. Read it with `homePage`.
   */
  pages: ReadonlyArray<SitePage>;
  blog: Readonly<{
    id: "blog";
    posts: ReadonlyArray<BlogPost>;
  }>;
}>;

export type SiteDefinitionSchemaVersion = SiteDefinition["schemaVersion"];
export type StoredSiteDefinitionSchemaVersion =
  | "1.0.0"
  | "1.1.0"
  | "1.2.0"
  | "1.3.0"
  | "1.4.0"
  | "1.5.0"
  | "1.6.0"
  | "1.7.0"
  | SiteDefinitionSchemaVersion;

function isSiteDefinitionRecord(
  value: unknown,
): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * A stored definition in the current schema. Give `pageComponents` to check
 * the translations of registered section text too. A stored `basis` the
 * field would refuse is taken out, and the translation text is kept, so a
 * stored site always loads (#391, ADR-0069). When no basis is refused, the
 * definition keeps the same canonical JSON.
 */
export function upgradeSiteDefinition(
  value: unknown,
  pageComponents?: PageComponentRegistry,
): SiteDefinition {
  const upgraded = projectSiteDefinitionSchema(value);
  if (
    !isSiteDefinitionRecord(upgraded) ||
    !Array.isArray(upgraded.pages) ||
    !isSiteDefinitionRecord(upgraded.blog) ||
    !Array.isArray(upgraded.blog.posts)
  ) {
    throw new TypeError("site_definition_invalid");
  }
  for (const page of upgraded.pages) {
    if (!isSiteDefinitionRecord(page) || !Array.isArray(page.sections)) {
      throw new TypeError("site_definition_invalid");
    }
    for (const section of page.sections) {
      if (
        isSiteDefinitionRecord(section) &&
        section.type === "callToAction"
      ) {
        validateRichTextDocument(section.body as RichTextDocument);
      }
    }
  }
  for (const post of upgraded.blog.posts) {
    if (!isSiteDefinitionRecord(post)) {
      throw new TypeError("site_definition_invalid");
    }
    validateRichTextDocument(post.body as RichTextDocument);
  }
  return withoutRefusedTranslationBases(
    upgraded as SiteDefinition,
    undefined,
    pageComponents,
  );
}

export const siteDefinitionSchema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://foundrycms.dev/schemas/site-definition/1.8.0",
  title: "Foundry CMS Site Definition",
  type: "object",
  additionalProperties: false,
  required: [
    "definitionVersion",
    "schemaVersion",
    "design",
    "site",
    "pages",
    "blog",
  ],
  properties: {
    definitionVersion: { const: "1.8.0" },
    schemaVersion: { const: "1.8.0" },
    design: {
      type: "object",
      additionalProperties: false,
      required: ["typography", "colour", "spacing", "layout"],
      properties: {
        typography: {
          type: "object",
          additionalProperties: false,
          required: ["heading", "body"],
          properties: {
            heading: {
              enum: designContract.tokens["typography.heading"].values,
            },
            body: {
              enum: designContract.tokens["typography.body"].values,
            },
          },
        },
        colour: {
          type: "object",
          additionalProperties: false,
          required: ["accent", "neutral"],
          properties: {
            accent: {
              enum: designContract.tokens["colour.accent"].values,
            },
            neutral: {
              enum: designContract.tokens["colour.neutral"].values,
            },
          },
        },
        spacing: {
          type: "object",
          additionalProperties: false,
          required: ["section"],
          properties: {
            section: {
              enum: designContract.tokens["spacing.section"].values,
            },
          },
        },
        layout: {
          type: "object",
          additionalProperties: false,
          required: ["contentWidth"],
          properties: {
            contentWidth: {
              enum: designContract.tokens["layout.contentWidth"].values,
            },
          },
        },
      },
    },
    site: {
      type: "object",
      additionalProperties: false,
      required: [
        "id",
        "name",
        "description",
        "canonicalOrigin",
        "navigation",
        "footer",
        "languages",
      ],
      properties: {
        id: { $ref: "#/$defs/siteId" },
        name: { $ref: "#/$defs/text" },
        description: { $ref: "#/$defs/text" },
        canonicalOrigin: { $ref: "#/$defs/canonicalOrigin" },
        navigation: {
          type: "array",
          items: { $ref: "#/$defs/link" },
        },
        footer: { $ref: "#/$defs/text" },
        languages: { $ref: "#/$defs/siteLanguages" },
        translations: { $ref: "#/$defs/translations" },
      },
    },
    pages: {
      $comment:
        "Exactly one page carries the root slug. That page is the home page, " +
        "and `homePage` in pages.ts returns it. Duplicate page ids and " +
        "duplicate slugs are rejected by isBaseSiteDefinition, because JSON " +
        "Schema cannot compare one property across array items.",
      type: "array",
      minItems: 1,
      items: { $ref: "#/$defs/sitePage" },
      contains: {
        type: "object",
        properties: { slug: { const: homePageSlug } },
        required: ["slug"],
      },
      minContains: 1,
      maxContains: 1,
    },
    blog: {
      type: "object",
      additionalProperties: false,
      required: ["id", "posts"],
      properties: {
        id: { const: "blog" },
        posts: {
          type: "array",
          items: { $ref: "#/$defs/blogPost" },
        },
      },
    },
  },
  $defs: {
    id: {
      type: "string",
      pattern: "^[a-z][a-z0-9_]*$",
    },
    languageTag: {
      $comment:
        "A BCP 47 tag in its usual case: a language of two or three " +
        "lowercase letters, an optional script (`Latn`) and an optional " +
        "region (`CA` or `419`). Examples: `en`, `fr`, `fr-CA`. A longer " +
        "language subtag is not accepted, so a tag can never spell a " +
        "reserved route word such as `blog` or `dash`. See ADR-0056.",
      type: "string",
      pattern: languageTagPattern,
    },
    languageList: {
      $comment:
        "Absent means every site language, so an empty list is not " +
        "accepted: it would be a second way to write the same thing. " +
        "isBaseSiteDefinition checks that each tag is a site language.",
      type: "array",
      minItems: 1,
      uniqueItems: true,
      // The item type is written here as well as in the reference, so the
      // generated validator compares strings for `uniqueItems` and needs no
      // runtime import.
      items: { type: "string", $ref: "#/$defs/languageTag" },
    },
    siteLanguages: {
      $comment:
        "isBaseSiteDefinition checks that `available` holds `default`, " +
        "because JSON Schema cannot compare two properties. See ADR-0052.",
      type: "object",
      additionalProperties: false,
      required: ["default", "available", "addressMode"],
      properties: {
        default: { $ref: "#/$defs/languageTag" },
        available: { $ref: "#/$defs/languageList" },
        addressMode: { enum: ["single", "prefixed"] },
        blogWords: {
          $comment:
            "The word of the blog addresses in each language: " +
            "`/<lang>/<word>/<slug>`. Absent means `blog` in every language, " +
            "so an empty map is not accepted. Two languages may share a word. " +
            "`blog` itself is allowed; no other reserved route word is. " +
            "isBaseSiteDefinition checks that each language is a site " +
            "language, that no word is a site language tag, and that no word " +
            "is a page web address in its own language. Only a `prefixed` " +
            "site uses it. See ADR-0065.",
          type: "object",
          minProperties: 1,
          propertyNames: { $ref: "#/$defs/languageTag" },
          additionalProperties: {
            type: "string",
            maxLength: pageSlugMaxLength,
            pattern: "^[a-z0-9]+(?:-[a-z0-9]+)*$",
            not: {
              enum: reservedPageSlugs.filter((word) => word !== "blog"),
            },
          },
        },
      },
    },
    translationText: {
      anyOf: [{ type: "string" }, { $ref: "#/$defs/richTextDocument" }],
    },
    translations: {
      $comment:
        "Keyed by language, then by the full editable field path. " +
        "isBaseSiteDefinition checks that each language is a non-default " +
        "site language, that each path is a translatable field of the owner, " +
        "and that `value` and `basis` have the type of that field. `basis` " +
        "is a copy of the default-language value (ADR-0052 section 4). " +
        "An absent `basis` means the translation was not checked against " +
        "any default-language text (ADR-0069).",
      type: "object",
      propertyNames: { $ref: "#/$defs/languageTag" },
      additionalProperties: {
        type: "object",
        propertyNames: { type: "string", minLength: 1 },
        additionalProperties: {
          type: "object",
          additionalProperties: false,
          required: ["value"],
          properties: {
            value: { $ref: "#/$defs/translationText" },
            basis: { $ref: "#/$defs/translationText" },
          },
        },
      },
    },
    pageSlug: {
      $comment:
        "The empty root slug is the home page, served at `/`. Every other " +
        "page is served at `/<slug>`. A reserved slug names a route the " +
        "installation already serves, so a page could never be reached there.",
      type: "string",
      maxLength: pageSlugMaxLength,
      pattern: pageSlugPattern,
      not: { enum: [...reservedPageSlugs] },
    },
    sitePage: {
      type: "object",
      additionalProperties: false,
      required: ["id", "slug", "title", "seo", "sections"],
      properties: {
        id: { $ref: "#/$defs/id" },
        slug: { $ref: "#/$defs/pageSlug" },
        title: { $ref: "#/$defs/text" },
        media: {
          $comment:
            "A page holds at most one hero occurrence and at most one " +
            "detail occurrence. JSON Schema cannot compare an occurrence id " +
            "to this page's own id, so it only checks the slot suffix here; " +
            "isBaseSiteDefinition checks that each occurrence id names this " +
            "page. See ADR-0026.",
          type: "array",
          items: { $ref: "#/$defs/mediaOccurrence" },
          allOf: [
            {
              contains: {
                type: "object",
                properties: {
                  occurrenceId: { type: "string", pattern: "_hero$" },
                },
                required: ["occurrenceId"],
              },
              minContains: 0,
              maxContains: 1,
            },
            {
              contains: {
                type: "object",
                properties: {
                  occurrenceId: { type: "string", pattern: "_detail$" },
                },
                required: ["occurrenceId"],
              },
              minContains: 0,
              maxContains: 1,
            },
          ],
        },
        seo: { $ref: "#/$defs/seoMetadata" },
        languages: { $ref: "#/$defs/languageList" },
        translations: { $ref: "#/$defs/translations" },
        sections: {
          type: "array",
          items: {
            oneOf: [
              { $ref: "#/$defs/heroSection" },
              { $ref: "#/$defs/servicesSection" },
              { $ref: "#/$defs/proofSection" },
              { $ref: "#/$defs/callToActionSection" },
              { $ref: "#/$defs/registeredPageSection" },
            ],
          },
        },
      },
    },
    siteId: {
      type: "string",
      pattern: "^site_[a-z0-9_]+$",
    },
    text: {
      type: "string",
      minLength: 1,
    },
    canonicalOrigin: {
      type: "string",
      maxLength: canonicalOriginMaxLength,
      pattern: canonicalOriginPattern,
    },
    seoShareImageUrl: {
      type: "string",
      minLength: 1,
      maxLength: seoShareImageUrlMaxLength,
      // A leading "//" is a protocol-relative address naming another host.
      // Only a single-slash path on this site, or an explicit https
      // address, is accepted.
      pattern: seoShareImageUrlPattern,
    },
    seoMetadata: {
      $comment:
        "Every field may be blank. `seo.ts` supplies the fallback used when " +
        "one is. Blank is how an owner asks for the fallback.",
      type: "object",
      additionalProperties: false,
      required: ["title", "description", "keywords", "shareImage"],
      properties: {
        title: { type: "string", maxLength: seoTitleMaxLength },
        description: { type: "string", maxLength: seoDescriptionMaxLength },
        keywords: {
          type: "array",
          maxItems: seoKeywordLimit,
          uniqueItems: true,
          items: {
            type: "string",
            minLength: 1,
            maxLength: seoKeywordMaxLength,
            pattern: "^[^,\\s](?:[^,]*[^,\\s])?$",
          },
        },
        shareImage: {
          anyOf: [
            { type: "null" },
            {
              type: "object",
              additionalProperties: false,
              required: ["url", "alt"],
              properties: {
                url: { $ref: "#/$defs/seoShareImageUrl" },
                alt: { type: "string", maxLength: seoShareImageAltMaxLength },
              },
            },
          ],
        },
      },
    },
    link: {
      type: "object",
      additionalProperties: false,
      required: ["id", "label", "href"],
      properties: {
        id: { $ref: "#/$defs/id" },
        label: { $ref: "#/$defs/text" },
        href: { $ref: "#/$defs/href" },
      },
    },
    href: {
      $comment:
        "Compatible widening, no schema version step: ADR-0022. The first " +
        "two patterns are unchanged from 1.7.0, so every stored #anchor and " +
        "mailto: value stays valid, byte for byte. `page:<pageId>` and " +
        "`page:<pageId>#<anchor>` reference a page by its stable id; " +
        "isBaseSiteDefinition rejects one that names no page, because JSON " +
        "Schema cannot look a value up in another array. `blog` targets the " +
        "Blog, which always exists.",
      type: "string",
      anyOf: [
        { pattern: "^#[a-z][a-z0-9_]*$" },
        { pattern: siteHrefMailtoPattern },
        { pattern: "^page:[a-z][a-z0-9_]*(#[a-z][a-z0-9_]*)?$" },
        { const: "blog" },
      ],
    },
    registeredPageSection: {
      type: "object",
      additionalProperties: false,
      required: ["id", "type", "component", "props"],
      properties: {
        id: { $ref: "#/$defs/id" },
        type: { const: "registered" },
        component: {
          type: "string",
          pattern: "^[a-z][A-Za-z0-9]*$",
        },
        props: {
          type: "object",
        },
        hiddenIn: { $ref: "#/$defs/languageList" },
      },
    },
    blogPost: {
      type: "object",
      additionalProperties: false,
      required: [
        "id",
        "revision",
        "collectionState",
        "targetVisibility",
        "slug",
        "title",
        "excerpt",
        "seo",
        "mainImage",
        "body",
      ],
      properties: {
        id: {
          type: "string",
          pattern:
            "^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$",
        },
        revision: { type: "integer", minimum: 1 },
        collectionState: { const: "active" },
        targetVisibility: { enum: ["public", "unpublished"] },
        slug: {
          type: "string",
          pattern: "^[a-z0-9]+(?:-[a-z0-9]+)*$",
          maxLength: 120,
        },
        title: { $ref: "#/$defs/text" },
        excerpt: { $ref: "#/$defs/text" },
        seo: { $ref: "#/$defs/seoMetadata" },
        mainImage: {
          anyOf: [
            { type: "null" },
            {
              type: "object",
              additionalProperties: false,
              required: ["url", "alt"],
              properties: {
                url: { $ref: "#/$defs/seoShareImageUrl" },
                alt: { type: "string", maxLength: 300 },
              },
            },
          ],
        },
        body: { $ref: "#/$defs/richTextDocument" },
        publishedOn: { type: "string", pattern: blogPostDatePattern },
        languages: { $ref: "#/$defs/languageList" },
        translations: { $ref: "#/$defs/translations" },
      },
    },
    mediaOccurrence: {
      type: "object",
      additionalProperties: false,
      required: ["occurrenceId", "revision", "asset", "crop"],
      properties: {
        occurrenceId: {
          $comment:
            "The home page's own two ids, occurrence_home_hero and " +
            "occurrence_home_detail, match this pattern unchanged. Any " +
            "other page's id is occurrence_<pageId>_hero or " +
            "occurrence_<pageId>_detail. See ADR-0026.",
          type: "string",
          pattern: pageMediaOccurrenceIdPattern.source,
        },
        revision: { type: "integer", minimum: 1 },
        asset: {
          type: "object",
          additionalProperties: false,
          required: ["assetId", "width", "height", "contentType"],
          properties: {
            assetId: { type: "string", pattern: "^asset_[a-z0-9_]+$" },
            width: { type: "integer", minimum: 1 },
            height: { type: "integer", minimum: 1 },
            contentType: {
              enum: ["image/jpeg", "image/png", "image/webp", "image/avif"],
            },
          },
        },
        crop: {
          anyOf: [
            { type: "null" },
            {
              type: "object",
              xFoundryCropWithinSource: true,
              additionalProperties: false,
              required: ["x", "y", "width", "height"],
              properties: {
                x: { type: "number", minimum: 0, maximum: 1 },
                y: { type: "number", minimum: 0, maximum: 1 },
                width: { type: "number", exclusiveMinimum: 0, maximum: 1 },
                height: { type: "number", exclusiveMinimum: 0, maximum: 1 },
              },
            },
          ],
        },
      },
    },
    serviceItem: {
      type: "object",
      additionalProperties: false,
      required: ["id", "number", "title", "description"],
      properties: {
        id: { $ref: "#/$defs/id" },
        number: { $ref: "#/$defs/text" },
        title: { $ref: "#/$defs/text" },
        description: { $ref: "#/$defs/text" },
      },
    },
    metric: {
      type: "object",
      additionalProperties: false,
      required: ["id", "value", "label"],
      properties: {
        id: { $ref: "#/$defs/id" },
        value: { $ref: "#/$defs/text" },
        label: { $ref: "#/$defs/text" },
      },
    },
    heroSection: {
      type: "object",
      additionalProperties: false,
      required: [
        "id",
        "type",
        "variant",
        "eyebrow",
        "title",
        "summary",
        "primaryAction",
        "secondaryAction",
      ],
      properties: {
        id: { $ref: "#/$defs/id" },
        type: { const: "hero" },
        variant: { enum: designContract.variants.hero.values },
        eyebrow: { $ref: "#/$defs/text" },
        title: { $ref: "#/$defs/text" },
        summary: { $ref: "#/$defs/text" },
        primaryAction: { $ref: "#/$defs/link" },
        secondaryAction: { $ref: "#/$defs/link" },
        hiddenIn: { $ref: "#/$defs/languageList" },
      },
    },
    servicesSection: {
      type: "object",
      additionalProperties: false,
      required: [
        "id",
        "type",
        "variant",
        "eyebrow",
        "title",
        "introduction",
        "items",
      ],
      properties: {
        id: { $ref: "#/$defs/id" },
        type: { const: "services" },
        variant: { enum: designContract.variants.services.values },
        eyebrow: { $ref: "#/$defs/text" },
        title: { $ref: "#/$defs/text" },
        introduction: { $ref: "#/$defs/text" },
        items: {
          type: "array",
          items: { $ref: "#/$defs/serviceItem" },
        },
        hiddenIn: { $ref: "#/$defs/languageList" },
      },
    },
    proofSection: {
      type: "object",
      additionalProperties: false,
      required: [
        "id",
        "type",
        "variant",
        "quote",
        "attribution",
        "metrics",
      ],
      properties: {
        id: { $ref: "#/$defs/id" },
        type: { const: "proof" },
        variant: { enum: designContract.variants.proof.values },
        quote: { $ref: "#/$defs/text" },
        attribution: { $ref: "#/$defs/text" },
        metrics: {
          type: "array",
          items: { $ref: "#/$defs/metric" },
        },
        hiddenIn: { $ref: "#/$defs/languageList" },
      },
    },
    callToActionSection: {
      type: "object",
      additionalProperties: false,
      required: [
        "id",
        "type",
        "variant",
        "eyebrow",
        "title",
        "body",
        "action",
      ],
      properties: {
        id: { $ref: "#/$defs/id" },
        type: { const: "callToAction" },
        variant: { enum: designContract.variants.callToAction.values },
        eyebrow: { $ref: "#/$defs/text" },
        title: { $ref: "#/$defs/text" },
        body: { $ref: "#/$defs/richTextDocument" },
        action: { $ref: "#/$defs/link" },
        hiddenIn: { $ref: "#/$defs/languageList" },
      },
    },
    richTextDocument: {
      type: "object",
      additionalProperties: false,
      $comment:
        "Cross-node canonicality, including adjacent equivalent mark runs and CommonMark delimiter flanking, is enforced by validateRichTextDocument through isSiteDefinition.",
      required: ["version", "type", "children"],
      properties: {
        version: { const: RICH_TEXT_VERSION },
        type: { const: "document" },
        children: {
          type: "array",
          items: {
            oneOf: [
              { $ref: "#/$defs/richTextParagraph" },
              { $ref: "#/$defs/richTextHeading" },
              { $ref: "#/$defs/richTextBlockquote" },
              { $ref: "#/$defs/richTextBulletList" },
              { $ref: "#/$defs/richTextOrderedList" },
              { $ref: "#/$defs/richTextImage" },
            ],
          },
        },
      },
    },
    richTextImage: {
      $comment:
        "Image source safety and single-line alt text are enforced by " +
        "validateRichTextDocument through isSiteDefinition.",
      type: "object",
      additionalProperties: false,
      required: ["type", "src", "alt"],
      properties: {
        type: { const: "image" },
        src: {
          type: "string",
          minLength: 1,
          maxLength: 2_048,
          pattern: "^(?:/(?!/)[^\\s]*|https://[^\\s/?#]+[^\\s]*)$",
        },
        alt: {
          type: "string",
          maxLength: 300,
          pattern: "^[^\\u0000\\r\\n\\uD800-\\uDFFF]*$",
        },
      },
    },
    richTextText: {
      type: "object",
      additionalProperties: false,
      required: ["type", "text", "marks"],
      properties: {
        type: { const: "text" },
        text: {
          type: "string",
          minLength: 1,
          pattern: "^[^\\u0000\\r\\n\\uD800-\\uDFFF]*$",
        },
        marks: {
          type: "array",
          oneOf: [
            { maxItems: 0 },
            {
              minItems: 1,
              maxItems: 1,
              prefixItems: [{ const: "bold" }],
            },
            {
              minItems: 1,
              maxItems: 1,
              prefixItems: [{ const: "italic" }],
            },
            {
              minItems: 1,
              maxItems: 1,
              prefixItems: [{ $ref: "#/$defs/richTextLink" }],
            },
            {
              minItems: 2,
              maxItems: 2,
              prefixItems: [{ const: "bold" }, { const: "italic" }],
            },
            {
              minItems: 2,
              maxItems: 2,
              prefixItems: [
                { const: "bold" },
                { $ref: "#/$defs/richTextLink" },
              ],
            },
            {
              minItems: 2,
              maxItems: 2,
              prefixItems: [
                { const: "italic" },
                { $ref: "#/$defs/richTextLink" },
              ],
            },
            {
              minItems: 3,
              maxItems: 3,
              prefixItems: [
                { const: "bold" },
                { const: "italic" },
                { $ref: "#/$defs/richTextLink" },
              ],
            },
          ],
        },
      },
      allOf: [
        {
          if: {
            properties: {
              marks: {
                type: "array",
                contains: { enum: ["bold", "italic"] },
              },
            },
            required: ["marks"],
          },
          then: {
            properties: {
              text: {
                type: "string",
                pattern: "^\\S(?:[^\\r\\n]*\\S)?$",
              },
            },
          },
        },
      ],
    },
    richTextLink: {
      type: "object",
      additionalProperties: false,
      required: ["type", "href"],
      properties: {
        type: { const: "link" },
        href: {
          type: "string",
          minLength: 1,
          maxLength: 2048,
          pattern: SAFE_RICH_TEXT_LINK_PATTERN,
        },
      },
    },
    richTextParagraph: {
      type: "object",
      additionalProperties: false,
      required: ["type", "children"],
      properties: {
        type: { const: "paragraph" },
        children: {
          type: "array",
          items: { $ref: "#/$defs/richTextText" },
        },
      },
    },
    richTextHeading: {
      type: "object",
      additionalProperties: false,
      required: ["type", "level", "children"],
      properties: {
        type: { const: "heading" },
        level: { type: "integer", minimum: 2, maximum: 5 },
        children: {
          type: "array",
          items: { $ref: "#/$defs/richTextText" },
        },
      },
    },
    richTextBlockquote: {
      type: "object",
      additionalProperties: false,
      required: ["type", "children"],
      properties: {
        type: { const: "blockquote" },
        children: {
          type: "array",
          minItems: 1,
          items: { $ref: "#/$defs/richTextParagraph" },
        },
      },
    },
    richTextListItem: {
      type: "object",
      additionalProperties: false,
      required: ["type", "children"],
      properties: {
        type: { const: "listItem" },
        children: {
          type: "array",
          minItems: 1,
          maxItems: 1,
          items: { $ref: "#/$defs/richTextParagraph" },
        },
      },
    },
    richTextBulletList: {
      type: "object",
      additionalProperties: false,
      required: ["type", "children"],
      properties: {
        type: { const: "bulletList" },
        children: {
          type: "array",
          minItems: 1,
          items: { $ref: "#/$defs/richTextListItem" },
        },
      },
    },
    richTextOrderedList: {
      type: "object",
      additionalProperties: false,
      required: ["type", "children"],
      properties: {
        type: { const: "orderedList" },
        children: {
          type: "array",
          minItems: 1,
          items: { $ref: "#/$defs/richTextListItem" },
        },
      },
    },
  },
} as const;

export function isSiteDefinition(value: unknown): value is SiteDefinition {
  return isSiteDefinitionWithPageComponents(value);
}

export function isBaseSiteDefinition(value: unknown): value is SiteDefinition {
  if (!validateSiteDefinition(value)) return false;
  try {
    const definition = value as SiteDefinition;
    const pageIds = new Set<string>();
    const pageSlugs = new Set<string>();
    definition.pages.forEach((page) => {
      if (pageIds.has(page.id) || pageSlugs.has(page.slug)) {
        throw new TypeError("site_page_identity_duplicate");
      }
      pageIds.add(page.id);
      pageSlugs.add(page.slug);
      page.sections.forEach((section) => {
        if (section.type === "callToAction") {
          validateRichTextDocument(section.body);
        }
        // Every item of an array in registered props has a stable id, so a
        // translation can name it after a reorder (ADR-0052 section 2). JSON
        // Schema cannot see which props are arrays of items, so this walk
        // checks it, with the same item rule the 1.8.0 projection uses.
        if (section.type === "registered") {
          const itemIds = new Set<string>();
          for (const item of registeredArrayItems(section.props)) {
            if (
              typeof item.id !== "string" ||
              !projectedItemIdPattern.test(item.id) ||
              itemIds.has(item.id)
            ) {
              throw new TypeError("site_registered_item_id_invalid");
            }
            itemIds.add(item.id);
          }
        }
      });
      // JSON Schema cannot compare an occurrence id to the id of the page
      // that holds it, so this walk rejects an occurrence id built for a
      // different page — one page's media accidentally carrying another
      // page's id. See ADR-0026.
      const ownOccurrenceIds = new Set<string>(
        pageMediaSlots.map((slot) => pageMediaOccurrenceId(page, slot)),
      );
      (page.media ?? []).forEach((occurrence) => {
        if (!ownOccurrenceIds.has(occurrence.occurrenceId)) {
          throw new TypeError("site_media_occurrence_page_mismatch");
        }
      });
    });
    // A section id is unique across the whole site, not only on its page
    // (ADR-0072). JSON Schema cannot compare ids across pages.
    requireUniqueSectionIds(definition);
    // A `page:` href must name a page that exists. JSON Schema cannot look a
    // value up in another array, so this is a runtime check, the same way
    // duplicate page ids and slugs are checked above. See ADR-0022.
    for (const { link } of everySiteLink(definition)) {
      const targetId = siteHrefPageId(link.href);
      if (targetId !== null && !pageIds.has(targetId)) {
        throw new TypeError("site_href_page_absent");
      }
    }
    const postIds = new Set<string>();
    const postSlugs = new Set<string>();
    definition.blog.posts.forEach((post) => {
      validateRichTextDocument(post.body);
      // The schema checks the shape of the date. This checks that the day
      // exists, so 31 February is refused.
      if (post.publishedOn !== undefined && !isBlogPostDate(post.publishedOn)) {
        throw new TypeError("blog_post_date_invalid");
      }
      if (postIds.has(post.id) || postSlugs.has(post.slug)) {
        throw new TypeError("blog_post_identity_duplicate");
      }
      postIds.add(post.id);
      postSlugs.add(post.slug);
    });
    assertSiteLanguagesValid(definition, isBaseSiteDefinition);
    return true;
  } catch {
    return false;
  }
}

export function createReferenceSiteDefinition(
  published: unknown,
  pageComponents?: PageComponentRegistry,
): SiteDefinition {
  const current = upgradeSiteDefinition(
    projectPublishedSiteDefinition(published),
    pageComponents,
  );
  const loaded = {
    ...current,
    site: {
      ...current.site,
      id: createSiteId(current.site.id),
    },
  };
  // With the installation's registry, a definition that fails the component
  // check stops the module load here, with a message that names the section
  // and its fields. So an installation gets that message with no change to
  // its own files (#546).
  if (
    pageComponents !== undefined &&
    !isSiteDefinitionWithPageComponents(loaded, pageComponents)
  ) {
    throw installedSiteDefinitionError(loaded, pageComponents);
  }
  return loaded;
}

export const referenceSiteDefinition = createReferenceSiteDefinition(
  publishedSite,
);

export * from "./pages";
export * from "./editable-fields";
export * from "./component-composition";
export * from "./content-merge";
export * from "./page-component-registry";
export * from "./colour-readability";
export * from "./design-tokens";
export * from "./design-presets";
export * from "./blog";
export * from "./blog-post-date";
export * from "./blog-rendering";
export * from "./page-lifecycle";
export * from "./section-ids";
export * from "./seo";
export * from "./site-href";
export * from "./languages";
export * from "./language-tag";
export * from "./blog-words";
export * from "./language-settings";
export {
  assignRegisteredItemIds,
  projectedItemIdPattern,
  ReservedPageSlugError,
} from "./site-definition-projection.mjs";

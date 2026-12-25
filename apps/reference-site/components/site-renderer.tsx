import {
  defaultPageHref,
  homePage,
  homePageSlug,
  pageFieldPath,
  type PageHrefBuilder,
  type PageSection,
  type SiteDefinition,
  type SitePage,
} from "@humber-foundry/site-definition";
import {
  isRecentPostsSection,
  siteDesignAttributes,
  type PageComponentRegistration,
} from "@humber-foundry/site-definition";
import {
  installedPageComponentRegistry,
  sectionDrawsPhoto,
  type InstalledPageComponentRegistration,
} from "@/foundry/page-components";
import type {
  PageComponentRenderContext,
  PageComponentRenderer,
} from "@/foundry/page-component-renderers";
import { SiteHeader } from "@/foundry/site-shell";
import { productStringsFor } from "@/src/product-strings";
import {
  pageProductStringMarks,
  type PublicLanguageContext,
} from "@/src/public-language";
import {
  PublicBlogPostList,
  publicBlogPosts,
} from "./blog-index";
import { languageMarkedText } from "./language-text";
import { recentPostsDrawPhoto, RecentPostsSection } from "./recent-posts";
import {
  SectionUnavailable,
  SectionUnavailableBoundary,
} from "./section-unavailable";

type SiteSectionContext = PageComponentRenderContext &
  Readonly<{ blogPostHref?: (slug: string) => string }>;

/** The product's default renderers of foundation components (ADR-0078). */
const defaultRenderers: Readonly<Record<string, PageComponentRenderer>> = {
  recentPosts: RecentPostsSection,
};

/**
 * How a section of this component is drawn: with the installation's own
 * renderer, or else with the product's default renderer, which marks its own
 * text.
 */
export function sectionRenderer(
  registration: PageComponentRegistration & Partial<InstalledPageComponentRegistration>,
): Readonly<{ renderer: PageComponentRenderer; marksDefaultText: boolean }> {
  return registration.renderer === undefined
    ? { renderer: defaultRenderers[registration.type]!, marksDefaultText: true }
    : { renderer: registration.renderer, marksDefaultText: registration.marksDefaultText === true };
}

/**
 * One section of a page.
 *
 * A section that fails its check, or has no registered component, is
 * refused with a `page_component_renderer_unregistered` error on the public
 * site and in the exact preview. On an editing surface it draws a
 * placeholder instead, and an error its own renderer throws is held to that
 * section, so the rest of the page editor keeps working (#522).
 *
 * The save refuses a section that fails its check, but a stored draft can
 * still hold one. A draft in the installed schema version is loaded with no
 * section check (`readStoredDraft`), so a section that was valid when it was
 * saved fails after a developer changes its component's registration. The
 * editor's working draft also goes through more steps than the save
 * (canvas actions, merges, Undo). In each case the editor loses that one
 * section, not the whole page.
 */
export function SiteSection(context: SiteSectionContext) {
  const validation = installedPageComponentRegistry.validate(context.section);
  const registration = installedPageComponentRegistry.components[
    installedPageComponentRegistry.keyFor(context.section)
  ];
  if (!validation.ok || registration === undefined) {
    const reason = validation.ok
      ? "page_component_renderer_unregistered"
      : `page_component_renderer_unregistered:${JSON.stringify(validation.errors)}`;
    if (context.editingSurface === true) {
      return <SectionUnavailable sectionId={context.section.id} reason={reason} />;
    }
    throw new TypeError(reason);
  }
  if (context.editingSurface !== true) {
    return drawSection(context, registration);
  }
  // The renderer runs in a child component, so a throw from it reaches the
  // boundary. The key is computed only here, on an editing surface.
  return (
    <SectionUnavailableBoundary
      sectionId={context.section.id}
      resetKey={JSON.stringify(context.section)}
    >
      <DrawnSection context={context} registration={registration} />
    </SectionUnavailableBoundary>
  );
}

function DrawnSection({
  context,
  registration,
}: Readonly<{
  context: SiteSectionContext;
  registration: InstalledPageComponentRegistration;
}>) {
  return drawSection(context, registration);
}

function drawSection(
  context: SiteSectionContext,
  registration: InstalledPageComponentRegistration,
) {
  const { renderer, marksDefaultText } = sectionRenderer(registration);
  const drawn = renderer(context);
  const wrapperLanguage = sectionDefaultTextLanguage(context, marksDefaultText);
  return wrapperLanguage === undefined ? (
    drawn
  ) : (
    <div className="lh-default-language-text" lang={wrapperLanguage}>
      {drawn}
    </div>
  );
}

/**
 * The language to wrap a registered section in, or `undefined` for no
 * wrapper. See ADR-0061.
 *
 * A registered component draws its own markup, so the renderer cannot mark
 * one of its texts by itself. A component that marks its own text
 * (`marksDefaultText`) gets no wrapper. For any other component, the section
 * is wrapped in the default language only when every text it shows is
 * default-language text. A section with some translated text stays in the
 * page language, so a translated text never gets a wrong mark.
 */
function sectionDefaultTextLanguage(
  context: PageComponentRenderContext,
  marksDefaultText: boolean,
): string | undefined {
  const defaultText = context.publicLanguage?.defaultText;
  const { section, definition } = context;
  if (
    marksDefaultText ||
    defaultText === undefined ||
    defaultText === null ||
    section.type !== "registered" ||
    definition === undefined
  ) {
    return undefined;
  }
  const page = context.currentPage ?? homePage(definition);
  return defaultText.defaultLanguageSections.has(pageFieldPath(page, section.id))
    ? defaultText.language
    : undefined;
}

/**
 * How the photos of a page load (ADR-0057):
 * - `sections` — one value for each section, in page order. The first
 *   section is at the top of the page, so its photos load at once. When the
 *   first section has no photo, the first section that has one also loads at
 *   once, because it can still be in the first screen. Every later section's
 *   photos load lazily.
 * - `postListFirstPhoto` — the first photo of the home page's post list,
 *   which comes after every section. It loads at once only when no section
 *   draws a photo, because it is then the first photo on the page.
 */
export function photoLoadingFor(
  sections: readonly PageSection[],
  definition: SiteDefinition,
): Readonly<{
  sections: ("lazy" | "eager")[];
  postListFirstPhoto: "lazy" | "eager";
}> {
  const firstWithPhoto = sections.findIndex(
    (section) =>
      sectionDrawsPhoto(section, definition) || recentPostsDrawPhoto(section, definition),
  );
  // With no photo in any section, the index is -1. Section 0 is then marked
  // eager, which changes nothing.
  const lastEager = Math.max(0, firstWithPhoto);
  return {
    sections: sections.map((_, index) => (index <= lastEager ? "eager" : "lazy")),
    postListFirstPhoto: firstWithPhoto === -1 ? "eager" : "lazy",
  };
}

export function SiteRenderer({
  definition,
  page,
  mediaDelivery = "published",
  mediaAccessToken,
  blogPostHref = (slug) => `/blog/${slug}`,
  publicLanguage,
  homeHref = publicLanguage?.homeHref ?? "/",
  blogHref = publicLanguage?.blog.href ?? "/blog",
  pageHref = publicLanguage?.pageHref,
  editingSurface = false,
  language = definition.site.languages.default,
  pageHasRecentPosts = publicLanguage?.pageHasRecentPosts ?? page.sections.some(isRecentPostsSection),
}: {
  definition: SiteDefinition;
  /** The page this route serves. The home page keeps its old output. */
  page: SitePage;
  mediaDelivery?: "authenticated" | "published";
  mediaAccessToken?: string;
  blogPostHref?: (slug: string) => string;
  homeHref?: string;
  blogHref?: string;
  /**
   * Builds the public path of any page other than the home page, for a link
   * that targets one. Defaults to `pagePath`. A revision preview (#156)
   * passes its own builder here, so a page-scoped link resolves inside the
   * preview the same way `homeHref` already lets a home-page link do.
   */
  pageHref?: PageHrefBuilder;
  /**
   * Set on an editing surface: embeds sandbox, the main landmark defers, and
   * a section that cannot be drawn shows a placeholder (`SiteSection`).
   */
  editingSurface?: boolean;
  /**
   * The language of the page, for the product strings (`src/product-strings.ts`).
   * Defaults to the default language.
   */
  language?: string;
  /**
   * The links and default-language text of a page with a language in its
   * address (`/<lang>/…`, ADR-0061). `definition` is then the language view.
   * It sets the default `homeHref`, `blogHref` and `pageHref`, draws the
   * language switch, and marks default-language text. Absent on a `single`
   * site and in a preview, which render as before.
   */
  publicLanguage?: PublicLanguageContext;
  /**
   * True when the stored page has a Recent posts section, also one hidden in
   * this language. The home page then draws no "Latest posts" list (#272).
   * Defaults to the sections of `page`.
   */
  pageHasRecentPosts?: boolean;
}) {
  // Inside the editor the host page owns the main landmark; the site's
  // wrapper becomes a plain region so landmarks do not nest.
  const Landmark = editingSurface ? "div" : "main";
  // The "Latest posts" list is home-page furniture, written when a site held
  // one page. It stays there and does not repeat on every other page.
  const isHomePage = page.slug === homePageSlug;
  const posts = isHomePage && !pageHasRecentPosts ? publicBlogPosts(definition) : [];
  // The one page-href builder every link on this render resolves through:
  // `SiteHeader`'s navigation, and every hero or call-to-action button below.
  // Neither prints a raw stored href; both call `resolveSiteHref` with this.
  const resolvePageHref = defaultPageHref(homeHref, pageHref);
  const photoLoading = photoLoadingFor(page.sections, definition);
  const strings = productStringsFor(language).siteRenderer;
  const marks = pageProductStringMarks(publicLanguage, "siteRenderer");
  return (
    <div className="site-canvas" {...siteDesignAttributes(definition.design)}>
      <SiteHeader
        definition={definition}
        homeHref={homeHref}
        blogHref={blogHref}
        currentPage={page}
        pageHref={pageHref}
        language={language}
        publicLanguage={publicLanguage}
      />
      <Landmark id="main-content" tabIndex={-1}>
        {page.sections.map((section, index) => (
          <SiteSection
            key={section.id}
            section={section}
            definition={definition}
            mediaDelivery={mediaDelivery}
            mediaAccessToken={mediaAccessToken}
            editingSurface={editingSurface}
            currentPage={page}
            pageHref={resolvePageHref}
            blogHref={blogHref}
            blogPostHref={blogPostHref}
            photoLoading={photoLoading.sections[index]}
            language={language}
            publicLanguage={publicLanguage}
          />
        ))}
        {posts.length === 0 ? null : (
          <section className="blog-index" aria-labelledby="blog_index_title">
            <p className="eyebrow">
              {languageMarkedText(marks.latestPostsEyebrow, strings.latestPostsEyebrow)}
            </p>
            <h2 id="blog_index_title">
              {languageMarkedText(marks.latestPostsTitle, strings.latestPostsTitle)}
            </h2>
            <PublicBlogPostList
              posts={posts}
              postHref={(post) => blogPostHref(post.slug)}
              headingTag="h3"
              mediaDelivery={mediaDelivery}
              mediaAccessToken={mediaAccessToken}
              layout="homeGrid"
              firstPhotoLoading={photoLoading.postListFirstPhoto}
              language={language}
              publicLanguage={publicLanguage}
            />
          </section>
        )}
      </Landmark>
    </div>
  );
}

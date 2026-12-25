import {
  blogPostThumbnail,
  newestBlogPostsFirst,
  type BlogPost,
  type MediaImageDelivery,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import { BlogFooter, SiteHeader } from "@/foundry/site-shell";
import { productStringsFor } from "@/src/product-strings";
import {
  defaultTextLanguage,
  pageProductStringMarks,
  postCardTextLanguages,
  type PublicLanguageContext,
} from "@/src/public-language";

import { BlogPostDate } from "./blog-post-date";
import { langAttribute, languageMarkedText } from "./language-text";
import { publicLinkElement } from "./public-link";
import { SitePhoto } from "./site-photo";

export function publicBlogPosts(
  definition: SiteDefinition,
): ReadonlyArray<BlogPost> {
  // Newest first, by the date shown on the post (ADR-0077).
  return newestBlogPostsFirst(
    definition.blog.posts.filter((post) => post.targetVisibility === "public"),
  );
}

/** The most columns `postGridPhotoSizes` names. */
const largestPostGrid = 6;

/**
 * The `sizes` of a card photo in the home page's post grid
 * (`.blog-index ul` in `app/public.css`). The grid fills the window with
 * columns of at least 16rem (256px) and a 2rem (32px) gap, so `n` columns fit
 * from `288n - 32` pixels. A list of fewer posts than fit has fewer, wider
 * cards.
 */
export function postGridPhotoSizes(postCount: number): string {
  const conditions: string[] = [];
  for (let columns = Math.min(postCount, largestPostGrid); columns >= 2; columns--) {
    conditions.push(`(min-width: ${288 * columns - 32}px) ${Math.ceil(100 / columns)}vw`);
  }
  return [...conditions, "100vw"].join(", ");
}

/**
 * How wide a post list draws its cards:
 * - `fullWidth` — the list on `/blog`. No CSS sets the width of that list
 *   today, so a card is as wide as the window.
 * - `homeGrid` — the home page's post grid (`.blog-index ul`). The card
 *   sizes follow its columns (`postGridPhotoSizes`).
 */
export type PostListLayout = "fullWidth" | "homeGrid";

export function PublicBlogPostList({
  posts,
  postHref,
  headingTag: Heading,
  mediaDelivery = "published",
  mediaAccessToken,
  layout,
  firstPhotoLoading,
  language,
  publicLanguage,
}: {
  posts: ReadonlyArray<BlogPost>;
  postHref(post: BlogPost): string;
  headingTag: "h2" | "h3";
  mediaDelivery?: MediaImageDelivery;
  mediaAccessToken?: string;
  layout: PostListLayout;
  /**
   * How the first card photo loads. It is `"eager"` when that photo is the
   * first photo on the page. Every other card photo loads lazily.
   */
  firstPhotoLoading: "lazy" | "eager";
  /** The language of the page, for the words of each post's date. */
  language: string;
  /**
   * On a page with a language in its address: each link is
   * `publicLanguage.postLink`, not `postHref`. It goes to the post in the
   * page language (#302), and each missing translation is marked (ADR-0061).
   * Absent elsewhere: then the cards have no `lang` and no `hreflang`.
   */
  publicLanguage?: PublicLanguageContext;
}) {
  const sizes = layout === "fullWidth" ? "100vw" : postGridPhotoSizes(posts.length);
  const firstPhotoIndex = posts.findIndex((post) => blogPostThumbnail(post) !== null);
  return (
    <ul>
      {posts.map((post, index) => {
        const thumbnail = blogPostThumbnail(post);
        const { link, textLanguages } =
          publicLanguage === undefined
            ? { link: { href: postHref(post) }, textLanguages: {} }
            : {
                link: publicLanguage.postLink(post.id),
                textLanguages: postCardTextLanguages(publicLanguage, post, thumbnail),
              };
        return (
          <li key={post.id}>
            {thumbnail === null ? null : (
              <SitePhoto
                className="post-card-thumbnail"
                src={thumbnail.url}
                alt={thumbnail.alt}
                delivery={mediaDelivery}
                accessToken={mediaAccessToken}
                sizes={sizes}
                loading={index === firstPhotoIndex ? firstPhotoLoading : "lazy"}
                lang={textLanguages.imageAlt}
              />
            )}
            <Heading>
              {publicLinkElement(link, [languageMarkedText(textLanguages.title, post.title)])}
            </Heading>
            <BlogPostDate publishedOn={post.publishedOn} language={language} />
            <p {...langAttribute(textLanguages.excerpt)}>{post.excerpt}</p>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * The blog index. With no `publicLanguage` it is the `/blog` page of a
 * `single` site, the same as before #302. With it, it is the blog of one
 * language of a `prefixed` site, at `/<lang>/<blog word>`: `definition` is the
 * language view, its texts are in that language, each missing translation
 * and each product string in another language is marked, and the post links
 * go to the posts in that language (spec #291 section 5.5, ADR-0065).
 */
export function BlogIndex({
  definition,
  language = definition.site.languages.default,
  publicLanguage,
}: {
  definition: SiteDefinition;
  language?: string;
  publicLanguage?: PublicLanguageContext;
}) {
  const posts = publicBlogPosts(definition);
  const strings = productStringsFor(language).blogIndex;
  const marks = pageProductStringMarks(publicLanguage, "blogIndex");
  const siteNameLang = defaultTextLanguage(publicLanguage, `${definition.site.id}.name`);
  return (
    <main id="main-content" className="lh-blog-index" tabIndex={-1}>
      <p className="lh-hand-label" {...langAttribute(siteNameLang)}>
        {definition.site.name}
      </p>
      <h1 {...langAttribute(marks.title)}>{strings.title}</h1>
      {posts.length === 0 ? (
        <section className="lh-blog-empty" aria-labelledby="empty_blog_title">
          <h2 id="empty_blog_title" {...langAttribute(marks.emptyTitle)}>
            {strings.emptyTitle}
          </h2>
          <p {...langAttribute(marks.emptyBody)}>{strings.emptyBody}</p>
          <a
            className="lh-button lh-button-green"
            href={publicLanguage?.homeHref ?? "/"}
            {...langAttribute(marks.backLink)}
          >
            {strings.backLink}
          </a>
        </section>
      ) : (
        <PublicBlogPostList
          posts={posts}
          postHref={(post) => `/blog/${post.slug}`}
          headingTag="h2"
          layout="fullWidth"
          firstPhotoLoading="eager"
          language={language}
          publicLanguage={publicLanguage}
        />
      )}
    </main>
  );
}

/**
 * The blog of one language of a `prefixed` site, at `/<lang>/<blog word>`,
 * with the site header (and its language switch) and the blog footer, in
 * the same page frame as `/blog`.
 */
export function LanguageBlogIndex({
  definition,
  language,
  publicLanguage,
}: {
  definition: SiteDefinition;
  language: string;
  publicLanguage: PublicLanguageContext;
}) {
  return (
    <div className="site-canvas">
      <SiteHeader
        definition={definition}
        homeHref={publicLanguage.homeHref}
        pageHref={publicLanguage.pageHref}
        language={language}
        publicLanguage={publicLanguage}
      />
      <BlogIndex
        definition={definition}
        language={language}
        publicLanguage={publicLanguage}
      />
      <BlogFooter
        definition={definition}
        homeHref={publicLanguage.homeHref}
        language={language}
        publicLanguage={publicLanguage}
      />
    </div>
  );
}

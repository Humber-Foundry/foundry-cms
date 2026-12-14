import {
  blogPostThumbnail,
  type BlogPost,
  type MediaImageDelivery,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import {
  postCardTextLanguages,
  type PublicLanguageContext,
} from "@/src/public-language";

import { langAttribute, languageMarkedText } from "./language-text";
import { publicLinkElement } from "./public-link";
import { SitePhoto } from "./site-photo";

export function publicBlogPosts(
  definition: SiteDefinition,
): ReadonlyArray<BlogPost> {
  return definition.blog.posts.filter(
    (post) => post.targetVisibility === "public",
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
  /**
   * On a page with a language in its address: the posts are in the default
   * language's blog, so each link is `publicLanguage.postLink`, not
   * `postHref`. It goes to the post's stored slug and carries `hreflang`
   * like the header Blog link, and each missing translation is marked
   * (ADR-0061). Absent elsewhere: then the cards have no `lang` and no
   * `hreflang`.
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
                // `post` comes from the language view, so its slug can be a
                // translated slug. `postLink` uses the stored slug, which is
                // the one address that is served.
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
            <p {...langAttribute(textLanguages.excerpt)}>{post.excerpt}</p>
          </li>
        );
      })}
    </ul>
  );
}

export function BlogIndex({ definition }: { definition: SiteDefinition }) {
  const posts = publicBlogPosts(definition);
  return (
    <main id="main-content" className="lh-blog-index" tabIndex={-1}>
      <p className="lh-hand-label">{definition.site.name}</p>
      <h1>Blog</h1>
      {posts.length === 0 ? (
        <section className="lh-blog-empty" aria-labelledby="empty_blog_title">
          <h2 id="empty_blog_title">There’s nothing published here yet.</h2>
          <p>
            When the first piece is published, you’ll find it here. In the
            meantime, head back to the main site.
          </p>
          <a className="lh-button lh-button-green" href="/">
            Back to the main site
          </a>
        </section>
      ) : (
        <PublicBlogPostList
          posts={posts}
          postHref={(post) => `/blog/${post.slug}`}
          headingTag="h2"
          layout="fullWidth"
          firstPhotoLoading="eager"
        />
      )}
    </main>
  );
}

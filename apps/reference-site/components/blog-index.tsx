import {
  blogPostThumbnail,
  type BlogPost,
  type MediaImageDelivery,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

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
 * Where a post list is drawn:
 * - `blogPage` — at the top of `/blog`. No CSS sets the width of that list
 *   today, so a card is as wide as the window, and the first card loads at
 *   once.
 * - `homeSection` — in the home page's post grid, far down the page. Every
 *   card loads lazily.
 */
export type PostListPlacement = "blogPage" | "homeSection";

export function PublicBlogPostList({
  posts,
  postHref,
  headingTag: Heading,
  mediaDelivery = "published",
  mediaAccessToken,
  placement,
}: {
  posts: ReadonlyArray<BlogPost>;
  postHref(post: BlogPost): string;
  headingTag: "h2" | "h3";
  mediaDelivery?: MediaImageDelivery;
  mediaAccessToken?: string;
  placement: PostListPlacement;
}) {
  const sizes = placement === "blogPage" ? "100vw" : postGridPhotoSizes(posts.length);
  return (
    <ul>
      {posts.map((post, index) => {
        const thumbnail = blogPostThumbnail(post);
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
                loading={index === 0 && placement === "blogPage" ? "eager" : "lazy"}
              />
            )}
            <Heading><a href={postHref(post)}>{post.title}</a></Heading>
            <p>{post.excerpt}</p>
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
          placement="blogPage"
        />
      )}
    </main>
  );
}

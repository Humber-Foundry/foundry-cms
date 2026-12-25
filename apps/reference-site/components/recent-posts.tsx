import {
  blogPostThumbnail,
  isRecentPostsSection,
  type BlogPost,
  type PageSection,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import {
  propText,
  type PageComponentRenderContext,
} from "@/foundry/page-component-renderers";

import { PublicBlogPostList, publicBlogPosts } from "./blog-index";
import { publicLinkElement } from "./public-link";

/**
 * The posts a Recent posts section shows: the public posts of `definition`,
 * newest first, at most the section's number. On a language page
 * `definition` is the language view, so a post not shown in that language is
 * already out before the count.
 */
export function recentPosts(section: PageSection, definition: SiteDefinition): ReadonlyArray<BlogPost> {
  if (!isRecentPostsSection(section)) return [];
  return publicBlogPosts(definition).slice(0, Number(section.props.count));
}

/** True when a post the section shows has a photo. */
export function recentPostsDrawPhoto(section: PageSection, definition: SiteDefinition): boolean {
  return recentPosts(section, definition).some((post) => blogPostThumbnail(post) !== null);
}

/**
 * The product's default renderer of a Recent posts section (ADR-0078). With
 * no post to show, the public site draws nothing, and an editing surface
 * draws the section with a note to the Owner. It marks its own
 * default-language text (ADR-0061).
 */
export function RecentPostsSection(
  context: PageComponentRenderContext & Readonly<{ blogPostHref?: (slug: string) => string }>,
) {
  const { section, definition, editingSurface, publicLanguage } = context;
  if (section.type !== "registered" || definition === undefined) return null;
  const posts = recentPosts(section, definition);
  if (posts.length === 0 && editingSurface !== true) return null;
  const blogHref = context.blogHref ?? publicLanguage?.blog.href ?? "/blog";
  const text = (key: "heading" | "linkLabel") => {
    const value = String(section.props[key]);
    return context.missingTranslationText?.(key, value) ?? propText(context, key, value);
  };
  return (
    <section className="blog-index recent-posts" id={section.id} aria-labelledby={`${section.id}_title`}>
      <h2 id={`${section.id}_title`}>{text("heading")}</h2>
      {posts.length === 0 ? (
        <p>No published posts yet. Visitors do not see this section.</p>
      ) : (
        <PublicBlogPostList
          posts={posts}
          postHref={(post) => context.blogPostHref?.(post.slug) ?? `/blog/${post.slug}`}
          headingTag="h3"
          mediaDelivery={context.mediaDelivery}
          mediaAccessToken={context.mediaAccessToken}
          layout="homeGrid"
          firstPhotoLoading={context.photoLoading ?? "lazy"}
          language={context.language ?? definition.site.languages.default}
          publicLanguage={publicLanguage}
        />
      )}
      <p>{publicLinkElement({ ...publicLanguage?.blog, href: blogHref }, [text("linkLabel")])}</p>
    </section>
  );
}

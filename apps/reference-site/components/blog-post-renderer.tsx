import {
  createBlogPostRenderModel,
  languageView,
  postMainImageAltPath,
  type BlogPost,
  type MediaImageDelivery,
  type PageHrefBuilder,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import { RichTextRenderer } from "./rich-text-renderer";
import { photoSizes, SitePhoto } from "./site-photo";
import { BlogFooter, SiteHeader } from "@/foundry/site-shell";
import type { PublicLanguageContext } from "@/src/public-language";

import { BlogPostDate } from "./blog-post-date";
import { langAttribute, languageMarkedText } from "./language-text";

export function BlogPostRenderer({
  definition,
  post,
  preview = false,
  homeHref = "/",
  blogHref = "/blog",
  pageHref,
  mediaDelivery = "published",
  mediaAccessToken,
  language,
  publicLanguage,
}: {
  definition: SiteDefinition;
  post: BlogPost;
  preview?: boolean;
  homeHref?: string;
  blogHref?: string;
  /**
   * Builds one page's address, for a navigation link that targets a page
   * other than the home page. Defaults to `pagePath` (the live public path),
   * the same default `SiteHeader` uses. The blog post preview route passes
   * its own preview-scoped builder here, the same way the home and page
   * preview routes already pass it to `SiteRenderer`. See ADR-0029.
   */
  pageHref?: PageHrefBuilder;
  mediaDelivery?: MediaImageDelivery;
  mediaAccessToken?: string;
  /**
   * The language of a post page on a `prefixed` site, with its links
   * (#302). `definition` and `post` are then the stored ones, with every
   * translation: the page shows the post in `language` and marks each text
   * that has no translation with the default language. Absent on a `single`
   * site and in a preview, which draw the page as before.
   */
  language?: string;
  publicLanguage?: PublicLanguageContext;
}) {
  const model = createBlogPostRenderModel(
    definition,
    preview && post.targetVisibility === "unpublished"
      ? { ...post, targetVisibility: "public" }
      : post,
    language,
  );
  if ("absent" in model) {
    return null;
  }
  // With a language, the header and footer draw the language view, the
  // default language too, so a link never goes to a page that language does
  // not show (the same as a page at `/<lang>/<slug>`).
  const shell =
    language === undefined
      ? definition
      : languageView(definition, language).definition;
  const defaultText = new Set(model.defaultTextPaths ?? []);
  const markOf = (path: string) =>
    defaultText.has(path) ? definition.site.languages.default : undefined;
  const mainImage = model.mainImage;
  return (
    <div className="site-canvas" {...model.designAttributes}>
      <SiteHeader
        definition={shell}
        homeHref={publicLanguage?.homeHref ?? homeHref}
        blogHref={blogHref}
        pageHref={publicLanguage?.pageHref ?? pageHref}
        {...(language === undefined ? {} : { language, publicLanguage })}
      />
      <main id="main-content" className="blog-post" tabIndex={-1}>
        <article>
          {mainImage === null ? null : (
            <figure className="blog-post-main-image">
              <SitePhoto
                src={mainImage.url}
                alt={mainImage.alt}
                delivery={mediaDelivery}
                accessToken={mediaAccessToken}
                sizes={photoSizes.blogArticle}
                loading="eager"
                lang={markOf(postMainImageAltPath(post.id))}
              />
            </figure>
          )}
          <header>
            <p className="eyebrow">{model.eyebrow}</p>
            <h1>{languageMarkedText(markOf(`${post.id}.title`), model.title)}</h1>
            <BlogPostDate
              publishedOn={post.publishedOn}
              language={language ?? definition.site.languages.default}
            />
            <p className="blog-post-excerpt" {...langAttribute(markOf(`${post.id}.excerpt`))}>
              {model.excerpt}
            </p>
          </header>
          <div className="rich-text" {...langAttribute(markOf(`${post.id}.body`))}>
            <RichTextRenderer
              document={model.body}
              mediaDelivery={mediaDelivery}
              mediaAccessToken={mediaAccessToken}
              // With no main image, the first photo in the text is the first
              // photo on the page, so it loads at once.
              eagerPhotos={mainImage === null ? "first" : "none"}
            />
          </div>
        </article>
      </main>
      <BlogFooter
        definition={shell}
        homeHref={publicLanguage?.homeHref ?? homeHref}
        {...(language === undefined ? {} : { language, publicLanguage })}
      />
    </div>
  );
}

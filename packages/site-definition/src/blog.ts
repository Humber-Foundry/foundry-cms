import {
  isSiteDefinition,
  richTextDocumentHasVisibleText,
  type BlogPost,
  type BlogPostId,
  type SiteDefinition,
  type SiteId,
} from "./index";
import { prunePostTranslations } from "./languages";

export class BlogPostSchemaError extends Error {
  constructor(
    readonly code:
      | "cross_site_identifier"
      | "post_already_exists"
      | "post_already_live"
      | "post_body_blank"
      | "post_not_found"
      | "post_not_live"
      | "post_not_unpublished"
      | "slug_already_exists"
      | "schema_invalid",
  ) {
    super(code);
    this.name = "BlogPostSchemaError";
  }
}

function requireSite(definition: SiteDefinition, siteId: SiteId) {
  if (definition.site.id !== siteId) {
    throw new BlogPostSchemaError("cross_site_identifier");
  }
}

/**
 * A post body needs at least one visible character, as the field rule asks
 * of a required rich text (#516). The schema still reads a stored blank
 * body, so a draft that holds one still loads (#521).
 */
function requireVisibleBody(body: BlogPost["body"]) {
  if (!richTextDocumentHasVisibleText(body)) {
    throw new BlogPostSchemaError("post_body_blank");
  }
}

function requireValid(
  definition: SiteDefinition,
  isDefinition: (value: unknown) => value is SiteDefinition,
): SiteDefinition {
  if (!isDefinition(definition)) {
    throw new BlogPostSchemaError("schema_invalid");
  }
  return definition;
}

export function createBlogPostDefinition(
  definition: SiteDefinition,
  siteId: SiteId,
  post: Omit<
    BlogPost,
    "revision" | "collectionState" | "targetVisibility"
  >,
  isDefinition: (value: unknown) => value is SiteDefinition = isSiteDefinition,
): SiteDefinition {
  requireSite(definition, siteId);
  requireVisibleBody(post.body);
  if (definition.blog.posts.some(({ id }) => id === post.id)) {
    throw new BlogPostSchemaError("post_already_exists");
  }
  if (definition.blog.posts.some(({ slug }) => slug === post.slug)) {
    throw new BlogPostSchemaError("slug_already_exists");
  }
  const { languages: given, ...fields } = post;
  const languages = postLanguages(definition, given);
  return requireValid({
    ...definition,
    blog: {
      ...definition.blog,
      posts: [
        ...definition.blog.posts,
        {
          ...fields,
          ...(languages === undefined ? {} : { languages }),
          revision: 1,
          collectionState: "active",
          targetVisibility: "public",
        },
      ],
    },
  }, isDefinition);
}

/**
 * The `languages` a post stores. A list that names every site language is
 * stored as no list, because no list means every language (ADR-0056). So a
 * post the owner shows in every language again has the same stored form as
 * a post that was never limited (#398). The create and the edit of a post
 * both store their list through it.
 */
function postLanguages(
  definition: SiteDefinition,
  languages: ReadonlyArray<string> | undefined,
): ReadonlyArray<string> | undefined {
  if (languages === undefined) return undefined;
  const { available } = definition.site.languages;
  // Only an exact list collapses. A list with an unknown language or a
  // language named twice stays, so the site validator refuses it.
  return languages.length === available.length &&
    available.every((language) => languages.includes(language))
    ? undefined
    : languages;
}

export function editBlogPostDefinition(
  definition: SiteDefinition,
  siteId: SiteId,
  postId: BlogPostId,
  replacement: Omit<
    BlogPost,
    "id" | "revision" | "collectionState" | "targetVisibility"
  >,
  isDefinition: (value: unknown) => value is SiteDefinition = isSiteDefinition,
): SiteDefinition {
  requireSite(definition, siteId);
  requireVisibleBody(replacement.body);
  const index = definition.blog.posts.findIndex(({ id }) => id === postId);
  if (index < 0) {
    throw new BlogPostSchemaError("post_not_found");
  }
  if (
    definition.blog.posts.some(
      ({ id, slug }) => id !== postId && slug === replacement.slug,
    )
  ) {
    throw new BlogPostSchemaError("slug_already_exists");
  }
  const current = definition.blog.posts[index]!;
  const posts = [...definition.blog.posts];
  // The replacement is the default-language post. Every translation is kept,
  // so an older client that names no language deletes no French text (spec
  // #291 section 4.6). `languages` is kept unless the replacement names it.
  //
  // This post's translations are pruned twice, and no other post's are, so
  // the save changes no other post (#374). First the stored post: it can
  // hold a main image description with no main image, which still loads. A
  // new main image must not bring that old text back. Then the new post: a
  // translation whose field the replacement no longer has, such as the
  // description of a removed main image, is taken out.
  const languages = postLanguages(
    definition,
    replacement.languages ?? current.languages,
  );
  const { translations } = prunePostTranslations(definition, postId).blog
    .posts[index]!;
  posts[index] = {
    id: current.id,
    revision: current.revision + 1,
    collectionState: current.collectionState,
    targetVisibility: current.targetVisibility,
    slug: replacement.slug,
    title: replacement.title,
    excerpt: replacement.excerpt,
    seo: replacement.seo,
    mainImage: replacement.mainImage,
    body: replacement.body,
    // A date left out of the replacement is removed (ADR-0077).
    ...(replacement.publishedOn === undefined
      ? {}
      : { publishedOn: replacement.publishedOn }),
    ...(languages === undefined ? {} : { languages }),
    ...(translations === undefined ? {} : { translations }),
  };
  return requireValid(
    prunePostTranslations(
      {
        ...definition,
        blog: { ...definition.blog, posts },
      },
      postId,
    ),
    isDefinition,
  );
}

export function unpublishBlogPostDefinition(
  definition: SiteDefinition,
  siteId: SiteId,
  postId: BlogPostId,
  isDefinition: (value: unknown) => value is SiteDefinition = isSiteDefinition,
): SiteDefinition {
  requireSite(definition, siteId);
  if (!definition.blog.posts.some(({ id }) => id === postId)) {
    throw new BlogPostSchemaError("post_not_found");
  }
  const current = definition.blog.posts.find(({ id }) => id === postId)!;
  if (current.targetVisibility === "unpublished") {
    throw new BlogPostSchemaError("post_not_live");
  }
  return requireValid({
    ...definition,
    blog: {
      ...definition.blog,
      posts: definition.blog.posts.map((post) =>
        post.id === postId
          ? {
              ...post,
              revision: post.revision + 1,
              targetVisibility: "unpublished" as const,
            }
          : post,
      ),
    },
  }, isDefinition);
}

export function republishBlogPostDefinition(
  definition: SiteDefinition,
  siteId: SiteId,
  postId: BlogPostId,
  isDefinition: (value: unknown) => value is SiteDefinition = isSiteDefinition,
): SiteDefinition {
  requireSite(definition, siteId);
  const current = definition.blog.posts.find(({ id }) => id === postId);
  if (current === undefined) {
    throw new BlogPostSchemaError("post_not_found");
  }
  if (current.targetVisibility === "public") {
    throw new BlogPostSchemaError("post_already_live");
  }
  return requireValid({
    ...definition,
    blog: {
      ...definition.blog,
      posts: definition.blog.posts.map((post) =>
        post.id === postId
          ? {
              ...post,
              revision: post.revision + 1,
              targetVisibility: "public" as const,
            }
          : post,
      ),
    },
  }, isDefinition);
}

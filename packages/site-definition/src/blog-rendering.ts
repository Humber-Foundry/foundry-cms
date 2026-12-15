import { blogPostPath } from "./blog-words";
import { siteDesignAttributes } from "./design-tokens";
import type { BlogPost, SiteDefinition } from "./index";
import { isShownInLanguage, languageView } from "./languages";

/**
 * What a post page shows in one language. The default-language model of a
 * one-language site is the same as before #302, byte for byte, so its
 * artifact fingerprint does not change (decision D4 on #302).
 *
 * A model in another language than the default also names that language and
 * the field paths that show default-language text, because they have no
 * translation. The public page marks those with the default language's
 * `lang` (decision 6).
 */
export type BlogPostRenderModel =
  | Readonly<{
      route: `/${string}`;
      absent: true;
    }>
  | Readonly<{
      route: `/${string}`;
      metadata: BlogPost["seo"];
      mainImage: BlogPost["mainImage"];
      designAttributes: ReturnType<typeof siteDesignAttributes>;
      wordmark: Readonly<{
        label: string;
        mark: "F";
        name: string;
      }>;
      navigation: ReadonlyArray<
        Readonly<{ href: "/"; label: "Home" }>
      >;
      eyebrow: "Journal";
      title: string;
      excerpt: string;
      body: BlogPost["body"];
      footer: string;
      definitionVersion: SiteDefinition["definitionVersion"];
      language?: string;
      defaultTextPaths?: ReadonlyArray<string>;
    }>;

/**
 * The render model of `post` in `language`, which defaults to the site's
 * default language. In another language it is drawn from the language view
 * (spec #291 section 5.5): the post's translations, the translated site name
 * and footer, and the post's web address in that language.
 */
export function createBlogPostRenderModel(
  definition: SiteDefinition,
  post: BlogPost,
  language: string = definition.site.languages.default,
): BlogPostRenderModel {
  const isDefault = language === definition.site.languages.default;
  const view = isDefault ? null : languageView(definition, language);
  const shown = view?.definition.blog.posts.find(({ id }) => id === post.id);
  const viewPost = isDefault ? post : shown;
  const viewDefinition = view?.definition ?? definition;
  const route = blogPostPath(
    definition,
    language,
    (viewPost ?? post).slug,
  );
  // A `single` site serves every public post at `/blog/<slug>` and lists it
  // at `/blog`, whatever languages it is shown in, so its default-language
  // model does not check them (the same as before #302). Language addresses
  // serve a post only in the languages that show it.
  const checksLanguage =
    !isDefault || definition.site.languages.addressMode === "prefixed";
  if (
    post.targetVisibility === "unpublished" ||
    (checksLanguage &&
      (viewPost === undefined || !isShownInLanguage(post, language)))
  ) {
    return { route, absent: true };
  }
  // A default-language model draws the stored post. Another language has
  // returned above when its view does not show the post.
  const drawn = viewPost ?? post;
  const model = {
    route,
    metadata: drawn.seo,
    mainImage: drawn.mainImage,
    designAttributes: siteDesignAttributes(viewDefinition.design),
    wordmark: {
      label: `${viewDefinition.site.name} home`,
      mark: "F" as const,
      name: viewDefinition.site.name,
    },
    navigation: [{ href: "/" as const, label: "Home" as const }],
    eyebrow: "Journal" as const,
    title: drawn.title,
    excerpt: drawn.excerpt,
    body: drawn.body,
    footer: viewDefinition.site.footer,
    definitionVersion: viewDefinition.definitionVersion,
  };
  if (view === null) return model;
  const { site } = definition;
  const shownPaths = new Set([`${site.id}.name`, `${site.id}.footer`]);
  return {
    ...model,
    language,
    defaultTextPaths: [...view.defaultTextPaths]
      .filter((path) => path.startsWith(`${post.id}.`) || shownPaths.has(path))
      .sort(),
  };
}

/**
 * The render models of `post` in every site language, in site order. The
 * post artifact fingerprint hashes all of them (spec #291 section 5.5), so a
 * change to the text of any language changes it.
 */
export function createBlogPostRenderModels(
  definition: SiteDefinition,
  post: BlogPost,
): ReadonlyArray<Readonly<{ language: string; model: BlogPostRenderModel }>> {
  return definition.site.languages.available.map((language) => ({
    language,
    model: createBlogPostRenderModel(definition, post, language),
  }));
}

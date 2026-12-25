import "server-only";

import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { cache } from "react";

import {
  AccessDeniedError,
  ContentRevisionBookmarkError,
  ContentRevisionConfigurationError,
  isContentWorkspaceAccessError,
  createContentActorId,
  createContentWorkspaceId,
  type ContentChangeSummary,
  type ContentRevision,
} from "@humber-foundry/application";
import {
  homePage,
  homePageSlug,
  isRecentPostsSection,
  type PageHrefBuilder,
} from "@humber-foundry/site-definition";

import { installedPageComponentRegistry } from "@/foundry/page-components";

import { AccessIdentityError } from "./access-identity";
import { loadContentRevisionApplication } from "./content-revision-runtime";
import { HumanAccessConfigurationError } from "./human-access-configuration";
import { loadMcpPreviewForHuman } from "./mcp-preview-review-runtime";
import { isStoredDraftShapeReadable } from "./stored-draft-read";
import {
  authorizeAuthenticatedHumanIdentity,
  loadHumanIdentityRequestContext,
} from "./human-access-runtime";
import { PreviewCapabilityError } from "./preview-capability";
import {
  languagePageMetadata,
  publicLanguageRoutePage,
  type LanguageAddresses,
} from "./public-language";
import { addressLanguage, siteLanguages } from "./site-languages";
import { verifyRevisionPreviewCapability } from "./preview-capability-runtime";

export type RevisionPreviewPageProps = {
  params: Promise<{ workspaceId: string; revision: string }>;
  searchParams: Promise<{
    capability?: string | string[];
    bookmark?: string | string[];
    accessToken?: string | string[];
    previewId?: string | string[];
  }>;
};

export type RevisionPreview = ContentRevision & {
  mcpReview?: ContentChangeSummary &
    Readonly<{
      previewId: string;
      actorId: string;
    }>;
};

const loadSelectedRevision = cache(async function loadSelectedRevision(
  workspaceIdParameter: string,
  revisionParameter: string,
  capability: string,
  bookmark: string,
  previewId: string,
): Promise<RevisionPreview> {
  const revisionNumber = Number(revisionParameter);
  if (
    !Number.isSafeInteger(revisionNumber) ||
    revisionNumber < 0 ||
    String(revisionNumber) !== revisionParameter
  ) {
    notFound();
  }
  let workspaceId;
  try {
    workspaceId = createContentWorkspaceId(workspaceIdParameter);
  } catch {
    notFound();
  }
  try {
    const identity = await loadHumanIdentityRequestContext(await headers());
    const access = await authorizeAuthenticatedHumanIdentity(identity);
    if (access.state !== "authorized") {
      notFound();
    }
    await verifyRevisionPreviewCapability({
      capability,
      identity: access.identity,
      workspaceId,
      revision: revisionNumber,
    });
    if (previewId !== "") {
      const selected = await loadMcpPreviewForHuman({
        previewId,
        siteId: access.membership.siteId,
      });
      if (
        selected === null ||
        selected.revision.workspaceId !== workspaceId ||
        selected.revision.revision !== revisionNumber ||
        selected.revision.bookmark !== bookmark
      ) {
        notFound();
      }
      return { ...selected.revision, mcpReview: selected.review };
    }
    const application = await loadContentRevisionApplication(
      workspaceId,
      createContentActorId(access.membership.id),
    );
    const revision = await application.queries.getRevision(
      revisionNumber,
      bookmark,
    );
    if (
      revision === null ||
      revision.workspaceId !== workspaceId ||
      !(await application.queries.isRevisionCurrent(revision)) ||
      // A revision in the installed schema with the wrong shape cannot be
      // drawn. It is a missing page, as any other unusable revision (#493).
      !isStoredDraftShapeReadable(revision.definition)
    ) {
      notFound();
    }
    return revision;
  } catch (error) {
    if (
      error instanceof AccessIdentityError ||
      error instanceof AccessDeniedError ||
      error instanceof HumanAccessConfigurationError ||
      error instanceof ContentRevisionConfigurationError ||
      error instanceof ContentRevisionBookmarkError ||
      isContentWorkspaceAccessError(error) ||
      error instanceof PreviewCapabilityError
    ) {
      notFound();
    }
    throw error;
  }
});

export async function loadRevisionPreview({
  params,
  searchParams,
}: RevisionPreviewPageProps) {
  const {
    workspaceId: workspaceIdParameter,
    revision: revisionParameter,
  } = await params;
  const { capability, bookmark, previewId } = await searchParams;
  if (typeof capability !== "string" || typeof bookmark !== "string") {
    notFound();
  }
  return loadSelectedRevision(
    workspaceIdParameter,
    revisionParameter,
    capability,
    bookmark,
    typeof previewId === "string" ? previewId : "",
  );
}

/** The query string every preview route reads: capability, bookmark, and the optional media token and MCP preview id. */
export type RevisionPreviewLinkParams = Readonly<{
  capability?: string | string[];
  bookmark?: string | string[];
  accessToken?: string | string[];
  previewId?: string | string[];
}>;

export type RevisionPreviewLinks = Readonly<{
  /** The preview route for this revision with no page segment: the home page. */
  previewPath: string;
  /** The home page's preview address. Carries the capability and bookmark that let it render at all. */
  homeHref: string;
  /** The Blog index's preview address, on the home page. */
  blogHref: string;
  /** Builds one blog post's preview address. */
  blogPostHref: (slug: string) => string;
  /**
   * Builds one page's preview address, for a page other than the home page.
   * Pass this as `SiteRenderer`'s `pageHref` prop so a `page:` link resolves
   * to that page's preview instead of its live public path. This is the one
   * place every preview route builds this builder — see ADR-0022's `pageHref`
   * seam and ADR-0029.
   */
  pageHref: PageHrefBuilder;
  /**
   * The addresses of a language page inside this preview:
   * `<previewPath>/<lang>` and `<previewPath>/<lang>/<slug>`, with the same
   * query. A `prefixed` revision passes them to its public language context,
   * so the language switch and every `page:` link stay inside the preview
   * (#301). A `single` revision does not use them.
   */
  languageAddresses: LanguageAddresses;
  /** The verified media access token to carry forward, if the visitor has one. */
  accessToken: string | undefined;
}>;

function firstString(value: string | string[] | undefined): string {
  return typeof value === "string" ? value : "";
}

/**
 * The id the preview's Blog link goes to on the home page: the heading of
 * its Recent posts section, which replaces the "Latest posts" list, or else
 * the heading of that list (#272).
 */
function blogAnchor(definition: ContentRevision["definition"] | undefined): string {
  const section = definition && homePage(definition).sections.find(isRecentPostsSection);
  return section === undefined ? "blog_index_title" : `${section.id}_title`;
}

/**
 * Every address a preview route can send a visitor to, all bound to the same
 * revision, capability, bookmark and access token the visitor already holds.
 *
 * This is the one place that builds a preview address. The home page route,
 * the blog post route and the page route all call it, so a link followed
 * from any one of them carries the exact same query string and never drops
 * the capability that lets the next page render.
 *
 * `language` is the language of the page being drawn, on a revision with
 * `prefixed` addresses. Its home and page addresses then start with the
 * language: `<previewPath>/<lang>/<slug>` (spec #291 section 5.1). With no
 * language, every address is the one a `single` site has always had.
 */
export function buildRevisionPreviewLinks(
  revision: Pick<ContentRevision, "workspaceId" | "revision"> & Partial<Pick<ContentRevision, "definition">>,
  searchParams: RevisionPreviewLinkParams,
  language?: string,
): RevisionPreviewLinks {
  const accessToken =
    typeof searchParams.accessToken === "string"
      ? searchParams.accessToken
      : undefined;
  const previewId =
    typeof searchParams.previewId === "string"
      ? searchParams.previewId
      : undefined;
  const query = new URLSearchParams({
    capability: firstString(searchParams.capability),
    bookmark: firstString(searchParams.bookmark),
    ...(accessToken === undefined ? {} : { accessToken }),
    ...(previewId === undefined ? {} : { previewId }),
  });
  const queryString = query.toString();
  const previewPath = `/__foundry/preview/${revision.workspaceId}/${revision.revision}`;
  const withQuery = (path: string) => `${path}?${queryString}`;
  const blogPostHref = (slug: string) =>
    withQuery(`${previewPath}/blog/${encodeURIComponent(slug)}`);
  const languagePage = (pageLanguage: string, slug: string) =>
    withQuery(
      slug === homePageSlug
        ? `${previewPath}/${encodeURIComponent(pageLanguage)}`
        : `${previewPath}/${encodeURIComponent(pageLanguage)}/${encodeURIComponent(slug)}`,
    );
  // The public site serves each language's blog at its blog word (#302,
  // ADR-0065). The preview keeps its own routes, so that no preview link
  // opens a public address: the blog list is on the default-language home
  // page of the preview, and a post is at `…/blog/<stored slug>`. Both are
  // in the default language.
  const languageAddresses: LanguageAddresses = {
    page: languagePage,
    blog: (definition) => {
      const defaultLanguage = definition.site.languages.default;
      return {
        href: `${languagePage(defaultLanguage, homePageSlug)}#${blogAnchor(definition)}`,
        language: defaultLanguage,
      };
    },
    post: (definition, _language, postId) => {
      const post = definition.blog.posts.find(({ id }) => id === postId);
      return post === undefined
        ? null
        : { href: blogPostHref(post.slug), language: definition.site.languages.default };
    },
  };
  if (language !== undefined) {
    const homeHref = languagePage(language, homePageSlug);
    return {
      previewPath,
      homeHref,
      blogHref: `${homeHref}#${blogAnchor(revision.definition)}`,
      blogPostHref,
      pageHref: (page) => languagePage(language, page.slug),
      languageAddresses,
      accessToken,
    };
  }
  const homeHref = withQuery(previewPath);
  return {
    previewPath,
    homeHref,
    blogHref: `${homeHref}#${blogAnchor(revision.definition)}`,
    blogPostHref,
    pageHref: (page) =>
      withQuery(`${previewPath}/${encodeURIComponent(page.slug)}`),
    languageAddresses,
    accessToken,
  };
}

/**
 * The page of a revision with `prefixed` addresses at
 * `<previewPath>/<segment>/<slug>`, drawn from the language view of the
 * language `segment` names (spec #291 section 5.1, ADR-0064). The empty slug
 * names the language's home page.
 *
 * It reads the language settings of the revision, not of the published
 * site, because a draft can change them. It is `null` when the revision has
 * no language addresses, when `segment` is not one of its languages, or when
 * no page shown in that language has that web address there. It looks only
 * inside the one revision `loadRevisionPreview` already checked.
 *
 * Every link of the page goes through `buildRevisionPreviewLinks`, so the
 * language switch and every `page:` link stay inside the preview.
 */
export function revisionPreviewLanguagePage(
  revision: RevisionPreview,
  segment: string,
  slug: string,
  searchParams: RevisionPreviewLinkParams,
) {
  const language = addressLanguage(siteLanguages(revision.definition), segment);
  if (language === null) return null;
  const links = buildRevisionPreviewLinks(revision, searchParams, language);
  const found = publicLanguageRoutePage(
    revision.definition,
    language,
    slug,
    installedPageComponentRegistry,
    links.languageAddresses,
  );
  return found === null ? null : { ...found, links };
}

/**
 * The head of a language page in the preview: the head of the public page
 * (ADR-0062), never indexed. It reads the revision's stored definition, so
 * it can leave out a meta tag whose text has no translation.
 */
export function revisionPreviewLanguageMetadata(
  revision: RevisionPreview,
  found: NonNullable<ReturnType<typeof revisionPreviewLanguagePage>>,
): Metadata {
  return {
    robots: { index: false, follow: false },
    ...languagePageMetadata(
      revision.definition,
      found.language,
      found.page.id,
      installedPageComponentRegistry,
    ),
  };
}


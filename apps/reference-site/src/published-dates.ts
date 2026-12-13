import type { ContentRevision, ContentPublishedRevisionReader, PublicationDates } from "@humber-foundry/application";
import { canonicalJson, parseProductionBase, publishedDatesPath } from "@humber-foundry/application";

function dateOf(createdAt: string): string {
  const date = new Date(createdAt);
  if (!Number.isFinite(date.getTime())) throw new Error("publication_revision_date_invalid");
  return date.toISOString().slice(0, 10);
}

function previousDates(bytes: string | null): PublicationDates | null {
  if (bytes === null) return null;
  const value: unknown = JSON.parse(bytes);
  if (typeof value !== "object" || value === null ||
      !('version' in value) || value.version !== 1 ||
      !('pages' in value) || typeof value.pages !== "object" || value.pages === null ||
      !('posts' in value) || typeof value.posts !== "object" || value.posts === null) {
    throw new Error("published_dates_invalid");
  }
  return value as PublicationDates;
}

/** Dates follow the content item, not the publication: unchanged items keep
 * their previous date, and changed items use their selected D1 revision. */
export async function datesForPublication(input: {
  revision: ContentRevision;
  reader: ContentPublishedRevisionReader;
  postRevisionCreatedAt(postId: string, revision: number): Promise<string | null>;
}): Promise<PublicationDates> {
  const { revision, reader } = input;
  const { commitSha } = parseProductionBase(revision.inputs.productionBase);
  const [baseBytes, datesBytes] = await Promise.all([
    reader.readPublishedArtifact({ commitSha, path: "foundry/published-site.json" }),
    reader.readPublishedArtifact({ commitSha, path: publishedDatesPath }),
  ]);
  const base: unknown = baseBytes === null ? null : JSON.parse(baseBytes);
  const oldDefinition = base && typeof base === "object" ? base as { pages?: Array<{ id: string }>; blog?: { posts?: Array<{ id: string }> } } : null;
  const oldDates = previousDates(datesBytes);
  const oldPages = new Map((oldDefinition?.pages ?? []).map((page) => [page.id, page]));
  const oldPosts = new Map((oldDefinition?.blog?.posts ?? []).map((post) => [post.id, post]));
  const pages: Record<string, string> = {};
  const posts: Record<string, string> = {};
  for (const page of revision.definition.pages) {
    pages[page.id] = oldDates?.pages[page.id] && oldPages.has(page.id) &&
      canonicalJson(oldPages.get(page.id)) === canonicalJson(page)
      ? oldDates.pages[page.id] : dateOf(revision.createdAt);
  }
  for (const post of revision.definition.blog.posts) {
    if (post.targetVisibility !== "public") continue;
    const previous = oldDates?.posts[post.id];
    if (previous && oldPosts.has(post.id) && canonicalJson(oldPosts.get(post.id)) === canonicalJson(post)) {
      posts[post.id] = previous;
    } else {
      const createdAt = await input.postRevisionCreatedAt(post.id, post.revision);
      if (createdAt === null) throw new Error(`published_post_revision_date_missing:${post.id}`);
      posts[post.id] = dateOf(createdAt);
    }
  }
  return { version: 1, pages, posts };
}

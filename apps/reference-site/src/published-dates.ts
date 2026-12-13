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
  contentRevisionHistory(): Promise<ReadonlyArray<{ createdAt: string; pages: ReadonlyArray<{ id: string }> }>>;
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
  const history = await input.contentRevisionHistory();
  if (history.length === 0 ||
      canonicalJson(history.at(-1)!.pages) !== canonicalJson(revision.definition.pages)) {
    throw new Error("publication_page_revision_history_mismatch");
  }
  const pages: Record<string, string> = {};
  const posts: Record<string, string> = {};
  for (const page of revision.definition.pages) {
    if (oldDates?.pages[page.id] && oldPages.has(page.id) &&
        canonicalJson(oldPages.get(page.id)) === canonicalJson(page)) {
      pages[page.id] = oldDates.pages[page.id];
      continue;
    }
    let changedAt: string | null = null;
    for (let index = 1; index < history.length; index += 1) {
      const before = history[index - 1]?.pages.find(({ id }) => id === page.id);
      const after = history[index]?.pages.find(({ id }) => id === page.id);
      if (after && (!before || canonicalJson(before) !== canonicalJson(after))) {
        changedAt = history[index]!.createdAt;
      }
    }
    pages[page.id] = dateOf(changedAt ?? history[0]!.createdAt);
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

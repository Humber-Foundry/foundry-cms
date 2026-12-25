"use client";

import { useState } from "react";

import type { ContentRevision } from "@humber-foundry/application";
import { createBlogPostId } from "@humber-foundry/site-definition";

import { BlogCommandFeedback } from "./blog-command-feedback";
import { blogListHref } from "./blog-links";
import { revisionCommandBase } from "./blog-operations";
import { BlogPostComposer } from "./blog-post-composer";
import type { SiteImageTile } from "../src/site-used-photos";
import { useBlogCommands } from "./use-blog-commands";

/**
 * The writing box for one new post, on its own screen (#230).
 *
 * Saving stores a private draft and nothing else. The person is then taken
 * back to the posts list, where the new post is one row, so the next steps —
 * the preview, the schedule and the publish — are in front of them.
 */
export function NewBlogPostScreen({
  revision,
  csrfToken,
  siteImages,
  today,
}: {
  revision: ContentRevision;
  csrfToken: string;
  siteImages: ReadonlyArray<SiteImageTile>;
  /** Today in the site time zone. The new post starts with this date. */
  today: string;
}) {
  const listHref = blogListHref(revision.workspaceId);
  const [unsavedText, setUnsavedText] = useState(false);
  const commands = useBlogCommands({
    csrfToken,
    returnTo: listHref,
    unsavedText,
    newPost: true,
  });
  // The new post's id, made once for this screen. The composer needs it
  // before the first save, so the owner can write the post in each site
  // language from the start (#398). A retry of the save sends the same id.
  const [postId] = useState(() => createBlogPostId(crypto.randomUUID()));

  return (
    <section aria-label="New post">
      <BlogPostComposer
        editorId="post-body"
        draft={{ definition: revision.definition, postId }}
        media={{
          csrfToken: commands.mutationToken,
          workspaceId: revision.workspaceId,
          siteImages,
        }}
        busy={commands.busy || commands.pendingAttempt !== null}
        saveLabel={commands.busy ? "Saving…" : "Save draft"}
        newPostDate={today}
        onSave={(post, translations) => {
          // Blank SEO fields are saved blank on purpose. The renderer fills
          // them from the post title and summary, so a later edit to either
          // keeps the search result and the link preview in step.
          void commands.sendRevisionCommand(
            {
              operation: "create_blog_post",
              ...revisionCommandBase(revision),
              post: { id: postId, ...post },
              // Text the owner wrote in another language before the first
              // save. It is part of the post's first revision.
              ...(translations === undefined ? {} : { translations }),
            },
            "create-blog-post",
          );
        }}
        onCancel={() => window.location.assign(listHref)}
        onUnsavedChange={setUnsavedText}
      />
      <BlogCommandFeedback commands={commands} />
    </section>
  );
}

---
title: Any write that changes a stored post must raise its revision and send a blog transition
author: Agent
date: 2026-12-15
branch: fix/389-post-revision-on-translation
cost: { minutes: 34, tokens: 278779 }
id: l-cb7e584d
scope: repo
status: active
src: agent
touches:
  - apps/reference-site/src/d1-blog-post-operations-store.test.ts
  - packages/application/src/content-revisions.test.ts
  - packages/application/src/content-revisions.ts
  - apps/reference-site/src/d1-content-revision-store.test.ts
  - apps/reference-site/src/content-publication-environment-runtime.ts
---

## Decided
Any save that changes a stored blog post, including a clear of one of its stored translations, counts as an edit of that post: its revision goes up once per save and the save sends a blog.post.edit transition (#389).

## Watch out
A change to the post object without a transition breaks on D1 only. The post's content hash changes, so the new render artifact names a new post revision id, and no transition wrote that blog_post_revisions row. D1 then refuses the whole save with a foreign key error. The in-memory store has no such key, so in-memory tests pass and hide it. Test such writes against the D1 store too.

In the code: packages/application/src/content-revisions.ts (postsWithClearedTranslations, composedAndEditedDefinition, saveDefinitionMutationUnmapped blogPostIds); migration 0015 blog_post_render_artifacts.post_revision_id REFERENCES blog_post_revisions(revision_id).

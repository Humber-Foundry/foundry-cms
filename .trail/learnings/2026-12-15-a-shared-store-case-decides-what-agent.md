---
title: "A shared store case decides what the in-memory store must do, not a guess about D1"
author: Agent
date: 2026-12-15
branch: test/429-store-contract-suites
cost: { minutes: 34, tokens: 339261 }
id: l-7105c01a
scope: repo
status: active
src: agent
touches:
  - apps/reference-site/src/d1-blog-post-operations-store.test.ts
  - apps/reference-site/src/d1-content-publication-store.test.ts
  - apps/reference-site/src/d1-content-revision-store.test.ts
  - apps/reference-site/src/store-contracts/blog-post-operations-store.contract.test.ts
  - apps/reference-site/src/store-contracts/content-publication-store.contract.test.ts
  - apps/reference-site/src/store-contracts/content-revision-store.contract.test.ts
  - packages/application/src/content-publication.ts
  - AGENTS.md
  - apps/reference-site/src/content-revision-runtime.ts
  - packages/application/src/blog-post-operations.ts
---

## Decided
Each store interface (content revisions, content publication, blog post operations) has one shared contract suite that runs every case against the in-memory store and the D1 store (#429). A case that fails only on the in-memory store is a gap: fix the in-memory store, not the case.

## Tried and ruled out
The plan expected a gap "the in-memory store does not move the post aggregate on a draft edit". The shared case showed D1 does not move it either: only verified publication moves `blog_posts.current_revision`. Guessing D1 behaviour from the code was wrong; run the case on both stores first.

## Watch out
Post ids and post revision ids are site rows in D1 (`blog_posts`, `blog_post_revisions`), not workspace rows. In-memory content revision stores must share one `InMemoryBlogPostSiteState` per site, or two workspaces can create the same post id.
The in-memory blog post operations store and publication store are not linked to the in-memory revision store. D1 effects that cross stores (an edit cancels a schedule, makes an approval stale) are tested on D1 only.

In the code: apps/reference-site/src/store-contracts/*.contract.test.ts; packages/application/src/content-revisions.ts (createInMemoryBlogPostSiteState); apps/reference-site/src/content-revision-runtime.ts; docs/agents/store-contracts.md.

import { describe, expect, it } from "vitest";

import {
  homePage,
  createDefaultPageSection,
  createPageComponentRegistry,
  createRegisteredPageComponent,
  foundationPageComponentRegistry,
  listEditableSiteFields,
  createBlogPostId,
  createRichTextDocumentFromPlainText,
  createSiteId,
  referenceSiteDefinition,
  toPageComposition,
  repeatedSectionIdSentence,
  type PageComposition,
  type PageSection,
  type SiteDefinition,
  type SiteDefinitionEdit,
} from "@humber-foundry/site-definition";

import {
  ContentRevisionConflictError,
  ContentRevisionIdempotencyError,
  ContentRevisionStaleError,
  ContentWorkspaceAccessError,
  createContentActorId,
  ContentRevisionValidationError,
  createContentWorkspaceId,
  createContentRevisionApplication,
  createInMemoryMediaContentCoordinator,
  createInMemoryContentRevisionStore,
  compositionWithStoredSectionStyles,
  isContentRevisionRenderableBy,
} from "./content-revisions";
import { sha256CanonicalJson } from "./deterministic-hash";

const editorActorId = createContentActorId("membership-editor");
const collaboratorActorId = createContentActorId(
  "membership-collaborator",
);
const outsiderActorId = createContentActorId("membership-outsider");

const applicationInputs = {
  workspaceId: createContentWorkspaceId("workspace_home"),
  actorId: editorActorId,
  rendererVersion: "renderer-commit-a",
  productionBase: "published:site_foundry_reference@1.1.0",
} as const;

const commandInputs = {
  workspaceId: applicationInputs.workspaceId,
  schemaVersion: "1.8.0",
} as const;

async function createWorkspace(
  application: ReturnType<typeof createContentRevisionApplication>,
  idempotencyKey: string,
) {
  return application.commands.create({
    actorId: editorActorId,
    workspaceId: applicationInputs.workspaceId,
    idempotencyKey,
  });
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  if (typeof value === "object" && value !== null) {
    return `{${Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

async function legacyRequestHash(value: unknown): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(canonicalJson(value)),
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}


/**
 * The reference site with a second page whose one section has the id of the
 * home page's hero. A draft written by hand, or an installation written under
 * ADR-0017, can hold this. ADR-0072 refuses it.
 */
function siteRepeatingASectionId(): typeof referenceSiteDefinition {
  const home = homePage(referenceSiteDefinition);
  return {
    ...referenceSiteDefinition,
    pages: [
      home,
      {
        id: "page_about",
        slug: "about",
        title: "About",
        seo: structuredClone(home.seo),
        sections: [structuredClone(home.sections[0]!)],
      },
    ],
  } as typeof referenceSiteDefinition;
}

const repeatedSectionIdText =
  'Section id section_hero is on the home page and page "About" (/about). Remove one of these sections, then save again.';

describe("content revision application", () => {
  it("preserves aggregate create and successor invariants in memory", async () => {
    const postId = createBlogPostId(
      "00000000-0000-4000-8000-0000000000cd",
    );
    const post = {
      id: postId,
      revision: 1,
      collectionState: "active" as const,
      targetVisibility: "public" as const,
      slug: "memory-aggregate-invariant",
      title: "Memory aggregate invariant",
      excerpt: "The adapter must preserve command shape.",
      seo: {
        title: "Memory aggregate invariant | Foundry",
        description: "The adapter must preserve command shape.",
        keywords: [],
        shareImage: null,
      },
      mainImage: null,
      body: createRichTextDocumentFromPlainText("Invariant body."),
    };
    const definitionWithPost = {
      ...referenceSiteDefinition,
      blog: {
        ...referenceSiteDefinition.blog,
        posts: [post],
      },
    };
    const revision = (
      definition: typeof referenceSiteDefinition,
      revisionNumber: number,
    ) => ({
      workspaceId: applicationInputs.workspaceId,
      revision: revisionNumber,
      definition,
      inputs: {
        contentHash: `content-${revisionNumber}`,
        schemaVersion: definition.schemaVersion,
        rendererVersion: applicationInputs.rendererVersion,
        productionBase: applicationInputs.productionBase,
      },
      createdAt: `2026-07-27T10:0${revisionNumber}:00.000Z`,
      createdBy: editorActorId,
    });
    const transition = {
      postId,
      commandType: "blog.post.edit" as const,
      requestId: "memory-aggregate-transition",
      occurredAt: "2026-07-27T10:01:00.000Z",
      revisionId: "00000000-0000-8000-8000-0000000000cd",
      artifact: {} as any,
    };

    const existingStore = createInMemoryContentRevisionStore();
    await existingStore.initialize(
      revision(definitionWithPost, 0),
      editorActorId,
    );
    const existingAggregate =
      await existingStore.getBlogPostAggregate(postId);
    await expect(
      existingStore.persist({
        baseRevision: 0,
        idempotencyKey: "memory-create-existing-aggregate",
        requestHash: "create-existing",
        revision: revision(definitionWithPost, 1),
        blogArtifacts: [],
        blogTransitions: [
          {
            ...transition,
            commandType: "blog.post.create",
            beforeState: null,
            afterState: {
              revision: 1,
              targetVisibility: "public",
            },
            observedAggregate: existingAggregate,
          },
        ],
      }),
    ).rejects.toBeInstanceOf(ContentRevisionConflictError);

    const missingStore = createInMemoryContentRevisionStore();
    await missingStore.initialize(
      revision(referenceSiteDefinition, 0),
      editorActorId,
    );
    await expect(
      missingStore.persist({
        baseRevision: 0,
        idempotencyKey: "memory-successor-missing-aggregate",
        requestHash: "successor-missing",
        revision: revision(definitionWithPost, 1),
        blogArtifacts: [],
        blogTransitions: [
          {
            ...transition,
            beforeState: {
              revision: 1,
              targetVisibility: "public",
            },
            afterState: {
              revision: 2,
              targetVisibility: "public",
            },
            observedAggregate: null,
          },
        ],
      }),
    ).rejects.toBeInstanceOf(ContentRevisionConflictError);
  });

  it("raises a post's revision once for each translation write: set, clear only, and both", async () => {
    const twoLanguages: SiteDefinition = {
      ...referenceSiteDefinition,
      site: {
        ...referenceSiteDefinition.site,
        languages: { default: "en", available: ["en", "fr"], addressMode: "single" },
      },
    };
    const store = createInMemoryContentRevisionStore();
    const application = createContentRevisionApplication({
      siteDefinition: twoLanguages,
      store,
      ...applicationInputs,
    });
    await createWorkspace(application, "translated-blog-workspace-0001");
    const postId = createBlogPostId("00000000-0000-4000-8000-000000000298");
    await application.commands.createBlogPost({
      actorId: editorActorId,
      ...commandInputs,
      siteId: twoLanguages.site.id,
      baseRevision: 0,
      post: {
        id: postId,
        slug: "first-post",
        title: "First post",
        excerpt: "The first post excerpt.",
        seo: {
          title: "First post | Foundry",
          description: "The first post from Foundry.",
          keywords: [],
          shareImage: null,
        },
        mainImage: null,
        body: createRichTextDocumentFromPlainText("Original body."),
      },
      idempotencyKey: "create-translated-blog-post-0001",
    });
    const translate = (
      baseRevision: number,
      key: string,
      translations: Parameters<
        typeof application.commands.editBlogPost
      >[0] extends infer Command
        ? Command extends { translations: infer T }
          ? T
          : never
        : never,
    ) =>
      application.commands.editBlogPost({
        actorId: editorActorId,
        ...commandInputs,
        siteId: twoLanguages.site.id,
        baseRevision,
        postId,
        translations,
        idempotencyKey: key,
      });
    const postOf = (saved: Awaited<ReturnType<typeof translate>>) =>
      saved.definition.blog.posts.find(({ id }) => id === postId)!;

    const set = await translate(1, "translate-blog-post-set", {
      edits: [
        { path: `${postId}.title`, value: "Premier article", language: "fr" },
        { path: `${postId}.excerpt`, value: "Le résumé.", language: "fr" },
      ],
      cleared: [],
    });
    expect(postOf(set).revision).toBe(2);

    const clearedOnly = await translate(2, "translate-blog-post-clear", {
      edits: [],
      cleared: [{ language: "fr", path: `${postId}.title` }],
    });
    expect(postOf(clearedOnly).revision).toBe(3);
    expect(postOf(clearedOnly).translations?.fr?.[`${postId}.title`]).toBeUndefined();

    const both = await translate(3, "translate-blog-post-both", {
      edits: [{ path: `${postId}.title`, value: "Un article", language: "fr" }],
      cleared: [{ language: "fr", path: `${postId}.excerpt` }],
    });
    expect(postOf(both).revision).toBe(4);
    expect(postOf(both).translations?.fr).toEqual({
      [`${postId}.title`]: { value: "Un article", basis: "First post" },
    });
  });

  it("takes out a post's French main image description when the composer's save takes the main image out (#374)", async () => {
    const twoLanguages: SiteDefinition = {
      ...referenceSiteDefinition,
      site: {
        ...referenceSiteDefinition.site,
        languages: { default: "en", available: ["en", "fr"], addressMode: "single" },
      },
    };
    const application = createContentRevisionApplication({
      siteDefinition: twoLanguages,
      store: createInMemoryContentRevisionStore(),
      ...applicationInputs,
    });
    await createWorkspace(application, "main-image-blog-workspace-0001");
    const postId = createBlogPostId("00000000-0000-4000-8000-000000000374");
    const post = {
      slug: "open-day",
      title: "Open day",
      excerpt: "What to expect.",
      seo: { title: "", description: "", keywords: [], shareImage: null },
      mainImage: { url: "/api/media/asset_open_day", alt: "The open door" },
      body: createRichTextDocumentFromPlainText("Doors open at ten."),
    };
    await application.commands.createBlogPost({
      actorId: editorActorId,
      ...commandInputs,
      siteId: twoLanguages.site.id,
      baseRevision: 0,
      post: { id: postId, ...post },
      idempotencyKey: "create-main-image-post-0001",
    });
    const path = `${postId}.mainImage.alt`;
    const translated = await application.commands.editBlogPost({
      actorId: editorActorId,
      ...commandInputs,
      siteId: twoLanguages.site.id,
      baseRevision: 1,
      postId,
      translations: {
        edits: [
          { path, value: "La porte ouverte", language: "fr" },
          { path: `${postId}.title`, value: "Journée portes ouvertes", language: "fr" },
        ],
        cleared: [],
      },
      idempotencyKey: "translate-main-image-post-0001",
    });
    expect(
      translated.definition.blog.posts[0]!.translations?.fr?.[path],
    ).toEqual({ value: "La porte ouverte", basis: "The open door" });

    // The composer sends the whole default-language post, with no main image.
    const removed = await application.commands.editBlogPost({
      actorId: editorActorId,
      ...commandInputs,
      siteId: twoLanguages.site.id,
      baseRevision: 2,
      postId,
      post: { ...post, mainImage: null },
      idempotencyKey: "remove-main-image-post-0001",
    });
    expect(removed.definition.blog.posts[0]!.translations?.fr).toEqual({
      [`${postId}.title`]: { value: "Journée portes ouvertes", basis: "Open day" },
    });
  });

  it("does not bring back a stored French main image description when the composer's save adds a new main image (#374)", async () => {
    const postId = createBlogPostId("00000000-0000-4000-8000-000000000375");
    const post = {
      slug: "open-day",
      title: "Open day",
      excerpt: "What to expect.",
      seo: { title: "", description: "", keywords: [], shareImage: null },
      mainImage: null,
      body: createRichTextDocumentFromPlainText("Doors open at ten."),
    };
    // Stored content: the picture is gone, its French description is not.
    const stored: SiteDefinition = {
      ...referenceSiteDefinition,
      site: {
        ...referenceSiteDefinition.site,
        languages: { default: "en", available: ["en", "fr"], addressMode: "single" },
      },
      blog: {
        ...referenceSiteDefinition.blog,
        posts: [
          {
            id: postId,
            revision: 1,
            collectionState: "active",
            targetVisibility: "public",
            ...post,
            translations: {
              fr: {
                [`${postId}.mainImage.alt`]: {
                  value: "La vieille porte",
                  basis: "The old door",
                },
                [`${postId}.title`]: { value: "Journée portes ouvertes", basis: "Open day" },
              },
            },
          },
        ],
      },
    };
    const application = createContentRevisionApplication({
      siteDefinition: stored,
      store: createInMemoryContentRevisionStore(),
      ...applicationInputs,
    });
    await createWorkspace(application, "orphan-main-image-workspace-0001");

    const saved = await application.commands.editBlogPost({
      actorId: editorActorId,
      ...commandInputs,
      siteId: stored.site.id,
      baseRevision: 0,
      postId,
      post: {
        ...post,
        mainImage: { url: "/api/media/asset_new_picture", alt: "A new picture" },
      },
      idempotencyKey: "add-main-image-post-0001",
    });

    expect(saved.definition.blog.posts[0]!.translations?.fr).toEqual({
      [`${postId}.title`]: { value: "Journée portes ouvertes", basis: "Open day" },
    });
  });

  describe("another post's stored French main image description (#374)", () => {
    // Post B lost its picture and still holds its French description, which
    // loads. Only a write to post B may take it out. A write to anything else
    // must leave B, and so B's content hash, exactly as it is.
    const postA = createBlogPostId("00000000-0000-4000-8000-000000000378");
    const postB = createBlogPostId("00000000-0000-4000-8000-000000000379");
    const content = (slug: string, title: string) => ({
      slug,
      title,
      excerpt: "What to expect.",
      seo: { title: "", description: "", keywords: [], shareImage: null },
      body: createRichTextDocumentFromPlainText("Doors open at ten."),
    });
    const stored: SiteDefinition = {
      ...referenceSiteDefinition,
      site: {
        ...referenceSiteDefinition.site,
        languages: { default: "en", available: ["en", "fr"], addressMode: "single" },
      },
      blog: {
        ...referenceSiteDefinition.blog,
        posts: [
          {
            id: postA,
            revision: 1,
            collectionState: "active",
            targetVisibility: "public",
            ...content("open-day", "Open day"),
            mainImage: { url: "/api/media/asset_open_day", alt: "The open door" },
          },
          {
            id: postB,
            revision: 1,
            collectionState: "active",
            targetVisibility: "public",
            ...content("other-post", "Other post"),
            mainImage: null,
            translations: {
              fr: {
                [`${postB}.mainImage.alt`]: { value: "La vieille porte", basis: "The old door" },
              },
            },
          },
        ],
      },
    };
    const storedB = stored.blog.posts[1]!;

    async function opened(key: string) {
      const application = createContentRevisionApplication({
        siteDefinition: stored,
        store: createInMemoryContentRevisionStore(),
        ...applicationInputs,
      });
      await createWorkspace(application, key);
      return application;
    }

    async function expectBUnchanged(definition: SiteDefinition) {
      const after = definition.blog.posts.find(({ id }) => id === postB)!;
      expect(after).toEqual(storedB);
      await expect(sha256CanonicalJson(after)).resolves.toBe(
        await sha256CanonicalJson(storedB),
      );
    }

    it("is kept when the composer saves another post", async () => {
      const application = await opened("orphan-other-post-blog-0001");
      const saved = await application.commands.editBlogPost({
        actorId: editorActorId,
        ...commandInputs,
        siteId: stored.site.id,
        baseRevision: 0,
        postId: postA,
        post: {
          ...content("open-day", "Open day, moved"),
          mainImage: { url: "/api/media/asset_open_day", alt: "The open door" },
        },
        idempotencyKey: "orphan-other-post-blog-edit-0001",
      });
      expect(saved.definition.blog.posts[0]!.title).toBe("Open day, moved");
      await expectBUnchanged(saved.definition);
    });

    it("is kept when a page composition is saved", async () => {
      const application = await opened("orphan-other-post-compose-0001");
      const composition = {
        ...toPageComposition(homePage(stored)),
        components: [...homePage(stored).sections] as PageSection[],
      };
      composition.components.splice(
        0,
        1,
        createDefaultPageSection("proof", "section_new_proof"),
      );
      const saved = await application.commands.save({
        actorId: editorActorId,
        ...commandInputs,
        baseRevision: 0,
        edits: [],
        compositions: [composition],
        idempotencyKey: "orphan-other-post-compose-save-0001",
      });
      expect(homePage(saved.definition).sections[0]!.id).toBe("section_new_proof");
      await expectBUnchanged(saved.definition);
    });
  });

  describe("a save that sets or clears a post translation (#389)", () => {
    // Any save that sets or clears a translation of a post raises that
    // post's revision, as a field edit of the post does, and once per save.
    // So an expected-revision check never passes on an older post revision.
    const postA = createBlogPostId("00000000-0000-4000-8000-000000000389");
    const postB = createBlogPostId("00000000-0000-4000-8000-000000000390");
    const content = (slug: string, title: string) => ({
      slug,
      title,
      excerpt: "What to expect.",
      seo: { title: "", description: "", keywords: [], shareImage: null },
      mainImage: null,
      body: createRichTextDocumentFromPlainText("Doors open at ten."),
    });
    const twoLanguages: SiteDefinition = {
      ...referenceSiteDefinition,
      site: {
        ...referenceSiteDefinition.site,
        languages: { default: "en", available: ["en", "fr"], addressMode: "single" },
      },
      pages: referenceSiteDefinition.pages.map((page) =>
        page.id === homePage(referenceSiteDefinition).id
          ? {
              ...page,
              translations: {
                fr: {
                  "section_hero.title": {
                    value: "Une bonne idée.",
                    basis: "Turn a good idea into something people can use.",
                  },
                },
              },
            }
          : page,
      ),
      blog: {
        ...referenceSiteDefinition.blog,
        posts: [
          {
            id: postA,
            revision: 1,
            collectionState: "active",
            targetVisibility: "public",
            ...content("open-day", "Open day"),
          },
          {
            id: postB,
            revision: 1,
            collectionState: "active",
            targetVisibility: "public",
            ...content("other-post", "Other post"),
            translations: {
              fr: {
                [`${postB}.title`]: { value: "Autre article", basis: "Other post" },
                [`${postB}.excerpt`]: { value: "À quoi s'attendre.", basis: "What to expect." },
              },
            },
          },
        ],
      },
    };

    async function opened(key: string) {
      const store = createInMemoryContentRevisionStore();
      const transitions: Array<{ postId: string; commandType: string }> = [];
      const application = createContentRevisionApplication({
        siteDefinition: twoLanguages,
        store: {
          ...store,
          persist(command) {
            transitions.push(
              ...(command.blogTransitions ?? []).map(({ postId, commandType }) => ({
                postId,
                commandType,
              })),
            );
            return store.persist(command);
          },
        },
        ...applicationInputs,
      });
      await createWorkspace(application, key);
      return { application, transitions };
    }

    const revisionOf = (definition: SiteDefinition, postId: string) =>
      definition.blog.posts.find(({ id }) => id === postId)!.revision;

    it("raises post B once when a save edits a page and clears B's French title", async () => {
      const { application, transitions } = await opened("clear-389-page-and-post");
      const saved = await application.commands.save({
        actorId: editorActorId,
        ...commandInputs,
        baseRevision: 0,
        edits: [{ path: "section_hero.title", value: "A new headline." }],
        clearedTranslations: [{ language: "fr", path: `${postB}.title` }],
        idempotencyKey: "clear-389-page-and-post-save",
      });
      const savedB = saved.definition.blog.posts.find(({ id }) => id === postB)!;
      expect(savedB.translations?.fr?.[`${postB}.title`]).toBeUndefined();
      expect(revisionOf(saved.definition, postB)).toBe(2);
      expect(revisionOf(saved.definition, postA)).toBe(1);
      expect(transitions).toEqual([{ postId: postB, commandType: "blog.post.edit" }]);
    });

    it("raises post B once when a save only clears B's French title", async () => {
      const { application, transitions } = await opened("clear-389-clear-only");
      const saved = await application.commands.save({
        actorId: editorActorId,
        ...commandInputs,
        baseRevision: 0,
        edits: [],
        clearedTranslations: [{ language: "fr", path: `${postB}.title` }],
        idempotencyKey: "clear-389-only-save",
      });
      expect(revisionOf(saved.definition, postB)).toBe(2);
      expect(revisionOf(saved.definition, postA)).toBe(1);
      expect(transitions).toEqual([{ postId: postB, commandType: "blog.post.edit" }]);
    });

    it("raises post B once when a save edits a page and sets B's French title", async () => {
      const { application, transitions } = await opened("set-389-page-and-post");
      const saved = await application.commands.save({
        actorId: editorActorId,
        ...commandInputs,
        baseRevision: 0,
        edits: [
          { path: "section_hero.title", value: "A new headline." },
          { path: `${postB}.title`, value: "Un autre article", language: "fr" },
        ],
        idempotencyKey: "set-389-page-and-post-save",
      });
      expect(revisionOf(saved.definition, postB)).toBe(2);
      expect(revisionOf(saved.definition, postA)).toBe(1);
      expect(transitions).toEqual([{ postId: postB, commandType: "blog.post.edit" }]);
    });

    it("raises post B once when one save edits B and clears a B translation", async () => {
      const { application, transitions } = await opened("clear-389-edit-and-clear");
      const saved = await application.commands.save({
        actorId: editorActorId,
        ...commandInputs,
        baseRevision: 0,
        edits: [{ path: `${postB}.title`, value: "Other post, renamed" }],
        clearedTranslations: [{ language: "fr", path: `${postB}.excerpt` }],
        idempotencyKey: "clear-389-edit-and-clear-save",
      });
      expect(revisionOf(saved.definition, postB)).toBe(2);
      expect(transitions).toEqual([{ postId: postB, commandType: "blog.post.edit" }]);
    });

    it("raises post B once when one save clears two B translations", async () => {
      const { application, transitions } = await opened("clear-389-two-clears");
      const saved = await application.commands.save({
        actorId: editorActorId,
        ...commandInputs,
        baseRevision: 0,
        edits: [],
        clearedTranslations: [
          { language: "fr", path: `${postB}.title` },
          { language: "fr", path: `${postB}.excerpt` },
        ],
        idempotencyKey: "clear-389-two-clears-save",
      });
      expect(
        saved.definition.blog.posts.find(({ id }) => id === postB)!.translations,
      ).toBeUndefined();
      expect(revisionOf(saved.definition, postB)).toBe(2);
      expect(transitions).toEqual([{ postId: postB, commandType: "blog.post.edit" }]);
    });

    it("changes no post when a save clears a post translation that is not stored", async () => {
      const { application, transitions } = await opened("clear-389-not-stored");
      const saved = await application.commands.save({
        actorId: editorActorId,
        ...commandInputs,
        baseRevision: 0,
        edits: [],
        clearedTranslations: [{ language: "fr", path: `${postA}.title` }],
        idempotencyKey: "clear-389-not-stored-save",
      });
      expect(saved.definition.blog.posts).toEqual(twoLanguages.blog.posts);
      expect(transitions).toEqual([]);
    });

    it("changes no post when a save clears a page translation", async () => {
      const { application, transitions } = await opened("clear-389-page-only");
      const saved = await application.commands.save({
        actorId: editorActorId,
        ...commandInputs,
        baseRevision: 0,
        edits: [],
        clearedTranslations: [{ language: "fr", path: "section_hero.title" }],
        idempotencyKey: "clear-389-page-only-save",
      });
      expect(homePage(saved.definition).translations).toBeUndefined();
      expect(saved.definition.blog.posts).toEqual(twoLanguages.blog.posts);
      expect(transitions).toEqual([]);
    });
  });

  it("creates and edits a first-class post through immutable site revisions", async () => {
    const store = createInMemoryContentRevisionStore();
    const application = createContentRevisionApplication({
      siteDefinition: referenceSiteDefinition,
      store,
      ...applicationInputs,
    });
    await createWorkspace(application, "create-blog-workspace-0001");
    const postId = createBlogPostId(
      "00000000-0000-4000-8000-000000000001",
    );
    const created = await application.commands.createBlogPost({
      actorId: editorActorId,
      ...commandInputs,
      siteId: referenceSiteDefinition.site.id,
      baseRevision: 0,
      post: {
        id: postId,
        slug: "first-post",
        title: "First post",
        excerpt: "The first post excerpt.",
        seo: {
          title: "First post | Foundry",
          description: "The first post from Foundry.",
          keywords: [],
          shareImage: null,
        },
        mainImage: null,
        body: createRichTextDocumentFromPlainText("Original body."),
      },
      idempotencyKey: "create-blog-post-0001",
    });
    expect(created.definition.blog.posts[0]).toMatchObject({
      id: postId,
      revision: 1,
      targetVisibility: "public",
      title: "First post",
    });

    const fieldEdited = await application.commands.save({
      actorId: editorActorId,
      ...commandInputs,
      baseRevision: 1,
      edits: [{ path: `${postId}.title`, value: "First post via editor" }],
      idempotencyKey: "edit-blog-post-fields-0001",
    });
    expect(fieldEdited.definition.blog.posts[0]).toMatchObject({
      id: postId,
      revision: 2,
      title: "First post via editor",
    });

    const edited = await application.commands.editBlogPost({
      actorId: editorActorId,
      ...commandInputs,
      siteId: referenceSiteDefinition.site.id,
      baseRevision: 2,
      postId,
      post: {
        slug: "first-post",
        title: "First post, revised",
        excerpt: "The revised excerpt.",
        seo: {
          title: "First post, revised | Foundry",
          description: "The revised first post from Foundry.",
          keywords: [],
          shareImage: null,
        },
        mainImage: null,
        body: createRichTextDocumentFromPlainText("Revised body."),
      },
      idempotencyKey: "edit-blog-post-0001",
    });
    expect(edited.definition.blog.posts[0]).toMatchObject({
      id: postId,
      revision: 3,
      title: "First post, revised",
    });
    expect(
      (await application.queries.getRevision(1))?.definition.blog.posts[0],
    ).toMatchObject({ revision: 1, title: "First post" });

    await expect(
      application.commands.unpublishBlogPost({
        actorId: editorActorId,
        ...commandInputs,
        siteId: referenceSiteDefinition.site.id,
        baseRevision: 3,
        postId,
        idempotencyKey: "unpublish-blog-post-0001",
      }),
    ).rejects.toMatchObject({
      fields: { blog: "post_not_live" },
    });
    expect(
      (await application.queries.getRevision(2))?.definition.blog.posts[0],
    ).toMatchObject({ revision: 2, title: "First post via editor" });
    await expect(store.getBlogPostAggregate(postId)).resolves.toEqual({
      currentRevision: 1,
      liveRevision: null,
      lastVerifiedRevision: null,
      lastVerifiedVisibility: null,
      version: 1,
    });
  });

  it("unpublishes only a post present in the immutable published base", async () => {
    const postId = createBlogPostId(
      "00000000-0000-4000-8000-000000000002",
    );
    const liveDefinition = {
      ...referenceSiteDefinition,
      blog: {
        ...referenceSiteDefinition.blog,
        posts: [
          {
            id: postId,
            revision: 1,
            collectionState: "active" as const,
            targetVisibility: "public" as const,
            slug: "live-post",
            title: "Live post",
            excerpt: "This post is currently live.",
            seo: {
              title: "Live post | Foundry",
              description: "A live post ready to be unpublished.",
              keywords: [],
              shareImage: null,
            },
            mainImage: null,
            body: createRichTextDocumentFromPlainText("Live body."),
          },
        ],
      },
    };
    const application = createContentRevisionApplication({
      siteDefinition: liveDefinition,
      store: createInMemoryContentRevisionStore(),
      ...applicationInputs,
    });
    await createWorkspace(application, "create-live-blog-workspace-0001");

    const unpublished = await application.commands.unpublishBlogPost({
      actorId: editorActorId,
      ...commandInputs,
      siteId: liveDefinition.site.id,
      baseRevision: 0,
      postId,
      idempotencyKey: "unpublish-live-blog-post-0001",
    });

    expect(unpublished.definition.blog.posts[0]).toMatchObject({
      id: postId,
      revision: 2,
      targetVisibility: "unpublished",
    });
    expect(
      (await application.queries.getRevision(0))?.definition.blog.posts[0],
    ).toMatchObject({ id: postId, revision: 1, title: "Live post" });
    await expect(
      application.commands.createBlogPost({
        actorId: editorActorId,
        ...commandInputs,
        siteId: liveDefinition.site.id,
        baseRevision: 1,
        post: {
          id: postId,
          slug: "recreated-post",
          title: "Recreated post",
          excerpt: "Identity reuse must fail.",
          seo: {
            title: "Recreated post | Foundry",
            description: "Identity reuse must fail.",
            keywords: [],
            shareImage: null,
          },
          mainImage: null,
          body: createRichTextDocumentFromPlainText("Recreated body."),
        },
        idempotencyKey: "recreate-unpublished-blog-post",
      }),
    ).rejects.toMatchObject({
      fields: { blog: "post_already_exists" },
    });
    await expect(
      application.commands.republishBlogPost({
        actorId: editorActorId,
        ...commandInputs,
        siteId: liveDefinition.site.id,
        baseRevision: 1,
        postId,
        idempotencyKey: "republish-before-unpublish-verification",
      }),
    ).rejects.toMatchObject({
      fields: { blog: "post_not_unpublished" },
    });

    const publishedWithoutPost = {
      ...liveDefinition,
      blog: { ...liveDefinition.blog, posts: [] },
    };
    const freshApplication = createContentRevisionApplication({
      siteDefinition: publishedWithoutPost,
      initialDefinition: unpublished.definition,
      store: createInMemoryContentRevisionStore(),
      ...applicationInputs,
    });
    await createWorkspace(
      freshApplication,
      "create-hydrated-unpublished-workspace",
    );
    const republished =
      await freshApplication.commands.republishBlogPost({
        actorId: editorActorId,
        ...commandInputs,
        siteId: liveDefinition.site.id,
        baseRevision: 0,
        postId,
        idempotencyKey: "republish-unpublished-blog-post",
      });
    expect(republished.definition.blog.posts[0]).toMatchObject({
      id: postId,
      revision: 3,
      collectionState: "active",
      targetVisibility: "public",
    });
  });

  it("replays blog commands and fails closed for concurrency, invalid schemas, and cross-site IDs", async () => {
    const application = createContentRevisionApplication({
      siteDefinition: referenceSiteDefinition,
      store: createInMemoryContentRevisionStore(),
      ...applicationInputs,
    });
    await createWorkspace(application, "create-blog-workspace-0002");
    const command = {
      actorId: editorActorId,
      ...commandInputs,
      siteId: referenceSiteDefinition.site.id,
      baseRevision: 0,
      post: {
        id: createBlogPostId(
          "00000000-0000-4000-8000-000000000003",
        ),
        slug: "concurrent-post",
        title: "Concurrent post",
        excerpt: "A concurrency test.",
        seo: {
          title: "Concurrent post | Foundry",
          description: "A concurrency test post.",
          keywords: [],
          shareImage: null,
        },
        mainImage: null,
        body: createRichTextDocumentFromPlainText("Body."),
      },
      idempotencyKey: "create-blog-post-0002",
    } as const;
    const created = await application.commands.createBlogPost(command);
    expect(created.replayed).toBe(false);
    expect(created.postId).toBe(command.post.id);
    // The same request again answers with the same revision and the same
    // post, and says it was a replay rather than writing a second post.
    const replayed = await application.commands.createBlogPost(command);
    expect(replayed).toEqual({ ...created, replayed: true });
    await expect(
      application.commands.createBlogPost({
        ...command,
        baseRevision: 1,
        idempotencyKey: "create-blog-post-0003",
      }),
    ).rejects.toMatchObject({
      fields: { blog: "post_already_exists" },
    });
    await expect(
      application.commands.createBlogPost({
        ...command,
        siteId: createSiteId("site_other"),
        baseRevision: 1,
        idempotencyKey: "create-blog-post-0004",
        post: {
          ...command.post,
          id: createBlogPostId(
            "00000000-0000-4000-8000-000000000004",
          ),
        },
      }),
    ).rejects.toMatchObject({
      fields: { blog: "cross_site_identifier" },
    });
    const results = await Promise.allSettled([
      application.commands.editBlogPost({
        ...command,
        baseRevision: 1,
        postId: command.post.id,
        post: { ...command.post, title: "Winner A" },
        idempotencyKey: "edit-blog-concurrent-a",
      }),
      application.commands.editBlogPost({
        ...command,
        baseRevision: 1,
        postId: command.post.id,
        post: { ...command.post, title: "Winner B" },
        idempotencyKey: "edit-blog-concurrent-b",
      }),
    ]);
    expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(
      1,
    );
    expect(results.filter(({ status }) => status === "rejected")).toHaveLength(
      1,
    );
    expect(
      (results.find(({ status }) => status === "rejected") as PromiseRejectedResult)
        .reason,
    ).toBeInstanceOf(ContentRevisionConflictError);
  });

  it("keeps reads side-effect free until an explicit create command", async () => {
    const application = createContentRevisionApplication({
      siteDefinition: referenceSiteDefinition,
      store: createInMemoryContentRevisionStore(),
      ...applicationInputs,
    });

    await expect(application.queries.getCurrent()).rejects.toBeInstanceOf(
      ContentWorkspaceAccessError,
    );

    const command = {
      actorId: editorActorId,
      workspaceId: applicationInputs.workspaceId,
      idempotencyKey: "create-workspace-0001",
    } as const;
    const created = await application.commands.create(command);
    const replay = await application.commands.create(command);

    expect(created).toEqual(expect.objectContaining({ revision: 0 }));
    expect(replay).toEqual(created);
    await expect(application.queries.getCurrent()).resolves.toEqual(created);
  });

  it("creates one restored draft from a historical definition across response-loss retries", async () => {
    const historical = structuredClone(referenceSiteDefinition);
    (
      homePage(historical).sections[0] as {
        title: string;
      }
    ).title = "Historical published headline";
    const store = createInMemoryContentRevisionStore();
    const application = createContentRevisionApplication({
      siteDefinition: referenceSiteDefinition,
      initialDefinition: historical,
      initialCreatedBy: editorActorId,
      store,
      ...applicationInputs,
    });
    const command = {
      actorId: editorActorId,
      workspaceId: applicationInputs.workspaceId,
      idempotencyKey: "restore-response-loss-0001",
    } as const;

    const committedBeforeResponseLoss =
      await application.commands.create(command);
    const retried = await createContentRevisionApplication({
      siteDefinition: referenceSiteDefinition,
      initialDefinition: historical,
      initialCreatedBy: editorActorId,
      store,
      ...applicationInputs,
    }).commands.create(command);

    expect(retried).toEqual(committedBeforeResponseLoss);
    expect(retried).toEqual(
      expect.objectContaining({
        revision: 0,
        createdBy: editorActorId,
        definition: expect.objectContaining({
          pages: [expect.objectContaining({
            sections: expect.arrayContaining([
              expect.objectContaining({
                title: "Historical published headline",
              }),
            ]),
          })],
        }),
      }),
    );
    await expect(store.getRevision(1)).resolves.toBeNull();
  });

  it("creates an immutable revision for a schema-valid edit", async () => {
    const application = createContentRevisionApplication({
      siteDefinition: referenceSiteDefinition,
      store: createInMemoryContentRevisionStore(),
      ...applicationInputs,
    });
    await createWorkspace(application, "create-workspace-save-0001");

    const saved = await application.commands.save({
      actorId: editorActorId,
      ...commandInputs,
      baseRevision: 0,
      edits: [
        {
          path: "section_hero.title",
          value: "A saved headline",
        },
      ],
      idempotencyKey: "save-section-hero-0001",
    });

    expect(saved.revision).toBe(1);
    expect(homePage(saved.definition).sections[0]).toEqual(
      expect.objectContaining({ title: "A saved headline" }),
    );
    expect(saved.inputs).toEqual({
      contentHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      schemaVersion: "1.8.0",
      rendererVersion: "renderer-commit-a",
      productionBase: "published:site_foundry_reference@1.1.0",
    });
    expect(Object.isFrozen(saved)).toBe(true);
    expect(
      isContentRevisionRenderableBy(saved, {
        schemaVersion: "1.8.0",
        rendererVersion: "renderer-commit-a",
        productionBase: applicationInputs.productionBase,
      }),
    ).toBe(true);
    expect(
      isContentRevisionRenderableBy(saved, {
        schemaVersion: "1.8.0",
        rendererVersion: "renderer-commit-b",
        productionBase: applicationInputs.productionBase,
      }),
    ).toBe(false);
    expect(
      isContentRevisionRenderableBy(
        {
          ...saved,
          inputs: { ...saved.inputs, schemaVersion: "1.0.0" },
        },
        {
          schemaVersion: "1.8.0",
          rendererVersion: "renderer-commit-a",
          productionBase: applicationInputs.productionBase,
        },
      ),
    ).toBe(false);
    await expect(application.queries.getRevision(0)).resolves.toEqual(
      expect.objectContaining({ definition: referenceSiteDefinition }),
    );
  });

  it("includes controlled design changes in the canonical revision fingerprint", async () => {
    const application = createContentRevisionApplication({
      siteDefinition: referenceSiteDefinition,
      store: createInMemoryContentRevisionStore(),
      ...applicationInputs,
    });
    const initial = await createWorkspace(
      application,
      "create-workspace-design-hash",
    );

    const saved = await application.commands.save({
      actorId: editorActorId,
      ...commandInputs,
      baseRevision: 0,
      edits: [
        { path: "design.colour.accent", value: "clay" },
        { path: "section_hero.variant", value: "focused" },
      ],
      idempotencyKey: "save-controlled-design-0001",
    });

    expect(saved.definition.design.colour.accent).toBe("clay");
    expect(homePage(saved.definition).sections[0].variant).toBe("focused");
    expect(saved.inputs.contentHash).not.toBe(initial.inputs.contentHash);
  });

  it("keeps pre-composition request hashes stable for retry compatibility", async () => {
    const baseStore = createInMemoryContentRevisionStore();
    let observedRequestHash = "";
    const store = {
      ...baseStore,
      async replay(idempotencyKey: string, requestHash: string) {
        observedRequestHash = requestHash;
        return baseStore.replay(idempotencyKey, requestHash);
      },
    };
    const application = createContentRevisionApplication({
      siteDefinition: referenceSiteDefinition,
      store,
      ...applicationInputs,
    });
    await createWorkspace(application, "create-workspace-legacy-hash");
    const edits = [{ path: "section_hero.title", value: "Retry me" }];

    await application.commands.save({
      actorId: editorActorId,
      ...commandInputs,
      baseRevision: 0,
      edits,
      idempotencyKey: "legacy-copy-only-save",
    });

    await expect(
      legacyRequestHash({
        actorId: editorActorId,
        workspaceId: commandInputs.workspaceId,
        schemaVersion: commandInputs.schemaVersion,
        baseRevision: 0,
        edits,
      }),
    ).resolves.toBe(observedRequestHash);
  });

  it("creates an immutable revision through the registered page-composition command", async () => {
    const application = createContentRevisionApplication({
      siteDefinition: referenceSiteDefinition,
      store: createInMemoryContentRevisionStore(),
      ...applicationInputs,
    });
    await createWorkspace(application, "create-workspace-compose-0001");
    const composition = {
      ...toPageComposition(homePage(referenceSiteDefinition)),
      components: [
        ...homePage(referenceSiteDefinition).sections,
      ] as PageSection[],
    };
    composition.components.splice(
      0,
      1,
      createDefaultPageSection("proof", "section_new_proof"),
    );

    const saved = await application.commands.save({
      actorId: editorActorId,
      ...commandInputs,
      baseRevision: 0,
      edits: [],
      compositions: [composition],
      idempotencyKey: "compose-page-components-0001",
    });

    expect(saved.revision).toBe(1);
    expect(homePage(saved.definition).sections.map(({ id }) => id)).toEqual([
      "section_new_proof",
      "section_services",
      "section_proof",
      "section_contact",
    ]);
    await expect(application.queries.getRevision(0)).resolves.toEqual(
      expect.objectContaining({ definition: referenceSiteDefinition }),
    );
  });

  it("writes each page's structural change onto its own page", async () => {
    // A save can carry a change for more than one page: a restored draft can
    // leave an unsaved structural change on a page the owner is not looking
    // at. Each change names its page through its slot id, so neither can land
    // on the other's page. See ADR-0032.
    const home = homePage(referenceSiteDefinition);
    const secondPage = {
      id: "page_about",
      slug: "about",
      title: "About",
      seo: { title: "", description: "", keywords: [], shareImage: null },
      media: [],
      sections: [
        createDefaultPageSection("proof", "section_about_proof"),
      ],
    };
    const twoPages = {
      ...referenceSiteDefinition,
      pages: [home, secondPage],
    } as typeof referenceSiteDefinition;

    const application = createContentRevisionApplication({
      siteDefinition: twoPages,
      store: createInMemoryContentRevisionStore(),
      ...applicationInputs,
    });
    await createWorkspace(application, "create-workspace-two-pages-0001");

    const homeComposition: PageComposition = {
      ...toPageComposition(home),
      components: [...home.sections].reverse() as PageSection[],
    };
    const secondComposition: PageComposition = {
      ...toPageComposition(secondPage),
      components: [
        ...secondPage.sections,
        createDefaultPageSection("proof", "section_about_second"),
      ] as PageSection[],
    };

    const saved = await application.commands.save({
      actorId: editorActorId,
      ...commandInputs,
      baseRevision: 0,
      edits: [],
      compositions: [homeComposition, secondComposition],
      idempotencyKey: "compose-two-pages-0001",
    });

    expect(homePage(saved.definition).sections.map(({ id }) => id)).toEqual(
      [...home.sections].reverse().map(({ id }) => id),
    );
    expect(
      saved.definition.pages
        .find(({ id }) => id === "page_about")!
        .sections.map(({ id }) => id),
    ).toEqual(["section_about_proof", "section_about_second"]);
  });

  it("refuses a crafted editor save that reuses another page's section id, and stores nothing (#434)", async () => {
    const home = homePage(referenceSiteDefinition);
    const aboutHero = createDefaultPageSection("hero", "about_hero");
    const twoPages = {
      ...referenceSiteDefinition,
      pages: [
        home,
        {
          id: "page_about",
          slug: "about",
          title: "About",
          seo: structuredClone(home.seo),
          sections: [aboutHero],
        },
      ],
    } as typeof referenceSiteDefinition;
    const application = createContentRevisionApplication({
      siteDefinition: twoPages,
      store: createInMemoryContentRevisionStore(),
      ...applicationInputs,
    });
    await createWorkspace(application, "create-workspace-reused-id-0001");

    const error = await application.commands
      .save({
        actorId: editorActorId,
        ...commandInputs,
        baseRevision: 0,
        edits: [],
        compositions: [
          {
            ...toPageComposition(home),
            components: [
              ...home.sections,
              createDefaultPageSection("hero", "about_hero"),
            ] as PageSection[],
          },
        ],
        idempotencyKey: "save-reused-id-0001",
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ContentRevisionValidationError);
    // The map of refusals has no prototype, so it is compared by its entries.
    expect((error as ContentRevisionValidationError).fields).toEqual({
      "about_hero.id":
        'Section id about_hero is on the home page and page "About" (/about). Remove one of these sections, then save again.',
    });
    const current = await application.queries.getCurrent();
    expect(current.revision).toBe(0);
    expect(homePage(current.definition).sections).toStrictEqual(home.sections);
  });

  it("refuses a field edit on a draft that repeats a section id across pages, names the id and the pages, and stores nothing (#434)", async () => {
    const application = createContentRevisionApplication({
      siteDefinition: siteRepeatingASectionId(),
      store: createInMemoryContentRevisionStore(),
      ...applicationInputs,
    });
    await createWorkspace(application, "create-workspace-section-twice-0001");

    const error = await application.commands
      .save({
        actorId: editorActorId,
        ...commandInputs,
        baseRevision: 0,
        edits: [
          { path: "site.name", value: "Renamed site", format: "plainText" },
        ],
        idempotencyKey: "save-section-twice-0001",
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ContentRevisionValidationError);
    expect((error as ContentRevisionValidationError).fields).toStrictEqual({
      sections: repeatedSectionIdText,
    });
    expect((await application.queries.getCurrent()).revision).toBe(0);
  });

  it("refuses a save on a draft that gives one field path twice through two list items with one id, and names the path", async () => {
    // Two service rows with one item id give one field path twice, with no
    // repeated section id. The validator refuses such a definition and no
    // edit can make one, but a draft written by hand can hold it. A save
    // then names the path, so the owner knows what to fix (ADR-0056
    // section 9).
    const home = homePage(referenceSiteDefinition);
    const services = home.sections.find(({ type }) => type === "services")!;
    if (services.type !== "services") throw new Error("services_missing");
    const [first, second] = services.items;
    const repeatedRow = {
      ...services,
      items: [first!, { ...second!, id: first!.id }, ...services.items.slice(2)],
    };
    const application = createContentRevisionApplication({
      siteDefinition: {
        ...referenceSiteDefinition,
        pages: [
          {
            ...home,
            sections: home.sections.map((section) =>
              section.id === services.id ? repeatedRow : section,
            ),
          },
        ],
      } as typeof referenceSiteDefinition,
      store: createInMemoryContentRevisionStore(),
      ...applicationInputs,
    });
    await createWorkspace(application, "create-workspace-item-twice-0001");

    const error = await application.commands
      .save({
        actorId: editorActorId,
        ...commandInputs,
        baseRevision: 0,
        edits: [
          { path: "site.name", value: "Renamed site", format: "plainText" },
        ],
        idempotencyKey: "save-item-twice-0001",
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ContentRevisionValidationError);
    const [[path, message]] = Object.entries(
      (error as ContentRevisionValidationError).fields,
    );
    // A list item's fields are named after its item id.
    expect(path.startsWith(`${first!.id}.`)).toBe(true);
    expect(message).toBe(
      `Two parts of the site use the field ${path}. Give one of them another id.`,
    );
    expect((await application.queries.getCurrent()).revision).toBe(0);
  });

  it("refuses a save on a draft that holds one section id twice on one page, and names the id and the page (#434)", async () => {
    // Two calls to action with one id on one page. The validator refuses such
    // a definition and no edit can make one, but a draft written by hand can
    // hold it. The repeated section id is refused first, before the repeated
    // field paths it causes, so the owner reads which id to fix (ADR-0072).
    const home = homePage(referenceSiteDefinition);
    const callToAction = home.sections.find(
      ({ type }) => type === "callToAction",
    )!;
    const application = createContentRevisionApplication({
      siteDefinition: {
        ...referenceSiteDefinition,
        pages: [
          { ...home, sections: [...home.sections, structuredClone(callToAction)] },
        ],
      } as typeof referenceSiteDefinition,
      store: createInMemoryContentRevisionStore(),
      ...applicationInputs,
    });
    await createWorkspace(application, "create-workspace-path-twice-0001");

    const error = await application.commands
      .save({
        actorId: editorActorId,
        ...commandInputs,
        baseRevision: 0,
        edits: [
          { path: "site.name", value: "Renamed site", format: "plainText" },
        ],
        idempotencyKey: "save-path-twice-0001",
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ContentRevisionValidationError);
    expect((error as ContentRevisionValidationError).fields).toStrictEqual({
      sections: `Section id ${callToAction.id} is on the home page twice. Remove one of these sections, then save again.`,
    });
  });

  describe("a stored draft that repeats a section id takes no write (#434)", () => {
    // Nothing repairs such a draft until #445. A write that removed a copy
    // would also take other content with it, or keep content from the wrong
    // copy, so every revision write is refused and nothing is written.
    const home = homePage(referenceSiteDefinition);
    const hero = home.sections[0]!;
    const callToAction = home.sections.find(
      ({ type }) => type === "callToAction",
    )!;
    const aboutProof = createDefaultPageSection("proof", "about_proof");
    const about = {
      id: "page_about",
      slug: "about",
      title: "About",
      seo: structuredClone(home.seo),
      sections: [structuredClone(hero), aboutProof],
    };
    const acrossPages = {
      ...referenceSiteDefinition,
      pages: [home, about],
    } as typeof referenceSiteDefinition;
    const onOnePage = {
      ...referenceSiteDefinition,
      pages: [
        { ...home, sections: [...home.sections, structuredClone(callToAction)] },
      ],
    } as typeof referenceSiteDefinition;
    const open = async (definition: typeof referenceSiteDefinition) => {
      const application = createContentRevisionApplication({
        siteDefinition: definition,
        store: createInMemoryContentRevisionStore(),
        ...applicationInputs,
      });
      await createWorkspace(application, "create-workspace-no-write-01");
      return application;
    };
    const refused = async (
      definition: typeof referenceSiteDefinition,
      write: (application: Awaited<ReturnType<typeof open>>) => Promise<unknown>,
    ) => {
      const application = await open(definition);
      const error = await write(application).then(
        () => new Error("expected_a_refusal"),
        (caught: unknown) => caught,
      );
      expect(error).toBeInstanceOf(ContentRevisionValidationError);
      expect((error as ContentRevisionValidationError).fields).toStrictEqual({
        sections: repeatedSectionIdSentence(definition),
      });
      expect((await application.queries.getCurrent()).revision).toBe(0);
    };

    it("refuses a page save that removes the copy on one page", async () => {
      await refused(acrossPages, (application) =>
        application.commands.save({
          actorId: editorActorId,
          ...commandInputs,
          baseRevision: 0,
          edits: [],
          compositions: [{ ...toPageComposition(about), components: [aboutProof] }],
          idempotencyKey: "save-remove-copy-0001",
        }),
      );
    });

    it("refuses a page save that keeps one of two copies on one page", async () => {
      await refused(onOnePage, (application) =>
        application.commands.save({
          actorId: editorActorId,
          ...commandInputs,
          baseRevision: 0,
          edits: [],
          compositions: [{ ...toPageComposition(home), components: home.sections }],
          idempotencyKey: "save-keep-one-copy-0001",
        }),
      );
    });

    it("refuses to delete a page that holds a copy", async () => {
      await refused(acrossPages, (application) =>
        application.commands.deletePage({
          actorId: editorActorId,
          ...commandInputs,
          baseRevision: 0,
          pageId: about.id,
          idempotencyKey: "delete-page-with-copy-01",
        }),
      );
    });

    it("refuses to place a photo", async () => {
      await refused(acrossPages, (application) =>
        application.commands.saveMediaOccurrence({
          actorId: editorActorId,
          ...commandInputs,
          baseRevision: 0,
          occurrence: {
            occurrenceId: "occurrence_home_hero",
            revision: 1,
            asset: {
              assetId: "asset_hero",
              width: 1600,
              height: 900,
              contentType: "image/png",
            },
            crop: null,
          },
          idempotencyKey: "place-photo-with-copy-01",
        }),
      );
    });
  });

  it("rejects a structural change whose slot names no page of the site", async () => {
    const application = createContentRevisionApplication({
      siteDefinition: referenceSiteDefinition,
      store: createInMemoryContentRevisionStore(),
      ...applicationInputs,
    });
    await createWorkspace(application, "create-workspace-unknown-slot-0001");

    await expect(
      application.commands.save({
        actorId: editorActorId,
        ...commandInputs,
        baseRevision: 0,
        edits: [],
        compositions: [
          {
            slotId: "slot_page_missing_sections",
            components: [
              ...homePage(referenceSiteDefinition).sections,
            ] as PageSection[],
          },
        ],
        idempotencyKey: "compose-unknown-slot-0001",
      }),
    ).rejects.toBeInstanceOf(ContentRevisionValidationError);
  });

  it("rejects a composition-only save with empty required rich text", async () => {
    const application = createContentRevisionApplication({
      siteDefinition: referenceSiteDefinition,
      store: createInMemoryContentRevisionStore(),
      ...applicationInputs,
    });
    await createWorkspace(application, "create-workspace-empty-rich-text");
    const composition = structuredClone(
      toPageComposition(homePage(referenceSiteDefinition)),
    );
    const callToAction = composition.components.find(
      (section) => section.type === "callToAction",
    );
    if (callToAction?.type !== "callToAction") {
      throw new Error("expected_call_to_action_fixture");
    }
    (
      callToAction as unknown as {
        body: typeof callToAction.body;
      }
    ).body = {
      version: "1.0.0",
      type: "document",
      children: [],
    };

    await expect(
      application.commands.save({
        actorId: editorActorId,
        ...commandInputs,
        baseRevision: 0,
        edits: [],
        compositions: [composition],
        idempotencyKey: "composition-empty-rich-text",
      }),
    ).rejects.toEqual(
      new ContentRevisionValidationError({
        "section_contact.body": "Enter at least one visible character.",
      }),
    );
    await expect(application.queries.getCurrent()).resolves.toEqual(
      expect.objectContaining({
        revision: 0,
        definition: referenceSiteDefinition,
      }),
    );
  });

  it("combines structural composition with allowed nested copy edits", async () => {
    const application = createContentRevisionApplication({
      siteDefinition: referenceSiteDefinition,
      store: createInMemoryContentRevisionStore(),
      ...applicationInputs,
    });
    await createWorkspace(application, "create-workspace-compose-copy");
    const composition = structuredClone(
      toPageComposition(homePage(referenceSiteDefinition)),
    );
    const hero = composition.components[0]!;
    if (hero.type !== "hero") {
      throw new Error("expected_hero_fixture");
    }
    (hero.primaryAction as { label: string }).label = "Start here";
    const reorderedComposition = {
      ...composition,
      components: [
        composition.components[1]!,
        composition.components[0]!,
        ...composition.components.slice(2),
      ],
    };

    const saved = await application.commands.save({
      actorId: editorActorId,
      ...commandInputs,
      baseRevision: 0,
      edits: [{ path: "action_start.label", value: "Start here" }],
      compositions: [reorderedComposition],
      idempotencyKey: "compose-with-nested-copy",
    });

    expect(homePage(saved.definition).sections[0]?.id).toBe(
      "section_services",
    );
    const savedHero = homePage(saved.definition).sections[1]!;
    expect(savedHero.type).toBe("hero");
    if (savedHero.type === "hero") {
      expect(savedHero.primaryAction.label).toBe("Start here");
    }
  });

  it("combines authoritative variant edits with structural composition", async () => {
    const application = createContentRevisionApplication({
      siteDefinition: referenceSiteDefinition,
      store: createInMemoryContentRevisionStore(),
      ...applicationInputs,
    });
    await createWorkspace(
      application,
      "create-workspace-compose-variant",
    );
    const composition = structuredClone(
      toPageComposition(homePage(referenceSiteDefinition)),
    );
    const originalHero = composition.components[0]!;
    if (originalHero.type !== "hero") {
      throw new Error("expected_hero_fixture");
    }
    const hero = { ...originalHero, variant: "focused" as const };
    const added = createDefaultPageSection(
      "proof",
      "section_added_proof",
      {
        definition: referenceSiteDefinition,
        page: homePage(referenceSiteDefinition),
      },
    );
    if (added.type !== "proof") {
      throw new Error("expected_proof_fixture");
    }
    const nonDefaultAdded = { ...added, variant: "plain" as const };

    const saved = await application.commands.save({
      actorId: editorActorId,
      ...commandInputs,
      baseRevision: 0,
      edits: [{ path: "section_hero.variant", value: "focused" }],
      compositions: [
        {
          ...composition,
          components: [
            composition.components[1]!,
            hero,
            ...composition.components.slice(2),
            nonDefaultAdded,
          ],
        },
      ],
      idempotencyKey: "compose-with-variants",
    });

    expect(homePage(saved.definition).sections[0]?.id).toBe(
      "section_services",
    );
    expect(
      homePage(saved.definition).sections.find(
        ({ id }) => id === "section_hero",
      )?.variant,
    ).toBe("focused");
    expect(
      homePage(saved.definition).sections.find(
        ({ id }) => id === "section_added_proof",
      )?.variant,
    ).toBe("plain");
  });

  it("rejects composition outside the registered slot before persistence", async () => {
    const application = createContentRevisionApplication({
      siteDefinition: referenceSiteDefinition,
      store: createInMemoryContentRevisionStore(),
      ...applicationInputs,
    });
    await createWorkspace(application, "create-workspace-compose-0002");

    await expect(
      application.commands.save({
        actorId: editorActorId,
        ...commandInputs,
        baseRevision: 0,
        edits: [],
        compositions: [
          {
            slotId: "slot_home_sections",
            components: [
              {
                ...homePage(referenceSiteDefinition).sections[0],
                type: "script",
              },
            ],
          } as never,
        ],
        idempotencyKey: "compose-page-components-0002",
      }),
    ).rejects.toEqual(
      new ContentRevisionValidationError({
        "section_hero.type":
          "This component is not registered for the page slot.",
      }),
    );
  });

  it("binds media occurrence revisions into the immutable content fingerprint", async () => {
    const application = createContentRevisionApplication({
      siteDefinition: referenceSiteDefinition,
      store: createInMemoryContentRevisionStore(),
      ...applicationInputs,
    });
    await createWorkspace(application, "create-workspace-media-0001");

    const first = await application.commands.saveMediaOccurrence({
      actorId: editorActorId,
      ...commandInputs,
      baseRevision: 0,
      occurrence: {
        occurrenceId: "occurrence_home_hero",
        revision: 1,
        asset: {
          assetId: "asset_hero",
          width: 1600,
          height: 900,
          contentType: "image/png",
        },
        crop: null,
      },
      idempotencyKey: "save-media-hero-0001",
    });
    const cropped = await application.commands.saveMediaOccurrence({
      actorId: editorActorId,
      ...commandInputs,
      baseRevision: 1,
      occurrence: {
        ...homePage(first.definition).media![0]!,
        revision: 2,
        crop: { x: 0.1, y: 0.2, width: 0.5, height: 0.5 },
      },
      idempotencyKey: "save-media-hero-0002",
    });

    expect(homePage(first.definition).media![0]).toMatchObject({
      occurrenceId: "occurrence_home_hero",
      revision: 1,
      crop: null,
    });
    expect(homePage(cropped.definition).media![0]).toMatchObject({
      revision: 2,
      crop: { x: 0.1, y: 0.2, width: 0.5, height: 0.5 },
    });
    expect(cropped.inputs.contentHash).not.toBe(first.inputs.contentHash);
    await expect(application.queries.getRevision(1)).resolves.toEqual(
      expect.objectContaining({
        revision: first.revision,
        definition: first.definition,
        inputs: first.inputs,
      }),
    );
  });

  it("rejects a media binding when its occurrence is no longer current", async () => {
    const application = createContentRevisionApplication({
      siteDefinition: referenceSiteDefinition,
      store: createInMemoryContentRevisionStore({
        isMediaOccurrenceCurrent: async () => false,
      }),
      ...applicationInputs,
    });
    await createWorkspace(application, "create-workspace-media-race");

    await expect(
      application.commands.saveMediaOccurrence({
        actorId: editorActorId,
        ...commandInputs,
        baseRevision: 0,
        occurrence: {
          occurrenceId: "occurrence_home_hero",
          revision: 1,
          asset: {
            assetId: "asset_hero",
            width: 1600,
            height: 900,
            contentType: "image/png",
          },
          crop: null,
        },
        idempotencyKey: "save-media-raced-head",
      }),
    ).rejects.toBeInstanceOf(ContentRevisionConflictError);
    await expect(application.queries.getCurrent()).resolves.toMatchObject({
      revision: 0,
    });
  });

  it("serializes a local media head change with content binding", async () => {
    const coordinator = createInMemoryMediaContentCoordinator();
    let signalValidation = () => {};
    const validationStarted = new Promise<void>((resolve) => {
      signalValidation = resolve;
    });
    let releaseValidation = () => {};
    const validationMayFinish = new Promise<void>((resolve) => {
      releaseValidation = resolve;
    });
    const application = createContentRevisionApplication({
      siteDefinition: referenceSiteDefinition,
      store: createInMemoryContentRevisionStore({
        mediaContentCoordinator: coordinator,
        isMediaOccurrenceCurrent: async () => {
          signalValidation();
          await validationMayFinish;
          return true;
        },
      }),
      ...applicationInputs,
    });
    await createWorkspace(application, "create-workspace-media-atomic");

    const contentSave = application.commands.saveMediaOccurrence({
      actorId: editorActorId,
      ...commandInputs,
      baseRevision: 0,
      occurrence: {
        occurrenceId: "occurrence_home_hero",
        revision: 1,
        asset: {
          assetId: "asset_hero",
          width: 1600,
          height: 900,
          contentType: "image/png",
        },
        crop: null,
      },
      idempotencyKey: "save-media-atomic-head",
    });
    await validationStarted;

    let mediaHeadChanged = false;
    const mediaHeadChange = coordinator.runExclusive(async () => {
      mediaHeadChanged = true;
    });
    await Promise.resolve();
    expect(mediaHeadChanged).toBe(false);

    releaseValidation();
    await contentSave;
    await mediaHeadChange;
    expect(mediaHeadChanged).toBe(true);
  });

  it("serializes an ordinary local content save with media validation", async () => {
    const coordinator = createInMemoryMediaContentCoordinator();
    let signalValidation = () => {};
    const validationStarted = new Promise<void>((resolve) => {
      signalValidation = resolve;
    });
    let releaseValidation = () => {};
    const validationMayFinish = new Promise<void>((resolve) => {
      releaseValidation = resolve;
    });
    const application = createContentRevisionApplication({
      siteDefinition: referenceSiteDefinition,
      store: createInMemoryContentRevisionStore({
        mediaContentCoordinator: coordinator,
        isMediaOccurrenceCurrent: async () => {
          signalValidation();
          await validationMayFinish;
          return true;
        },
      }),
      ...applicationInputs,
    });
    await createWorkspace(application, "create-workspace-content-atomic");

    const mediaSave = application.commands.saveMediaOccurrence({
      actorId: editorActorId,
      ...commandInputs,
      baseRevision: 0,
      occurrence: {
        occurrenceId: "occurrence_home_hero",
        revision: 1,
        asset: {
          assetId: "asset_hero",
          width: 1600,
          height: 900,
          contentType: "image/png",
        },
        crop: null,
      },
      idempotencyKey: "save-media-before-copy",
    });
    await validationStarted;

    let copySaveSettled = false;
    const copySave = application.commands
      .save({
        actorId: editorActorId,
        ...commandInputs,
        baseRevision: 0,
        edits: [{ path: "section_hero.title", value: "Concurrent copy" }],
        idempotencyKey: "save-copy-during-media",
      })
      .finally(() => {
        copySaveSettled = true;
      });
    await Promise.resolve();
    expect(copySaveSettled).toBe(false);

    releaseValidation();
    await mediaSave;
    await expect(copySave).rejects.toBeInstanceOf(
      ContentRevisionConflictError,
    );
    await expect(application.queries.getCurrent()).resolves.toMatchObject({
      revision: 1,
      definition: {
        pages: [
          {
            slug: "",
            media: [
              expect.objectContaining({
                occurrenceId: "occurrence_home_hero",
              }),
            ],
          },
        ],
      },
    });
  });

  it("replays one idempotency key without creating another revision", async () => {
    const application = createContentRevisionApplication({
      siteDefinition: referenceSiteDefinition,
      store: createInMemoryContentRevisionStore(),
      ...applicationInputs,
    });
    await createWorkspace(application, "create-workspace-replay-0001");
    const command = {
      actorId: editorActorId,
      ...commandInputs,
      baseRevision: 0,
      edits: [{ path: "section_hero.title", value: "One save" }],
      idempotencyKey: "save-section-hero-0002",
    } as const;

    const first = await application.commands.save(command);
    const replay = await application.commands.save(command);

    expect(replay).toEqual(first);
    await expect(application.queries.getCurrent()).resolves.toEqual(
      expect.objectContaining({ revision: 1 }),
    );
  });

  it("rejects reuse of an idempotency key for different input", async () => {
    const application = createContentRevisionApplication({
      siteDefinition: referenceSiteDefinition,
      store: createInMemoryContentRevisionStore(),
      ...applicationInputs,
    });
    await createWorkspace(application, "create-workspace-conflict-0001");

    await application.commands.save({
      actorId: editorActorId,
      ...commandInputs,
      baseRevision: 0,
      edits: [{ path: "section_hero.title", value: "First input" }],
      idempotencyKey: "save-section-hero-0003",
    });

    await expect(
      application.commands.save({
        actorId: editorActorId,
        ...commandInputs,
        baseRevision: 0,
        edits: [{ path: "section_hero.title", value: "Different input" }],
        idempotencyKey: "save-section-hero-0003",
      }),
    ).rejects.toBeInstanceOf(ContentRevisionIdempotencyError);
  });

  it("returns an explicit conflict for a stale base revision", async () => {
    const application = createContentRevisionApplication({
      siteDefinition: referenceSiteDefinition,
      store: createInMemoryContentRevisionStore(),
      ...applicationInputs,
    });
    await createWorkspace(application, "create-workspace-stale-0001");
    await application.commands.save({
      actorId: editorActorId,
      ...commandInputs,
      baseRevision: 0,
      edits: [{ path: "section_hero.title", value: "First editor" }],
      idempotencyKey: "save-section-hero-0004",
    });

    await expect(
      application.commands.save({
        actorId: editorActorId,
        ...commandInputs,
        baseRevision: 0,
        edits: [{ path: "section_hero.title", value: "Stale editor" }],
        idempotencyKey: "save-section-hero-0005",
      }),
    ).rejects.toEqual(new ContentRevisionConflictError(1));
  });

  it("authorizes workspace collaborators without conflating workspaces", async () => {
    const store = createInMemoryContentRevisionStore();
    const owner = createContentRevisionApplication({
      siteDefinition: referenceSiteDefinition,
      store,
      ...applicationInputs,
    });
    await createWorkspace(owner, "create-workspace-collaborator-0001");
    await owner.commands.addCollaborator(collaboratorActorId);
    const collaborator = createContentRevisionApplication({
      siteDefinition: referenceSiteDefinition,
      store,
      ...applicationInputs,
      actorId: collaboratorActorId,
    });

    await expect(collaborator.queries.getCurrent()).resolves.toEqual(
      expect.objectContaining({ workspaceId: applicationInputs.workspaceId }),
    );

    const outsider = createContentRevisionApplication({
      siteDefinition: referenceSiteDefinition,
      store,
      ...applicationInputs,
      actorId: outsiderActorId,
    });
    await expect(outsider.queries.getCurrent()).rejects.toBeInstanceOf(
      ContentWorkspaceAccessError,
    );
  });

  it("rejects revisions whose production base has gone stale", async () => {
    const store = createInMemoryContentRevisionStore();
    const original = createContentRevisionApplication({
      siteDefinition: referenceSiteDefinition,
      store,
      ...applicationInputs,
    });
    await original.commands.create({
      actorId: editorActorId,
      workspaceId: applicationInputs.workspaceId,
      idempotencyKey: "create-workspace-0002",
    });
    const changedBase = createContentRevisionApplication({
      siteDefinition: referenceSiteDefinition,
      store,
      ...applicationInputs,
      productionBase: "published:site_foundry_reference@2.0.0",
    });

    await expect(
      changedBase.commands.save({
        actorId: editorActorId,
        ...commandInputs,
        baseRevision: 0,
        edits: [{ path: "section_hero.title", value: "Stale base" }],
        idempotencyKey: "save-section-hero-0009",
      }),
    ).rejects.toBeInstanceOf(ContentRevisionStaleError);
  });

  it("acknowledges a replay that became stale after a production-base change", async () => {
    const store = createInMemoryContentRevisionStore();
    const original = createContentRevisionApplication({
      siteDefinition: referenceSiteDefinition,
      store,
      ...applicationInputs,
    });
    await createWorkspace(original, "create-workspace-replay-stale-0001");
    const command = {
      actorId: editorActorId,
      ...commandInputs,
      baseRevision: 0,
      edits: [{ path: "section_hero.title", value: "Recovered save" }],
      idempotencyKey: "save-section-hero-0010",
    } as const;
    const saved = await original.commands.save(command);
    const changedBase = createContentRevisionApplication({
      siteDefinition: referenceSiteDefinition,
      store,
      ...applicationInputs,
      productionBase: "published:site_foundry_reference@2.0.0",
    });

    await expect(changedBase.commands.save(command)).rejects.toEqual(
      expect.objectContaining({
        name: "ContentRevisionStaleError",
        acknowledgedRevision: saved.revision,
      }),
    );
  });

  it("rejects invalid fields with path-keyed feedback", async () => {
    const application = createContentRevisionApplication({
      siteDefinition: referenceSiteDefinition,
      store: createInMemoryContentRevisionStore(),
      ...applicationInputs,
    });
    await createWorkspace(application, "create-workspace-validation-0001");

    await expect(
      application.commands.save({
        actorId: editorActorId,
        ...commandInputs,
        baseRevision: 0,
        edits: [{ path: "section_hero.title", value: "" }],
        idempotencyKey: "save-section-hero-0006",
      }),
    ).rejects.toEqual(
      new ContentRevisionValidationError({
        "section_hero.title": "Enter at least one visible character.",
      }),
    );
  });

  it("rejects mutation metadata from another workspace or schema", async () => {
    const application = createContentRevisionApplication({
      siteDefinition: referenceSiteDefinition,
      store: createInMemoryContentRevisionStore(),
      ...applicationInputs,
    });
    await createWorkspace(application, "create-workspace-metadata-0001");

    await expect(
      application.commands.save({
        actorId: editorActorId,
        workspaceId: createContentWorkspaceId("workspace_other"),
        schemaVersion: "1.8.0",
        baseRevision: 0,
        edits: [{ path: "section_hero.title", value: "Wrong workspace" }],
        idempotencyKey: "save-section-hero-0007",
      }),
    ).rejects.toEqual(
      new ContentRevisionValidationError({
        workspaceId: "This workspace is not available.",
      }),
    );
    await expect(
      application.commands.save({
        actorId: editorActorId,
        workspaceId: applicationInputs.workspaceId,
        schemaVersion: "2.0.0" as "1.8.0",
        baseRevision: 0,
        edits: [{ path: "section_hero.title", value: "Wrong schema" }],
        idempotencyKey: "save-section-hero-0008",
      }),
    ).rejects.toEqual(
      new ContentRevisionValidationError({
        schemaVersion: "Use Site Definition schema 1.8.0.",
      }),
    );
  });

  it("requires explicit creation before a save can claim a workspace", async () => {
    const application = createContentRevisionApplication({
      siteDefinition: referenceSiteDefinition,
      store: createInMemoryContentRevisionStore(),
      ...applicationInputs,
    });

    await expect(
      application.commands.save({
        actorId: editorActorId,
        ...commandInputs,
        baseRevision: 0,
        edits: [{ path: "section_hero.title", value: "Do not create" }],
        idempotencyKey: "save-without-workspace-0001",
      }),
    ).rejects.toBeInstanceOf(ContentWorkspaceAccessError);
    await expect(application.queries.getCurrent()).rejects.toBeInstanceOf(
      ContentWorkspaceAccessError,
    );
  });
});

describe("section style reconciliation per page", () => {
  const home = homePage(referenceSiteDefinition);
  const hero = home.sections[0]!;
  const heroId = hero.id;
  const storedHeroVariant = hero.variant;

  /** The same page, one level below the home page, with the same section ids. */
  const secondPage = {
    ...structuredClone(home),
    id: "page_about",
    slug: "about",
    title: "About",
  };

  /** The page's composition with the hero section given another style. */
  const restyledComposition = (): PageComposition => {
    const composition = toPageComposition(homePage(referenceSiteDefinition));
    return {
      ...composition,
      components: composition.components.map((component) =>
        component.type === "hero"
          ? { ...component, variant: "focused" as const }
          : component,
      ),
    };
  };

  it("takes the composition's style when the save does not edit that field", () => {
    const result = compositionWithStoredSectionStyles(
      home,
      restyledComposition(),
      [{ path: `${heroId}.title`, value: "A new title" }],
    );

    expect(result.components[0]).toMatchObject({
      id: heroId,
      variant: "focused",
    });
  });

  it("keeps the stored style when the save also edits that field", () => {
    // The field edit is the single writer of a section style. It is applied
    // after the composition, so the composition carries the stored value.
    const result = compositionWithStoredSectionStyles(
      home,
      restyledComposition(),
      [{ path: `${heroId}.variant`, value: "focused" }],
    );

    expect(result.components[0]).toMatchObject({
      variant: storedHeroVariant,
    });
  });

  it("reads a second page's style edit at that page's own field path", () => {
    const withPageId = compositionWithStoredSectionStyles(
      secondPage,
      restyledComposition(),
      [{ path: `page_about.${heroId}.variant`, value: "focused" }],
    );
    // A home page path names no page, so it must not match a field of the
    // page below it, even though both pages hold a section with this id.
    const withHomePath = compositionWithStoredSectionStyles(
      secondPage,
      restyledComposition(),
      [{ path: `${heroId}.variant`, value: "focused" }],
    );

    expect(withPageId.components[0]).toMatchObject({
      variant: storedHeroVariant,
    });
    expect(withHomePath.components[0]).toMatchObject({ variant: "focused" });
  });
});

describe("saving reordered cards of an installation-registered section", () => {
  const cardGridComponent = createRegisteredPageComponent({
    type: "cardGrid",
    label: "Card grid",
    fields: {
      title: { control: "text", label: "Title", defaultValue: "Our work" },
      cards: {
        control: "array",
        label: "Cards",
        fields: {
          title: { control: "text", label: "Title", defaultValue: "A card" },
          body: { control: "textarea", label: "Body", defaultValue: "A card body." },
        },
        defaultValue: [
          { title: "First card", body: "First body." },
          { title: "Second card", body: "Second body." },
        ],
      },
    },
  });
  const pageComponents = createPageComponentRegistry(
    foundationPageComponentRegistry,
    [cardGridComponent],
  );
  const home = homePage(referenceSiteDefinition);
  const withGrid: SiteDefinition = {
    ...referenceSiteDefinition,
    pages: referenceSiteDefinition.pages.map((page) =>
      page.id === home.id
        ? {
            ...page,
            sections: [
              ...page.sections,
              cardGridComponent.createDefault("section_cards"),
            ],
          }
        : page,
    ),
  };
  const cardText = (definition: SiteDefinition) =>
    Object.fromEntries(
      listEditableSiteFields(definition, pageComponents)
        .filter(({ path }) => path.startsWith("section_cards.props.cards."))
        .map(({ path, value }) => [path, value]),
    );

  it("keeps each card's field path through the save command", async () => {
    const application = createContentRevisionApplication({
      siteDefinition: withGrid,
      pageComponents,
      store: createInMemoryContentRevisionStore(),
      ...applicationInputs,
    });
    await createWorkspace(application, "create-workspace-reorder-cards");
    // The editor sends the page's composition with the two cards swapped.
    // Each card keeps the id it was read with.
    const composition = structuredClone(toPageComposition(homePage(withGrid)));
    const grid = composition.components.find(
      ({ id }) => id === "section_cards",
    ) as unknown as { props: { cards: unknown[] } };
    grid.props.cards.reverse();

    const saved = await application.commands.save({
      actorId: editorActorId,
      ...commandInputs,
      baseRevision: 0,
      edits: [],
      compositions: [composition],
      idempotencyKey: "save-reordered-cards",
    });

    const savedGrid = homePage(saved.definition).sections.find(
      ({ id }) => id === "section_cards",
    );
    expect(
      savedGrid?.type === "registered"
        ? (savedGrid.props.cards as Array<{ id: string }>).map(({ id }) => id)
        : [],
    ).toEqual(["section_cards_item_2", "section_cards_item_1"]);
    expect(cardText(saved.definition)).toEqual(cardText(withGrid));
    expect(
      cardText(saved.definition)[
        "section_cards.props.cards.section_cards_item_1.title"
      ],
    ).toBe("First card");
  });
});

describe("saving a draft in another site language (#299)", () => {
  const cardGridComponent = createRegisteredPageComponent({
    type: "cardGrid",
    label: "Card grid",
    fields: {
      title: { control: "text", label: "Title", defaultValue: "Our work" },
    },
  });
  const pageComponents = createPageComponentRegistry(
    foundationPageComponentRegistry,
    [cardGridComponent],
  );
  const home = homePage(referenceSiteDefinition);
  const twoLanguages: SiteDefinition = {
    ...referenceSiteDefinition,
    site: {
      ...referenceSiteDefinition.site,
      languages: { default: "en", available: ["en", "fr"], addressMode: "single" },
    },
    pages: referenceSiteDefinition.pages.map((page) =>
      page.id === home.id
        ? {
            ...page,
            sections: [
              ...page.sections,
              cardGridComponent.createDefault("section_cards"),
            ],
          }
        : page,
    ),
  };

  async function newApplication(key: string) {
    const application = createContentRevisionApplication({
      siteDefinition: twoLanguages,
      pageComponents,
      store: createInMemoryContentRevisionStore(),
      ...applicationInputs,
    });
    await createWorkspace(application, key);
    return application;
  }

  it("writes French text as translations and changes no English text", async () => {
    const application = await newApplication("create-french-save");
    const saved = await application.commands.save({
      actorId: editorActorId,
      ...commandInputs,
      baseRevision: 0,
      edits: [
        { path: "section_hero.title", value: "Une bonne idée.", language: "fr" },
        { path: "section_cards.props.title", value: "Nos travaux", language: "fr" },
      ],
      idempotencyKey: "save-french-text",
    });

    expect(homePage(saved.definition).sections).toEqual(
      homePage(twoLanguages).sections,
    );
    expect(homePage(saved.definition).translations).toEqual({
      fr: {
        "section_hero.title": {
          value: "Une bonne idée.",
          basis: "Turn a good idea into something people can use.",
        },
        "section_cards.props.title": { value: "Nos travaux", basis: "Our work" },
      },
    });
  });

  it("removes the translations of a section a French save removes from the layout", async () => {
    const application = await newApplication("create-french-remove");
    const first = await application.commands.save({
      actorId: editorActorId,
      ...commandInputs,
      baseRevision: 0,
      edits: [
        { path: "section_cards.props.title", value: "Nos travaux", language: "fr" },
      ],
      idempotencyKey: "save-french-card-title",
    });
    const composition = toPageComposition({
      ...homePage(first.definition),
      sections: homePage(first.definition).sections.filter(
        ({ id }) => id !== "section_cards",
      ),
    });

    const saved = await application.commands.save({
      actorId: editorActorId,
      ...commandInputs,
      baseRevision: 1,
      edits: [],
      compositions: [composition],
      idempotencyKey: "save-remove-translated-section",
    });

    expect(homePage(saved.definition).sections.map(({ id }) => id)).not.toContain(
      "section_cards",
    );
    expect(homePage(saved.definition).translations).toBeUndefined();
  });

  it("takes out a cleared translation, so the field shows English again", async () => {
    const application = await newApplication("create-french-clear");
    await application.commands.save({
      actorId: editorActorId,
      ...commandInputs,
      baseRevision: 0,
      edits: [{ path: "section_hero.title", value: "Titre", language: "fr" }],
      idempotencyKey: "save-french-title",
    });

    const saved = await application.commands.save({
      actorId: editorActorId,
      ...commandInputs,
      baseRevision: 1,
      edits: [],
      clearedTranslations: [{ language: "fr", path: "section_hero.title" }],
      idempotencyKey: "save-clear-french-title",
    });

    expect(homePage(saved.definition).translations).toBeUndefined();
  });

  it("refuses to clear a translation in a language the site does not have", async () => {
    const application = await newApplication("create-french-clear-unknown");
    await expect(
      application.commands.save({
        actorId: editorActorId,
        ...commandInputs,
        baseRevision: 0,
        edits: [],
        clearedTranslations: [{ language: "de", path: "section_hero.title" }],
        idempotencyKey: "save-clear-unknown-language",
      }),
    ).rejects.toBeInstanceOf(ContentRevisionValidationError);
  });
});

describe("the photo save check runs before the photo store write (#446)", () => {
  // A photo change writes the photo store, then saves the draft. Every
  // refusal the draft save can know in advance is in one function. The
  // read-only query runs it before the photo store write, and
  // saveMediaOccurrence runs it too. Each case below must give the same
  // refusal from both, so the two cannot come to check different things.
  const home = homePage(referenceSiteDefinition);
  const callToAction = home.sections.find(
    ({ type }) => type === "callToAction",
  )!;
  const repeatsASectionId = {
    ...referenceSiteDefinition,
    pages: [
      { ...home, sections: [...home.sections, structuredClone(callToAction)] },
    ],
  } as typeof referenceSiteDefinition;
  const occurrence = {
    occurrenceId: "occurrence_home_hero",
    revision: 1,
    asset: {
      assetId: "asset_hero",
      width: 1600,
      height: 900,
      contentType: "image/png",
    },
    crop: null,
  } as const;

  type Case = Readonly<{
    /** The application the check and the save run on. */
    application: ReturnType<typeof createContentRevisionApplication>;
    /** The draft's own store, read back by its owner. */
    store: ReturnType<typeof createInMemoryContentRevisionStore>;
    target: Readonly<{
      actorId: ReturnType<typeof createContentActorId>;
      workspaceId: ReturnType<typeof createContentWorkspaceId>;
      schemaVersion: string;
      baseRevision: number;
      occurrenceId: string;
    }>;
  }>;

  async function opened(
    definition: typeof referenceSiteDefinition = referenceSiteDefinition,
    store = createInMemoryContentRevisionStore(),
  ) {
    const application = createContentRevisionApplication({
      siteDefinition: definition,
      store,
      ...applicationInputs,
    });
    await createWorkspace(application, "create-workspace-check-0001");
    return { application, store };
  }

  const target = {
    actorId: editorActorId,
    ...commandInputs,
    baseRevision: 0,
    occurrenceId: occurrence.occurrenceId,
  };

  const cases: ReadonlyArray<
    readonly [string, () => Promise<Case>]
  > = [
    [
      "another actor than the application's",
      async () => ({
        ...(await opened()),
        target: { ...target, actorId: outsiderActorId },
      }),
    ],
    [
      "another workspace",
      async () => ({
        ...(await opened()),
        target: {
          ...target,
          workspaceId: createContentWorkspaceId("workspace_other"),
        },
      }),
    ],
    [
      "an actor with no access to the workspace",
      async () => {
        const { store } = await opened();
        return {
          store,
          application: createContentRevisionApplication({
            siteDefinition: referenceSiteDefinition,
            store,
            ...applicationInputs,
            actorId: outsiderActorId,
          }),
          target: { ...target, actorId: outsiderActorId },
        };
      },
    ],
    [
      "another schema version",
      async () => ({
        ...(await opened()),
        target: { ...target, schemaVersion: "1.0.0" },
      }),
    ],
    [
      "a base revision the draft does not hold",
      async () => ({
        ...(await opened()),
        target: { ...target, baseRevision: 7 },
      }),
    ],
    [
      "a base revision this release cannot render",
      async () => {
        const { store } = await opened();
        return {
          store,
          application: createContentRevisionApplication({
            siteDefinition: referenceSiteDefinition,
            store,
            ...applicationInputs,
            rendererVersion: "renderer-commit-b",
          }),
          target,
        };
      },
    ],
    [
      "a draft that repeats a section id",
      async () => ({
        ...(await opened(repeatsASectionId)),
        target,
      }),
    ],
    [
      "a photo slot whose page the draft does not hold",
      async () => ({
        ...(await opened()),
        target: { ...target, occurrenceId: "occurrence_page_gone_hero" },
      }),
    ],
  ];

  it.each(cases)(
    "refuses %s with the same error from the check and from the save, and writes nothing",
    async (_name, build) => {
      const { application, store, target: checked } = await build();
      const checkError = await application.queries
        .checkMediaOccurrenceSave(checked as never)
        .then(() => new Error("expected_a_refusal"), (caught: unknown) => caught);
      const saveError = await application.commands
        .saveMediaOccurrence({
          actorId: checked.actorId,
          workspaceId: checked.workspaceId,
          schemaVersion: checked.schemaVersion as never,
          baseRevision: checked.baseRevision,
          occurrence: {
            ...occurrence,
            occurrenceId: checked.occurrenceId as never,
          },
          idempotencyKey: "save-media-check-0001",
        })
        .then(() => new Error("expected_a_refusal"), (caught: unknown) => caught);

      expect(checkError).not.toEqual(new Error("expected_a_refusal"));
      expect((checkError as Error).constructor).toBe(
        (saveError as Error).constructor,
      );
      expect(checkError).toEqual(saveError);
      expect((await store.getCurrent()).revision).toBe(0);
    },
  );

  it("passes a photo save the draft would take, and writes nothing", async () => {
    const { application } = await opened();

    await expect(
      application.queries.checkMediaOccurrenceSave(target as never),
    ).resolves.toBeUndefined();
    expect((await application.queries.getCurrent()).revision).toBe(0);
    await expect(
      application.commands.saveMediaOccurrence({
        actorId: editorActorId,
        ...commandInputs,
        baseRevision: 0,
        occurrence,
        idempotencyKey: "save-media-check-0002",
      }),
    ).resolves.toMatchObject({ revision: 1 });
  });
});

describe("a save that brings back a section a saved deletion removed (#548)", () => {
  const home = homePage(referenceSiteDefinition);
  const scaffoldRefusal =
    "This component scaffolding is protected by the Site Definition.";

  /** The home page's composition with `sections` in it. */
  function homeComposition(sections: ReadonlyArray<PageSection>): PageComposition {
    return { ...toPageComposition(home), components: [...sections] };
  }

  const withoutServices = home.sections.filter(({ id }) => id !== "section_services");
  // The navigation links to the services section, and a save refuses to remove a section that the navigation links to.
  const siteWithoutServicesLink: SiteDefinition = {
    ...referenceSiteDefinition,
    site: {
      ...referenceSiteDefinition.site,
      navigation: referenceSiteDefinition.site.navigation.filter(({ id }) => id !== "nav_work"),
    },
  };

  /** An application whose workspace has revision 0 and a saved deletion of the services section. */
  async function afterSavedDeletion(store = createInMemoryContentRevisionStore()) {
    const application = createContentRevisionApplication({
      siteDefinition: siteWithoutServicesLink,
      store,
      ...applicationInputs,
    });
    await createWorkspace(application, "create-workspace-548");
    await application.commands.save({
      actorId: editorActorId,
      ...commandInputs,
      baseRevision: 0,
      edits: [],
      compositions: [homeComposition(withoutServices)],
      idempotencyKey: "save-548-deletion",
    });
    return application;
  }

  it("stores the section again, as the earlier revision held it", async () => {
    const application = await afterSavedDeletion();

    const saved = application.commands.save({
      actorId: editorActorId,
      ...commandInputs,
      baseRevision: 1,
      edits: [{ path: "section_hero.title", value: "Edited after Undo" }],
      compositions: [homeComposition(home.sections)],
      idempotencyKey: "save-548-undo-saved",
    });

    await expect(saved, "the save that brings the section back").resolves.toEqual(
      expect.objectContaining({ revision: 2 }),
    );
    const stored = homePage((await saved).definition);
    expect(stored.sections.find(({ id }) => id === "section_services")).toEqual(
      home.sections.find(({ id }) => id === "section_services"),
    );
  });

  // A guard: this passes on the code before #548 too. The id was used again
  // for a services section with another protected part, so the newest
  // revision that holds it is not the original.
  it("refuses the section when the newest revision with its id held another protected part", async () => {
    const application = await afterSavedDeletion();
    const reused = createDefaultPageSection("services", "section_services", {
      definition: referenceSiteDefinition,
      page: home,
    });
    await application.commands.save({
      actorId: editorActorId,
      ...commandInputs,
      baseRevision: 1,
      edits: [],
      compositions: [homeComposition([...withoutServices, reused])],
      idempotencyKey: "save-548-reuse-id",
    });
    await application.commands.save({
      actorId: editorActorId,
      ...commandInputs,
      baseRevision: 2,
      edits: [],
      compositions: [homeComposition(withoutServices)],
      idempotencyKey: "save-548-delete-again",
    });

    const refusal: unknown = await application.commands
      .save({
        actorId: editorActorId,
        ...commandInputs,
        baseRevision: 3,
        edits: [],
        compositions: [homeComposition(home.sections)],
        idempotencyKey: "save-548-undo-original",
      })
      .then(
        () => null,
        (error: unknown) => error,
      );

    expect(refusal).toBeInstanceOf(ContentRevisionValidationError);
    expect((refusal as ContentRevisionValidationError).fields).toEqual({
      "section_services.items": scaffoldRefusal,
    });
  });

  const services = home.sections.find(({ id }) => id === "section_services")!;

  /** Saves the home page with `restored` brought back, and gives the save or its refusal. */
  async function saveRestored(restored: PageSection, edits: ReadonlyArray<SiteDefinitionEdit>, key: string) {
    const application = await afterSavedDeletion();
    return application.commands
      .save({
        actorId: editorActorId,
        ...commandInputs,
        baseRevision: 1,
        edits,
        compositions: [homeComposition(home.sections.map((section) => (section.id === services.id ? restored : section)))],
        idempotencyKey: key,
      })
      .then(
        (saved) => ({ saved, refusal: null }),
        (refusal: unknown) => ({ saved: null, refusal }),
      );
  }

  it("stores the section again with another variant and the variant edit beside it", async () => {
    const result = await saveRestored(
      { ...services, variant: "cards" } as PageSection,
      [{ path: "section_services.variant", value: "cards" }],
      "save-548-variant-with-edit",
    );

    expect(result.refusal, "the restored section with another variant and its edit is accepted").toBeNull();
    const stored = homePage(result.saved!.definition).sections.find(({ id }) => id === services.id);
    expect(stored).toEqual({ ...services, variant: "cards" });
  });

  it("stores the section again with another variant and no variant edit", async () => {
    const result = await saveRestored({ ...services, variant: "cards" } as PageSection, [], "save-548-variant-alone");

    expect(result.refusal, "the restored section with another variant is accepted").toBeNull();
    const stored = homePage(result.saved!.definition).sections.find(({ id }) => id === services.id);
    expect(stored).toEqual({ ...services, variant: "cards" });
  });

  // A guard: refused before and after #548. The variant is still checked against the component's values.
  it("refuses the section again with a variant the component does not have", async () => {
    const result = await saveRestored({ ...services, variant: "grid" } as unknown as PageSection, [], "save-548-variant-unknown");

    expect(result.refusal).toBeInstanceOf(ContentRevisionValidationError);
    expect((result.refusal as ContentRevisionValidationError).fields).toEqual({
      "section_services.variant": "Choose a value registered for this component.",
    });
  });

  // A guard: refused before and after #548. Another protected part still has to match the stored original.
  // The list of items is protected: here the last item is left out.
  it("refuses the section again with another variant and a changed protected part", async () => {
    const changed = {
      ...services,
      variant: "cards",
      items: services.type === "services" ? services.items.slice(0, -1) : [],
    } as PageSection;
    const result = await saveRestored(changed, [], "save-548-variant-and-items");

    expect(result.refusal).toBeInstanceOf(ContentRevisionValidationError);
    expect((result.refusal as ContentRevisionValidationError).fields).toEqual({
      "section_services.items": scaffoldRefusal,
    });
  });

  it("stores a registered section again whose protected prop is not its default", async () => {
    const bookingForm = createRegisteredPageComponent({
      type: "bookingForm",
      label: "Booking form",
      fields: {
        formId: { control: "text", label: "Form", defaultValue: "contact", editable: false },
        title: { control: "text", label: "Title", defaultValue: "Book a call" },
      },
    });
    const pageComponents = createPageComponentRegistry(foundationPageComponentRegistry, [bookingForm]);
    const form = bookingForm.createDefault("section_booking");
    const booking =
      form.type === "registered" ? { ...form, props: { ...form.props, formId: "booking" } } : form;
    const withBooking: SiteDefinition = {
      ...referenceSiteDefinition,
      pages: referenceSiteDefinition.pages.map((page) =>
        page.id === home.id ? { ...page, sections: [...page.sections, booking] } : page,
      ),
    };
    const application = createContentRevisionApplication({
      siteDefinition: withBooking,
      pageComponents,
      store: createInMemoryContentRevisionStore(),
      ...applicationInputs,
    });
    await createWorkspace(application, "create-workspace-548-booking");
    await application.commands.save({
      actorId: editorActorId,
      ...commandInputs,
      baseRevision: 0,
      edits: [],
      compositions: [homeComposition(home.sections)],
      idempotencyKey: "save-548-booking-delete",
    });

    const saved = application.commands.save({
      actorId: editorActorId,
      ...commandInputs,
      baseRevision: 1,
      edits: [],
      compositions: [homeComposition([...home.sections, booking])],
      idempotencyKey: "save-548-booking-undo",
    });

    await expect(saved, "the save that brings the booking form back").resolves.toEqual(
      expect.objectContaining({ revision: 2 }),
    );
    expect(homePage((await saved).definition).sections.at(-1)).toEqual(booking);
  });

  it("asks the store for the newest 200 revisions at or below the base, once per new section", async () => {
    const memory = createInMemoryContentRevisionStore();
    const queries: unknown[] = [];
    const application = await afterSavedDeletion({
      ...memory,
      findSectionOriginal(query) {
        queries.push(query);
        return memory.findSectionOriginal(query);
      },
    });

    const outcome = await application.commands
      .save({
        actorId: editorActorId,
        ...commandInputs,
        baseRevision: 1,
        edits: [],
        compositions: [homeComposition(home.sections)],
        idempotencyKey: "save-548-undo-count",
      })
      .then(
        () => "saved",
        (error: unknown) => error,
      );

    expect(queries, "the store queries for the restored section").toEqual([
      {
        pageId: home.id,
        sectionId: "section_services",
        type: "services",
        component: null,
        atOrBelow: 1,
        searchedRevisions: 200,
      },
    ]);
    expect(outcome, "the save that brings the section back").toBe("saved");
  });
});

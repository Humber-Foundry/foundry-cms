import { describe, expect, it } from "vitest";

import {
  clearTranslation,
  createBlogPostId,
  createRichTextDocumentFromPlainText,
  editorLanguageView,
  RICH_TEXT_VERSION,
  referenceSiteDefinition,
  serializeRichTextDocument,
  setTranslation,
  translationSaveChanges,
  type BlogPost,
  type RichTextDocument,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import {
  ContentRevisionConflictError,
  ContentRevisionValidationError,
  createContentActorId,
  createContentRevisionApplication,
  createContentWorkspaceId,
  createInMemoryContentRevisionStore,
} from "./content-revisions";

/**
 * Issue #398: the post composer saves a post in one request. The request
 * carries the default-language post and the translations the owner wrote in
 * the other languages, so one save makes one revision.
 */

const workspaceId = createContentWorkspaceId("workspace_post_composer");
const editorId = createContentActorId("membership-editor");
const productionBase = `git:${"a".repeat(40)}@content:${"b".repeat(64)}`;
const firstId = createBlogPostId("00000000-0000-4000-8000-000000000398");
const secondId = createBlogPostId("00000000-0000-4000-8000-000000000399");

function post(id: BlogPost["id"], slug: string, title: string): BlogPost {
  return {
    id,
    revision: 1,
    collectionState: "active",
    targetVisibility: "public",
    slug,
    title,
    excerpt: "What to expect.",
    seo: { title: "", description: "", keywords: [], shareImage: null },
    mainImage: { url: "/api/media/asset_open_day", alt: "The open door" },
    body: createRichTextDocumentFromPlainText("The doors open at ten."),
  };
}

/** A site in English and French with two posts, each with French text. */
function twoLanguageSite(): SiteDefinition {
  let site: SiteDefinition = {
    ...referenceSiteDefinition,
    site: {
      ...referenceSiteDefinition.site,
      languages: { default: "en", available: ["en", "fr"], addressMode: "prefixed" },
    },
    blog: {
      ...referenceSiteDefinition.blog,
      posts: [post(firstId, "open-day", "Open day"), post(secondId, "workshop", "Workshop")],
    },
  };
  site = setTranslation(site, "fr", `${firstId}.slug`, "portes-ouvertes");
  site = setTranslation(site, "fr", `${firstId}.mainImage.alt`, "La porte ouverte");
  site = setTranslation(site, "fr", `${secondId}.slug`, "atelier");
  site = setTranslation(site, "fr", `${secondId}.mainImage.alt`, "La salle de l'atelier");
  return site;
}

async function savedSite(siteDefinition: SiteDefinition = twoLanguageSite()) {
  const revisions = createContentRevisionApplication({
    siteDefinition,
    store: createInMemoryContentRevisionStore(),
    workspaceId,
    actorId: editorId,
    rendererVersion: "renderer-v1",
    productionBase,
    now: () => "2026-12-15T10:00:00.000Z",
  });
  await revisions.commands.create({
    actorId: editorId,
    workspaceId,
    idempotencyKey: "create-post-composer-1",
  });
  const saved = await revisions.commands.save({
    actorId: editorId,
    workspaceId,
    schemaVersion: siteDefinition.schemaVersion,
    baseRevision: 0,
    edits: [{ path: "section_hero.title", value: "A headline" }],
    idempotencyKey: "save-post-composer-1",
  });
  return { revisions, saved };
}

/** The default-language part of a composer save: the stored post, changed. */
function defaultPost(
  definition: SiteDefinition,
  id: BlogPost["id"],
  change: Partial<BlogPost> = {},
) {
  const { id: _id, revision: _revision, collectionState: _state, targetVisibility: _target, translations: _translations, ...rest } =
    definition.blog.posts.find((candidate) => candidate.id === id)!;
  return { ...rest, ...change };
}

function postIn(definition: SiteDefinition, id: BlogPost["id"]): BlogPost {
  return definition.blog.posts.find((candidate) => candidate.id === id)!;
}

describe("the post composer save (#398)", () => {
  it("writes the default-language post and the French text in one revision", async () => {
    const { revisions, saved } = await savedSite();
    // The owner writes the French title, then changes the English title.
    const translated = setTranslation(
      saved.definition,
      "fr",
      `${firstId}.title`,
      "Journée portes ouvertes",
    );
    const working: SiteDefinition = {
      ...translated,
      blog: {
        ...translated.blog,
        posts: translated.blog.posts.map((candidate) =>
          candidate.id === firstId ? { ...candidate, title: "Open day 2027" } : candidate,
        ),
      },
    };
    const edited = await revisions.commands.editBlogPost({
      actorId: editorId,
      workspaceId,
      siteId: saved.definition.site.id,
      schemaVersion: saved.definition.schemaVersion,
      baseRevision: saved.revision,
      postId: firstId,
      post: defaultPost(working, firstId),
      translations: translationSaveChanges(saved.definition, working, undefined),
      idempotencyKey: "post-composer-both-1",
    });

    expect(edited.revision).toBe(saved.revision + 1);
    const after = postIn(edited.definition, firstId);
    expect(after.title).toBe("Open day 2027");
    expect(after.revision).toBe(postIn(saved.definition, firstId).revision + 1);
    // The French title was written against the old English title, which the
    // same save changed. So it is marked for checking at once.
    expect(after.translations?.fr?.[`${firstId}.title`]).toEqual({
      value: "Journée portes ouvertes",
      basis: "Open day",
    });
    // The French text the save did not touch is kept.
    expect(after.translations?.fr?.[`${firstId}.slug`]?.value).toBe("portes-ouvertes");
  });

  it("refuses a save with both parts against an old base revision, and writes nothing", async () => {
    const { revisions, saved } = await savedSite();
    const working = setTranslation(
      saved.definition,
      "fr",
      `${firstId}.title`,
      "Journée portes ouvertes",
    );
    const error = await revisions.commands
      .editBlogPost({
        actorId: editorId,
        workspaceId,
        siteId: saved.definition.site.id,
        schemaVersion: saved.definition.schemaVersion,
        baseRevision: saved.revision - 1,
        postId: firstId,
        post: defaultPost(saved.definition, firstId, { title: "Open day 2027" }),
        translations: translationSaveChanges(saved.definition, working, undefined),
        idempotencyKey: "post-composer-stale-1",
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ContentRevisionConflictError);
    const current = await revisions.queries.getCurrent();
    expect(current.revision).toBe(saved.revision);
    expect(current.definition).toEqual(saved.definition);
  });

  it("refuses a French web address that another post has in French", async () => {
    const { revisions, saved } = await savedSite();
    const working = setTranslation(saved.definition, "fr", `${firstId}.slug`, "atelier");
    const error = await revisions.commands
      .editBlogPost({
        actorId: editorId,
        workspaceId,
        siteId: saved.definition.site.id,
        schemaVersion: saved.definition.schemaVersion,
        baseRevision: saved.revision,
        postId: firstId,
        post: defaultPost(saved.definition, firstId),
        translations: translationSaveChanges(saved.definition, working, undefined),
        idempotencyKey: "post-composer-french-slug-1",
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(Error);
    const current = await revisions.queries.getCurrent();
    expect(current.revision).toBe(saved.revision);
    expect(postIn(current.definition, firstId).translations?.fr?.[`${firstId}.slug`]?.value).toBe(
      "portes-ouvertes",
    );
  });

  it("clears the French main image description of this post only", async () => {
    const { revisions, saved } = await savedSite();
    const working = clearTranslation(saved.definition, "fr", `${firstId}.mainImage.alt`);
    const translations = translationSaveChanges(saved.definition, working, undefined);
    expect(translations.cleared).toEqual([
      { language: "fr", path: `${firstId}.mainImage.alt` },
    ]);
    const edited = await revisions.commands.editBlogPost({
      actorId: editorId,
      workspaceId,
      siteId: saved.definition.site.id,
      schemaVersion: saved.definition.schemaVersion,
      baseRevision: saved.revision,
      postId: firstId,
      post: defaultPost(saved.definition, firstId),
      translations,
      idempotencyKey: "post-composer-clear-alt-1",
    });

    expect(
      postIn(edited.definition, firstId).translations?.fr?.[`${firstId}.mainImage.alt`],
    ).toBeUndefined();
    expect(postIn(edited.definition, secondId)).toEqual(postIn(saved.definition, secondId));
  });

  it("refuses translations of another post in a save of this post", async () => {
    const { revisions, saved } = await savedSite();
    const working = clearTranslation(saved.definition, "fr", `${secondId}.mainImage.alt`);
    const error = await revisions.commands
      .editBlogPost({
        actorId: editorId,
        workspaceId,
        siteId: saved.definition.site.id,
        schemaVersion: saved.definition.schemaVersion,
        baseRevision: saved.revision,
        postId: firstId,
        post: defaultPost(saved.definition, firstId),
        translations: translationSaveChanges(saved.definition, working, undefined),
        idempotencyKey: "post-composer-other-post-1",
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(Error);
    const current = await revisions.queries.getCurrent();
    expect(current.revision).toBe(saved.revision);
    expect(postIn(current.definition, secondId)).toEqual(postIn(saved.definition, secondId));
  });

  it("creates a new post with the French text written before the first save", async () => {
    const { revisions, saved } = await savedSite();
    const newId = createBlogPostId("00000000-0000-4000-8000-000000000400");
    const created = post(newId, "harbour-walk", "Harbour walk");
    const { id: _id, revision: _revision, collectionState: _state, targetVisibility: _target, ...fields } =
      created;
    // The composer's draft holds the new post with its French title.
    const working = setTranslation(
      { ...saved.definition, blog: { ...saved.definition.blog, posts: [...saved.definition.blog.posts, created] } },
      "fr",
      `${newId}.title`,
      "Promenade au port",
    );
    const result = await revisions.commands.createBlogPost({
      actorId: editorId,
      workspaceId,
      siteId: saved.definition.site.id,
      schemaVersion: saved.definition.schemaVersion,
      baseRevision: saved.revision,
      post: { id: newId, ...fields },
      translations: translationSaveChanges(saved.definition, working, undefined),
      idempotencyKey: "post-composer-create-french-1",
    });

    const stored = postIn(result.definition, newId);
    expect(stored.revision).toBe(1);
    expect("languages" in stored).toBe(false);
    expect(stored.translations?.fr?.[`${newId}.title`]).toEqual({
      value: "Promenade au port",
      basis: "Harbour walk",
    });
  });

  describe("a create's translations (#398 review)", () => {
    const newId = createBlogPostId("00000000-0000-4000-8000-000000000401");
    const { id: _id, revision: _revision, collectionState: _state, targetVisibility: _target, ...fields } =
      post(newId, "harbour-walk", "Harbour walk");

    async function create(
      translations: Parameters<ReturnType<typeof createContentRevisionApplication>["commands"]["createBlogPost"]>[0]["translations"],
      key: string,
    ) {
      const { revisions, saved } = await savedSite();
      const result = await revisions.commands
        .createBlogPost({
          actorId: editorId,
          workspaceId,
          siteId: saved.definition.site.id,
          schemaVersion: saved.definition.schemaVersion,
          baseRevision: saved.revision,
          post: { id: newId, ...fields },
          ...(translations === undefined ? {} : { translations }),
          idempotencyKey: key,
        })
        .catch((caught: unknown) => caught);
      const current = await revisions.queries.getCurrent();
      return { result, current, saved };
    }

    it("refuses a clear of another post's main image description, and writes nothing", async () => {
      const { result, current, saved } = await create(
        { edits: [], cleared: [{ language: "fr", path: `${firstId}.mainImage.alt` }] },
        "post-composer-create-other-clear",
      );
      expect(result).toBeInstanceOf(Error);
      expect(current.revision).toBe(saved.revision);
      expect(current.definition).toEqual(saved.definition);
    });

    it("refuses an edit of another post's text, and writes nothing", async () => {
      const { result, current, saved } = await create(
        {
          edits: [{ path: `${firstId}.title`, format: "plainText", value: "Autre", language: "fr" }],
          cleared: [],
        },
        "post-composer-create-other-edit",
      );
      expect(result).toBeInstanceOf(Error);
      expect(current.definition).toEqual(saved.definition);
    });

    it("refuses a default-language edit, and writes nothing", async () => {
      const { result, current, saved } = await create(
        {
          edits: [{ path: `${newId}.title`, format: "plainText", value: "Another title" }],
          cleared: [],
        },
        "post-composer-create-default-edit",
      );
      expect(result).toBeInstanceOf(Error);
      expect(current.definition).toEqual(saved.definition);
    });

    it("refuses an edit in a language the site does not have, and writes nothing", async () => {
      const { result, current, saved } = await create(
        {
          edits: [{ path: `${newId}.title`, format: "plainText", value: "Hafenweg", language: "de" }],
          cleared: [],
        },
        "post-composer-create-unknown-language",
      );
      expect(result).toBeInstanceOf(Error);
      expect(current.definition).toEqual(saved.definition);
    });

    it("writes the new post's French title", async () => {
      const { result } = await create(
        {
          edits: [{ path: `${newId}.title`, format: "plainText", value: "Promenade au port", language: "fr" }],
          cleared: [],
        },
        "post-composer-create-own-french",
      );
      expect(result).not.toBeInstanceOf(Error);
      const stored = postIn((result as { definition: SiteDefinition }).definition, newId);
      expect(stored.translations?.fr?.[`${newId}.title`]?.value).toBe("Promenade au port");
    });
  });

  describe("a post translation with no basis (#391)", () => {
    const titlePath = `${firstId}.title`;

    /**
     * The two-language site, with a French title of the first post that was
     * not checked against any English text. A store upgraded by ADR-0069
     * can hold such an entry.
     */
    function siteWithUncheckedTitle(): SiteDefinition {
      const site = setTranslation(twoLanguageSite(), "fr", titlePath, "Journée portes ouvertes");
      return {
        ...site,
        blog: {
          ...site.blog,
          posts: site.blog.posts.map((candidate) => {
            if (candidate.id !== firstId) return candidate;
            const french = candidate.translations?.fr ?? {};
            return {
              ...candidate,
              translations: {
                ...candidate.translations,
                fr: { ...french, [titlePath]: { value: french[titlePath]!.value } },
              },
            };
          }),
        },
      };
    }

    /** The French title with a new text and still no basis, as recovery gives it. */
    function withChangedUncheckedTitle(definition: SiteDefinition, value: string): SiteDefinition {
      return {
        ...definition,
        blog: {
          ...definition.blog,
          posts: definition.blog.posts.map((candidate) =>
            candidate.id === firstId
              ? {
                  ...candidate,
                  translations: {
                    ...candidate.translations,
                    fr: { ...candidate.translations?.fr, [titlePath]: { value } },
                  },
                }
              : candidate,
          ),
        },
      };
    }

    it("stores the text with no basis when the save carries basis null", async () => {
      const { revisions, saved } = await savedSite(siteWithUncheckedTitle());
      expect(postIn(saved.definition, firstId).translations?.fr?.[titlePath]).toEqual({
        value: "Journée portes ouvertes",
      });
      const working = withChangedUncheckedTitle(saved.definition, "Portes ouvertes");
      const translations = translationSaveChanges(saved.definition, working, undefined);
      expect(translations.edits).toEqual([
        {
          path: titlePath,
          format: "plainText",
          value: "Portes ouvertes",
          language: "fr",
          basis: null,
        },
      ]);

      const edited = await revisions.commands.editBlogPost({
        actorId: editorId,
        workspaceId,
        siteId: saved.definition.site.id,
        schemaVersion: saved.definition.schemaVersion,
        baseRevision: saved.revision,
        postId: firstId,
        post: defaultPost(saved.definition, firstId),
        translations,
        idempotencyKey: "post-composer-no-basis-1",
      });

      expect(edited.revision).toBe(saved.revision + 1);
      const after = postIn(edited.definition, firstId);
      expect(after.revision).toBe(postIn(saved.definition, firstId).revision + 1);
      // The text is written. No basis key is stored.
      expect(after.translations?.fr?.[titlePath]).toEqual({ value: "Portes ouvertes" });
      // The editor still shows it as not checked yet.
      const check = editorLanguageView(edited.definition, "fr").outOfDate.get(titlePath);
      expect(check).toBeDefined();
      expect(check).not.toHaveProperty("basis");
      const current = await revisions.queries.getCurrent();
      expect(current.revision).toBe(edited.revision);
      expect(postIn(current.definition, firstId).translations?.fr?.[titlePath]).toEqual({
        value: "Portes ouvertes",
      });
    });

    it("keeps the text with no basis when the save changes another French text", async () => {
      const { revisions, saved } = await savedSite(siteWithUncheckedTitle());
      const working = setTranslation(saved.definition, "fr", `${firstId}.slug`, "journee-portes-ouvertes");
      const translations = translationSaveChanges(saved.definition, working, undefined);
      expect(translations.edits.map(({ path }) => path)).toEqual([`${firstId}.slug`]);

      const edited = await revisions.commands.editBlogPost({
        actorId: editorId,
        workspaceId,
        siteId: saved.definition.site.id,
        schemaVersion: saved.definition.schemaVersion,
        baseRevision: saved.revision,
        postId: firstId,
        post: defaultPost(saved.definition, firstId),
        translations,
        idempotencyKey: "post-composer-no-basis-other-1",
      });

      const after = postIn(edited.definition, firstId);
      expect(after.translations?.fr?.[titlePath]).toEqual({ value: "Journée portes ouvertes" });
      expect(editorLanguageView(edited.definition, "fr").outOfDate.get(titlePath)).not.toHaveProperty(
        "basis",
      );
    });

    it("stores a new post's French text with no basis when the create carries basis null", async () => {
      // The composer never sends basis null on a create: new text gets the
      // English text as its basis. This test names what the domain does
      // when a request carries it anyway.
      const { revisions, saved } = await savedSite();
      const newId = createBlogPostId("00000000-0000-4000-8000-000000000402");
      const { id: _id, revision: _revision, collectionState: _state, targetVisibility: _target, ...fields } =
        post(newId, "harbour-walk", "Harbour walk");
      const created = await revisions.commands.createBlogPost({
        actorId: editorId,
        workspaceId,
        siteId: saved.definition.site.id,
        schemaVersion: saved.definition.schemaVersion,
        baseRevision: saved.revision,
        post: { id: newId, ...fields },
        translations: {
          edits: [
            {
              path: `${newId}.title`,
              format: "plainText",
              value: "Promenade au port",
              language: "fr",
              basis: null,
            },
          ],
          cleared: [],
        },
        idempotencyKey: "post-composer-create-no-basis-1",
      });

      expect(created.revision).toBe(saved.revision + 1);
      const stored = postIn(created.definition, newId);
      expect(stored.translations?.fr?.[`${newId}.title`]).toEqual({ value: "Promenade au port" });
      expect(
        editorLanguageView(created.definition, "fr").outOfDate.get(`${newId}.title`),
      ).not.toHaveProperty("basis");
    });
  });

  describe("This post in", () => {
    async function savedLanguages(
      languages: ReadonlyArray<string> | undefined,
      before: ReadonlyArray<string> | undefined = ["en"],
    ) {
      const { revisions, saved } = await savedSite();
      const first = await revisions.commands.editBlogPost({
        actorId: editorId,
        workspaceId,
        siteId: saved.definition.site.id,
        schemaVersion: saved.definition.schemaVersion,
        baseRevision: saved.revision,
        postId: firstId,
        post: defaultPost(saved.definition, firstId, before === undefined ? {} : { languages: before }),
        idempotencyKey: "post-composer-languages-before",
      });
      const { languages: _languages, ...withoutLanguages } = defaultPost(first.definition, firstId);
      const edited = await revisions.commands.editBlogPost({
        actorId: editorId,
        workspaceId,
        siteId: first.definition.site.id,
        schemaVersion: first.definition.schemaVersion,
        baseRevision: first.revision,
        postId: firstId,
        post: languages === undefined ? withoutLanguages : { ...withoutLanguages, languages },
        idempotencyKey: "post-composer-languages-after",
      });
      return postIn(edited.definition, firstId);
    }

    it("stores a list that names every site language as no list", async () => {
      const saved = await savedLanguages(["en", "fr"]);
      expect("languages" in saved).toBe(false);
    });

    it("stores no list when English is turned on for a French-only post (#398 review)", async () => {
      const saved = await savedLanguages(["en", "fr"], ["fr"]);
      expect("languages" in saved).toBe(false);
    });

    it("stores a list of some languages as it is", async () => {
      const saved = await savedLanguages(["en"], undefined);
      expect(saved.languages).toEqual(["en"]);
    });

    it("refuses a list with a language the site does not have", async () => {
      const error = await savedLanguages(["en", "fr", "de"]).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(Error);
    });

    it("keeps the stored list when the save names none, as an MCP client does", async () => {
      const saved = await savedLanguages(undefined, ["en"]);
      expect(saved.languages).toEqual(["en"]);
    });
  });
});

/**
 * Issue #521: a save of a post refuses a body with no visible text, in the
 * default language and in a translation, and writes nothing.
 */
describe("a blank post body (#521)", () => {
  // The body the ticket saw stored: one empty paragraph.
  const blankBody = {
    version: RICH_TEXT_VERSION,
    type: "document",
    children: [{ type: "paragraph", children: [] }],
  } as unknown as RichTextDocument;
  const blankFrenchBody = (id: BlogPost["id"]) => ({
    edits: [
      {
        path: `${id}.body`,
        format: "richText" as const,
        value: serializeRichTextDocument(blankBody),
        language: "fr",
      },
    ],
    cleared: [],
  });
  const newId = createBlogPostId("00000000-0000-4000-8000-000000000521");
  const { id: _id, revision: _revision, collectionState: _state, targetVisibility: _target, ...fields } =
    post(newId, "harbour-walk", "Harbour walk");

  it("refuses an edit with a blank body, and writes nothing", async () => {
    const { revisions, saved } = await savedSite();
    const error = await revisions.commands
      .editBlogPost({
        actorId: editorId,
        workspaceId,
        siteId: saved.definition.site.id,
        schemaVersion: saved.definition.schemaVersion,
        baseRevision: saved.revision,
        postId: firstId,
        post: defaultPost(saved.definition, firstId, { body: blankBody }),
        idempotencyKey: "post-composer-blank-edit-521",
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ContentRevisionValidationError);
    expect((error as ContentRevisionValidationError).fields).toEqual({
      blog: "post_body_blank",
    });
    const current = await revisions.queries.getCurrent();
    expect(current.revision).toBe(saved.revision);
    expect(current.definition).toEqual(saved.definition);
  });

  it("refuses a create with a blank body, and writes nothing", async () => {
    const { revisions, saved } = await savedSite();
    const error = await revisions.commands
      .createBlogPost({
        actorId: editorId,
        workspaceId,
        siteId: saved.definition.site.id,
        schemaVersion: saved.definition.schemaVersion,
        baseRevision: saved.revision,
        post: { id: newId, ...fields, body: blankBody },
        idempotencyKey: "post-composer-blank-create-521",
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ContentRevisionValidationError);
    expect((error as ContentRevisionValidationError).fields).toEqual({
      blog: "post_body_blank",
    });
    const current = await revisions.queries.getCurrent();
    expect(current.revision).toBe(saved.revision);
  });

  // The field rule refuses these already (#516). These cases keep it so for
  // the blog's own save.
  it("refuses an edit with a blank French body, and writes nothing", async () => {
    const { revisions, saved } = await savedSite();
    const error = await revisions.commands
      .editBlogPost({
        actorId: editorId,
        workspaceId,
        siteId: saved.definition.site.id,
        schemaVersion: saved.definition.schemaVersion,
        baseRevision: saved.revision,
        postId: firstId,
        post: defaultPost(saved.definition, firstId),
        translations: blankFrenchBody(firstId),
        idempotencyKey: "post-composer-blank-french-edit-521",
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ContentRevisionValidationError);
    expect((error as ContentRevisionValidationError).fields).toEqual({
      [`${firstId}.body`]: "Enter at least one visible character.",
    });
    const current = await revisions.queries.getCurrent();
    expect(current.revision).toBe(saved.revision);
  });

  it("refuses a create with a blank French body, and writes nothing", async () => {
    const { revisions, saved } = await savedSite();
    const error = await revisions.commands
      .createBlogPost({
        actorId: editorId,
        workspaceId,
        siteId: saved.definition.site.id,
        schemaVersion: saved.definition.schemaVersion,
        baseRevision: saved.revision,
        post: { id: newId, ...fields },
        translations: blankFrenchBody(newId),
        idempotencyKey: "post-composer-blank-french-create-521",
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ContentRevisionValidationError);
    expect((error as ContentRevisionValidationError).fields).toEqual({
      [`${newId}.body`]: "Enter at least one visible character.",
    });
    const current = await revisions.queries.getCurrent();
    expect(current.revision).toBe(saved.revision);
  });
});

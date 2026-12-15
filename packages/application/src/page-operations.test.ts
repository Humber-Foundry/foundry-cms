import { describe, expect, it } from "vitest";

import {
  createBlogPostId,
  createRichTextDocumentFromPlainText,
  findPageById,
  homePage,
  isMintedPageId,
  referenceSiteDefinition,
} from "@humber-foundry/site-definition";

import {
  ContentPageOperationError,
  ContentRevisionConflictError,
  ContentRevisionValidationError,
  ContentWorkspaceAccessError,
  createContentActorId,
  createContentRevisionApplication,
  createContentWorkspaceId,
  createInMemoryContentRevisionStore,
} from "./content-revisions";

const actorId = createContentActorId("membership-editor");
const outsiderActorId = createContentActorId("membership-outsider");
const workspaceId = createContentWorkspaceId("workspace_pages");

const commandInputs = {
  actorId,
  workspaceId,
  schemaVersion: "1.8.0",
} as const;

/** A fresh application with its draft opened at revision 0. */
async function openDraft() {
  const application = createContentRevisionApplication({
    siteDefinition: referenceSiteDefinition,
    store: createInMemoryContentRevisionStore({}),
    workspaceId,
    actorId,
    rendererVersion: "renderer-commit-a",
    productionBase: "published:site_foundry_reference@1.1.0",
  });
  await application.commands.create({
    actorId,
    workspaceId,
    idempotencyKey: "open-the-draft-0000001",
  });
  return application;
}

function createPage(
  application: Awaited<ReturnType<typeof openDraft>>,
  input: Partial<
    Parameters<(typeof application)["commands"]["createPage"]>[0]
  > = {},
) {
  return application.commands.createPage({
    ...commandInputs,
    baseRevision: 0,
    idempotencyKey: "create-about-page-000001",
    title: "About us",
    slug: "about-us",
    startingLayout: "blank",
    ...input,
  });
}

async function refusal(run: () => Promise<unknown>) {
  try {
    await run();
  } catch (error) {
    if (error instanceof ContentRevisionValidationError) {
      return error;
    }
    throw error;
  }
  throw new Error("expected_a_refusal");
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

describe("a write on a draft that repeats a section id (#434)", () => {
  async function openRepeatingDraft() {
    const application = createContentRevisionApplication({
      siteDefinition: siteRepeatingASectionId(),
      store: createInMemoryContentRevisionStore({}),
      workspaceId,
      actorId,
      rendererVersion: "renderer-commit-a",
      productionBase: "published:site_foundry_reference@1.1.0",
      // The Owner check passes, so the language change reaches the draft.
      authorizeLanguageSettings: async () => undefined,
    });
    await application.commands.create({
      actorId,
      workspaceId,
      idempotencyKey: "open-the-draft-0000001",
    });
    return application;
  }
  const writes: ReadonlyArray<
    readonly [string, (application: Awaited<ReturnType<typeof openRepeatingDraft>>) => Promise<unknown>]
  > = [
    ["a page create", (application) => createPage(application)],
    [
      "a page rename",
      (application) =>
        application.commands.renamePage({
          ...commandInputs,
          baseRevision: 0,
          idempotencyKey: "rename-repeating-page-01",
          pageId: "page_about",
          title: "Our story",
          slug: "our-story",
        }),
    ],
    [
      "a page duplicate",
      (application) =>
        application.commands.duplicatePage({
          ...commandInputs,
          baseRevision: 0,
          idempotencyKey: "duplicate-repeating-p01",
          pageId: "page_about",
          title: "About copy",
          slug: "about-copy",
        }),
    ],
    [
      // Deleting About would leave one copy, but it would also take the rest
      // of the page with it. Every write waits until the draft is repaired.
      "a page delete that would leave one copy",
      (application) =>
        application.commands.deletePage({
          ...commandInputs,
          baseRevision: 0,
          idempotencyKey: "delete-repeating-page-01",
          pageId: "page_about",
        }),
    ],
    [
      "a language settings change",
      (application) =>
        application.commands.changeLanguageSettings({
          ...commandInputs,
          baseRevision: 0,
          idempotencyKey: "add-french-repeating-01",
          change: { kind: "add_language", language: "fr" },
        }),
    ],
    [
      "a blog post create",
      (application) =>
        application.commands.createBlogPost({
          ...commandInputs,
          siteId: referenceSiteDefinition.site.id,
          baseRevision: 0,
          idempotencyKey: "create-post-repeating-01",
          post: {
            id: createBlogPostId("00000000-0000-4000-8000-000000000434"),
            slug: "open-day",
            title: "Open day",
            excerpt: "What to expect.",
            seo: { title: "", description: "", keywords: [], shareImage: null },
            mainImage: { url: "/api/media/asset_open_day", alt: "The open door" },
            body: createRichTextDocumentFromPlainText("The doors open at ten."),
          },
        }),
    ],
  ];

  it.each(writes)("refuses %s with the sentence, and stores nothing", async (_name, write) => {
    const application = await openRepeatingDraft();

    const error = await refusal(() => write(application));

    expect(error.fields).toStrictEqual({ sections: repeatedSectionIdText });
    expect((await application.queries.getCurrent()).revision).toBe(0);
  });
});

describe("a write on a draft that repeats no section id (#434)", () => {
  it("deletes a page as before", async () => {
    const application = await openDraft();
    const created = await createPage(application);

    const result = await application.commands.deletePage({
      ...commandInputs,
      baseRevision: created.revision.revision,
      idempotencyKey: "delete-clean-page-000001",
      pageId: created.pageId,
    });

    expect(findPageById(result.revision.definition, created.pageId)).toBeUndefined();
  });
});

describe("createPage", () => {
  it("adds the page and answers with its minted id", async () => {
    const application = await openDraft();
    const result = await createPage(application);
    expect(result.replayed).toBe(false);
    expect(result.revision.revision).toBe(1);
    expect(isMintedPageId(result.pageId)).toBe(true);
    expect(result.pageId).not.toBe("home");
    const page = findPageById(result.revision.definition, result.pageId)!;
    expect(page.title).toBe("About us");
    expect(page.slug).toBe("about-us");
    expect(result.revision.definition.pages).toHaveLength(2);
  });

  it("builds the page from the starting point that was chosen", async () => {
    const application = await openDraft();
    const result = await createPage(application, {
      startingLayout: "what_you_offer",
    });
    const page = findPageById(result.revision.definition, result.pageId)!;
    expect(page.sections.map(({ type }) => type)).toStrictEqual([
      "hero",
      "services",
      "callToAction",
    ]);
  });

  it("makes no second page when the same request is sent twice", async () => {
    const application = await openDraft();
    const first = await createPage(application);
    const second = await createPage(application);
    expect(second.replayed).toBe(true);
    expect(second.pageId).toBe(first.pageId);
    expect(second.revision.revision).toBe(first.revision.revision);
    expect(second.revision.definition.pages).toHaveLength(2);
  });

  it("mints a different id for a different request", async () => {
    const application = await openDraft();
    const first = await createPage(application);
    const second = await createPage(application, {
      baseRevision: 1,
      idempotencyKey: "create-contact-page-00001",
      title: "Contact",
      slug: "contact",
    });
    expect(second.pageId).not.toBe(first.pageId);
    expect(second.revision.definition.pages).toHaveLength(3);
  });

  it("refuses a request that read an older revision", async () => {
    const application = await openDraft();
    await createPage(application);
    await expect(
      createPage(application, {
        idempotencyKey: "create-contact-page-00001",
        slug: "contact",
      }),
    ).rejects.toBeInstanceOf(ContentRevisionConflictError);
  });

  it("refuses someone who is not this draft's editor", async () => {
    const application = await openDraft();
    await expect(
      createPage(application, { actorId: outsiderActorId }),
    ).rejects.toBeInstanceOf(ContentWorkspaceAccessError);
  });

  it("refuses a request with no usable idempotency key", async () => {
    const application = await openDraft();
    const error = await refusal(() =>
      createPage(application, { idempotencyKey: "short" }),
    );
    expect(error.fields.idempotencyKey).toBe(
      "Use a 16–128 character idempotency key.",
    );
  });

  it("refuses a web address the site already serves itself", async () => {
    const application = await openDraft();
    const error = await refusal(() => createPage(application, { slug: "blog" }));
    expect(error).toBeInstanceOf(ContentPageOperationError);
    expect((error as ContentPageOperationError).code).toBe("page_slug_refused");
    expect(error.fields.slug).toBe(
      "The site already uses /blog for something else. Choose another web address.",
    );
  });

  it("refuses a web address another page already uses", async () => {
    const application = await openDraft();
    const created = await createPage(application);
    const error = await refusal(() =>
      createPage(application, {
        baseRevision: created.revision.revision,
        idempotencyKey: "create-second-about-0001",
      }),
    );
    expect(error.fields.slug).toBe("Another page already sits at /about-us.");
  });

  it("refuses to put a new page at the top of the site", async () => {
    const application = await openDraft();
    const error = await refusal(() => createPage(application, { slug: "" }));
    expect(error.fields.slug).toBe(
      "Only the home page can sit at the top of the site. Give this page a web address.",
    );
  });

  it("refuses a blank name and an unknown starting point", async () => {
    const application = await openDraft();
    expect(
      (await refusal(() => createPage(application, { title: "  " }))).fields
        .title,
    ).toBe("Give this page a name.");
    expect(
      (
        await refusal(() =>
          createPage(application, { startingLayout: "nothing" }),
        )
      ).fields.startingLayout,
    ).toBe("Choose one of the starting points offered.");
  });
});

describe("renamePage", () => {
  async function draftWithPage() {
    const application = await openDraft();
    const created = await createPage(application);
    return { application, created };
  }

  it("changes the page name and the web address together", async () => {
    const { application, created } = await draftWithPage();
    const result = await application.commands.renamePage({
      ...commandInputs,
      baseRevision: created.revision.revision,
      idempotencyKey: "rename-about-page-000001",
      pageId: created.pageId,
      title: "Our story",
      slug: "our-story",
    });
    const page = findPageById(result.revision.definition, created.pageId)!;
    expect(page.title).toBe("Our story");
    expect(page.slug).toBe("our-story");
    expect(result.pageId).toBe(created.pageId);
    // The page id never changes, so nothing that names it has to move.
    expect(page.id).toBe(created.pageId);
  });

  it("refuses to move the home page away from the top of the site", async () => {
    const { application, created } = await draftWithPage();
    const error = await refusal(() =>
      application.commands.renamePage({
        ...commandInputs,
        baseRevision: created.revision.revision,
        idempotencyKey: "rename-the-home-page-001",
        pageId: homePage(referenceSiteDefinition).id,
        title: "Front",
        slug: "front",
      }),
    );
    expect(error.fields.slug).toBe(
      "The home page always sits at the top of the site, so its web address cannot change.",
    );
  });

  it("refuses a web address another page already uses", async () => {
    const { application, created } = await draftWithPage();
    const second = await application.commands.createPage({
      ...commandInputs,
      baseRevision: created.revision.revision,
      idempotencyKey: "create-contact-page-00001",
      title: "Contact",
      slug: "contact",
      startingLayout: "blank",
    });
    const error = await refusal(() =>
      application.commands.renamePage({
        ...commandInputs,
        baseRevision: second.revision.revision,
        idempotencyKey: "rename-contact-page-0001",
        pageId: second.pageId,
        title: "Contact",
        slug: "about-us",
      }),
    );
    expect(error.fields.slug).toBe("Another page already sits at /about-us.");
  });

  it("asks for a name when the name is blank", async () => {
    const { application, created } = await draftWithPage();
    const error = await refusal(() =>
      application.commands.renamePage({
        ...commandInputs,
        baseRevision: created.revision.revision,
        idempotencyKey: "rename-about-page-000001",
        pageId: created.pageId,
        title: "   ",
        slug: "about-us",
      }),
    );
    expect(error.fields.title).toBe("Enter at least one visible character.");
  });

  it("refuses a page that is not in the draft", async () => {
    const { application, created } = await draftWithPage();
    const error = await refusal(() =>
      application.commands.renamePage({
        ...commandInputs,
        baseRevision: created.revision.revision,
        idempotencyKey: "rename-missing-page-0001",
        pageId: "page_ffffffffffffffffffff",
        title: "Gone",
        slug: "gone",
      }),
    );
    expect((error as ContentPageOperationError).code).toBe("page_not_found");
  });
});

describe("duplicatePage", () => {
  it("copies the page with fresh section ids and no shared field path", async () => {
    const application = await openDraft();
    const created = await createPage(application, {
      startingLayout: "what_you_offer",
    });
    const copied = await application.commands.duplicatePage({
      ...commandInputs,
      baseRevision: created.revision.revision,
      idempotencyKey: "duplicate-about-page-001",
      pageId: created.pageId,
      title: "About us copy",
      slug: "about-us-copy",
    });
    const definition = copied.revision.definition;
    const original = findPageById(definition, created.pageId)!;
    const copy = findPageById(definition, copied.pageId)!;
    expect(copy.id).not.toBe(original.id);
    const originalSectionIds = original.sections.map(({ id }) => id);
    for (const section of copy.sections) {
      expect(originalSectionIds).not.toContain(section.id);
      expect(section.id.startsWith(copy.id)).toBe(true);
    }
    expect(copy.sections.map(({ type }) => type)).toStrictEqual(
      original.sections.map(({ type }) => type),
    );
    expect(definition.pages.map(({ id }) => id)).toStrictEqual([
      homePage(definition).id,
      created.pageId,
      copied.pageId,
    ]);
  });

  it("makes no second copy when the same request is sent twice", async () => {
    const application = await openDraft();
    const created = await createPage(application);
    const command = {
      ...commandInputs,
      baseRevision: created.revision.revision,
      idempotencyKey: "duplicate-about-page-001",
      pageId: created.pageId,
      title: "About us copy",
      slug: "about-us-copy",
    };
    const first = await application.commands.duplicatePage(command);
    const second = await application.commands.duplicatePage(command);
    expect(second.replayed).toBe(true);
    expect(second.pageId).toBe(first.pageId);
    expect(second.revision.definition.pages).toHaveLength(3);
  });

  it("refuses a source page that is not in the draft", async () => {
    const application = await openDraft();
    const error = await refusal(() =>
      application.commands.duplicatePage({
        ...commandInputs,
        baseRevision: 0,
        idempotencyKey: "duplicate-missing-page01",
        pageId: "page_ffffffffffffffffffff",
        title: "Copy",
        slug: "copy",
      }),
    );
    expect((error as ContentPageOperationError).code).toBe("page_not_found");
  });
});

describe("deletePage", () => {
  it("removes the page from the draft", async () => {
    const application = await openDraft();
    const created = await createPage(application);
    const result = await application.commands.deletePage({
      ...commandInputs,
      baseRevision: created.revision.revision,
      idempotencyKey: "delete-about-page-000001",
      pageId: created.pageId,
    });
    expect(findPageById(result.revision.definition, created.pageId)).toBeUndefined();
    expect(result.revision.definition.pages).toHaveLength(1);
    // The delete is a draft change: the earlier revision still holds the page.
    expect(
      findPageById(created.revision.definition, created.pageId),
    ).toBeDefined();
  });

  it("refuses to delete the home page", async () => {
    const application = await openDraft();
    const error = await refusal(() =>
      application.commands.deletePage({
        ...commandInputs,
        baseRevision: 0,
        idempotencyKey: "delete-the-home-page-001",
        pageId: homePage(referenceSiteDefinition).id,
      }),
    );
    expect((error as ContentPageOperationError).code).toBe("page_is_home");
    expect(error.fields.pageId).toBe(
      "The home page cannot be deleted. Every site needs a home page.",
    );
  });

  it("refuses while a navigation item still links to the page", async () => {
    const application = await openDraft();
    const created = await createPage(application);
    const navigationItem =
      referenceSiteDefinition.site.navigation[0]!;
    const linked = await application.commands.save({
      ...commandInputs,
      baseRevision: created.revision.revision,
      idempotencyKey: "link-the-navigation-0001",
      edits: [
        { path: `${navigationItem.id}.href`, value: `page:${created.pageId}` },
      ],
    });
    const error = await refusal(() =>
      application.commands.deletePage({
        ...commandInputs,
        baseRevision: linked.revision,
        idempotencyKey: "delete-linked-page-00001",
        pageId: created.pageId,
      }),
    );
    expect(error).toBeInstanceOf(ContentPageOperationError);
    const blocked = error as ContentPageOperationError;
    expect(blocked.code).toBe("page_still_linked");
    expect(blocked.references).toStrictEqual([
      { location: "navigation", label: navigationItem.label },
    ]);
    expect(blocked.fields.pageId).toContain(
      `Navigation — ${navigationItem.label}`,
    );
    expect(blocked.fields.pageId).toContain("Change those links first");
  });

  it("allows the delete once the link has been changed", async () => {
    const application = await openDraft();
    const created = await createPage(application);
    const navigationItem = referenceSiteDefinition.site.navigation[0]!;
    const linked = await application.commands.save({
      ...commandInputs,
      baseRevision: created.revision.revision,
      idempotencyKey: "link-the-navigation-0001",
      edits: [
        { path: `${navigationItem.id}.href`, value: `page:${created.pageId}` },
      ],
    });
    const unlinked = await application.commands.save({
      ...commandInputs,
      baseRevision: linked.revision,
      idempotencyKey: "unlink-the-navigation-01",
      edits: [
        { path: `${navigationItem.id}.href`, value: navigationItem.href },
      ],
    });
    const result = await application.commands.deletePage({
      ...commandInputs,
      baseRevision: unlinked.revision,
      idempotencyKey: "delete-linked-page-00001",
      pageId: created.pageId,
    });
    expect(
      findPageById(result.revision.definition, created.pageId),
    ).toBeUndefined();
  });
});

describe("restructurePage", () => {
  /** A draft with one page of its own, built from a starting point. */
  async function draftWithPage() {
    const application = await openDraft();
    const created = await createPage(application, {
      startingLayout: "what_you_offer",
    });
    return { application, pageId: created.pageId, baseRevision: 1 };
  }

  function restructure(
    application: Awaited<ReturnType<typeof openDraft>>,
    input: Partial<
      Parameters<(typeof application)["commands"]["restructurePage"]>[0]
    >,
  ) {
    return application.commands.restructurePage({
      ...commandInputs,
      baseRevision: 1,
      idempotencyKey: "restructure-the-page-01",
      pageId: "page_missing",
      operations: [],
      ...input,
    });
  }

  const sectionTypes = (definition: unknown, pageId: string) =>
    findPageById(definition as never, pageId)!.sections.map(
      ({ type }) => type,
    );

  it("adds a section to the page and answers with the page it changed", async () => {
    const { application, pageId } = await draftWithPage();
    const result = await restructure(application, {
      pageId,
      operations: [{ op: "add", sectionType: "proof", position: 1 }],
    });
    expect(result.pageId).toBe(pageId);
    expect(result.replayed).toBe(false);
    expect(result.revision.revision).toBe(2);
    expect(sectionTypes(result.revision.definition, pageId)).toEqual([
      "hero",
      "proof",
      "services",
      "callToAction",
    ]);
  });

  it("removes, moves and copies sections in one request", async () => {
    const { application, pageId } = await draftWithPage();
    const result = await restructure(application, {
      pageId,
      operations: [
        { op: "remove", sectionId: `${pageId}_services` },
        { op: "duplicate", sectionId: `${pageId}_hero` },
        { op: "move", sectionId: `${pageId}_call_to_action`, position: 0 },
      ],
    });
    expect(sectionTypes(result.revision.definition, pageId)).toEqual([
      "callToAction",
      "hero",
      "hero",
    ]);
  });

  it("gives a section the page already held the section style that was chosen", async () => {
    const { application, pageId } = await draftWithPage();
    const result = await restructure(application, {
      pageId,
      operations: [
        {
          op: "set_variant",
          sectionId: `${pageId}_hero`,
          variant: "focused",
        },
      ],
    });
    const section = findPageById(result.revision.definition, pageId)!
      .sections[0]!;
    expect(section.type === "hero" && section.variant).toBe("focused");
  });

  it("gives a section it adds the section style that was chosen", async () => {
    const { application, pageId } = await draftWithPage();
    const result = await restructure(application, {
      pageId,
      operations: [
        {
          op: "add",
          sectionType: "proof",
          position: 3,
          variant: "panel",
        },
      ],
    });
    const section = findPageById(result.revision.definition, pageId)!
      .sections[3]!;
    expect(section.type === "proof" && section.variant).toBe("panel");
  });

  it("writes one new revision only, however many operations it carries", async () => {
    const { application, pageId } = await draftWithPage();
    const result = await restructure(application, {
      pageId,
      operations: [
        { op: "add", sectionType: "proof", position: 3 },
        { op: "move", sectionId: `${pageId}_proof`, position: 0 },
      ],
    });
    expect(result.revision.revision).toBe(2);
  });

  it("changes nothing on any other page", async () => {
    const { application, pageId } = await draftWithPage();
    const before = homePage(
      (await application.queries.getCurrent()).definition,
    );
    const result = await restructure(application, {
      pageId,
      operations: [{ op: "remove", sectionId: `${pageId}_services` }],
    });
    expect(homePage(result.revision.definition)).toEqual(before);
  });

  it("makes no second change when the same request is sent twice", async () => {
    const { application, pageId } = await draftWithPage();
    const first = await restructure(application, {
      pageId,
      operations: [{ op: "add", sectionType: "proof", position: 1 }],
    });
    const second = await restructure(application, {
      pageId,
      operations: [{ op: "add", sectionType: "proof", position: 1 }],
    });
    expect(second.replayed).toBe(true);
    expect(second.revision.revision).toBe(first.revision.revision);
  });

  it("refuses a page that is not in the draft", async () => {
    const { application } = await draftWithPage();
    const error = await refusal(() =>
      restructure(application, {
        pageId: "page_aaaaaaaaaaaaaaaaaaaa",
        operations: [{ op: "add", sectionType: "proof", position: 0 }],
      }),
    );
    expect(error).toBeInstanceOf(ContentPageOperationError);
    expect((error as ContentPageOperationError).code).toBe("page_not_found");
  });

  it("refuses a section that is not on the page, with its own reason", async () => {
    const { application, pageId } = await draftWithPage();
    const error = await refusal(() =>
      restructure(application, {
        pageId,
        operations: [{ op: "remove", sectionId: "not_a_section" }],
      }),
    );
    expect((error as ContentPageOperationError).code).toBe(
      "page_section_not_found",
    );
  });

  it("refuses a section style the section type does not offer", async () => {
    const { application, pageId } = await draftWithPage();
    const error = await refusal(() =>
      restructure(application, {
        pageId,
        operations: [
          {
            op: "set_variant",
            sectionId: `${pageId}_hero`,
            variant: "cards",
          },
        ],
      }),
    );
    expect((error as ContentPageOperationError).code).toBe(
      "page_section_variant_unknown",
    );
  });

  it("refuses to leave a page with no sections at all", async () => {
    const { application, pageId } = await draftWithPage();
    const error = await refusal(() =>
      restructure(application, {
        pageId,
        operations: [
          { op: "remove", sectionId: `${pageId}_hero` },
          { op: "remove", sectionId: `${pageId}_services` },
          { op: "remove", sectionId: `${pageId}_call_to_action` },
        ],
      }),
    );
    expect(error).not.toBeInstanceOf(ContentPageOperationError);
    expect(Object.values(error.fields).join(" ")).toContain("components");
  });

  it("refuses to remove a section a new button on the page links to", async () => {
    // A new opening section links to the page's own next-step section, so
    // taking that section away in the same request would leave a dead button.
    const { application, pageId } = await draftWithPage();
    const error = await refusal(() =>
      restructure(application, {
        pageId,
        operations: [
          { op: "add", sectionType: "hero", position: 0 },
          { op: "remove", sectionId: `${pageId}_call_to_action` },
        ],
      }),
    );
    expect(Object.values(error.fields).join(" ")).toContain(
      "referenced by protected page scaffolding",
    );
  });

  it("refuses a request that read an older revision", async () => {
    const { application, pageId } = await draftWithPage();
    await restructure(application, {
      pageId,
      operations: [{ op: "add", sectionType: "proof", position: 0 }],
    });
    await expect(
      restructure(application, {
        pageId,
        baseRevision: 1,
        idempotencyKey: "restructure-the-page-02",
        operations: [{ op: "add", sectionType: "proof", position: 0 }],
      }),
    ).rejects.toBeInstanceOf(ContentRevisionConflictError);
  });

  it("refuses someone who is not this draft's editor", async () => {
    const { application, pageId } = await draftWithPage();
    await expect(
      restructure(application, {
        pageId,
        actorId: outsiderActorId,
        operations: [{ op: "add", sectionType: "proof", position: 0 }],
      }),
    ).rejects.toBeInstanceOf(ContentWorkspaceAccessError);
  });
});

/**
 * Issue #300: "This page in: English, French". The page settings dialog
 * sends the page's languages with its name and address.
 */
describe("renamePage with the page's languages", () => {
  async function twoLanguageDraftWithPage() {
    const application = createContentRevisionApplication({
      siteDefinition: {
        ...referenceSiteDefinition,
        site: {
          ...referenceSiteDefinition.site,
          languages: { default: "en", available: ["en", "fr"], addressMode: "prefixed" },
        },
      },
      store: createInMemoryContentRevisionStore({}),
      workspaceId,
      actorId,
      rendererVersion: "renderer-commit-a",
      productionBase: "published:site_foundry_reference@1.1.0",
    });
    await application.commands.create({
      actorId,
      workspaceId,
      idempotencyKey: "open-the-draft-0000001",
    });
    const created = await createPage(application);
    return { application, created };
  }

  it("shows the page in the languages it names, and in every language again", async () => {
    const { application, created } = await twoLanguageDraftWithPage();
    const englishOnly = await application.commands.renamePage({
      ...commandInputs,
      baseRevision: created.revision.revision,
      idempotencyKey: "page-languages-english-1",
      pageId: created.pageId,
      title: "About us",
      slug: "about-us",
      languages: ["en"],
    });
    expect(findPageById(englishOnly.revision.definition, created.pageId)?.languages).toEqual([
      "en",
    ]);

    const every = await application.commands.renamePage({
      ...commandInputs,
      baseRevision: englishOnly.revision.revision,
      idempotencyKey: "page-languages-every-001",
      pageId: created.pageId,
      title: "About us",
      slug: "about-us",
      languages: ["en", "fr"],
    });
    expect(findPageById(every.revision.definition, created.pageId)).not.toHaveProperty(
      "languages",
    );
  });

  it("keeps the languages when the rename names none", async () => {
    const { application, created } = await twoLanguageDraftWithPage();
    const englishOnly = await application.commands.renamePage({
      ...commandInputs,
      baseRevision: created.revision.revision,
      idempotencyKey: "page-languages-english-1",
      pageId: created.pageId,
      title: "About us",
      slug: "about-us",
      languages: ["en"],
    });
    const renamed = await application.commands.renamePage({
      ...commandInputs,
      baseRevision: englishOnly.revision.revision,
      idempotencyKey: "rename-about-page-000001",
      pageId: created.pageId,
      title: "Our story",
      slug: "our-story",
    });
    expect(findPageById(renamed.revision.definition, created.pageId)?.languages).toEqual(["en"]);
  });

  it("refuses to take the home page out of a language", async () => {
    const { application, created } = await twoLanguageDraftWithPage();
    const error = await refusal(() =>
      application.commands.renamePage({
        ...commandInputs,
        baseRevision: created.revision.revision,
        idempotencyKey: "page-languages-home-0001",
        pageId: homePage(referenceSiteDefinition).id,
        title: homePage(referenceSiteDefinition).title,
        slug: "",
        languages: ["en"],
      }),
    );
    expect(error.fields.languages).toBe("The home page is shown in every language.");
  });
});

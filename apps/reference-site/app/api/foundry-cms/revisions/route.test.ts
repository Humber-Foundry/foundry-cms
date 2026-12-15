import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  AccessDeniedError,
  ContentRevisionConflictError,
  ContentRevisionIdempotencyError,
  ContentRevisionStaleError,
  ContentRevisionValidationError,
  ContentWorkspaceAccessError,
  MediaValidationError,
} from "@humber-foundry/application";
import { loadSecondApplicationCopy } from "../../../../src/test-support/second-application-copy";
import {
  createRichTextDocumentFromPlainText,
  homePage,
  referenceSiteDefinition,
  serializeRichTextDocument,
} from "@humber-foundry/site-definition";
import { HumanRequestIntegrityError } from "../../../../src/human-request-integrity";

vi.mock("server-only", () => ({}));
const mocks = vi.hoisted(() => ({
  authorize: vi.fn(),
  loadIdentity: vi.fn(),
  create: vi.fn(),
  save: vi.fn(),
  createBlogPost: vi.fn(),
  editBlogPost: vi.fn(),
  unpublishBlogPost: vi.fn(),
  republishBlogPost: vi.fn(),
  recordRejectedBlogPostCommand: vi.fn(),
  loadApplication: vi.fn(),
  requiredCapabilities: [] as string[],
  requireExistingAccess: vi.fn(),
  createMutationToken: vi.fn(),
  createMediaAccessToken: vi.fn(),
  verifyMediaAccessToken: vi.fn(),
  grantRevisionAccess: vi.fn(),
  loadMediaApplication: vi.fn(),
  getRevisionWithBookmark: vi.fn(),
  isRevisionCurrent: vi.fn(),
  verifyMutation: vi.fn(),
  openDefaultWorkspace: vi.fn(),
  changeLanguageSettings: vi.fn(),
}));
vi.mock("../../../../src/human-access-runtime", () => ({
  authorizeAuthenticatedHumanIdentity: mocks.authorize,
  loadHumanIdentityRequestContext: mocks.loadIdentity,
}));
vi.mock("../../../../src/human-mutation-runtime", () => ({
  createHumanMediaAccessToken: mocks.createMediaAccessToken,
  createHumanMutationToken: mocks.createMutationToken,
  verifyHumanMediaAccessToken: mocks.verifyMediaAccessToken,
  verifyHumanMutation: mocks.verifyMutation,
}));
vi.mock("../../../../src/content-revision-runtime", () => ({
  loadContentRevisionApplication: mocks.loadApplication,
  openDefaultContentWorkspace: mocks.openDefaultWorkspace,
  openDefaultWorkspaceIdempotencyKey: "dashboard-open-default-workspace",
  requireExistingContentWorkspaceAccess: mocks.requireExistingAccess,
}));
vi.mock("../../../../src/content-workspace-ids", () => ({
  contentWorkspaceIdForActor: async () => "workspace_default",
  contentWorkspaceIdForMutation: async () => "workspace_created",
}));
vi.mock("../../../../src/media-asset-runtime", () => ({
  MediaAssetConfigurationError: class extends Error {},
  loadMediaAssetApplication: mocks.loadMediaApplication,
}));
vi.mock("../../../../src/preview-capability-runtime", () => ({
  createRevisionPreviewCapability: async () => "preview-capability",
}));

import { GET, POST } from "./route";
import { siteWithPages } from "../../../../src/test-support/site-with-pages";

const routePostId = "00000000-0000-4000-8000-00000000000a";

describe("content revision endpoint", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const identity = {
      binding: { issuer: "issuer", subject: "subject" },
      email: "editor@example.com",
    };
    mocks.loadIdentity.mockResolvedValue({ identity });
    mocks.authorize.mockResolvedValue({
      state: "authorized",
      identity,
      membership: { id: "membership-editor", role: "editor" },
    });
    mocks.verifyMutation.mockResolvedValue(undefined);
    mocks.createMutationToken.mockResolvedValue("fresh-mutation-token");
    mocks.createMediaAccessToken.mockResolvedValue({
      token: "revision-media-access",
      expiresAt: 1_785_124_800,
    });
    mocks.verifyMediaAccessToken.mockResolvedValue(undefined);
    mocks.grantRevisionAccess.mockResolvedValue({
      assetIds: ["asset_historical"],
      accessGrantedAt: "2026-07-27T12:00:00.000Z",
    });
    mocks.loadMediaApplication.mockResolvedValue({
      commands: { grantRevisionAccess: mocks.grantRevisionAccess },
    });
    mocks.isRevisionCurrent.mockResolvedValue(true);
    mocks.requireExistingAccess.mockResolvedValue(undefined);
    mocks.loadApplication.mockResolvedValue({
      commands: {
        create: mocks.create,
        save: mocks.save,
        createBlogPost: mocks.createBlogPost,
        editBlogPost: mocks.editBlogPost,
        unpublishBlogPost: mocks.unpublishBlogPost,
        republishBlogPost: mocks.republishBlogPost,
        recordRejectedBlogPostCommand:
          mocks.recordRejectedBlogPostCommand,
        changeLanguageSettings: mocks.changeLanguageSettings,
      },
      queries: {
        getRevisionWithBookmark: mocks.getRevisionWithBookmark,
        isRevisionCurrent: mocks.isRevisionCurrent,
      },
    });
  });

  function request(
    body: unknown,
    idempotencyKey = "content-save-route-0001",
  ) {
    return new Request(
      "https://foundry.example/api/foundry-cms/revisions",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": idempotencyKey,
        },
        body: JSON.stringify(body),
      },
    );
  }

  it("preserves an omitted legacy format for idempotent retry compatibility", async () => {
    mocks.save.mockResolvedValue({
      workspaceId: "workspace_home",
      revision: 3,
      bookmark: "d1-bookmark",
      definition: { schemaVersion: "1.2.0" },
      inputs: {
        contentHash: "abc",
        schemaVersion: "1.2.0",
        rendererVersion: "renderer-a",
        productionBase: "published-a",
      },
    });

    const response = await POST(
      request({
        workspaceId: "workspace_home",
        schemaVersion: "1.2.0",
        baseRevision: 2,
        edits: [{ path: "section_hero.title", value: "Changed" }],
      }),
    );

    expect(response.status).toBe(201);
    expect(mocks.save).toHaveBeenCalledWith({
      actorId: "membership-editor",
      workspaceId: "workspace_home",
      schemaVersion: "1.2.0",
      baseRevision: 2,
      edits: [
        {
          path: "section_hero.title",
          value: "Changed",
        },
      ],
      idempotencyKey: "content-save-route-0001",
    });
    expect(mocks.loadApplication).toHaveBeenCalledWith(
      "workspace_home",
      "membership-editor",
    );
    await expect(response.json()).resolves.toEqual(
      expect.objectContaining({
        revision: 3,
        previewUrl:
          "/api/foundry-cms/revisions?workspaceId=workspace_home&revision=3",
      }),
    );
  });

  it("creates a schema-valid post through the authenticated revision boundary", async () => {
    const callToAction = homePage(referenceSiteDefinition).sections.find(
      ({ type }) => type === "callToAction",
    );
    if (callToAction?.type !== "callToAction") {
      throw new Error("call_to_action_fixture_missing");
    }
    const body = callToAction.body;
    mocks.createBlogPost.mockResolvedValue({
      workspaceId: "workspace_home",
      revision: 1,
      bookmark: "d1-bookmark",
      definition: {
        ...referenceSiteDefinition,
        blog: {
          id: "blog",
          posts: [
            {
              id: routePostId,
              revision: 1,
              collectionState: "active",
              targetVisibility: "public",
              slug: "route-post",
              title: "Route post",
              excerpt: "Created through the route.",
              seo: {
                title: "Route post | Foundry",
                description: "Created through the authenticated route.",
                keywords: [],
                shareImage: null,
              },
              body,
            },
          ],
        },
      },
      inputs: {
        contentHash: "abc",
        schemaVersion: referenceSiteDefinition.schemaVersion,
        rendererVersion: "renderer-a",
        productionBase: "published-a",
      },
    });
    const response = await POST(
      request({
        operation: "create_blog_post",
        workspaceId: "workspace_home",
        schemaVersion: referenceSiteDefinition.schemaVersion,
        baseRevision: 0,
        post: {
          id: routePostId,
          slug: "route-post",
          title: "Route post",
          excerpt: "Created through the route.",
          seo: {
            title: "Route post | Foundry",
            description: "Created through the authenticated route.",
            keywords: [],
            shareImage: null,
          },
          body: serializeRichTextDocument(body),
        },
      }, "create-blog-route-0001"),
    );

    expect(response.status).toBe(201);
    expect(mocks.createBlogPost).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: "membership-editor",
        workspaceId: "workspace_home",
        siteId: referenceSiteDefinition.site.id,
        baseRevision: 0,
        idempotencyKey: "create-blog-route-0001",
        post: expect.objectContaining({
          id: routePostId,
          slug: "route-post",
          body,
        }),
      }),
    );
    await expect(response.json()).resolves.toMatchObject({
      revision: 1,
      previewUrl:
        "/api/foundry-cms/revisions?workspaceId=workspace_home&revision=1&post=route-post",
    });
  });

  it("audits a malformed recognized blog command at the authenticated boundary", async () => {
    const response = await POST(
      request(
        {
          operation: "create_blog_post",
          workspaceId: "not a workspace",
          schemaVersion: referenceSiteDefinition.schemaVersion,
          baseRevision: 0,
          post: {
            id: "not-a-post-id",
            slug: "bad slug",
          },
        },
        "malformed-blog-route-0001",
      ),
    );

    expect(response.status).toBe(400);
    expect(mocks.loadApplication).toHaveBeenCalledWith(
      "workspace_default",
      "membership-editor",
    );
    expect(mocks.recordRejectedBlogPostCommand).toHaveBeenCalledWith({
      actorId: "membership-editor",
      postId: null,
      commandType: "blog.post.create",
      reasonCode: "blog_command_invalid",
      requestId: "malformed-blog-route-0001",
    });
    expect(mocks.createBlogPost).not.toHaveBeenCalled();
  });

  it("attributes malformed blog commands to an accessible submitted workspace", async () => {
    const response = await POST(
      request(
        {
          operation: "edit_blog_post",
          workspaceId: "workspace_collaborator",
          schemaVersion: referenceSiteDefinition.schemaVersion,
          baseRevision: 1,
          postId: routePostId,
          post: { slug: "bad slug" },
        },
        "malformed-blog-route-0002",
      ),
    );

    expect(response.status).toBe(400);
    expect(mocks.requireExistingAccess).toHaveBeenCalledWith(
      "workspace_collaborator",
      "membership-editor",
    );
    expect(mocks.loadApplication).toHaveBeenCalledWith(
      "workspace_collaborator",
      "membership-editor",
    );
    expect(mocks.recordRejectedBlogPostCommand).toHaveBeenCalledWith(
      expect.objectContaining({
        postId: routePostId,
        commandType: "blog.post.edit",
        requestId: "malformed-blog-route-0002",
      }),
    );
  });

  it("passes a post's languages and its translations to the edit command (#398)", async () => {
    const body = createRichTextDocumentFromPlainText("The doors open at ten.");
    const post = {
      id: routePostId,
      revision: 2,
      collectionState: "active",
      targetVisibility: "public",
      slug: "route-post",
      title: "Route post",
      excerpt: "Edited through the route.",
      seo: { title: "", description: "", keywords: [], shareImage: null },
      body,
      languages: ["en"],
    };
    mocks.editBlogPost.mockResolvedValue({
      workspaceId: "workspace_home",
      revision: 2,
      bookmark: "d1-bookmark",
      definition: {
        ...referenceSiteDefinition,
        blog: { id: "blog", posts: [post] },
      },
      inputs: {
        contentHash: "abc",
        schemaVersion: referenceSiteDefinition.schemaVersion,
        rendererVersion: "renderer-a",
        productionBase: "published-a",
      },
    });
    const response = await POST(
      request(
        {
          operation: "edit_blog_post",
          workspaceId: "workspace_home",
          schemaVersion: referenceSiteDefinition.schemaVersion,
          baseRevision: 1,
          postId: routePostId,
          post: {
            slug: "route-post",
            title: "Route post",
            excerpt: "Edited through the route.",
            seo: { title: "", description: "", keywords: [], shareImage: null },
            body: serializeRichTextDocument(body),
            languages: ["en"],
          },
          translations: {
            edits: [
              {
                path: `${routePostId}.title`,
                format: "plainText",
                value: "Article",
                language: "fr",
                basis: "Old title",
              },
            ],
            cleared: [{ language: "fr", path: `${routePostId}.mainImage.alt` }],
          },
        },
        "edit-blog-route-languages-0001",
      ),
    );

    expect(response.status).toBeLessThan(300);
    expect(mocks.editBlogPost).toHaveBeenCalledWith(
      expect.objectContaining({
        postId: routePostId,
        post: expect.objectContaining({ languages: ["en"] }),
        translations: {
          edits: [
            {
              path: `${routePostId}.title`,
              format: "plainText",
              value: "Article",
              language: "fr",
              basis: "Old title",
            },
          ],
          cleared: [{ language: "fr", path: `${routePostId}.mainImage.alt` }],
        },
      }),
    );
  });

  it("passes on basis null for a post translation with no basis (#391)", async () => {
    const body = createRichTextDocumentFromPlainText("The doors open at ten.");
    const post = {
      id: routePostId,
      revision: 2,
      collectionState: "active",
      targetVisibility: "public",
      slug: "route-post",
      title: "Route post",
      excerpt: "Edited through the route.",
      seo: { title: "", description: "", keywords: [], shareImage: null },
      body,
      languages: ["en"],
    };
    mocks.editBlogPost.mockResolvedValue({
      workspaceId: "workspace_home",
      revision: 2,
      bookmark: "d1-bookmark",
      definition: {
        ...referenceSiteDefinition,
        blog: { id: "blog", posts: [post] },
      },
      inputs: {
        contentHash: "abc",
        schemaVersion: referenceSiteDefinition.schemaVersion,
        rendererVersion: "renderer-a",
        productionBase: "published-a",
      },
    });
    const response = await POST(
      request(
        {
          operation: "edit_blog_post",
          workspaceId: "workspace_home",
          schemaVersion: referenceSiteDefinition.schemaVersion,
          baseRevision: 1,
          postId: routePostId,
          post: {
            slug: "route-post",
            title: "Route post",
            excerpt: "Edited through the route.",
            seo: { title: "", description: "", keywords: [], shareImage: null },
            body: serializeRichTextDocument(body),
            languages: ["en"],
          },
          translations: {
            edits: [
              {
                path: `${routePostId}.title`,
                format: "plainText",
                value: "Article",
                language: "fr",
                basis: null,
              },
              {
                path: `${routePostId}.body`,
                format: "richText",
                value: serializeRichTextDocument(
                  createRichTextDocumentFromPlainText("Les portes ouvrent à dix heures."),
                ),
                language: "fr",
                basis: null,
              },
            ],
            cleared: [],
          },
        },
        "edit-blog-route-no-basis-0001",
      ),
    );

    expect(response.status).toBeLessThan(300);
    expect(mocks.editBlogPost).toHaveBeenCalledWith(
      expect.objectContaining({
        translations: {
          edits: [
            expect.objectContaining({ path: `${routePostId}.title`, basis: null }),
            expect.objectContaining({ path: `${routePostId}.body`, basis: null }),
          ],
          cleared: [],
        },
      }),
    );
  });

  it("passes the French text of a new post to the create command (#398)", async () => {
    const body = createRichTextDocumentFromPlainText("Doors open at ten.");
    mocks.createBlogPost.mockResolvedValue({
      workspaceId: "workspace_home",
      revision: 2,
      bookmark: "d1-bookmark",
      definition: {
        ...referenceSiteDefinition,
        blog: {
          id: "blog",
          posts: [
            {
              id: routePostId,
              revision: 1,
              collectionState: "active",
              targetVisibility: "public",
              slug: "route-post",
              title: "Route post",
              excerpt: "Created through the route.",
              seo: { title: "", description: "", keywords: [], shareImage: null },
              body,
            },
          ],
        },
      },
      inputs: {
        contentHash: "abc",
        schemaVersion: referenceSiteDefinition.schemaVersion,
        rendererVersion: "renderer-a",
        productionBase: "published-a",
      },
    });
    const response = await POST(
      request(
        {
          operation: "create_blog_post",
          workspaceId: "workspace_home",
          schemaVersion: referenceSiteDefinition.schemaVersion,
          baseRevision: 1,
          post: {
            id: routePostId,
            slug: "route-post",
            title: "Route post",
            excerpt: "Created through the route.",
            seo: { title: "", description: "", keywords: [], shareImage: null },
            body: serializeRichTextDocument(body),
          },
          translations: {
            edits: [
              {
                path: `${routePostId}.title`,
                format: "plainText",
                value: "Article",
                language: "fr",
              },
            ],
            cleared: [],
          },
        },
        "create-blog-route-languages-0001",
      ),
    );

    expect(response.status).toBeLessThan(300);
    expect(mocks.createBlogPost).toHaveBeenCalledWith(
      expect.objectContaining({
        post: expect.objectContaining({ id: routePostId }),
        translations: {
          edits: [
            {
              path: `${routePostId}.title`,
              format: "plainText",
              value: "Article",
              language: "fr",
            },
          ],
          cleared: [],
        },
      }),
    );
  });

  it("refuses a post save with malformed translations or languages (#398)", async () => {
    const post = {
      slug: "route-post",
      title: "Route post",
      excerpt: "Edited through the route.",
      seo: { title: "", description: "", keywords: [], shareImage: null },
      body: serializeRichTextDocument(createRichTextDocumentFromPlainText("Text.")),
    };
    for (const [index, extra] of [
      { translations: { edits: "not a list", cleared: [] } },
      { translations: { edits: [{ path: 3, value: "x" }], cleared: [] } },
      { translations: { edits: [], cleared: [{ path: "x" }] } },
      { post: { ...post, languages: "en" } },
    ].entries()) {
      const response = await POST(
        request(
          {
            operation: "edit_blog_post",
            workspaceId: "workspace_home",
            schemaVersion: referenceSiteDefinition.schemaVersion,
            baseRevision: 1,
            postId: routePostId,
            post,
            ...extra,
          },
          `edit-blog-route-malformed-000${index}`,
        ),
      );
      expect(response.status).toBe(400);
    }
    expect(mocks.editBlogPost).not.toHaveBeenCalled();
  });

  it("audits malformed post rich text as an invalid blog command", async () => {
    const response = await POST(
      request(
        {
          operation: "create_blog_post",
          workspaceId: "workspace_home",
          schemaVersion: referenceSiteDefinition.schemaVersion,
          baseRevision: 0,
          post: {
            id: routePostId,
            slug: "invalid-rich-text",
            title: "Invalid rich text",
            excerpt: "The body is not canonical rich text.",
            seo: {
              title: "Invalid rich text | Foundry",
              description: "The body is not canonical rich text.",
              keywords: [],
              shareImage: null,
            },
            body: "{",
          },
        },
        "malformed-blog-rich-text-0001",
      ),
    );

    expect(response.status).toBe(400);
    expect(mocks.loadApplication).toHaveBeenCalledWith(
      "workspace_home",
      "membership-editor",
    );
    expect(mocks.recordRejectedBlogPostCommand).toHaveBeenCalledWith({
      actorId: "membership-editor",
      postId: routePostId,
      commandType: "blog.post.create",
      reasonCode: "blog_command_invalid",
      requestId: "malformed-blog-rich-text-0001",
    });
    expect(mocks.createBlogPost).not.toHaveBeenCalled();
  });

  it("preserves a canonical rich-text edit at the API boundary", async () => {
    mocks.save.mockResolvedValue({
      workspaceId: "workspace_home",
      revision: 3,
      bookmark: "d1-bookmark",
      definition: referenceSiteDefinition,
      inputs: {
        contentHash: "abc",
        schemaVersion: "1.2.0",
        rendererVersion: "renderer-a",
        productionBase: "published-a",
      },
    });
    const callToAction = homePage(referenceSiteDefinition).sections.find(
      (section) => section.type === "callToAction",
    )!;
    if (callToAction.type !== "callToAction") {
      throw new Error("expected_call_to_action_fixture");
    }
    const value = serializeRichTextDocument(callToAction.body);

    const response = await POST(
      request({
        workspaceId: "workspace_home",
        schemaVersion: "1.2.0",
        baseRevision: 2,
        edits: [
          {
            path: `${callToAction.id}.body`,
            format: "richText",
            value,
          },
        ],
      }),
    );

    expect(response.status).toBe(201);
    expect(mocks.save).toHaveBeenCalledWith(
      expect.objectContaining({
        edits: [
          {
            path: `${callToAction.id}.body`,
            format: "richText",
            value,
          },
        ],
      }),
    );
  });

  it("rejects unsafe rich text before calling the application", async () => {
    const response = await POST(
      request({
        workspaceId: "workspace_home",
        schemaVersion: "1.2.0",
        baseRevision: 2,
        edits: [
          {
            path: "section_contact.body",
            format: "richText",
            value: JSON.stringify({
              version: "1.0.0",
              type: "document",
              children: [
                {
                  type: "paragraph",
                  children: [
                    {
                      type: "text",
                      text: "Unsafe",
                      marks: [
                        { type: "link", href: "javascript:alert(1)" },
                      ],
                    },
                  ],
                },
              ],
            }),
          },
        ],
      }),
    );

    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toEqual({
      error: "validation_failed",
      fields: {
        "section_contact.body":
          "Rich text is invalid or contains unsupported or unsafe content.",
      },
    });
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("passes registered component composition through the shared revision command", async () => {
    mocks.save.mockResolvedValue({
      workspaceId: "workspace_home",
      revision: 3,
      bookmark: "d1-bookmark",
      definition: { schemaVersion: "1.2.0" },
      inputs: {
        contentHash: "abc",
        schemaVersion: "1.2.0",
        rendererVersion: "renderer-a",
        productionBase: "published-a",
      },
    });
    const composition = {
      slotId: "slot_home_sections",
      components: [
        {
          id: "section_new_proof",
          type: "proof",
          quote: "Evidence",
          attribution: "Source",
          metrics: [],
        },
      ],
    };

    const response = await POST(
      request({
        workspaceId: "workspace_home",
        schemaVersion: "1.2.0",
        baseRevision: 2,
        edits: [],
        compositions: [composition],
      }),
    );

    expect(response.status).toBe(201);
    expect(mocks.save).toHaveBeenCalledWith(
      expect.objectContaining({
        edits: [],
        compositions: [composition],
      }),
    );
  });

  it("accepts a structural change for a page below the home page", async () => {
    mocks.save.mockResolvedValue({
      workspaceId: "workspace_home",
      revision: 3,
      bookmark: "d1-bookmark",
      definition: { schemaVersion: "1.2.0" },
      inputs: {
        contentHash: "abc",
        schemaVersion: "1.2.0",
        rendererVersion: "renderer-a",
        productionBase: "published-a",
      },
    });
    // The slot id names the page. Whether the site holds that page is the
    // domain's decision, so the endpoint must pass it through rather than
    // refuse every page but the home page.
    const compositions = [
      {
        slotId: "slot_page_about_sections",
        components: [
          {
            id: "section_about_proof",
            type: "proof",
            quote: "Evidence",
            attribution: "Source",
            metrics: [],
          },
        ],
      },
    ];

    const response = await POST(
      request({
        workspaceId: "workspace_home",
        schemaVersion: "1.2.0",
        baseRevision: 2,
        edits: [],
        compositions,
      }),
    );

    expect(response.status).toBe(201);
    expect(mocks.save).toHaveBeenCalledWith(
      expect.objectContaining({ compositions }),
    );
  });

  it("still accepts the single structural change an older tab sends", async () => {
    mocks.save.mockResolvedValue({
      workspaceId: "workspace_home",
      revision: 3,
      bookmark: "d1-bookmark",
      definition: { schemaVersion: "1.2.0" },
      inputs: {
        contentHash: "abc",
        schemaVersion: "1.2.0",
        rendererVersion: "renderer-a",
        productionBase: "published-a",
      },
    });
    // A browser tab opened before the release still sends one `composition`.
    // Refusing it would lose an owner's unsaved structural change with nothing
    // on screen to say so.
    const composition = {
      slotId: "slot_home_sections",
      components: [
        {
          id: "section_new_proof",
          type: "proof",
          quote: "Evidence",
          attribution: "Source",
          metrics: [],
        },
      ],
    };

    const response = await POST(
      request({
        workspaceId: "workspace_home",
        schemaVersion: "1.2.0",
        baseRevision: 2,
        edits: [],
        composition,
      }),
    );

    expect(response.status).toBe(201);
    expect(mocks.save).toHaveBeenCalledWith(
      expect.objectContaining({ compositions: [composition] }),
    );
  });

  it("rejects a slot identifier that names no page", async () => {
    const response = await POST(
      request({
        workspaceId: "workspace_home",
        schemaVersion: "1.2.0",
        baseRevision: 2,
        edits: [],
        compositions: [{ slotId: "home.sections", components: [] }],
      }),
    );

    expect(response.status).toBe(400);
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("rejects two structural changes for the same page", async () => {
    // Two changes for one page would make the saved result depend on the
    // order they happened to arrive in.
    const composition = { slotId: "slot_home_sections", components: [] };
    const response = await POST(
      request({
        workspaceId: "workspace_home",
        schemaVersion: "1.2.0",
        baseRevision: 2,
        edits: [],
        compositions: [composition, composition],
      }),
    );

    expect(response.status).toBe(400);
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("rejects a save without copy edits or component composition", async () => {
    const response = await POST(
      request({
        workspaceId: "workspace_home",
        schemaVersion: "1.2.0",
        baseRevision: 2,
        edits: [],
      }),
    );

    expect(response.status).toBe(400);
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("creates a workspace only through an authenticated mutation", async () => {
    mocks.create.mockResolvedValue({
      workspaceId: "workspace_created",
      revision: 0,
      definition: { schemaVersion: "1.2.0" },
      inputs: {
        contentHash: "abc",
        schemaVersion: "1.2.0",
        rendererVersion: "renderer-a",
        productionBase: "published-a",
      },
    });

    const response = await POST(
      request({ operation: "create_workspace" }, "workspace-create-0001"),
    );

    expect(response.status).toBe(201);
    expect(mocks.verifyMutation).toHaveBeenCalled();
    expect(mocks.loadApplication).toHaveBeenCalledWith(
      "workspace_created",
      "membership-editor",
    );
    expect(mocks.create).toHaveBeenCalledWith({
      actorId: "membership-editor",
      workspaceId: "workspace_created",
      idempotencyKey: "workspace-create-0001",
    });
    await expect(response.json()).resolves.toEqual(
      expect.objectContaining({
        workspaceId: "workspace_created",
        revision: 0,
        previewUrl:
          "/api/foundry-cms/revisions?workspaceId=workspace_created&revision=0",
      }),
    );
  });

  it("opens the actor's default workspace through the shared operation", async () => {
    // The dashboard's own first visit calls this same function, so the two
    // ways of getting a default workspace cannot drift apart.
    mocks.openDefaultWorkspace.mockResolvedValue({
      workspaceId: "workspace_default",
      revision: {
        workspaceId: "workspace_default",
        revision: 0,
        definition: { schemaVersion: "1.2.0" },
        inputs: {
          contentHash: "abc",
          schemaVersion: "1.2.0",
          rendererVersion: "renderer-a",
          productionBase: "published-a",
        },
      },
    });

    const response = await POST(
      request(
        { operation: "create_default_workspace" },
        "workspace-default-0001",
      ),
    );

    expect(response.status).toBe(201);
    expect(mocks.openDefaultWorkspace).toHaveBeenCalledWith(
      "membership-editor",
      "workspace-default-0001",
    );
    // The request's own key is used, not the dashboard's fixed one.
    expect(mocks.create).not.toHaveBeenCalled();
    await expect(response.json()).resolves.toMatchObject({
      workspaceId: "workspace_default",
      revision: 0,
    });
  });

  it("refreshes the mutation token for a long-lived editor", async () => {
    const response = await GET(
      new Request("https://foundry.example/api/foundry-cms/revisions"),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    await expect(response.json()).resolves.toEqual({
      mutationToken: "fresh-mutation-token",
    });
  });

  it("mints a fresh bookmarked capability when preview opens", async () => {
    mocks.getRevisionWithBookmark.mockResolvedValue({
      workspaceId: "workspace_home",
      revision: 3,
      bookmark: "fresh-d1-bookmark",
      definition: siteWithPages({
        pages: [
          {
            slug: "",
            media: [
              {
                occurrenceId: "occurrence_home_hero",
                asset: { assetId: "asset_historical" },
              },
            ],
          },
        ],
      }),
    });
    const response = await GET(
      new Request(
        "https://foundry.example/api/foundry-cms/revisions" +
          "?workspaceId=workspace_home&revision=3&accessToken=exact-media-access",
      ),
    );

    expect(response.status).toBe(307);
    expect(mocks.requireExistingAccess).toHaveBeenCalledWith(
      "workspace_home",
      "membership-editor",
    );
    expect(response.headers.get("location")).toBe(
      "https://foundry.example/__foundry/preview/workspace_home/3" +
        "?capability=preview-capability&bookmark=fresh-d1-bookmark" +
        "&accessToken=exact-media-access",
    );
    expect(mocks.verifyMediaAccessToken).toHaveBeenCalledWith(
      "exact-media-access",
      expect.objectContaining({
        binding: { issuer: "issuer", subject: "subject" },
      }),
      "asset_historical",
    );
    expect(mocks.createMediaAccessToken).not.toHaveBeenCalled();
  });

  it("audits exact revision media before returning a fresh preview URL", async () => {
    mocks.getRevisionWithBookmark.mockResolvedValue({
      workspaceId: "workspace_home",
      revision: 2,
      bookmark: "historical-bookmark",
      definition: siteWithPages({
        pages: [
          {
            slug: "",
            media: [
              {
                occurrenceId: "occurrence_home_hero",
                asset: { assetId: "asset_historical" },
              },
            ],
          },
        ],
      }),
    });

    const response = await POST(
      request(
        {
          operation: "open_preview",
          workspaceId: "workspace_home",
          revision: 2,
        },
        "open-historical-preview-0001",
      ),
    );

    expect(response.status).toBe(200);
    expect(mocks.grantRevisionAccess).toHaveBeenCalledWith({
      actorId: "membership-editor",
      workspaceId: "workspace_home",
      assetIds: ["asset_historical"],
      idempotencyKey: "open-historical-preview-0001",
    });
    expect(mocks.createMediaAccessToken).toHaveBeenCalledWith(
      expect.objectContaining({
        binding: { issuer: "issuer", subject: "subject" },
      }),
      ["asset_historical"],
      "2026-07-27T12:00:00.000Z",
    );
    await expect(response.json()).resolves.toEqual({
      previewUrl:
        "/__foundry/preview/workspace_home/2" +
        "?capability=preview-capability&bookmark=historical-bookmark" +
        "&accessToken=revision-media-access",
    });
  });

  it("rejects a preview token that does not cover the exact revision asset", async () => {
    mocks.getRevisionWithBookmark.mockResolvedValue({
      workspaceId: "workspace_home",
      revision: 2,
      bookmark: "historical-bookmark",
      definition: siteWithPages({
        pages: [
          {
            slug: "",
            media: [
              {
                occurrenceId: "occurrence_home_hero",
                asset: { assetId: "asset_historical" },
              },
            ],
          },
        ],
      }),
    });
    mocks.verifyMediaAccessToken.mockRejectedValue(
      new HumanRequestIntegrityError(),
    );

    const response = await GET(
      new Request(
        "https://foundry.example/api/foundry-cms/revisions" +
          "?workspaceId=workspace_home&revision=2&accessToken=current-only",
      ),
    );

    expect(response.status).toBe(403);
  });

  it("rejects malformed preview grant keys before media access", async () => {
    const response = await POST(
      request(
        {
          operation: "open_preview",
          workspaceId: "workspace_home",
          revision: 2,
        },
        "short",
      ),
    );

    expect(response.status).toBe(400);
    expect(mocks.grantRevisionAccess).not.toHaveBeenCalled();
  });

  it("rejects malformed preview workspace IDs as client errors", async () => {
    const response = await POST(
      request(
        {
          operation: "open_preview",
          workspaceId: "invalid",
          revision: 2,
        },
        "invalid-preview-workspace-0001",
      ),
    );

    expect(response.status).toBe(400);
    expect(mocks.loadApplication).not.toHaveBeenCalled();
    expect(mocks.grantRevisionAccess).not.toHaveBeenCalled();
  });

  it("maps a conflicting exact-preview grant replay to 409", async () => {
    mocks.getRevisionWithBookmark.mockResolvedValue({
      workspaceId: "workspace_home",
      revision: 2,
      bookmark: "historical-bookmark",
      definition: siteWithPages({ pages: [{ slug: "", media: [] }] }),
    });
    mocks.grantRevisionAccess.mockRejectedValue(
      new MediaValidationError("idempotencyKey"),
    );

    const response = await POST(
      request(
        {
          operation: "open_preview",
          workspaceId: "workspace_home",
          revision: 2,
        },
        "conflicting-preview-grant-0001",
      ),
    );

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({
      error: "idempotency_key_conflict",
    });
  });

  it("does not initialize a missing workspace during preview lookup", async () => {
    mocks.requireExistingAccess.mockRejectedValue(
      new ContentWorkspaceAccessError(),
    );

    const response = await GET(
      new Request(
        "https://foundry.example/api/foundry-cms/revisions" +
          "?workspaceId=workspace_missing&revision=0",
      ),
    );

    expect(response.status).toBe(403);
    expect(mocks.loadApplication).not.toHaveBeenCalled();
  });

  it("returns a conflict when the configured revision inputs are stale", async () => {
    mocks.save.mockRejectedValue(new ContentRevisionStaleError());
    const response = await POST(
      request({
        workspaceId: "workspace_home",
        schemaVersion: "1.2.0",
        baseRevision: 2,
        edits: [{ path: "section_hero.title", value: "Stale inputs" }],
      }),
    );
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({
      error: "revision_stale",
    });
  });

  it("reports an acknowledged replay that is stale on the current deployment", async () => {
    mocks.save.mockRejectedValue(new ContentRevisionStaleError(3));
    const response = await POST(
      request({
        workspaceId: "workspace_home",
        schemaVersion: "1.2.0",
        baseRevision: 2,
        edits: [{ path: "section_hero.title", value: "Already saved" }],
      }),
    );

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({
      error: "revision_stale",
      acknowledgedRevision: 3,
    });
  });

  it("does not disclose a workspace to an unauthorized actor", async () => {
    mocks.loadApplication.mockRejectedValue(
      new ContentWorkspaceAccessError(),
    );
    const response = await POST(
      request({
        workspaceId: "workspace_private",
        schemaVersion: "1.2.0",
        baseRevision: 0,
        edits: [{ path: "section_hero.title", value: "Unauthorized" }],
      }),
    );
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({
      error: "workspace_access_denied",
    });
  });

  it("returns field-level validation feedback", async () => {
    mocks.save.mockRejectedValue(
      new ContentRevisionValidationError({
        "section_hero.title": "Enter at least one visible character.",
      }),
    );

    const response = await POST(
      request({
        workspaceId: "workspace_home",
        schemaVersion: "1.2.0",
        baseRevision: 2,
        edits: [{ path: "section_hero.title", value: "" }],
      }),
    );

    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toEqual({
      error: "validation_failed",
      fields: {
        "section_hero.title": "Enter at least one visible character.",
      },
    });
  });

  it("returns the latest revision for a stale edit", async () => {
    mocks.save.mockRejectedValue(new ContentRevisionConflictError(7));

    const response = await POST(
      request({
        workspaceId: "workspace_home",
        schemaVersion: "1.2.0",
        baseRevision: 2,
        edits: [{ path: "section_hero.title", value: "Stale" }],
      }),
    );

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({
      error: "revision_conflict",
      currentRevision: 7,
    });
  });

  describe("an error thrown by another module copy of the application package", () => {
    // A development store can throw another module copy's error class
    // (#409). The route still answers with the error's 4xx and its fields.
    type OtherCopy = Awaited<ReturnType<typeof loadSecondApplicationCopy>>;
    it.each<[string, (copy: OtherCopy) => Error, number, unknown]>([
      [
        "ContentRevisionValidationError",
        (copy) =>
          new copy.ContentRevisionValidationError({
            "section_hero.title": "Enter at least one visible character.",
          }),
        422,
        {
          error: "validation_failed",
          fields: {
            "section_hero.title": "Enter at least one visible character.",
          },
        },
      ],
      [
        "ContentRevisionConflictError",
        (copy) => new copy.ContentRevisionConflictError(7),
        409,
        { error: "revision_conflict", currentRevision: 7 },
      ],
      [
        "ContentRevisionIdempotencyError",
        (copy) => new copy.ContentRevisionIdempotencyError(),
        409,
        { error: "idempotency_key_conflict" },
      ],
      [
        "ContentWorkspaceAccessError",
        (copy) => new copy.ContentWorkspaceAccessError(),
        403,
        { error: "workspace_access_denied" },
      ],
      [
        "MediaSiteAccessError",
        (copy) => new copy.MediaSiteAccessError(),
        403,
        { error: "workspace_access_denied" },
      ],
    ])("maps another copy's %s to its answer", async (_name, makeError, status, body) => {
      const otherCopy = await loadSecondApplicationCopy();
      mocks.save.mockRejectedValue(makeError(otherCopy));

      const response = await POST(
        request({
          workspaceId: "workspace_home",
          schemaVersion: "1.2.0",
          baseRevision: 2,
          edits: [{ path: "section_hero.title", value: "Other copy" }],
        }),
      );

      expect({ status: response.status, body: await response.json() }).toEqual({
        status,
        body,
      });
    });

    it("maps another copy's MediaValidationError on a preview grant to 409", async () => {
      const otherCopy = await loadSecondApplicationCopy();
      mocks.getRevisionWithBookmark.mockResolvedValue({
        workspaceId: "workspace_home",
        revision: 2,
        bookmark: "historical-bookmark",
        definition: siteWithPages({ pages: [{ slug: "", media: [] }] }),
      });
      mocks.grantRevisionAccess.mockRejectedValue(
        new otherCopy.MediaValidationError("idempotencyKey"),
      );

      const response = await POST(
        request(
          {
            operation: "open_preview",
            workspaceId: "workspace_home",
            revision: 2,
          },
          "conflicting-preview-grant-other-copy",
        ),
      );

      expect({ status: response.status, body: await response.json() }).toEqual({
        status: 409,
        body: { error: "idempotency_key_conflict" },
      });
    });
  });

  it("rejects reuse of an idempotency key with different input", async () => {
    mocks.save.mockRejectedValue(new ContentRevisionIdempotencyError());

    const response = await POST(
      request({
        workspaceId: "workspace_home",
        schemaVersion: "1.2.0",
        baseRevision: 2,
        edits: [{ path: "section_hero.title", value: "Different" }],
      }),
    );

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({
      error: "idempotency_key_conflict",
    });
  });

  it("passes a translated edit and a cleared translation to the save command (#299)", async () => {
    mocks.save.mockResolvedValue({
      workspaceId: "workspace_home",
      revision: 3,
      bookmark: "d1-bookmark",
      definition: { schemaVersion: "1.8.0" },
      inputs: {
        contentHash: "abc",
        schemaVersion: "1.8.0",
        rendererVersion: "renderer-a",
        productionBase: "published-a",
      },
    });

    const response = await POST(
      request({
        workspaceId: "workspace_home",
        schemaVersion: "1.8.0",
        baseRevision: 2,
        edits: [
          { path: "section_hero.title", format: "plainText", value: "Titre", language: "fr" },
        ],
        clearedTranslations: [{ language: "fr", path: "section_hero.eyebrow" }],
      }),
    );

    expect(response.status).toBe(201);
    expect(mocks.save).toHaveBeenCalledWith(
      expect.objectContaining({
        edits: [
          { path: "section_hero.title", format: "plainText", value: "Titre", language: "fr" },
        ],
        clearedTranslations: [{ language: "fr", path: "section_hero.eyebrow" }],
      }),
    );
  });

  it("accepts a save that only clears a translation", async () => {
    mocks.save.mockResolvedValue({
      workspaceId: "workspace_home",
      revision: 3,
      bookmark: "d1-bookmark",
      definition: { schemaVersion: "1.8.0" },
      inputs: {
        contentHash: "abc",
        schemaVersion: "1.8.0",
        rendererVersion: "renderer-a",
        productionBase: "published-a",
      },
    });
    const response = await POST(
      request({
        workspaceId: "workspace_home",
        schemaVersion: "1.8.0",
        baseRevision: 2,
        edits: [],
        clearedTranslations: [{ language: "fr", path: "section_hero.eyebrow" }],
      }),
    );
    expect(response.status).toBe(201);
  });

  it("passes on the text a translation was checked against (#300)", async () => {
    mocks.save.mockResolvedValue({
      workspaceId: "workspace_home",
      revision: 3,
      bookmark: "d1-bookmark",
      definition: { schemaVersion: "1.8.0" },
      inputs: {
        contentHash: "abc",
        schemaVersion: "1.8.0",
        rendererVersion: "renderer-a",
        productionBase: "published-a",
      },
    });
    const edit = {
      path: "section_hero.title",
      format: "plainText",
      value: "Titre",
      language: "fr",
      basis: "Old English",
    };

    const response = await POST(
      request({
        workspaceId: "workspace_home",
        schemaVersion: "1.8.0",
        baseRevision: 2,
        edits: [edit],
      }),
    );

    expect(response.status).toBe(201);
    expect(mocks.save).toHaveBeenCalledWith(
      expect.objectContaining({ edits: [edit] }),
    );
  });

  it("passes on basis null for a translation with no basis (#391)", async () => {
    mocks.save.mockResolvedValue({
      workspaceId: "workspace_home",
      revision: 3,
      bookmark: "d1-bookmark",
      definition: { schemaVersion: "1.8.0" },
      inputs: {
        contentHash: "abc",
        schemaVersion: "1.8.0",
        rendererVersion: "renderer-a",
        productionBase: "published-a",
      },
    });
    const edits = [
      {
        path: "section_hero.title",
        format: "plainText",
        value: "Titre",
        language: "fr",
        basis: null,
      },
      {
        path: "section_contact.body",
        format: "richText",
        value: serializeRichTextDocument(
          createRichTextDocumentFromPlainText("Écrivez-nous."),
        ),
        language: "fr",
        basis: null,
      },
    ];

    const response = await POST(
      request({
        workspaceId: "workspace_home",
        schemaVersion: "1.8.0",
        baseRevision: 2,
        edits,
      }),
    );

    expect(response.status).toBe(201);
    expect(mocks.save).toHaveBeenCalledWith(
      expect.objectContaining({
        edits: [
          expect.objectContaining({ path: "section_hero.title", basis: null }),
          expect.objectContaining({ path: "section_contact.body", basis: null }),
        ],
      }),
    );
  });

  it("rejects a checked text that is not text or not safe rich text (#300)", async () => {
    const response = await POST(
      request({
        workspaceId: "workspace_home",
        schemaVersion: "1.8.0",
        baseRevision: 2,
        edits: [
          { path: "section_hero.title", value: "Titre", language: "fr", basis: 7 },
          {
            path: "section_contact.body",
            format: "richText",
            value: JSON.stringify({ version: "1.0.0", type: "doc", content: [] }),
            language: "fr",
            basis: "<script>",
          },
        ],
      }),
    );

    expect(response.status).toBe(422);
    const body = (await response.json()) as { fields: Record<string, string> };
    expect(body.fields["section_hero.title"]).toBe(
      "Provide the checked text as text.",
    );
    expect(body.fields["section_contact.body"]).toBe(
      "Rich text is invalid or contains unsupported or unsafe content.",
    );
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("rejects a malformed language or cleared translation", async () => {
    const response = await POST(
      request({
        workspaceId: "workspace_home",
        schemaVersion: "1.8.0",
        baseRevision: 2,
        edits: [{ path: "section_hero.title", value: "Titre", language: 7 }],
        clearedTranslations: [{ language: "fr" }],
      }),
    );

    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toEqual({
      error: "validation_failed",
      fields: {
        "section_hero.title": "Provide a site language tag.",
        clearedTranslations: "Provide a language and a field path for each translation to clear.",
      },
    });
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("keys malformed field values to the submitted path", async () => {
    const response = await POST(
      request({
        workspaceId: "workspace_home",
        schemaVersion: "1.2.0",
        baseRevision: 2,
        edits: [{ path: "section_hero.title", value: 42 }],
      }),
    );

    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toEqual({
      error: "validation_failed",
      fields: {
        "section_hero.title": "Enter a text value.",
      },
    });
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("keeps prototype-named paths in field-level feedback", async () => {
    const response = await POST(
      request({
        workspaceId: "workspace_home",
        schemaVersion: "1.2.0",
        baseRevision: 2,
        edits: [{ path: "__proto__", value: 42 }],
      }),
    );
    const body = await response.json();

    expect(response.status).toBe(422);
    expect(Object.keys(body.fields)).toEqual(["__proto__"]);
    expect(body.fields["__proto__"]).toBe("Enter a text value.");
    expect(mocks.save).not.toHaveBeenCalled();
  });

  describe("language settings (#376)", () => {
    // The real command runs the Owner check it is given before it saves.
    // That is tested at the command; here the application does the same.
    beforeEach(() => {
      mocks.requiredCapabilities.length = 0;
      mocks.loadApplication.mockImplementation(
        async (
          _workspaceId: unknown,
          _actorId: unknown,
          _environment: unknown,
          options?: { authorizeLanguageSettings?: () => Promise<unknown> },
        ) => ({
          commands: {
            changeLanguageSettings: async (command: unknown) => {
              if (options?.authorizeLanguageSettings === undefined) {
                throw new AccessDeniedError("capability_not_authorized");
              }
              await options.authorizeLanguageSettings();
              return mocks.changeLanguageSettings(command);
            },
          },
        }),
      );
    });
    function signedIn(role: "owner" | "editor") {
      mocks.authorize.mockResolvedValue({
        state: "authorized",
        identity: {
          binding: { issuer: "issuer", subject: "subject" },
          email: `${role}@example.com`,
        },
        membership: { id: `membership-${role}`, role },
        application: {
          queries: {
            requireCapability: async ({ capability }: { capability: string }) => {
              mocks.requiredCapabilities.push(capability);
              if (role !== "owner") {
                throw new AccessDeniedError("capability_not_authorized");
              }
              return { id: `membership-${role}`, role };
            },
          },
        },
      });
    }
    const asOwner = () => signedIn("owner");
    const body = (change: unknown) => ({
      operation: "change_language_settings",
      workspaceId: "workspace_home",
      schemaVersion: referenceSiteDefinition.schemaVersion,
      baseRevision: 4,
      change,
    });

    it("saves an owner's language change as a draft revision", async () => {
      asOwner();
      mocks.changeLanguageSettings.mockResolvedValue({
        revision: {
          workspaceId: "workspace_home",
          revision: 5,
          definition: referenceSiteDefinition,
        },
        replayed: false,
      });

      const response = await POST(
        request(body({ kind: "add_language", language: "fr" }), "add-french-route-0001"),
      );

      expect(response.status).toBe(201);
      expect(mocks.changeLanguageSettings).toHaveBeenCalledWith({
        actorId: "membership-owner",
        workspaceId: "workspace_home",
        schemaVersion: referenceSiteDefinition.schemaVersion,
        baseRevision: 4,
        idempotencyKey: "add-french-route-0001",
        change: { kind: "add_language", language: "fr" },
      });
      await expect(response.json()).resolves.toMatchObject({
        workspaceId: "workspace_home",
        revision: 5,
      });
    });

    it("passes the address mode and the default language through", async () => {
      asOwner();
      mocks.changeLanguageSettings.mockResolvedValue({
        revision: { workspaceId: "workspace_home", revision: 5 },
        replayed: false,
      });

      await POST(request(body({ kind: "set_address_mode", addressMode: "prefixed" })));
      await POST(request(body({ kind: "set_default_language", language: "fr" })));
      await POST(
        request(body({ kind: "set_blog_word", language: "fr", word: "blogue", extra: true })),
      );

      expect(mocks.changeLanguageSettings.mock.calls.map(([command]) => command.change)).toEqual([
        { kind: "set_address_mode", addressMode: "prefixed" },
        { kind: "set_default_language", language: "fr" },
        { kind: "set_blog_word", language: "fr", word: "blogue" },
      ]);
    });

    it("refuses an Editor, because Settings is Owner-only", async () => {
      signedIn("editor");

      const response = await POST(
        request(body({ kind: "add_language", language: "fr" })),
      );

      expect(response.status).toBe(403);
      expect(mocks.requiredCapabilities).toEqual(["site.languages.manage"]);
      expect(mocks.changeLanguageSettings).not.toHaveBeenCalled();
    });

    it("offers only the languages the product ships strings for", async () => {
      asOwner();

      const response = await POST(
        request(body({ kind: "add_language", language: "de" })),
      );

      expect(response.status).toBe(400);
      expect(mocks.changeLanguageSettings).not.toHaveBeenCalled();
      const asDefault = await POST(
        request(body({ kind: "set_default_language", language: "de" })),
      );
      expect(asDefault.status).toBe(400);
      expect(mocks.changeLanguageSettings).not.toHaveBeenCalled();
    });

    it("refuses a malformed change", async () => {
      asOwner();

      for (const change of [
        { kind: "rename_language", language: "fr" },
        { kind: "set_address_mode", addressMode: "default-unprefixed" },
        { kind: "remove_language" },
        { kind: "set_blog_word", language: "fr" },
        { kind: "set_blog_word", word: "blogue" },
        { kind: "set_blog_word", language: "fr", word: 7 },
      ]) {
        const response = await POST(request(body(change)));
        expect(response.status).toBe(400);
      }
      expect(mocks.changeLanguageSettings).not.toHaveBeenCalled();
    });
  });

  describe("removing a copy of a repeated section id (#434)", () => {
    const removeRepeatedSection = vi.fn();
    beforeEach(() => {
      removeRepeatedSection.mockReset();
      mocks.loadApplication.mockResolvedValue({
        commands: { removeRepeatedSection },
      });
    });
    const body = (fields: Record<string, unknown>) => ({
      operation: "remove_repeated_section",
      workspaceId: "workspace_home",
      schemaVersion: referenceSiteDefinition.schemaVersion,
      baseRevision: 4,
      pageId: "page_home",
      position: 2,
      sectionId: "section_contact",
      ...fields,
    });

    it("passes the page, the position and the section id to the command", async () => {
      removeRepeatedSection.mockResolvedValue({
        revision: {
          workspaceId: "workspace_home",
          revision: 5,
          definition: referenceSiteDefinition,
        },
        pageId: "page_home",
        replayed: false,
      });

      const response = await POST(
        request(body({}), "remove-repeated-route-0001"),
      );

      expect(response.status).toBe(201);
      expect(removeRepeatedSection).toHaveBeenCalledWith({
        actorId: "membership-editor",
        workspaceId: "workspace_home",
        schemaVersion: referenceSiteDefinition.schemaVersion,
        baseRevision: 4,
        idempotencyKey: "remove-repeated-route-0001",
        pageId: "page_home",
        position: 2,
        sectionId: "section_contact",
      });
      await expect(response.json()).resolves.toMatchObject({
        revision: 5,
        definition: referenceSiteDefinition,
      });
    });

    it("refuses a malformed position or section id", async () => {
      for (const fields of [
        { position: -1 },
        { position: 1.5 },
        { position: "2" },
        { sectionId: undefined },
        { pageId: 7 },
      ]) {
        const response = await POST(request(body(fields)));
        expect(response.status).toBe(400);
      }
      expect(removeRepeatedSection).not.toHaveBeenCalled();
    });
  });
});

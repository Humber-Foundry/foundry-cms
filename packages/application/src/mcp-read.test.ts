import { createRequire } from "node:module";

import { describe, expect, it, vi } from "vitest";

import {
  createBlogPostId,
  createRichTextDocumentFromPlainText,
  createSiteId,
  duplicatePageInDefinition,
  homePage,
  languageView,
  mintedPageId,
  referenceSiteDefinition,
  resolvePageSeo,
  setTranslation,
  editorPageFieldPaths,
  translationWork,
  updateEditableSiteField,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import {
  ContentRevisionStaleError,
  McpReadError,
  createInMemoryPublishedSiteRepository,
  createMcpReadApplication,
  createPublishedSiteBundle,
  createSiteApplication,
  mcpErrorMessageHash,
  reportableMcpErrorMessageHashes,
  type McpConnectionGrant,
  type McpReadAuditEvent,
  type McpUnexpectedFailure,
} from "./index";

const siteId = referenceSiteDefinition.site.id;
const definitionWithPost = {
  ...referenceSiteDefinition,
  blog: {
    ...referenceSiteDefinition.blog,
    posts: [
      {
        id: createBlogPostId("11111111-1111-4111-8111-111111111111"),
        revision: 1,
        collectionState: "active",
        targetVisibility: "public",
        slug: "first-post",
        title: "First post",
        excerpt: "A first published post.",
        seo: {
          title: "First post",
          description: "A first published post.",
          keywords: [],
          shareImage: null,
        },
        mainImage: null,
        body: createRichTextDocumentFromPlainText("A first post."),
      },
    ],
  },
} satisfies SiteDefinition;
// A second page, made the way the product makes one, so the read tests run
// against a site that really holds more than one page.
const secondPageId = mintedPageId("0".repeat(20));
const twoPageDefinition = duplicatePageInDefinition(definitionWithPost, {
  sourcePageId: homePage(definitionWithPost).id,
  pageId: secondPageId,
  title: "About us",
  slug: "about-us",
});
const secondSiteId = createSiteId("site_pairwise_second");
const secondSiteDefinition = {
  ...definitionWithPost,
  site: {
    ...definitionWithPost.site,
    id: secondSiteId,
    name: "SECOND-SITE-PRIVATE-CANARY",
  },
  pages: [
    {
      ...homePage(definitionWithPost),
      seo: {
        ...homePage(definitionWithPost).seo,
        title: "SECOND-SITE-PRIVATE-CANARY",
        keywords: [],
        shareImage: null,
      },
    },
  ],
  blog: {
    ...definitionWithPost.blog,
    posts: definitionWithPost.blog.posts.map((post) => ({
      ...post,
      title: "SECOND-SITE-PRIVATE-CANARY",
      body: createRichTextDocumentFromPlainText(
        "SECOND-SITE-PRIVATE-CANARY",
      ),
    })),
  },
} satisfies SiteDefinition;
const principal = Object.freeze({
  connectionId: "connection-1",
  actorId: "mcp-actor-1",
  clientId: "https://client.example/metadata.json",
  siteId,
  scopes: ["site.read"] as const,
});

function activeConnection(
  overrides: Partial<McpConnectionGrant> = {},
): McpConnectionGrant {
  return Object.freeze({
    ...principal,
    status: "active",
    ...overrides,
  });
}

function fixture(overrides: {
  connection?: McpConnectionGrant | null;
  definition?: SiteDefinition;
  locale?: string;
  onFind?: () => void;
  resolveConnection?: () => McpConnectionGrant | null;
  reportUnexpectedFailure?: (failure: McpUnexpectedFailure) => void;
} = {}) {
  const audit: McpReadAuditEvent[] = [];
  const connection = overrides.connection ?? activeConnection();
  return {
    audit,
    application: createMcpReadApplication({
      site: createSiteApplication({
        siteId,
        publishedSites: createInMemoryPublishedSiteRepository([
          createPublishedSiteBundle(
            overrides.definition ?? definitionWithPost,
          ),
        ]),
      }),
      siteMetadata: {
        canonicalUrl: "https://foundry.example",
        locale: overrides.locale ?? "en-CA",
        timeZone: "America/Vancouver",
        async getLiveRelease() {
          return {
            gitSha: "a".repeat(40),
            releaseId: "release-1",
            observedAt: "2026-07-29T17:59:00.000Z",
          };
        },
      },
      connections: {
        async findCurrentConnection() {
          overrides.onFind?.();
          return overrides.resolveConnection?.() ?? connection;
        },
        async recordInvocation(event) {
          audit.push(event);
        },
      },
      cursors: {
        async encode(binding) {
          return btoa(JSON.stringify(binding));
        },
        async decode(cursor) {
          return JSON.parse(atob(cursor));
        },
      },
      createInvocationId: () => "invocation-1",
      now: () => "2026-07-29T18:00:00.000Z",
      ...(overrides.reportUnexpectedFailure === undefined
        ? {}
        : { reportUnexpectedFailure: overrides.reportUnexpectedFailure }),
    }),
  };
}

const uninterrupted = {
  throwIfExpired() {},
  interruption: () => null,
  run: <Result>(operation: () => Promise<Result>) => operation(),
  finishDurably: <Result>(operation: () => Promise<Result>) => operation(),
};

describe("the report of an unexpected MCP failure (#387)", () => {
  it("names the real server-only failure by a fixed code, and the answer holds neither", async () => {
    const reports: McpUnexpectedFailure[] = [];
    const { application } = fixture({
      reportUnexpectedFailure: (failure) => reports.push(failure),
    });
    // The real package, outside the react-server build, throws on load.
    let serverOnlyFailure: unknown;
    try {
      createRequire(import.meta.url)("server-only");
    } catch (error) {
      serverOnlyFailure = error;
    }
    expect(serverOnlyFailure).toBeInstanceOf(Error);
    expect((serverOnlyFailure as Error).message).toContain(
      "This module cannot be imported from a Client Component module.",
    );

    const answer = application
      .executeScoped({
        principal,
        operation: "foundry.workspace.open",
        auditInput: { idempotencyKey: "open-1" },
        context: uninterrupted,
        changesStoredData: false,
        async run() {
          throw serverOnlyFailure;
        },
      })
      .catch((error: unknown) => error);

    await expect(answer).resolves.toMatchObject({
      code: "TEMPORARILY_UNAVAILABLE",
    });
    expect(reports).toEqual([
      {
        operation: "foundry.workspace.open",
        errorName: "Error",
        errorMessage: "server_only_module_reached",
      },
    ]);
    const answered = JSON.stringify(await answer);
    expect(answered).not.toContain("server_only_module_reached");
    expect(answered).not.toContain("Client Component");
  });

  it("keeps the hash of the exact message the real server-only package throws", () => {
    let serverOnlyFailure: unknown;
    try {
      createRequire(import.meta.url)("server-only");
    } catch (error) {
      serverOnlyFailure = error;
    }
    expect(serverOnlyFailure).toBeInstanceOf(Error);
    const message = (serverOnlyFailure as Error).message;

    expect(reportableMcpErrorMessageHashes.get(mcpErrorMessageHash(message))).toBe(
      "server_only_module_reached",
    );
    expect([...reportableMcpErrorMessageHashes.keys()]).toEqual([
      mcpErrorMessageHash(message),
    ]);
  });

  it("withholds a one-word message, even when it looks like a code", async () => {
    const reports: McpUnexpectedFailure[] = [];
    const { application } = fixture({
      reportUnexpectedFailure: (failure) => reports.push(failure),
    });

    await expect(
      application.executeScoped({
        principal,
        operation: "foundry.content.patch",
        auditInput: {},
        context: uninterrupted,
        changesStoredData: false,
        async run() {
          throw new Error("private_draft_title");
        },
      }),
    ).rejects.toMatchObject({ code: "TEMPORARILY_UNAVAILABLE" });

    expect(reports).toEqual([
      {
        operation: "foundry.content.patch",
        errorName: "Error",
        errorMessage: "message_withheld",
      },
    ]);
  });

  it("withholds a class name that is not on the list, even when it is a plain identifier", async () => {
    const reports: McpUnexpectedFailure[] = [];
    const { application } = fixture({
      reportUnexpectedFailure: (failure) => reports.push(failure),
    });
    const thrown = new Error("store_read_failed");
    thrown.name = "PrivateCustomerName";

    await expect(
      application.executeScoped({
        principal,
        operation: "foundry.content.get",
        auditInput: {},
        context: uninterrupted,
        changesStoredData: false,
        async run() {
          throw thrown;
        },
      }),
    ).rejects.toMatchObject({ code: "TEMPORARILY_UNAVAILABLE" });

    expect(reports).toEqual([
      {
        operation: "foundry.content.get",
        errorName: "name_withheld",
        errorMessage: "message_withheld",
      },
    ]);
  });

  it("names an error class from the runtime's own list", async () => {
    const reports: McpUnexpectedFailure[] = [];
    const { application } = fixture({
      reportUnexpectedFailure: (failure) => reports.push(failure),
    });
    const thrown = new Error("Stored title: Mk7q");
    thrown.name = "MediaAssetConfigurationError";

    await expect(
      application.executeScoped({
        principal,
        operation: "foundry.media.upload",
        auditInput: {},
        context: uninterrupted,
        changesStoredData: false,
        async run() {
          throw thrown;
        },
      }),
    ).rejects.toMatchObject({ code: "TEMPORARILY_UNAVAILABLE" });

    expect(reports).toEqual([
      {
        operation: "foundry.media.upload",
        errorName: "MediaAssetConfigurationError",
        errorMessage: "message_withheld",
      },
    ]);
  });

  it("does not report request text that an error carries outside its message", async () => {
    const reports: McpUnexpectedFailure[] = [];
    const { application } = fixture({
      reportUnexpectedFailure: (failure) => reports.push(failure),
    });
    const requestText = "Secret draft title from the request";

    await expect(
      application.executeScoped({
        principal,
        operation: "foundry.content.patch",
        auditInput: { value: requestText },
        context: uninterrupted,
        changesStoredData: false,
        async run() {
          throw Object.assign(new Error("store_write_failed"), {
            input: { value: requestText },
            cause: new Error(requestText),
          });
        },
      }),
    ).rejects.toMatchObject({ code: "TEMPORARILY_UNAVAILABLE" });

    expect(reports).toEqual([
      {
        operation: "foundry.content.patch",
        errorName: "Error",
        errorMessage: "message_withheld",
      },
    ]);
    expect(JSON.stringify(reports)).not.toContain(requestText);
  });

  it("withholds an error message that may quote stored content", async () => {
    const reports: McpUnexpectedFailure[] = [];
    const { application } = fixture({
      reportUnexpectedFailure: (failure) => reports.push(failure),
    });
    const marker = "Mk7q";
    let parseError: unknown;
    try {
      JSON.parse(`{"a":${marker}}`);
    } catch (error) {
      parseError = error;
    }
    expect(String(parseError)).toContain(marker);

    for (const thrown of [parseError, new Error(`Row text: ${marker}`)]) {
      await expect(
        application.executeScoped({
          principal,
          operation: "foundry.content.get",
          auditInput: {},
          context: uninterrupted,
          changesStoredData: false,
          async run() {
            throw thrown;
          },
        }),
      ).rejects.toMatchObject({ code: "TEMPORARILY_UNAVAILABLE" });
    }

    expect(reports).toEqual([
      {
        operation: "foundry.content.get",
        errorName: "SyntaxError",
        errorMessage: "message_withheld",
      },
      {
        operation: "foundry.content.get",
        errorName: "Error",
        errorMessage: "message_withheld",
      },
    ]);
    expect(JSON.stringify(reports)).not.toContain(marker);
  });

  it("withholds an error class name that is not a plain identifier", async () => {
    const reports: McpUnexpectedFailure[] = [];
    const { application } = fixture({
      reportUnexpectedFailure: (failure) => reports.push(failure),
    });
    const thrown = new Error("store_read_failed");
    thrown.name = "Stored title: PrivateNameMarker";

    await expect(
      application.executeScoped({
        principal,
        operation: "foundry.content.get",
        auditInput: {},
        context: uninterrupted,
        changesStoredData: false,
        async run() {
          throw thrown;
        },
      }),
    ).rejects.toMatchObject({ code: "TEMPORARILY_UNAVAILABLE" });

    expect(reports).toEqual([
      {
        operation: "foundry.content.get",
        errorName: "name_withheld",
        errorMessage: "message_withheld",
      },
    ]);
  });

  it("reports nothing for an error the MCP contract names", async () => {
    const reportUnexpectedFailure = vi.fn();
    const { application } = fixture({ reportUnexpectedFailure });

    await expect(
      application.executeScoped({
        principal,
        operation: "foundry.content.patch",
        auditInput: {},
        context: uninterrupted,
        changesStoredData: false,
        async run() {
          throw new McpReadError("STALE_REVISION", "The workspace revision changed.");
        },
      }),
    ).rejects.toMatchObject({ code: "STALE_REVISION" });

    expect(reportUnexpectedFailure).not.toHaveBeenCalled();
  });

  it("keeps the answer when the report itself fails", async () => {
    const { application } = fixture({
      reportUnexpectedFailure: () => {
        throw new Error("log_sink_failed");
      },
    });

    await expect(
      application.executeScoped({
        principal,
        operation: "foundry.workspace.open",
        auditInput: {},
        context: uninterrupted,
        changesStoredData: false,
        async run() {
          throw new Error("store_unavailable");
        },
      }),
    ).rejects.toMatchObject({ code: "TEMPORARILY_UNAVAILABLE" });
  });
});

describe("site-scoped MCP read application", () => {
  it("returns typed site and schema data through the shared published-site boundary", async () => {
    const { application, audit } = fixture();

    await expect(application.getSite(principal)).resolves.toEqual({
      contractVersion: "foundry.mcp.v1",
      invocationId: "invocation-1",
      result: {
        siteId,
        displayName: referenceSiteDefinition.site.name,
        canonicalUrl: "https://foundry.example",
        locale: "en-CA",
        timeZone: "America/Vancouver",
        schemaVersion: referenceSiteDefinition.schemaVersion,
        liveRelease: {
          gitSha: "a".repeat(40),
          releaseId: "release-1",
          observedAt: "2026-07-29T17:59:00.000Z",
        },
        languages: ["en"],
        defaultLanguage: "en",
        addressMode: "single",
      },
      meta: {
        observedAt: "2026-07-29T18:00:00.000Z",
        replayed: false,
      },
    });
    await expect(application.getContentSchema(principal)).resolves.toEqual(
      expect.objectContaining({
        result: expect.objectContaining({
          schemaVersion: referenceSiteDefinition.schemaVersion,
          schema: expect.objectContaining({
            additionalProperties: false,
          }),
        }),
      }),
    );
    expect(audit).toEqual([
      expect.objectContaining({
        actorId: principal.actorId,
        connectionId: principal.connectionId,
        outcome: "allowed",
        operation: "foundry.site.get",
      }),
      expect.objectContaining({
        outcome: "allowed",
        operation: "foundry.schema.content.get",
      }),
    ]);
  });

  it("paginates published content with a cursor bound to the actor, site, and query", async () => {
    const { application } = fixture();

    const first = await application.listContent(principal, {
      kind: null,
      limit: 1,
      cursor: null,
    });
    expect(first.result.items).toEqual([
      expect.objectContaining({
        contentId: homePage(referenceSiteDefinition).id,
        kind: "page",
      }),
    ]);
    expect(first.result.nextCursor).toEqual(expect.any(String));

    const second = await application.listContent(principal, {
      kind: null,
      limit: 1,
      cursor: first.result.nextCursor,
    });
    expect(second.result.items).toEqual([
      expect.objectContaining({
        contentId: definitionWithPost.blog.posts[0]?.id,
        kind: "post",
      }),
    ]);
  });

  it("lists every page and reads any one of them by its id", async () => {
    const { application } = fixture({ definition: twoPageDefinition });

    const listed = await application.listContent(principal, {
      kind: "page",
      limit: 100,
      cursor: null,
    });
    expect(
      listed.result.items.map(({ kind, contentId, title }) => ({
        kind,
        contentId,
        title,
      })),
    ).toEqual(
      twoPageDefinition.pages.map((page) => ({
        kind: "page",
        contentId: page.id,
        title: resolvePageSeo(twoPageDefinition, page).title,
      })),
    );
    expect(listed.result.nextCursor).toBeNull();

    const second = await application.getContent(principal, {
      kind: "page",
      contentId: secondPageId,
    });
    expect(second.result.document).toEqual(
      twoPageDefinition.pages.find(({ id }) => id === secondPageId),
    );
    // Each page hashes to its own document, so an agent can tell one from the
    // other without reading both.
    const home = await application.getContent(principal, {
      kind: "page",
      contentId: homePage(twoPageDefinition).id,
    });
    expect(second.result.contentHash).not.toEqual(home.result.contentHash);
    expect(
      listed.result.items.map(({ contentHash }) => contentHash),
    ).toEqual([home.result.contentHash, second.result.contentHash]);

    await expect(
      application.getContent(principal, {
        kind: "page",
        contentId: mintedPageId("1".repeat(20)),
      }),
    ).rejects.toEqual(
      expect.objectContaining({ code: "OBJECT_NOT_FOUND" }),
    );
  });

  it("names every registered section type, its section styles and its editable fields", async () => {
    const { application, audit } = fixture();

    const listed = await application.listSectionTypes(principal);
    const hero = listed.result.sections.find(
      ({ sectionType }) => sectionType === "hero",
    )!;
    expect(hero.label).toBe("Hero");
    expect(hero.variants.map(({ value }) => value)).toEqual([
      "editorial",
      "focused",
    ]);
    // A field the Site Definition protects, such as the hero's buttons, is
    // left out, because an edit to it is always refused.
    expect(hero.fields.map(({ name }) => name)).toEqual([
      "eyebrow",
      "title",
      "summary",
    ]);
    // The call-to-action body is the one rich-text field a section carries.
    const callToAction = listed.result.sections.find(
      ({ sectionType }) => sectionType === "callToAction",
    )!;
    expect(
      callToAction.fields.find(({ name }) => name === "body")!.format,
    ).toBe("richText");
    // Each field names the path `foundry.content.patch` accepts for it. A
    // built-in section keeps its text at `<sectionId>.<name>`.
    expect(hero.fields.map(({ path }) => path)).toEqual([
      "<sectionId>.eyebrow",
      "<sectionId>.title",
      "<sectionId>.summary",
    ]);
    // A registered section keeps its text under `props`. Its protected form
    // id is not text an agent may write, so it is not listed.
    const contactForm = listed.result.sections.find(
      ({ sectionType }) => sectionType === "contactForm",
    )!;
    expect(contactForm.fields).toEqual([
      {
        name: "title",
        label: "Heading",
        format: "plainText",
        path: "<sectionId>.props.title",
      },
      {
        name: "body",
        label: "Sentence under the heading",
        format: "plainText",
        path: "<sectionId>.props.body",
      },
      {
        name: "actionLabel",
        label: "Button label",
        format: "plainText",
        path: "<sectionId>.props.actionLabel",
      },
    ]);
    expect(audit.at(-1)?.operation).toBe("foundry.section.list");
  });

  it("conceals cross-site reads and records a safe denial", async () => {
    const { application, audit } = fixture({
      connection: activeConnection({
        siteId: createSiteId("site_other"),
      }),
    });

    await expect(application.getSite(principal)).rejects.toEqual(
      expect.objectContaining({
        code: "AUTHENTICATION_REQUIRED",
      }),
    );
    expect(audit).toEqual([
      expect.objectContaining({
        outcome: "denied",
        reason: "AUTHENTICATION_REQUIRED",
        siteId,
      }),
    ]);
    expect(JSON.stringify(audit)).not.toContain("site_other");
  });

  it("reloads connection state on every command so revocation is immediate", async () => {
    let calls = 0;
    const connectionSequence = [
      activeConnection(),
      activeConnection({ status: "revoked" }),
    ];
    const { application } = fixture({
      onFind: () => {
        calls += 1;
      },
      resolveConnection: () => connectionSequence.shift() ?? null,
    });

    await expect(application.getSite(principal)).resolves.toBeDefined();
    await expect(application.getContentSchema(principal)).rejects.toBeInstanceOf(
      McpReadError,
    );
    expect(calls).toBe(2);
  });

  it("generates every non-empty identity and grant mismatch combination across read commands", async () => {
    type ReadApplication = ReturnType<typeof fixture>["application"];
    const commands = [
      (app: ReadApplication, actor = principal) => app.getSite(actor),
      (app: ReadApplication, actor = principal) =>
        app.getContentSchema(actor),
      (app: ReadApplication, actor = principal) =>
        app.getDesignSchema(actor),
      (app: ReadApplication, actor = principal) =>
        app.listContent(actor, { kind: null, limit: 1, cursor: null }),
      (app: ReadApplication, actor = principal) =>
        app.getContent(actor, {
          kind: "page",
          contentId: homePage(referenceSiteDefinition).id,
        }),
    ];
    const dimensions: ReadonlyArray<Partial<McpConnectionGrant>> = [
      { actorId: "actor-pairwise-other" },
      { connectionId: "connection-pairwise-other" },
      { clientId: "https://other.example/client.json" },
      { siteId: createSiteId("site_pairwise_other") },
      { scopes: [] },
      { status: "revoked" },
    ];
    const mismatches = Array.from(
      { length: 2 ** dimensions.length - 1 },
      (_, index) => index + 1,
    ).map((mask) =>
      Object.assign(
        {},
        ...dimensions.filter((_, index) => (mask & (1 << index)) !== 0),
      ) as Partial<McpConnectionGrant>,
    );
    expect(mismatches).toHaveLength(63);
    for (const mismatch of mismatches) {
      for (const command of commands) {
        const { application, audit } = fixture({
          connection: activeConnection(mismatch),
        });
        await expect(command(application)).rejects.toBeInstanceOf(McpReadError);
        expect(JSON.stringify(audit)).not.toContain("pairwise_other");
      }
    }

    const { application: ownerApplication } = fixture();
    const page = await ownerApplication.listContent(principal, {
      kind: null,
      limit: 1,
      cursor: null,
    });
    const otherActor = {
      ...principal,
      connectionId: "connection-pairwise-other",
      actorId: "actor-pairwise-other",
    };
    const { application: otherApplication } = fixture({
      connection: activeConnection(otherActor),
    });
    await expect(
      otherApplication.listContent(otherActor, {
        kind: null,
        limit: 1,
        cursor: page.result.nextCursor,
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_FAILED" });

    for (const revokeAt of commands.keys()) {
      let call = 0;
      const { application } = fixture({
        resolveConnection: () =>
          activeConnection({
            status: call++ < revokeAt ? "active" : "revoked",
          }),
      });
      for (const [index, command] of commands.entries()) {
        if (index < revokeAt) {
          await expect(command(application)).resolves.toBeDefined();
        } else {
          await expect(command(application)).rejects.toBeInstanceOf(
            McpReadError,
          );
        }
      }
    }
  });

  it("resolves overlapping two-site content and cursors without cross-site canary leakage", async () => {
    function twoSiteApplication(
      definition: SiteDefinition,
      actor: McpConnectionGrant,
      audit: McpReadAuditEvent[],
    ) {
      return createMcpReadApplication({
        site: createSiteApplication({
          siteId: definition.site.id,
          publishedSites: createInMemoryPublishedSiteRepository([
            createPublishedSiteBundle(definitionWithPost),
            createPublishedSiteBundle(secondSiteDefinition),
          ]),
        }),
        siteMetadata: {
          canonicalUrl: `https://${definition.site.id}.example`,
          locale: "en-CA",
          timeZone: "America/Vancouver",
          async getLiveRelease() {
            return null;
          },
        },
        connections: {
          async findCurrentConnection() {
            return actor;
          },
          async recordInvocation(event) {
            audit.push(event);
          },
        },
        cursors: {
          async encode(binding) {
            return btoa(JSON.stringify(binding));
          },
          async decode(cursor) {
            return JSON.parse(atob(cursor));
          },
        },
        createInvocationId: () => `invocation-${definition.site.id}`,
        now: () => "2026-07-29T18:00:00.000Z",
      });
    }

    const firstActor = activeConnection();
    const secondActor = activeConnection({
      connectionId: "connection-pairwise-second",
      actorId: "actor-pairwise-second",
      siteId: secondSiteId,
    });
    const firstAudit: McpReadAuditEvent[] = [];
    const secondAudit: McpReadAuditEvent[] = [];
    const first = twoSiteApplication(definitionWithPost, firstActor, firstAudit);
    const second = twoSiteApplication(
      secondSiteDefinition,
      secondActor,
      secondAudit,
    );
    const secondPage = await second.getContent(secondActor, {
      kind: "page",
      contentId: homePage(secondSiteDefinition).id,
    });
    const firstPageById = await first.getContent(firstActor, {
      kind: "page",
      contentId: homePage(definitionWithPost).id,
    });
    expect(secondPage.result.contentId).toBe(firstPageById.result.contentId);
    expect(JSON.stringify(secondPage)).toContain("SECOND-SITE-PRIVATE-CANARY");
    expect(JSON.stringify(firstPageById)).not.toContain(
      "SECOND-SITE-PRIVATE-CANARY",
    );
    const sharedPostId = definitionWithPost.blog.posts[0]!.id;
    const [firstPost, secondPost] = await Promise.all([
      first.getContent(firstActor, { kind: "post", contentId: sharedPostId }),
      second.getContent(secondActor, { kind: "post", contentId: sharedPostId }),
    ]);
    expect(JSON.stringify(firstPost)).not.toContain(
      "SECOND-SITE-PRIVATE-CANARY",
    );
    expect(JSON.stringify(secondPost)).toContain(
      "SECOND-SITE-PRIVATE-CANARY",
    );
    const firstPage = await first.listContent(firstActor, {
      kind: null,
      limit: 1,
      cursor: null,
    });
    await expect(
      second.listContent(secondActor, {
        kind: null,
        limit: 1,
        cursor: firstPage.result.nextCursor,
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
    expect(JSON.stringify(secondAudit)).not.toMatch(
      /page_home|SECOND-SITE-PRIVATE-CANARY/iu,
    );
  });

  it.each([
    ["wildcard scope", activeConnection({ scopes: ["*"] })],
    ["human role confusion", activeConnection({ actorId: "membership-owner" })],
    [
      "client confusion",
      activeConnection({ clientId: "https://different.example/client.json" }),
    ],
  ])("fails closed on %s", async (_label, connection) => {
    const { application } = fixture({ connection });
    await expect(application.getSite(principal)).rejects.toEqual(
      expect.objectContaining({
        code: "AUTHENTICATION_REQUIRED",
      }),
    );
  });

  it("requires site.read on both the presented principal and current connection", async () => {
    const { application } = fixture();
    await expect(
      application.getSite({ ...principal, scopes: [] }),
    ).rejects.toEqual(
      expect.objectContaining({
        code: "AUTHENTICATION_REQUIRED",
      }),
    );
  });

  it("audits every scope evaluated by a denial discovered during execution", async () => {
    const { application, audit } = fixture({
      connection: activeConnection({
        scopes: ["site.read", "content.draft", "design.draft"],
      }),
    });
    const mixedPrincipal = {
      ...principal,
      scopes: ["site.read", "design.draft"],
    };

    await expect(
      application.executeScoped({
        principal: mixedPrincipal,
        operation: "foundry.preview.prepare",
        auditInput: { workspaceId: "workspace_mixed" },
        requiredScopes: ["design.draft"],
        context: {
          throwIfExpired() {},
          interruption: () => null,
          run: (operation) => operation(),
          finishDurably: (operation) => operation(),
        },
        changesStoredData: false,
        async run() {
          throw new McpReadError(
            "INSUFFICIENT_SCOPE",
            "The preview includes content and design changes.",
            { requiredScopes: ["content.draft", "design.draft"] },
          );
        },
      }),
    ).rejects.toMatchObject({
      code: "INSUFFICIENT_SCOPE",
      requiredScopes: ["content.draft", "design.draft"],
    });
    expect(audit).toEqual([
      expect.objectContaining({
        outcome: "denied",
        scopesEvaluated: ["content.draft", "design.draft"],
      }),
    ]);
  });

  it("joins every dynamically evaluated scope into terminal mutation failures", async () => {
    const { application } = fixture({
      connection: activeConnection({
        scopes: ["site.read", "content.draft", "design.draft"],
      }),
    });
    const recordJoinedFailure = vi.fn(async () => {});

    await expect(
      application.executeScoped({
        principal: {
          ...principal,
          scopes: ["site.read", "content.draft", "design.draft"],
        },
        operation: "foundry.preview.prepare",
        auditInput: { idempotencyKey: "drift-key" },
        requiredScopes: ["design.draft"],
        context: {
          throwIfExpired() {},
          interruption: () => null,
          run: (operation) => operation(),
          finishDurably: (operation) => operation(),
        },
        joinedAudit: true,
        recordJoinedFailure,
        async run() {
          throw new McpReadError(
            "VALIDATION_FAILED",
            "The preview revision no longer matches the current deployment.",
            { requiredScopes: ["content.draft", "design.draft"] },
          );
        },
      }),
    ).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
      requiredScopes: [],
      auditRecorded: true,
    });
    expect(recordJoinedFailure).toHaveBeenCalledWith(
      expect.objectContaining({
        scopesEvaluated: ["content.draft", "design.draft"],
      }),
      expect.objectContaining({
        code: "VALIDATION_FAILED",
      }),
    );
  });

  it("uses the joined mutation recorder when current scope is lost after admission", async () => {
    const { application, audit } = fixture({
      connection: activeConnection({
        scopes: ["site.read", "content.draft", "publication.publish"],
      }),
    });
    const recordJoinedFailure = vi.fn(async () => {});

    await expect(
      application.executeScoped({
        principal: {
          ...principal,
          scopes: ["site.read", "content.draft", "publication.publish"],
        },
        operation: "foundry.publication.request",
        auditInput: { idempotencyKey: "scope-loss-after-admission" },
        requiredScopes: ["publication.publish"],
        context: {
          throwIfExpired() {},
          interruption: () => null,
          run: (operation) => operation(),
          finishDurably: (operation) => operation(),
        },
        joinedAudit: true,
        recordJoinedFailure,
        async run() {
          throw new McpReadError(
            "INSUFFICIENT_SCOPE",
            "The current grant changed before the durable publication claim.",
            {
              requiredScopes: [
                "publication.publish",
                "content.draft",
              ],
            },
          );
        },
      }),
    ).rejects.toMatchObject({
      code: "INSUFFICIENT_SCOPE",
      requiredScopes: ["publication.publish", "content.draft"],
      auditRecorded: true,
    });
    expect(recordJoinedFailure).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: "foundry.publication.request",
        scopesEvaluated: ["publication.publish", "content.draft"],
        // The row records this denial and its safe error code, rather than
        // inheriting the allowed outcome of the admission check it derives from.
        outcome: "denied",
        reason: "INSUFFICIENT_SCOPE",
      }),
      expect.objectContaining({ code: "INSUFFICIENT_SCOPE" }),
    );
    expect(audit).toEqual([]);
  });

  it("maps a stale stored revision to a replayable terminal mutation error", async () => {
    const { application } = fixture();
    const recordJoinedFailure = vi.fn(async () => {});

    await expect(
      application.executeScoped({
        principal,
        operation: "foundry.content.patch",
        auditInput: { idempotencyKey: "stale-key" },
        requiredScopes: ["site.read"],
        context: {
          throwIfExpired() {},
          interruption: () => null,
          run: (operation) => operation(),
          finishDurably: (operation) => operation(),
        },
        joinedAudit: true,
        recordJoinedFailure,
        async run() {
          throw new ContentRevisionStaleError(4);
        },
      }),
    ).rejects.toMatchObject({
      code: "STALE_REVISION",
      // The draft started from an older published site (#382).
      reason: "draft_base_outdated",
      message:
        "The site changed since this draft started. Open a new draft with foundry.workspace.open and make the change there.",
      latestRevision: 4,
      replayed: false,
      auditRecorded: true,
    });
    expect(recordJoinedFailure).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: "foundry.content.patch",
      }),
      expect.objectContaining({
        code: "STALE_REVISION",
        reason: "draft_base_outdated",
        latestRevision: 4,
      }),
    );
  });

  it("returns the authoritative joined failure when a terminal mutation loses an idempotency race", async () => {
    const { application, audit } = fixture();
    const recordJoinedFailure = vi.fn(async () =>
      new McpReadError(
        "IDEMPOTENCY_KEY_REUSED",
        "The idempotency key was already used for different input.",
        {
          observedAt: "2026-07-29T18:10:00.000Z",
          replayed: true,
          auditRecorded: true,
        },
      )
    );

    await expect(
      application.executeScoped({
        principal,
        operation: "foundry.content.patch",
        auditInput: { idempotencyKey: "raced-terminal-key" },
        requiredScopes: ["site.read"],
        context: {
          throwIfExpired() {},
          interruption: () => null,
          run: (operation) => operation(),
          finishDurably: (operation) => operation(),
        },
        joinedAudit: true,
        recordJoinedFailure,
        async run() {
          throw new McpReadError(
            "VALIDATION_FAILED",
            "The losing local failure must not escape.",
          );
        },
      }),
    ).rejects.toMatchObject({
      code: "IDEMPOTENCY_KEY_REUSED",
      message:
        "The idempotency key was already used for different input.",
      observedAt: "2026-07-29T18:10:00.000Z",
      replayed: true,
      auditRecorded: true,
    });
    expect(audit).toEqual([]);
  });
});

/**
 * Issue #298: the read tools report the site's languages, and each read can
 * take one language and return that language view with the count of texts
 * the language still needs.
 */
describe("MCP reads in one language", () => {
  // Two languages. The second page is shown in English only. The home page
  // has one French text that is up to date and one that is out of date, and
  // the post has none.
  const twoLanguages = (() => {
    let definition: SiteDefinition = {
      ...twoPageDefinition,
      site: {
        ...twoPageDefinition.site,
        languages: {
          default: "en",
          available: ["en", "fr"],
          addressMode: "prefixed",
        },
      },
      pages: twoPageDefinition.pages.map((page) =>
        page.id === secondPageId ? { ...page, languages: ["en"] } : page,
      ),
    };
    definition = setTranslation(
      definition,
      "fr",
      `${siteId}.name`,
      "Le site de référence",
    );
    definition = setTranslation(definition, "fr", "section_hero.title", "Bonjour");
    definition = setTranslation(
      definition,
      "fr",
      "section_hero.summary",
      "Ancien texte",
    );
    const changed = updateEditableSiteField(definition, {
      path: "section_hero.summary",
      value: "New English text",
    });
    if (changed === null) throw new Error("no hero summary");
    return changed;
  })();
  const homeId = homePage(twoLanguages).id;
  const postId = twoLanguages.blog.posts[0]!.id;
  // A page counts what the page editor counts for it: its own texts and the
  // texts of the whole site (#300 took post texts out). A post counts its own
  // texts.
  const counts = (kind: "page" | "post", contentId: string) => {
    const pagePaths = new Set(editorPageFieldPaths(twoLanguages, contentId));
    const work = translationWork(twoLanguages, "fr").filter(({ owner, path }) =>
      kind === "page"
        ? pagePaths.has(path)
        : owner.kind === "post" && owner.postId === contentId,
    );
    return {
      missing: work.filter(({ status }) => status === "missing").length,
      outOfDate: work.filter(({ status }) => status === "outOfDate").length,
    };
  };

  it("reports the site's languages, and keeps the locale for older clients", async () => {
    const { application } = fixture({ definition: twoLanguages });

    const site = await application.getSite(principal);

    expect(site.result).toEqual(
      expect.objectContaining({
        locale: "en-CA",
        displayName: twoLanguages.site.name,
        languages: ["en", "fr"],
        defaultLanguage: "en",
        addressMode: "prefixed",
      }),
    );
    expect(site.result).not.toHaveProperty("translationCounts");
  });

  it("reports the default language as the locale when the installation locale names another language", async () => {
    const french: SiteDefinition = {
      ...twoPageDefinition,
      site: {
        ...twoPageDefinition.site,
        languages: { default: "fr", available: ["fr"], addressMode: "single" },
      },
    };
    const { application } = fixture({ definition: french });

    const site = await application.getSite(principal);

    // The installation locale is en-CA, which is not French, so an older
    // client that reads `locale` is told the site's own default.
    expect(site.result).toEqual(
      expect.objectContaining({ locale: "fr", defaultLanguage: "fr" }),
    );
  });

  it.each([
    ["en", "en-CA", "en-CA"],
    ["en", "en", "en"],
    ["en", "fr", "en"],
    ["en", "fr-CA", "en"],
    ["en", "en-@@@", "en"],
    ["en", "", "en"],
    ["fr", "fr-CA", "fr-CA"],
    ["fr", "fr", "fr"],
    ["fr", "en-CA", "fr"],
  ])(
    "reports the locale for default %s with the installation locale %j as %s",
    async (defaultLanguage, installed, expected) => {
      const definition: SiteDefinition = {
        ...twoPageDefinition,
        site: {
          ...twoPageDefinition.site,
          languages: {
            default: defaultLanguage,
            available: [defaultLanguage],
            addressMode: "single",
          },
        },
      };
      const { application } = fixture({ definition, locale: installed });

      const site = await application.getSite(principal);

      expect(site.result).toEqual(
        expect.objectContaining({ locale: expected }),
      );
    },
  );

  it("reads the site in French with the counts of every page and post", async () => {
    const { application } = fixture({ definition: twoLanguages });

    const site = await application.getSite(principal, { language: "fr" });

    expect(counts("page", homeId).outOfDate).toBe(1);
    expect(counts("page", homeId).missing).toBeGreaterThan(0);
    expect(site.result).toEqual(
      expect.objectContaining({
        language: "fr",
        displayName: "Le site de référence",
        translationCounts: [
          { kind: "page", contentId: homeId, ...counts("page", homeId) },
          { kind: "post", contentId: postId, ...counts("post", postId) },
        ],
      }),
    );
  });

  it("lists only the content shown in French, with its French title and counts", async () => {
    const { application } = fixture({ definition: twoLanguages });

    const listed = await application.listContent(principal, {
      kind: null,
      limit: 100,
      cursor: null,
      language: "fr",
    });

    expect(
      listed.result.items.map(({ kind, contentId, translations }) => ({
        kind,
        contentId,
        translations,
      })),
    ).toEqual([
      { kind: "page", contentId: homeId, translations: counts("page", homeId) },
      { kind: "post", contentId: postId, translations: counts("post", postId) },
    ]);
    const english = await application.listContent(principal, {
      kind: null,
      limit: 100,
      cursor: null,
    });
    expect(english.result.items).toHaveLength(3);
    expect(english.result.items[0]).not.toHaveProperty("translations");
  });

  it("binds a page cursor to its language", async () => {
    const { application } = fixture({ definition: twoLanguages });

    const first = await application.listContent(principal, {
      kind: null,
      limit: 1,
      cursor: null,
      language: "fr",
    });
    await expect(
      application.listContent(principal, {
        kind: null,
        limit: 1,
        cursor: first.result.nextCursor,
      }),
    ).rejects.toEqual(expect.objectContaining({ code: "VALIDATION_FAILED" }));
  });

  it("reads one page in French, and does not find a page not shown in French", async () => {
    const { application } = fixture({ definition: twoLanguages });

    const home = await application.getContent(principal, {
      kind: "page",
      contentId: homeId,
      language: "fr",
    });

    expect(home.result.document).toEqual(
      homePage(languageView(twoLanguages, "fr").definition),
    );
    expect(home.result.translations).toEqual(counts("page", homeId));
    await expect(
      application.getContent(principal, {
        kind: "page",
        contentId: secondPageId,
        language: "fr",
      }),
    ).rejects.toEqual(expect.objectContaining({ code: "OBJECT_NOT_FOUND" }));
  });

  it("refuses a language the site does not have, with a named reason", async () => {
    const { application } = fixture({ definition: twoLanguages });

    for (const read of [
      () => application.getSite(principal, { language: "de" }),
      () =>
        application.listContent(principal, {
          kind: null,
          limit: 1,
          cursor: null,
          language: "de",
        }),
      () =>
        application.getContent(principal, {
          kind: "page",
          contentId: homeId,
          language: "de",
        }),
    ]) {
      await expect(read()).rejects.toEqual(
        expect.objectContaining({
          code: "VALIDATION_FAILED",
          reason: "language_not_on_site",
        }),
      );
    }
  });
});

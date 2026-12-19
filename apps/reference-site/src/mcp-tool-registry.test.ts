import { describe, expect, it, vi } from "vitest";
import Ajv2020 from "ajv/dist/2020.js";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  registerSchema,
  unregisterSchema,
  validate as validateIndependentSchema,
  type SchemaObject,
} from "@hyperjump/json-schema/draft-2020-12";

import {
  createInMemoryPublishedSiteRepository,
  createMcpReadApplication,
  createPublishedSiteBundle,
  createSiteApplication,
  mcpAnalyticsReadScope,
  mcpCampaignDraftScope,
  mcpCampaignTestScope,
  mcpContentDraftScope,
  mcpDesignDraftScope,
  mcpInitialScope,
  mcpMediaUploadMaxByteLength,
  mcpPublicationPublishScope,
  mcpPublicationScheduleScope,
  type McpConnectionPrincipal,
  type McpReadAuditEvent,
} from "@humber-foundry/application";
import { homePage, referenceSiteDefinition } from "@humber-foundry/site-definition";

import { installedPageComponentRegistry } from "../foundry/page-components";
import { mcpToolInputValidators } from "./mcp-tool-input-validators.mjs";
import {
  createMcpToolRegistry,
  mcpToolInputSchemas,
  type McpReadApplication,
} from "./mcp-tool-registry";

function principal(scopes: ReadonlyArray<string>): McpConnectionPrincipal {
  return {
    connectionId: "connection-registry",
    actorId: "actor-registry",
    clientId: "https://client.example/mcp.json",
    siteId: referenceSiteDefinition.site.id,
    scopes,
  };
}

function registry() {
  const application = {
    openWorkspace() {},
    requestPublication() {},
    createBlogPost() {},
    archiveBlogPost() {},
  } as unknown as McpReadApplication;
  return createMcpToolRegistry(application);
}

function names(scopes: ReadonlyArray<string>) {
  return registry()
    .list(principal(scopes))
    .map(({ name }) => name);
}

function schemaPropertyNames(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(schemaPropertyNames);
  if (typeof value !== "object" || value === null) return [];
  return Object.entries(value).flatMap(([key, child]) => [
    key,
    ...schemaPropertyNames(child),
  ]);
}

type JsonSchema = Readonly<Record<string, unknown>>;

function schemaExample(schema: JsonSchema): unknown {
  if (Object.hasOwn(schema, "const")) return schema.const;
  if (Array.isArray(schema.enum)) return schema.enum[0];
  if (Array.isArray(schema.oneOf))
    return schemaExample(schema.oneOf[0] as JsonSchema);
  if (Array.isArray(schema.anyOf))
    return schemaExample(schema.anyOf[0] as JsonSchema);
  const type = Array.isArray(schema.type) ? schema.type[0] : schema.type;
  if (type === "null") return null;
  if (type === "boolean") return true;
  if (type === "integer" || type === "number")
    return typeof schema.minimum === "number" ? schema.minimum : 0;
  if (type === "array") {
    const minimum = typeof schema.minItems === "number" ? schema.minItems : 0;
    return Array.from({ length: minimum }, () =>
      schemaExample((schema.items ?? {}) as JsonSchema),
    );
  }
  if (type === "object" || schema.properties !== undefined) {
    const properties = (schema.properties ?? {}) as Record<string, JsonSchema>;
    const required = Array.isArray(schema.required) ? schema.required : [];
    return Object.fromEntries(
      required.map((key) => [key, schemaExample(properties[String(key)] ?? {})]),
    );
  }
  if (type === "string") {
    const pattern = typeof schema.pattern === "string" ? schema.pattern : "";
    if (pattern.includes("git:"))
      return `git:${"a".repeat(40)}@content:${"b".repeat(64)}`;
    if (pattern.includes("schedule_"))
      return "schedule_0123abcd-4567-89ab-cdef-0123456789ab";
    if (pattern.includes("publish_")) return `publish_${"a".repeat(32)}`;
    if (pattern.includes("approval_")) return `approval_${"a".repeat(32)}`;
    if (pattern.includes("workspace_")) return "workspace_conformance";
    if (pattern.includes("site_")) return "site_conformance";
    if (pattern.includes("campaign_")) return `campaign_${"a".repeat(32)}`;
    if (pattern.includes("/api/media/")) return "/api/media/asset_conformance";
    if (pattern.includes("asset_")) return "asset_conformance";
    if (pattern.includes("occurrence_")) return "occurrence_home_hero";
    // A site language as a BCP 47 tag (issue #298).
    if (pattern.startsWith("^[a-z]{2,3}")) return "en";
    if (pattern.includes("[0-9a-f]{8}") && pattern.includes("[0-9a-f]{12}"))
      return "11111111-1111-4111-8111-111111111111";
    if (pattern.includes("[0-9a-f]{64}")) return "a".repeat(64);
    if (pattern.includes("[0-9a-f]{40}")) return "a".repeat(40);
    if (pattern.includes("\\d{4}-\\d{2}-\\d{2}T"))
      return "2026-08-07T12:00:00Z";
    if (pattern.includes("\\d{4}-\\d{2}-\\d{2}")) return "2026-08-07";
    if (schema.format === "date-time") return "2026-08-07T12:00:00.000Z";
    if (schema.format === "uri" || schema.format === "uri-reference")
      return "https://example.invalid/resource";
    if (schema.format === "uuid")
      return "11111111-1111-4111-8111-111111111111";
    return "x".repeat(
      Math.max(1, typeof schema.minLength === "number" ? schema.minLength : 1),
    );
  }
  return null;
}

describe("MCP draft tool registry", () => {
  it("advertises only the publication tools granted to the connection", () => {
    expect(names([mcpInitialScope, mcpPublicationPublishScope])).toEqual([
      "foundry.site.get",
      "foundry.content.list",
      "foundry.content.get",
      "foundry.section.list",
      "foundry.publication.request",
      "foundry.publication.status",
    ]);
    expect(names([mcpInitialScope, mcpPublicationScheduleScope])).toEqual([
      "foundry.site.get",
      "foundry.content.list",
      "foundry.content.get",
      "foundry.section.list",
      "foundry.blog.schedule_request",
      "foundry.publication.schedule",
      "foundry.publication.status",
      "foundry.publication.cancel",
    ]);
  });

  it("rejects a malformed publication or schedule identifier at the schema", () => {
    const tools = registry().list(
      principal([
        mcpInitialScope,
        mcpPublicationScheduleScope,
        mcpPublicationPublishScope,
      ]),
    );
    const validator = new Ajv2020({
      strict: false,
      formats: { uuid: true, "date-time": true, "uri-reference": true },
    });
    const schemaFor = (name: string) => {
      const tool = tools.find((candidate) => candidate.name === name);
      if (tool === undefined) throw new Error(`missing tool ${name}`);
      return validator.compile(tool.inputSchema);
    };
    const status = schemaFor("foundry.publication.status");
    const cancel = schemaFor("foundry.publication.cancel");
    const workspaceId = "workspace_registry";
    const scheduleId = "schedule_0123abcd-4567-89ab-cdef-0123456789ab";
    const publicationId = `publish_${"a".repeat(32)}`;
    const idempotencyKey = "11111111-1111-4111-8111-111111111111";

    // Well-formed identifiers of either kind are accepted.
    expect(
      status({ workspaceId, revision: 1, operationId: publicationId }),
    ).toBe(true);
    expect(status({ workspaceId, revision: 1, operationId: scheduleId })).toBe(
      true,
    );
    // A malformed identifier is a terminal schema rejection, so it never
    // reaches an identifier constructor whose failure would surface as a
    // retryable error.
    for (const operationId of [
      "publish_!",
      "publish_short",
      `publish_${"A".repeat(32)}`,
      "schedule_not-a-uuid",
      "../publish_etc",
    ]) {
      expect(status({ workspaceId, revision: 1, operationId })).toBe(false);
    }
    // A publication instant must be the UTC form the scheduler resolves, so a
    // schema-valid offset form cannot pass here and be refused deeper.
    const schedule = schemaFor("foundry.publication.schedule");
    const scheduleInput = {
      workspaceId,
      revision: 1,
      approvalId: `approval_${"b".repeat(32)}`,
      reportingTimeZone: "America/Vancouver",
      idempotencyKey,
    };
    expect(
      schedule({ ...scheduleInput, publishAt: "2026-11-01T08:00:00Z" }),
    ).toBe(true);
    expect(
      schedule({ ...scheduleInput, publishAt: "2026-11-01T08:00:00.000Z" }),
    ).toBe(true);
    for (const publishAt of [
      "2026-11-01T08:00:00+00:00",
      "2026-11-01T08:00:00",
      "2026-11-01T08:00:00.1Z",
      "2026-11-01 08:00:00Z",
    ]) {
      expect(schedule({ ...scheduleInput, publishAt })).toBe(false);
    }
    // Cancellation names a schedule, never a publication.
    expect(
      cancel({ workspaceId, revision: 1, scheduleId, idempotencyKey }),
    ).toBe(true);
    expect(
      cancel({
        workspaceId,
        revision: 1,
        scheduleId: publicationId,
        idempotencyKey,
      }),
    ).toBe(false);
  });

  it("publishes exact revision and approval inputs without a campaign scheduling path", () => {
    const tools = registry().list(
      principal([
        mcpInitialScope,
        mcpPublicationScheduleScope,
        mcpPublicationPublishScope,
      ]),
    );
    const publicationTools = tools.filter(({ name }) =>
      name.startsWith("foundry.publication."),
    );
    const validator = new Ajv2020({
      strict: false,
      formats: {
        uuid: true,
        "date-time": true,
        "uri-reference": true,
      },
    });
    expect(publicationTools.map(({ name }) => name)).toEqual([
      "foundry.publication.request",
      "foundry.publication.schedule",
      "foundry.publication.status",
      "foundry.publication.cancel",
    ]);
    for (const tool of publicationTools) {
      expect(() => validator.compile(tool.inputSchema)).not.toThrow();
      expect(() => validator.compile(tool.outputSchema)).not.toThrow();
      expect(schemaPropertyNames(tool.inputSchema)).not.toEqual(
        expect.arrayContaining([
          "campaignId",
          "recipient",
          "segment",
          "postId",
          "approved",
        ]),
      );
    }
    expect(
      publicationTools
        .filter(({ annotations }) => annotations.readOnlyHint === false)
        .every(({ annotations }) => annotations.openWorldHint === true),
    ).toBe(true);
  });

  it("omits mutation tools until the matching Owner-granted scope exists", () => {
    expect(names([mcpInitialScope])).toEqual([
      "foundry.site.get",
      "foundry.content.list",
      "foundry.content.get",
      "foundry.section.list",
    ]);
    expect(names([mcpInitialScope, mcpContentDraftScope])).toEqual([
      "foundry.site.get",
      "foundry.content.list",
      "foundry.content.get",
      "foundry.workspace.open",
      "foundry.workspace.get",
      "foundry.translation.list",
      "foundry.content.patch",
      "foundry.page.create",
      "foundry.page.rename",
      "foundry.page.duplicate",
      "foundry.page.delete",
      "foundry.page.restructure",
      "foundry.section.list",
      "foundry.media.list",
      "foundry.media.upload",
      "foundry.media.place",
      "foundry.blog.create",
      "foundry.blog.update",
      "foundry.blog.archive",
      "foundry.blog.restore",
      "foundry.preview.prepare",
    ]);
    expect(names([mcpInitialScope, mcpDesignDraftScope])).toEqual([
      "foundry.site.get",
      "foundry.content.list",
      "foundry.content.get",
      "foundry.workspace.open",
      "foundry.workspace.get",
      "foundry.section.list",
      "foundry.design.patch",
      "foundry.preview.prepare",
    ]);
  });

  it("publishes closed typed schemas without site, file, code or approval-creation inputs", () => {
    const tools = registry().list(
      principal([mcpInitialScope, mcpContentDraftScope, mcpDesignDraftScope]),
    );
    const mutationTools = tools.filter(
      ({ annotations }) => annotations.readOnlyHint === false,
    );
    const validator = new Ajv2020({
      strict: false,
      validateFormats: false,
    });
    expect(mutationTools.map(({ name }) => name)).not.toEqual(
      expect.arrayContaining([
        expect.stringMatching(/approv|file|code|html|css|javascript/iu),
      ]),
    );
    for (const tool of mutationTools) {
      expect(() => validator.compile(tool.inputSchema)).not.toThrow();
      expect(() => validator.compile(tool.outputSchema)).not.toThrow();
      expect(tool.inputSchema).toMatchObject({
        type: "object",
        additionalProperties: false,
      });
      const properties = schemaPropertyNames(tool.inputSchema);
      expect(properties).not.toEqual(
        expect.arrayContaining([
          "siteId",
          "path",
          "file",
          "code",
          "html",
          "css",
          "javascript",
          "approvalId",
          "approved",
        ]),
      );
      if (tool.annotations.readOnlyHint === false) {
        expect(properties).toContain("idempotencyKey");
        // A tool that writes a draft revision has to carry the revision the
        // agent read before it decided. The one exception is a blog command
        // that acts on the collection rather than the draft: it names the
        // post it acts on, names no workspace, and has no revision to
        // carry. See ADR-0036.
        const collectionCommands = [
          "foundry.blog.archive",
          "foundry.blog.restore",
          "foundry.blog.schedule_request",
        ];
        if (collectionCommands.includes(tool.name)) {
          expect(properties).toContain("postId");
          expect(properties).not.toContain("workspaceId");
        } else if (tool.name === "foundry.campaign.schedule_request") {
          // Asking for a send time names the campaign it asks about. It
          // writes no draft revision, so it names no workspace and carries
          // no revision. See ADR-0039.
          expect(properties).toContain("campaignId");
          expect(properties).not.toContain("workspaceId");
          expect(properties).not.toContain("expectedRevision");
        } else if (tool.name === "foundry.media.upload") {
          // Adding a photo to the media library writes no draft revision, so
          // it names no workspace and carries no revision. See ADR-0037.
          expect(properties).toContain("bytesBase64");
          expect(properties).not.toContain("workspaceId");
          expect(properties).not.toContain("expectedRevision");
        } else {
          expect(properties).toContain("expectedRevision");
        }
      }
    }
    expect(
      mutationTools.find(({ name }) => name === "foundry.workspace.open")
        ?.annotations.destructiveHint,
    ).toBe(false);
    expect(
      mutationTools.find(({ name }) => name === "foundry.preview.prepare")
        ?.annotations.destructiveHint,
    ).toBe(false);
    expect(
      mutationTools.find(({ name }) => name === "foundry.content.patch")
        ?.annotations.destructiveHint,
    ).toBe(true);
  });

  it("accepts a field path the installed definition never held", () => {
    const contentPatch = registry()
      .list(principal([mcpInitialScope, mcpContentDraftScope]))
      .find(({ name }) => name === "foundry.content.patch")!;
    const validate = new Ajv2020({
      strict: false,
      formats: { uuid: true },
    }).compile(contentPatch.inputSchema);
    const common = {
      workspaceId: "workspace_draft_fields",
      expectedRevision: 0,
      idempotencyKey: "11111111-1111-4111-8111-111111111111",
    };
    const operation = (field: string) => ({
      ...common,
      operations: [{ op: "set", field, value: "A new page's own words." }],
    });

    // A page an agent made in the draft carries its own field paths. The
    // installed definition knows nothing about them, and the draft decides.
    expect(
      validate(operation("page_0123456789abcdef0123.seo.description")),
    ).toBe(true);
    expect(
      validate(operation(`${referenceSiteDefinition.site.id}.name`)),
    ).toBe(true);
    for (const field of [
      "",
      "Page_home.title",
      "page_home..title",
      "page_home.title ",
      "../secrets",
      "page_home.title; drop",
    ]) {
      expect(validate(operation(field)), field).toBe(false);
    }
  });

  it("takes only a draft, a revision, a key and the page a lifecycle tool acts on", () => {
    const tools = registry().list(
      principal([mcpInitialScope, mcpContentDraftScope]),
    );
    const pageTools = tools.filter(({ name }) =>
      name.startsWith("foundry.page."),
    );
    expect(pageTools.map(({ name }) => name)).toEqual([
      "foundry.page.create",
      "foundry.page.rename",
      "foundry.page.duplicate",
      "foundry.page.delete",
      "foundry.page.restructure",
    ]);
    // Removing a page, renaming one and restructuring one overwrite what is
    // there; adding one and copying one do not.
    expect(
      Object.fromEntries(
        pageTools.map(({ name, annotations: hints }) => [
          name,
          hints.destructiveHint,
        ]),
      ),
    ).toEqual({
      "foundry.page.create": false,
      "foundry.page.rename": true,
      "foundry.page.duplicate": false,
      "foundry.page.delete": true,
      "foundry.page.restructure": true,
    });
    for (const tool of pageTools) {
      expect(tool.annotations).toMatchObject({
        readOnlyHint: false,
        idempotentHint: true,
        openWorldHint: false,
      });
      expect(schemaPropertyNames(tool.inputSchema)).not.toEqual(
        expect.arrayContaining(["siteId", "sections", "html", "approvalId"]),
      );
    }

    const validator = new Ajv2020({ strict: false, formats: { uuid: true } });
    const create = validator.compile(
      pageTools.find(({ name }) => name === "foundry.page.create")!.inputSchema,
    );
    const common = {
      workspaceId: "workspace_page_tools",
      expectedRevision: 0,
      idempotencyKey: "11111111-1111-4111-8111-111111111111",
    };
    expect(
      create({
        ...common,
        title: "About us",
        slug: "about-us",
        startingLayout: "introduction",
      }),
    ).toBe(true);
    // Only a starting point the editor can draw is offered.
    expect(
      create({
        ...common,
        title: "About us",
        slug: "about-us",
        startingLayout: "freeform",
      }),
    ).toBe(false);
    expect(
      create({
        ...common,
        title: "About us",
        slug: "About Us",
        startingLayout: "blank",
      }),
    ).toBe(false);

    const remove = validator.compile(
      pageTools.find(({ name }) => name === "foundry.page.delete")!.inputSchema,
    );
    expect(remove({ ...common, pageId: "page_0123456789abcdef0123" })).toBe(
      true,
    );
    expect(remove({ ...common, pageId: "Page-One" })).toBe(false);
  });

  it("accepts replay-aware mutation envelopes and actionable stale errors", () => {
    const contentPatch = registry()
      .list(principal([mcpInitialScope, mcpContentDraftScope]))
      .find(({ name }) => name === "foundry.content.patch")!;
    const validate = new Ajv2020({
      strict: false,
      validateFormats: false,
    }).compile(contentPatch.outputSchema);
    expect(
      validate({
        contractVersion: "foundry.mcp.v1",
        invocationId: "invocation-replay",
        result: {
          workspaceId: "workspace_replay",
          revision: 1,
          contentHash: "a".repeat(64),
          schemaVersion: referenceSiteDefinition.schemaVersion,
          validation: { valid: true, issues: [] },
          replayed: true,
          previewArtifact: "b".repeat(64),
        },
        meta: {
          replayed: true,
          observedAt: "2026-07-29T20:00:00.000Z",
        },
      }),
    ).toBe(true);
    expect(
      validate({
        contractVersion: "foundry.mcp.v1",
        invocationId: "invocation-stale",
        error: {
          code: "STALE_REVISION",
          message: "The workspace revision changed.",
          retryable: false,
          requiredScopes: [],
          latestRevision: 4,
          conflictResource: "foundry://workspaces/workspace_replay/revisions/4",
          reason: null,
        },
        meta: {
          replayed: false,
          observedAt: "2026-07-29T20:00:00.000Z",
        },
      }),
    ).toBe(true);
  });

  it("pairs each advertised design token with only its registered values, and leaves the section pairing to the draft", () => {
    const designPatch = registry()
      .list(principal([mcpInitialScope, mcpDesignDraftScope]))
      .find(({ name }) => name === "foundry.design.patch")!;
    const validate = new Ajv2020({
      strict: false,
      formats: { uuid: true },
    }).compile(designPatch.inputSchema);
    const input = {
      workspaceId: "workspace_design_contract",
      expectedRevision: 0,
      idempotencyKey: "11111111-1111-4111-8111-111111111111",
      operations: [
        {
          op: "set_token",
          token: "typography.heading",
          value: "editorial",
        },
      ],
    };

    expect(validate(input)).toBe(true);
    expect(
      validate({
        ...input,
        operations: [
          {
            op: "set_token",
            token: "typography.heading",
            value: "moss",
          },
        ],
      }),
    ).toBe(false);
    // A word that is not a section style of any registered section is refused
    // here, before the call.
    expect(
      validate({
        ...input,
        operations: [
          {
            op: "set_variant",
            componentId: "section_hero",
            value: "enormous",
          },
        ],
      }),
    ).toBe(false);
    // So is a section reference that is not a field path.
    expect(
      validate({
        ...input,
        operations: [
          {
            op: "set_variant",
            componentId: "section_hero.",
            value: "focused",
          },
        ],
      }),
    ).toBe(false);
    // A real section style of another kind of section passes the schema and is
    // refused by the draft instead, because only the draft knows which section
    // this is. That is what lets an agent arrange a section on a page it made
    // inside the draft. See ADR-0035.
    expect(
      validate({
        ...input,
        operations: [
          {
            op: "set_variant",
            componentId: "section_hero",
            value: "cards",
          },
        ],
      }),
    ).toBe(true);
    // A section on any page but the home page is named with its page in front.
    expect(
      validate({
        ...input,
        operations: [
          {
            op: "set_variant",
            componentId: "page_0123456789abcdef0123.page_hero",
            value: "focused",
          },
        ],
      }),
    ).toBe(true);
  });

  it("authorizes hidden draft tools before reporting malformed arguments", async () => {
    const readOnlyPrincipal = principal([mcpInitialScope]);
    const activePrincipal = principal([mcpInitialScope, mcpContentDraftScope]);
    const audit: McpReadAuditEvent[] = [];
    const read = createMcpReadApplication({
      site: createSiteApplication({
        siteId: referenceSiteDefinition.site.id,
        publishedSites: createInMemoryPublishedSiteRepository([
          createPublishedSiteBundle(referenceSiteDefinition),
        ]),
      }),
      siteMetadata: {
        canonicalUrl: "https://foundry.example",
        locale: "en-CA",
        timeZone: "America/Vancouver",
        async getLiveRelease() {
          return null;
        },
      },
      connections: {
        async findCurrentConnection() {
          return { ...activePrincipal, status: "active" as const };
        },
        async recordInvocation(event) {
          audit.push(event);
        },
      },
      cursors: {
        async encode() {
          return "unused";
        },
        async decode() {
          throw new Error("unused");
        },
      },
      createInvocationId: () => "invocation-hidden-draft",
      now: () => "2026-07-29T20:00:00.000Z",
    });
    const openWorkspace = vi.fn(async () => {
      throw new Error("must_not_run");
    });
    const draftCapable = Object.assign(read, {
      openWorkspace,
    }) as McpReadApplication;
    const contentPatch = createMcpToolRegistry(draftCapable).get(
      "foundry.content.patch",
    );
    if (contentPatch === null) throw new Error("expected_content_patch");

    await expect(
      contentPatch.execute(
        readOnlyPrincipal,
        { malformed: true },
        {
          throwIfExpired() {},
          interruption: () => null,
          run: (operation) => operation(),
          finishDurably: (operation) => operation(),
        },
      ),
    ).rejects.toMatchObject({
      code: "INSUFFICIENT_SCOPE",
      requiredScopes: [mcpContentDraftScope],
    });
    expect(audit).toEqual([
      expect.objectContaining({
        operation: "foundry.content.patch",
        scopesEvaluated: [mcpContentDraftScope],
        outcome: "denied",
        reason: "INSUFFICIENT_SCOPE",
      }),
    ]);

    await expect(
      createMcpToolRegistry(draftCapable)
        .get("foundry.workspace.open")!
        .execute(
          activePrincipal,
          {
            expectedRevision: 0,
            idempotencyKey: "not-a-uuid-key-0001",
          },
          {
            throwIfExpired() {},
            interruption: () => null,
            run: (operation) => operation(),
            finishDurably: (operation) => operation(),
          },
        ),
    ).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
    expect(openWorkspace).not.toHaveBeenCalled();
  });
});

describe("MCP campaign and analytics tool registry", () => {
  function fullRegistry() {
    const application = {
      openWorkspace() {},
      requestPublication() {},
      createBlogPost() {},
      archiveBlogPost() {},
      createCampaign() {},
      editCampaign() {},
      getCampaign() {},
      requestTest() {},
      testReadiness() {},
      readAnalytics() {},
    } as unknown as McpReadApplication;
    return createMcpToolRegistry(application);
  }

  function fullNames(scopes: ReadonlyArray<string>) {
    return fullRegistry()
      .list(principal(scopes))
      .map(({ name }) => name);
  }

  it("advertises campaign drafting tools only under the draft scope", () => {
    const drafting = fullNames([mcpInitialScope, mcpCampaignDraftScope]);
    expect(drafting).toEqual(
      expect.arrayContaining([
        "foundry.campaign.create",
        "foundry.campaign.edit",
        "foundry.campaign.get",
      ]),
    );
    expect(drafting).not.toEqual(
      expect.arrayContaining([
        "foundry.campaign.request_test",
        "foundry.campaign.test_readiness",
        "foundry.analytics.read",
      ]),
    );
  });

  it("advertises test tools only under the test scope", () => {
    const testing = fullNames([mcpInitialScope, mcpCampaignTestScope]);
    expect(testing).toEqual(
      expect.arrayContaining([
        "foundry.campaign.request_test",
        "foundry.campaign.test_readiness",
      ]),
    );
    expect(testing).not.toEqual(
      expect.arrayContaining([
        "foundry.campaign.create",
        "foundry.campaign.edit",
        "foundry.campaign.get",
      ]),
    );
  });

  it("advertises the analytics view only under the analytics scope", () => {
    expect(fullNames([mcpInitialScope])).not.toContain(
      "foundry.analytics.read",
    );
    expect(fullNames([mcpInitialScope, mcpAnalyticsReadScope])).toContain(
      "foundry.analytics.read",
    );
  });

  it("exposes no bulk-send, role, credential, or recipient-selection tool", () => {
    const everyName = fullNames([
      mcpInitialScope,
      mcpContentDraftScope,
      mcpDesignDraftScope,
      mcpPublicationPublishScope,
      mcpPublicationScheduleScope,
      mcpCampaignDraftScope,
      mcpCampaignTestScope,
      mcpAnalyticsReadScope,
    ]);
    for (const name of everyName) {
      expect(name).not.toMatch(
        /bulk|subscriber|recipient|role|member|credential|secret|token|password|export/iu,
      );
    }
    // No campaign scheduling or bulk authorization path exists at all.
    expect(everyName).not.toEqual(
      expect.arrayContaining([
        "foundry.campaign.schedule",
        "foundry.campaign.authorize_bulk",
        "foundry.campaign.send_bulk",
      ]),
    );
  });

  it("reveals no person and no outside address through any photo tool", () => {
    // Issue #172 requires proof that no identity is reachable through the new
    // tools. A photo tool carries the photo and nothing about the person or
    // connection that added it, and takes no address of any kind. See
    // ADR-0037.
    const photoTools = fullRegistry()
      .list(principal([mcpInitialScope, mcpContentDraftScope]))
      .filter(({ name }) => name.startsWith("foundry.media."));
    expect(photoTools.map(({ name }) => name)).toEqual([
      "foundry.media.list",
      "foundry.media.upload",
      "foundry.media.place",
    ]);
    for (const tool of photoTools) {
      for (const schema of [tool.inputSchema, tool.outputSchema]) {
        // `$defs` is the shared Site Definition dictionary every tool output
        // carries, so only the tool's own shape is scanned here.
        const { $defs: _shared, ...own } = schema as Record<string, unknown>;
        const properties = schemaPropertyNames(own);
        for (const forbidden of [
          "createdBy",
          "actorId",
          "connectionId",
          "email",
          "address",
          "recipient",
          "recipients",
          "subscriber",
          "subscribers",
          "member",
          "owner",
          "url",
          "href",
          "src",
          "source",
          "sourceUrl",
        ]) {
          expect(properties, `${tool.name} ${forbidden}`).not.toContain(
            forbidden,
          );
        }
      }
    }
  });

  it("reveals no person and no outside address through any campaign tool", () => {
    // Issue #172 requires proof that no identity is reachable through the
    // campaign tools. A campaign tool answers with states, times and counts,
    // and takes no address of any kind. See ADR-0039.
    const campaignTools = fullRegistry()
      .list(
        principal([
          mcpInitialScope,
          mcpCampaignDraftScope,
          mcpCampaignTestScope,
          mcpPublicationScheduleScope,
        ]),
      )
      .filter(({ name }) => name.startsWith("foundry.campaign."));
    expect(campaignTools.map(({ name }) => name)).toEqual([
      "foundry.campaign.create",
      "foundry.campaign.edit",
      "foundry.campaign.get",
      "foundry.campaign.request_test",
      "foundry.campaign.test_readiness",
      "foundry.campaign.list",
      "foundry.campaign.status",
      "foundry.campaign.schedule_request",
    ]);
    for (const tool of campaignTools) {
      for (const schema of [tool.inputSchema, tool.outputSchema]) {
        // `$defs` is the shared Site Definition dictionary every tool output
        // carries, so only the tool's own shape is scanned here.
        const { $defs: _shared, ...own } = schema as Record<string, unknown>;
        const properties = schemaPropertyNames(own);
        for (const forbidden of [
          "email",
          "emailAddress",
          "address",
          "addresses",
          "recipient",
          "recipients",
          "recipientIds",
          "subscriber",
          "subscribers",
          "audience",
          "segment",
          "member",
          "members",
          "owner",
          "ownerActorId",
          "actorId",
          "createdBy",
          "connectionId",
          "to",
        ]) {
          expect(properties, `${tool.name} ${forbidden}`).not.toContain(
            forbidden,
          );
        }
      }
    }
  });

  it("answers a campaign schedule request as waiting for a person", () => {
    // An agent never sends. The one thing this tool can answer with is a
    // request a person still has to act on. See ADR-0039.
    const scheduleRequest = fullRegistry()
      .list(principal([mcpInitialScope, mcpPublicationScheduleScope]))
      .find(({ name }) => name === "foundry.campaign.schedule_request")!;
    const success = (
      scheduleRequest.outputSchema as unknown as {
        oneOf: ReadonlyArray<{
          properties: { result: { properties: { state: { const: string } } } };
        }>;
      }
    ).oneOf[0]!;
    expect(success.properties.result.properties.state.const).toBe(
      "pending_human_approval",
    );
    expect(scheduleRequest.annotations.readOnlyHint).toBe(false);
    expect(scheduleRequest.annotations.destructiveHint).toBe(false);
  });

  it("offers no campaign tool that sends to the subscriber list", () => {
    const names = fullRegistry()
      .list(
        principal([
          mcpInitialScope,
          mcpCampaignDraftScope,
          mcpCampaignTestScope,
          mcpPublicationScheduleScope,
        ]),
      )
      .map(({ name }) => name);
    for (const forbidden of [
      "foundry.campaign.send",
      "foundry.campaign.send_now",
      "foundry.campaign.schedule",
      "foundry.campaign.authorize",
      "foundry.campaign.confirm_test",
    ]) {
      expect(names).not.toContain(forbidden);
    }
  });

  it("lets a photo just over the limit reach its named refusal", () => {
    // The schema is the transport bound, not the photo rule. A photo a little
    // over 4 MiB has to reach the application, which refuses it with
    // `media_too_large` and says to send a smaller copy. See ADR-0037.
    const upload = fullRegistry()
      .list(principal([mcpInitialScope, mcpContentDraftScope]))
      .find(({ name }) => name === "foundry.media.upload")!;
    const validate = new Ajv2020({
      strict: false,
      formats: { uuid: true },
    }).compile(upload.inputSchema);
    const base64Length = (byteLength: number) =>
      Math.ceil(byteLength / 3) * 4;
    const request = (length: number) => ({
      fileName: "photo.jpg",
      bytesBase64: "A".repeat(length),
      idempotencyKey: "11111111-1111-4111-8111-111111111111",
    });
    expect(
      validate(request(base64Length(mcpMediaUploadMaxByteLength) + 8)),
    ).toBe(true);
    expect(
      validate(request(base64Length(mcpMediaUploadMaxByteLength * 2))),
    ).toBe(false);
  });

  it("takes no recipient selection on a test and no raw query on analytics", () => {
    const tools = fullRegistry().list(
      principal([mcpInitialScope, mcpCampaignTestScope, mcpAnalyticsReadScope]),
    );
    const requestTest = tools.find(
      ({ name }) => name === "foundry.campaign.request_test",
    )!;
    const requestTestProperties = schemaPropertyNames(requestTest.inputSchema);
    for (const forbidden of [
      "recipient",
      "recipients",
      "recipientIds",
      "segment",
      "audience",
      "to",
      "email",
      "address",
    ]) {
      expect(requestTestProperties).not.toContain(forbidden);
    }

    const analytics = tools.find(
      ({ name }) => name === "foundry.analytics.read",
    )!;
    const analyticsProperties = schemaPropertyNames(analytics.inputSchema);
    for (const forbidden of [
      "sql",
      "query",
      "filter",
      "expression",
      "metricKey",
      "subjectId",
      "dimension",
      "select",
    ]) {
      expect(analyticsProperties).not.toContain(forbidden);
    }
    // The only view selector is a fixed enumeration.
    const validator = new Ajv2020({ strict: false, validateFormats: false });
    const validate = validator.compile(analytics.inputSchema);
    const range = { fromLocalDate: "2026-07-10", toLocalDate: "2026-08-06" };
    expect(validate({ view: "overview", range, limit: null })).toBe(true);
    expect(validate({ view: "raw_events", range, limit: null })).toBe(false);
    expect(validate({ view: "overview", range, limit: 500 })).toBe(false);
  });

  it("publishes compilable closed schemas for every campaign and analytics tool", () => {
    const tools = fullRegistry().list(
      principal([
        mcpInitialScope,
        mcpCampaignDraftScope,
        mcpCampaignTestScope,
        mcpAnalyticsReadScope,
      ]),
    );
    const validator = new Ajv2020({
      strict: false,
      formats: { uuid: true, "date-time": true, "uri-reference": true },
    });
    const newTools = tools.filter(
      ({ name }) =>
        name.startsWith("foundry.campaign.") ||
        name === "foundry.analytics.read",
    );
    expect(newTools.length).toBe(8);
    for (const tool of newTools) {
      expect(() => validator.compile(tool.inputSchema)).not.toThrow();
      expect(() => validator.compile(tool.outputSchema)).not.toThrow();
      expect(tool.inputSchema).toMatchObject({
        type: "object",
        additionalProperties: false,
      });
      if (tool.annotations.readOnlyHint === false) {
        expect(schemaPropertyNames(tool.inputSchema)).toContain(
          "idempotencyKey",
        );
      }
    }
    // The create tool accepts the exact campaign editable fields and nothing
    // that would let an agent set an audience, sender, or recipient.
    const create = newTools.find(
      ({ name }) => name === "foundry.campaign.create",
    )!;
    const createInput = new Ajv2020({
      strict: false,
      formats: { uuid: true },
    }).compile(create.inputSchema);
    const validCreate = {
      idempotencyKey: "11111111-1111-4111-8111-111111111111",
      subject: "August news",
      previewText: "What changed",
      callToAction: { label: "Read", href: "https://example.test/post" },
      emailContent: {
        version: "1.0.0",
        type: "document",
        children: [],
      },
    };
    expect(createInput(validCreate)).toBe(true);
    expect(
      createInput({ ...validCreate, senderIdentityId: "sender_primary" }),
    ).toBe(false);
    expect(
      createInput({ ...validCreate, audienceDefinition: { id: "x" } }),
    ).toBe(false);
  });

  it("matches the reviewed complete MCP tool-schema snapshot", () => {
    const tools = fullRegistry().list(
      principal([
        mcpInitialScope,
        mcpContentDraftScope,
        mcpDesignDraftScope,
        mcpPublicationPublishScope,
        mcpPublicationScheduleScope,
        mcpCampaignDraftScope,
        mcpCampaignTestScope,
        mcpAnalyticsReadScope,
      ]),
    );

    expect(
      tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchemaSha256: createHash("sha256")
          .update(JSON.stringify(tool.inputSchema))
          .digest("hex"),
        outputSchemaSha256: createHash("sha256")
          .update(JSON.stringify(tool.outputSchema))
          .digest("hex"),
        annotations: tool.annotations,
        execution: tool.execution,
      })),
    ).toMatchSnapshot();
  });

  it("keeps the normative tool catalog synchronized with every runtime descriptor", () => {
    const catalog = readFileSync(
      new URL("../../../docs/mcp/catalog.md", import.meta.url),
      "utf8",
    );
    const toolTable = catalog
      .split("## Tool catalog")[1]!
      .split("## Representative schemas")[0]!;
    const documented = toolTable
      .split("\n")
      .flatMap((line) => {
        const cells = line.split("|").map((cell) => cell.trim());
        const name = cells[1]?.match(/^`(foundry\.[a-z_.]+)`$/u)?.[1];
        return name === undefined
          ? []
          : [{ name, description: cells[3] }];
      });
    const runtime = fullRegistry()
      .list(
        principal([
          mcpInitialScope,
          mcpContentDraftScope,
          mcpDesignDraftScope,
          mcpPublicationPublishScope,
          mcpPublicationScheduleScope,
          mcpCampaignDraftScope,
          mcpCampaignTestScope,
          mcpAnalyticsReadScope,
        ]),
      )
      .map(({ name, description }) => ({ name, description }));
    expect(documented).toEqual(runtime);
  });

  it("keeps the normative permission matrix synchronized with every runtime descriptor", () => {
    const matrix = readFileSync(
      new URL("../../../docs/mcp/permission-matrix.md", import.meta.url),
      "utf8",
    );
    const toolTable = matrix
      .split("## Tool-to-scope matrix")[1]!
      .split("## Data classification and output")[0]!;
    const documented = toolTable
      .split("\n")
      .flatMap((line) => {
        const cells = line.split("|").map((cell) => cell.trim());
        const name = cells[1]?.match(/^`(foundry\.[a-z_.]+)`$/u)?.[1];
        return name === undefined
          ? []
          : [{ name, scopes: cells[2]?.replaceAll("`", "") }];
      });
    const runtime = fullRegistry()
      .list(
        principal([
          mcpInitialScope,
          mcpContentDraftScope,
          mcpDesignDraftScope,
          mcpPublicationPublishScope,
          mcpPublicationScheduleScope,
          mcpCampaignDraftScope,
          mcpCampaignTestScope,
          mcpAnalyticsReadScope,
        ]),
      )
      .map(({ name }) => name);
    expect(documented.map(({ name }) => name).sort()).toEqual(runtime.sort());
    expect(
      Object.fromEntries(
        documented.map(({ name, scopes }) => [name, scopes]),
      ),
    ).toEqual({
        "foundry.site.get": "site.read",
        "foundry.content.list": "site.read",
        "foundry.content.get": "site.read",
        "foundry.workspace.open": "content.draft or design.draft",
        "foundry.workspace.get": "matching draft scope",
        "foundry.translation.list": "content.draft",
        "foundry.content.patch": "content.draft",
        "foundry.page.create": "content.draft",
        "foundry.page.rename": "content.draft",
        "foundry.page.duplicate": "content.draft",
        "foundry.page.delete": "content.draft",
        "foundry.page.restructure":
          "content.draft, and design.draft as well when the request names " +
          "a section style",
        "foundry.section.list": "site.read",
        "foundry.media.list": "content.draft",
        "foundry.media.upload": "content.draft",
        "foundry.media.place": "content.draft",
        "foundry.design.patch": "design.draft",
        "foundry.preview.prepare": "matching draft scopes",
        "foundry.blog.create": "content.draft",
        "foundry.blog.update": "content.draft",
        "foundry.blog.archive": "content.draft",
        "foundry.blog.restore": "content.draft",
        "foundry.blog.schedule_request": "publication.schedule",
        "foundry.campaign.create": "campaign.draft",
        "foundry.campaign.edit": "campaign.draft",
        "foundry.campaign.get": "campaign.draft",
        "foundry.campaign.request_test": "campaign.test",
        "foundry.campaign.test_readiness": "campaign.test",
        "foundry.campaign.list": "campaign.draft",
        "foundry.campaign.status": "campaign.draft",
        "foundry.campaign.schedule_request": "publication.schedule",
        "foundry.publication.schedule":
          "publication.schedule + matching draft scopes",
        "foundry.publication.cancel": "publication.schedule",
        "foundry.publication.request":
          "publication.publish + matching draft scopes",
        "foundry.publication.status":
          "publication.publish or publication.schedule; a preview id needs " +
          "site.read plus the revision's draft scopes",
        "foundry.analytics.read": "analytics.read",
      });
  });

  it("independently validates all advertised schemas with success and error examples", async () => {
    const tools = fullRegistry().list(
      principal([
        mcpInitialScope,
        mcpContentDraftScope,
        mcpDesignDraftScope,
        mcpPublicationPublishScope,
        mcpPublicationScheduleScope,
        mcpCampaignDraftScope,
        mcpCampaignTestScope,
        mcpAnalyticsReadScope,
      ]),
    );
    expect(tools).toHaveLength(36);

    for (const tool of tools) {
      const inputSchema = JSON.parse(
        JSON.stringify(tool.inputSchema),
      ) as SchemaObject;
      const outputSchema = JSON.parse(
        JSON.stringify(tool.outputSchema),
      ) as SchemaObject;
      const inputUri = `https://conformance.foundry.invalid/all/${tool.name}/input`;
      const outputUri = `https://conformance.foundry.invalid/all/${tool.name}/output`;
      registerSchema(
        inputSchema,
        inputUri,
        "https://json-schema.org/draft/2020-12/schema",
      );
      registerSchema(
        outputSchema,
        outputUri,
        "https://json-schema.org/draft/2020-12/schema",
      );
      try {
        const input = schemaExample(inputSchema as JsonSchema) as Record<
          string,
          unknown
        >;
        if (
          tool.name === "foundry.campaign.create" ||
          tool.name === "foundry.campaign.edit"
        ) {
          input.emailContent = {
            version: "1.0.0",
            type: "document",
            children: [],
          };
        }
        if (
          tool.name === "foundry.blog.create" ||
          tool.name === "foundry.blog.update"
        ) {
          // The example builder does not follow `$ref`, so the post's rich
          // text and SEO fields are supplied here, as the campaign tools
          // supply their email content.
          input.post = {
            slug: "conformance-post",
            title: "Conformance post",
            excerpt: "One paragraph.",
            seo: {
              title: "Conformance post",
              description: "One paragraph.",
              keywords: [],
              shareImage: null,
            },
            mainImage: null,
            body: { version: "1.0.0", type: "document", children: [] },
          };
        }
        expect(
          (await validateIndependentSchema(inputUri, input as never)).valid,
          `${tool.name} input`,
        ).toBe(true);
        expect(
          (
            await validateIndependentSchema(inputUri, {
              ...(input as Record<string, unknown>),
              unexpectedConformanceField: true,
            } as never)
          ).valid,
          `${tool.name} closed input`,
        ).toBe(false);

        const variants = (outputSchema as JsonSchema)
          .oneOf as ReadonlyArray<JsonSchema>;
        expect(variants).toHaveLength(2);
        for (const [kind, variant] of [
          ["success", variants[0]],
          ["error", variants[1]],
        ] as const) {
          const example = schemaExample(variant) as Record<string, unknown>;
          if (kind === "success" && tool.name === "foundry.content.get") {
            (example.result as Record<string, unknown>).document =
              homePage(referenceSiteDefinition);
          }
          if (kind === "success" && tool.name === "foundry.workspace.get") {
            const result = example.result as Record<string, unknown>;
            for (const revisionName of ["base", "current"]) {
              (result[revisionName] as Record<string, unknown>).definition =
                referenceSiteDefinition;
            }
          }
          if (kind === "success" && tool.name === "foundry.campaign.get") {
            (example.result as Record<string, unknown>).emailContent = {
              version: "1.0.0",
              type: "document",
              children: [],
            };
          }
          expect(
            (
              await validateIndependentSchema(
                outputUri,
                example as never,
                "BASIC",
              )
            ).valid,
            `${tool.name} ${kind} output`,
          ).toBe(true);
        }
      } finally {
        unregisterSchema(inputUri);
        unregisterSchema(outputUri);
      }
    }
  });

  it("hides campaign and analytics tools when the application omits them", () => {
    const readOnly = {
      openWorkspace() {},
      requestPublication() {},
    } as unknown as McpReadApplication;
    const registryValue = createMcpToolRegistry(readOnly);
    const listed = registryValue
      .list(
        principal([
          mcpInitialScope,
          mcpCampaignDraftScope,
          mcpCampaignTestScope,
          mcpAnalyticsReadScope,
        ]),
      )
      .map(({ name }) => name);
    expect(listed.some((name) => name.startsWith("foundry.campaign."))).toBe(
      false,
    );
    expect(listed).not.toContain("foundry.analytics.read");
    expect(registryValue.get("foundry.campaign.create")).toBeNull();
    expect(registryValue.get("foundry.analytics.read")).toBeNull();
  });
});

describe("the English a translation was checked against (#300)", () => {
  it("is never an input of an MCP tool", () => {
    // `$defs` holds the stored Site Definition shapes some tools return or
    // read, where a translation has its `basis`. A tool's own input is
    // everything else, and no write takes a basis: the server sets it.
    for (const schema of Object.values(mcpToolInputSchemas)) {
      const { $defs: _stored, ...input } = schema as Record<string, unknown>;
      expect(schemaPropertyNames(input)).not.toContain("basis");
    }
  });
  it("refuses a translation write that carries basis null (#391)", () => {
    // Only the page editor's save may store a translation with no basis.
    const validate = mcpToolInputValidators["foundry.content.patch"]!;
    const installed = {
      installedSectionTypes: installedPageComponentRegistry.allowedComponents,
    };
    const write = (operation: Record<string, unknown>) => ({
      workspaceId: "workspace_a",
      expectedRevision: 0,
      idempotencyKey: "11111111-1111-4111-8111-111111111111",
      operations: [
        { op: "set", field: "section_hero.title", value: "Titre", language: "fr", ...operation },
      ],
    });

    expect(validate.call(installed, write({}))).toBe(true);
    expect(validate.call(installed, write({ basis: null }))).toBe(false);
  });

  it("returns a translation to check with no basis (#391)", () => {
    const list = registry()
      .list(principal([mcpInitialScope, mcpContentDraftScope]))
      .find(({ name }) => name === "foundry.translation.list")!;
    const validate = new Ajv2020({ strict: false, validateFormats: false }).compile(
      list.outputSchema,
    );

    expect(
      validate({
        contractVersion: "foundry.mcp.v1",
        invocationId: "invocation-no-basis",
        result: {
          workspaceId: "workspace_a",
          revision: 1,
          language: "fr",
          items: [
            {
              path: "section_hero.title",
              label: "Hero title",
              owner: { kind: "page", pageId: homePage(referenceSiteDefinition).id },
              status: "outOfDate",
              format: "plainText",
              defaultValue: "A new title",
              value: "Un titre",
            },
          ],
        },
        meta: { replayed: false, observedAt: "2026-07-29T20:00:00.000Z" },
      }),
    ).toBe(true);
  });
});

describe("precompiled MCP tool input validators (#290)", () => {
  function restructureInput(sectionType: unknown) {
    return {
      workspaceId: "workspace_registry",
      expectedRevision: 0,
      idempotencyKey: "11111111-1111-4111-8111-111111111111",
      pageId: "home",
      operations: [{ op: "add", sectionType, position: 0 }],
    };
  }

  it("has exactly one validator for each tool's input schema", () => {
    expect(Object.keys(mcpToolInputValidators).sort()).toEqual(
      Object.keys(mcpToolInputSchemas).sort(),
    );
  });

  it("decides every tool's probe inputs as a run-time compile with the same options would", () => {
    // The options the runtime used when it compiled at call time, before #290.
    const runTime = new Ajv2020({
      strict: false,
      formats: {
        uuid: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu,
        "date-time": true,
        uri: true,
        "uri-reference": true,
      },
    });
    const installed = {
      installedSectionTypes: installedPageComponentRegistry.allowedComponents,
    };
    const probes: ReadonlyArray<unknown> = [
      {},
      null,
      "text",
      [],
      { unknownField: true },
      { kind: "page", limit: 5, cursor: null },
      { kind: "page", contentId: "home" },
      { workspaceId: "workspace_a", expectedRevision: 0 },
      {
        workspaceId: "workspace_a",
        expectedRevision: 0,
        idempotencyKey: "11111111-1111-4111-8111-111111111111",
      },
      {
        workspaceId: "workspace_a",
        expectedRevision: 0,
        idempotencyKey: "not-a-uuid",
      },
    ];
    for (const [toolName, schema] of Object.entries(mcpToolInputSchemas)) {
      const expected = runTime.compile(schema);
      const precompiled = mcpToolInputValidators[toolName]!;
      for (const probe of probes) {
        expect(
          { toolName, probe, valid: precompiled.call(installed, probe) },
        ).toEqual({ toolName, probe, valid: expected(probe) });
      }
    }
  });

  it("reads the section types from the installation, not from the file", () => {
    const validate = mcpToolInputValidators["foundry.page.restructure"]!;
    const installed = { installedSectionTypes: ["installation_banner"] };

    expect(validate.call(installed, restructureInput("installation_banner")))
      .toBe(true);
    // A reference section type is refused when this installation does not
    // have it, so the reference list is not compiled into the file.
    expect(validate.call(installed, restructureInput("hero"))).toBe(false);
    // With no list, nothing is a section type.
    expect(
      validate.call(
        undefined as never,
        restructureInput("installation_banner"),
      ),
    ).toBe(false);
  });

  it("decides a section type as the advertised schema does", () => {
    const advertised = new Ajv2020({
      strict: false,
      formats: { uuid: true },
    }).compile(mcpToolInputSchemas["foundry.page.restructure"]);
    const inputIsValid = registry().get("foundry.page.restructure")!
      .inputIsValid;
    const [installedType] = installedPageComponentRegistry.allowedComponents;

    for (const sectionType of [
      installedType,
      "not_a_section_type",
      "",
      7,
      null,
      [installedType],
    ]) {
      const input = restructureInput(sectionType);
      expect(inputIsValid(input)).toBe(advertised(input));
    }
    expect(inputIsValid(restructureInput(installedType))).toBe(true);
  });
});

/**
 * Issue #298: the language inputs. The advertised schema, the precompiled
 * validator and the tool's own reading of its input agree: a valid input
 * reaches the application, and a malformed one is refused before it.
 */
describe("MCP language inputs", () => {
  const draft = {
    workspaceId: "workspace_a",
    expectedRevision: 0,
    idempotencyKey: "11111111-1111-4111-8111-111111111111",
  };
  const post = {
    slug: "spring",
    title: "Spring",
    excerpt: "Spring.",
    seo: { title: "", description: "", keywords: [], shareImage: null },
    mainImage: null,
    body: { version: "1.0.0", type: "document", children: [] },
  };
  const cases: ReadonlyArray<
    Readonly<{ tool: string; input: unknown; method: string; valid: boolean }>
  > = [
    { tool: "foundry.site.get", input: { language: "fr" }, method: "getSite", valid: true },
    { tool: "foundry.site.get", input: { language: "French" }, method: "getSite", valid: false },
    {
      tool: "foundry.content.list",
      input: { kind: null, limit: 5, cursor: null, language: "fr-CA" },
      method: "listContent",
      valid: true,
    },
    {
      tool: "foundry.content.get",
      input: { kind: "page", contentId: "home", language: 3 },
      method: "getContent",
      valid: false,
    },
    {
      tool: "foundry.translation.list",
      input: { workspaceId: "workspace_a", language: "fr" },
      method: "listTranslations",
      valid: true,
    },
    {
      tool: "foundry.translation.list",
      input: { workspaceId: "workspace_a" },
      method: "listTranslations",
      valid: false,
    },
    {
      tool: "foundry.content.patch",
      input: {
        ...draft,
        operations: [
          { op: "set", field: "section_hero.title", value: "Bonjour", language: "fr" },
          { op: "clear_translation", field: "site_x.name", language: "fr" },
        ],
      },
      method: "patchContent",
      valid: true,
    },
    {
      tool: "foundry.content.patch",
      input: {
        ...draft,
        operations: [{ op: "clear_translation", field: "site_x.name" }],
      },
      method: "patchContent",
      valid: false,
    },
    {
      tool: "foundry.content.patch",
      input: {
        ...draft,
        operations: [
          { op: "clear_translation", field: "site_x.name", language: "fr", value: "x" },
        ],
      },
      method: "patchContent",
      valid: false,
    },
    {
      tool: "foundry.page.restructure",
      input: {
        ...draft,
        pageId: "home",
        operations: [
          { op: "hide_in", sectionId: "section_proof", language: "fr" },
          { op: "show_in", sectionId: "section_proof", language: "en" },
        ],
      },
      method: "restructurePage",
      valid: true,
    },
    {
      tool: "foundry.page.restructure",
      input: {
        ...draft,
        pageId: "home",
        operations: [{ op: "hide_in", sectionId: "section_proof" }],
      },
      method: "restructurePage",
      valid: false,
    },
    {
      tool: "foundry.page.create",
      input: {
        ...draft,
        title: "About",
        slug: "about",
        startingLayout: "blank",
        languages: ["en", "fr"],
      },
      method: "createPage",
      valid: true,
    },
    {
      tool: "foundry.page.create",
      input: {
        ...draft,
        title: "About",
        slug: "about",
        startingLayout: "blank",
        languages: ["en", "en"],
      },
      method: "createPage",
      valid: false,
    },
    {
      tool: "foundry.page.duplicate",
      input: { ...draft, pageId: "home", title: "Copy", slug: "copy", languages: [] },
      method: "duplicatePage",
      valid: false,
    },
    {
      tool: "foundry.page.rename",
      input: { ...draft, pageId: "home", title: "Copy", slug: "copy", languages: ["en"] },
      method: "renamePage",
      valid: false,
    },
    {
      tool: "foundry.blog.create",
      input: { ...draft, post: { ...post, languages: ["fr"] }, language: "fr" },
      method: "createBlogPost",
      valid: true,
    },
    {
      tool: "foundry.blog.update",
      input: {
        ...draft,
        postId: "11111111-1111-4111-8111-111111111111",
        post,
        language: "fr",
      },
      method: "updateBlogPost",
      valid: true,
    },
    {
      tool: "foundry.blog.update",
      input: {
        ...draft,
        postId: "11111111-1111-4111-8111-111111111111",
        post: { ...post, translations: {} },
      },
      method: "updateBlogPost",
      valid: false,
    },
  ];

  it.each(cases)("$tool decides $input.language as its schema does", async ({ tool, input, method, valid }) => {
    const reached: string[] = [];
    const application = new Proxy(
      {},
      {
        get: (_target, name) => async () => {
          reached.push(String(name));
          return {};
        },
      },
    ) as unknown as McpReadApplication;
    const entry = createMcpToolRegistry(application).get(tool)!;

    expect(entry.inputIsValid(input)).toBe(valid);
    await entry.execute(
      {
        connectionId: "connection-1",
        actorId: "actor-1",
        clientId: "https://client.example/metadata.json",
        siteId: referenceSiteDefinition.site.id,
        scopes: [mcpInitialScope, mcpContentDraftScope],
      },
      input,
      {
        throwIfExpired() {},
        interruption: () => null,
        run: (operation) => operation(),
        finishDurably: (operation) => operation(),
      },
    );
    expect(reached).toEqual([valid ? method : "rejectInvalidInput"]);
  });
});

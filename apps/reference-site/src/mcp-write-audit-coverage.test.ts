import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import {
  mcpAnalyticsReadScope,
  mcpCampaignDraftScope,
  mcpCampaignTestScope,
  mcpContentDraftScope,
  mcpDesignDraftScope,
  mcpInitialScope,
  mcpPublicationPublishScope,
  mcpPublicationScheduleScope,
} from "@humber-foundry/application";
import { referenceSiteDefinition } from "@humber-foundry/site-definition";

import {
  createMcpToolRegistry,
  type McpReadApplication,
} from "./mcp-tool-registry";

// #452. A tool without joinedAudit lets execute() write its invocation audit
// row, and must say whether it changes stored data. When the request stops
// while a write's run() is still working, the write may be committed, so it
// still gets an "allowed" row with DEADLINE_EXCEEDED or CANCELLED. A new
// write tool must not skip that, so this test fails until it chooses.

/** Every write tool whose row execute() writes. */
const nonJoinedWriteTools = [
  "foundry.blog.archive",
  "foundry.blog.restore",
  "foundry.blog.schedule_request",
  "foundry.campaign.create",
  "foundry.campaign.edit",
  "foundry.campaign.request_test",
  "foundry.campaign.schedule_request",
  "foundry.media.upload",
];

/** Every write tool that records its row inside its own write. */
const joinedWriteTools = [
  "foundry.blog.create",
  "foundry.blog.update",
  "foundry.content.patch",
  "foundry.design.patch",
  "foundry.media.place",
  "foundry.page.create",
  "foundry.page.delete",
  "foundry.page.duplicate",
  "foundry.page.rename",
  "foundry.page.restructure",
  "foundry.preview.prepare",
  "foundry.publication.cancel",
  "foundry.publication.request",
  "foundry.publication.schedule",
  "foundry.workspace.open",
];

const applicationSource = resolve(
  import.meta.dirname,
  "../../../packages/application/src",
);

type ExecuteCall = Readonly<{
  file: string;
  operation: string | null;
  joinedAudit: boolean;
  changesStoredData: boolean | null;
}>;

/**
 * The method that holds the one non-joined call whose operation is a
 * parameter. The call must start within a few lines of this name. It refuses input that failed validation, for any tool, and its
 * run() only throws, so it changes nothing.
 */
const invalidInputRefusal = "rejectInvalidInput(";

/** The source text without its comments, so a comment cannot be counted. */
function withoutComments(source: string) {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

/**
 * Each `execute({` or `base.executeScoped({` call in the MCP application
 * files, read up to its `run`. The operation is the literal in the call, or
 * the `const operation = "..."` just before it.
 *
 * The scan reads source text. So that a call written in another shape cannot
 * pass without a check, every `execute(` and `executeScoped(` call in the
 * files must be one this scan reads.
 */
function executeCalls(): ExecuteCall[] {
  const calls: ExecuteCall[] = [];
  const files = readdirSync(applicationSource).filter(
    (name) =>
      name.startsWith("mcp-") &&
      name.endsWith(".ts") &&
      !name.endsWith(".test.ts"),
  );
  for (const file of files) {
    const source = readFileSync(resolve(applicationSource, file), "utf8");
    const callStart = /return (?:base\.executeScoped|execute)\(\{\n/g;
    const everyCall = /\b(?:executeScoped|execute)\s*(?:<[^>]*>)?\s*\(/g;
    const definitions = /\b(?:async function execute|executeScoped<Result>\(input)\b/g;
    const code = withoutComments(source);
    expect(
      [...code.matchAll(callStart)].length,
      `${file}: every execute call must have the shape this scan reads`,
    ).toBe(
      [...code.matchAll(everyCall)].length -
        [...code.matchAll(definitions)].length,
    );
    for (const match of source.matchAll(callStart)) {
      const start = match.index + match[0].length;
      const runAt = source.slice(start).search(/\n\s+(?:async run\(|run\(|run:)/);
      expect(runAt, `${file}: a call has no run`).toBeGreaterThan(-1);
      const options = source.slice(start, start + runAt);
      const literal = /operation: "([^"]+)"/.exec(options)?.[1];
      const declared = [
        ...source
          .slice(Math.max(0, start - 600), start)
          .matchAll(/const operation[^=]*=\s*"([^"]+)"/g),
      ].at(-1)?.[1];
      const flag = /changesStoredData:\s*(true|false)\b/.exec(options)?.[1];
      const joinedAudit = /joinedAudit:\s*true\b/.test(options);
      if (!joinedAudit && literal === undefined && declared === undefined) {
        const method = source.lastIndexOf(invalidInputRefusal, start);
        expect(
          method !== -1 && start - method < 400,
          `${file}: a call has no operation name this scan can read`,
        ).toBe(true);
      }
      calls.push({
        file,
        operation: literal ?? declared ?? null,
        joinedAudit,
        changesStoredData: flag === undefined ? null : flag === "true",
      });
    }
  }
  return calls;
}

function registeredTools() {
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
  return createMcpToolRegistry(application).list({
    connectionId: "connection-452",
    actorId: "actor-452",
    clientId: "https://client.example/mcp.json",
    siteId: referenceSiteDefinition.site.id,
    scopes: [
      mcpInitialScope,
      mcpContentDraftScope,
      mcpDesignDraftScope,
      mcpPublicationScheduleScope,
      mcpPublicationPublishScope,
      mcpCampaignDraftScope,
      mcpCampaignTestScope,
      mcpAnalyticsReadScope,
    ],
  });
}

describe("MCP write audit coverage (#452)", () => {
  it("makes every call without joinedAudit say whether it changes stored data", () => {
    const calls = executeCalls();
    expect(calls.length).toBeGreaterThan(20);
    for (const call of calls) {
      if (call.joinedAudit) {
        expect(call.changesStoredData, `${call.file} ${call.operation}`).toBeNull();
      } else {
        expect(
          call.changesStoredData,
          `${call.file} ${call.operation} must set changesStoredData`,
        ).not.toBeNull();
      }
    }
  });

  it("lists every non-joined write tool, and each one is marked as a write", () => {
    const marked = executeCalls()
      .filter((call) => call.changesStoredData === true)
      .map((call) => call.operation)
      .sort();
    expect(marked).toEqual(nonJoinedWriteTools);
  });

  it("covers every write tool in the registry as either joined or marked", () => {
    const tools = registeredTools();
    const writes = tools
      .filter((tool) => tool.annotations.readOnlyHint === false)
      .map((tool) => tool.name)
      .sort();
    expect(writes).toEqual(
      [...nonJoinedWriteTools, ...joinedWriteTools].sort(),
    );
    const reads = new Set<string>(
      tools
        .filter((tool) => tool.annotations.readOnlyHint !== false)
        .map((tool) => tool.name),
    );
    for (const call of executeCalls()) {
      if (call.operation !== null && reads.has(call.operation)) {
        expect(call.changesStoredData, call.operation).toBe(false);
      }
    }
  });

  it("does not let a joined write tool reach execute() without joinedAudit", () => {
    const unjoined = new Set(
      executeCalls()
        .filter((call) => !call.joinedAudit)
        .map((call) => call.operation),
    );
    for (const name of joinedWriteTools) {
      expect(unjoined.has(name), name).toBe(false);
    }
  });
});

import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";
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
// still gets an audit row. A new write tool must not skip that, so this test
// fails until it chooses.
//
// The scan reads each call from the TypeScript syntax tree, not from the
// source text. Comments are not part of the tree, so a flag in a comment
// cannot count. A call the scan cannot read fails the test.
//
// Known limits. The scan guards against honest mistakes, not against code
// written to get past it. It does not see a call made in these ways:
// - through a variable that holds the function, for example
//   `const write = base.executeScoped; write({...})`;
// - by a bracket name, for example `base["executeScoped"]({...})`;
// - through Reflect.apply, Function.prototype.call or apply, or bind.
// It does see a call whose options are built somewhere else, such as
// `base.executeScoped(buildOptions())`, and it refuses that call.
// The control is the runtime rule in execute(), which the interruption tests
// prove. This scan only stops a new write tool from forgetting the flag.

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

/**
 * The method that holds the one non-joined call whose operation is a
 * parameter. It refuses input that failed validation, for any tool, and its
 * run() only throws, so it changes nothing.
 */
const invalidInputRefusal = "rejectInvalidInput";

const applicationSource = resolve(
  import.meta.dirname,
  "../../../packages/application/src",
);

type ExecuteCall = Readonly<{
  where: string;
  operation: string | null;
  joinedAudit: boolean;
  changesStoredData: boolean | null;
}>;

const executeNames = new Set(["execute", "executeScoped"]);

/**
 * Whether the call is `execute(...)`, `executeScoped(...)` or
 * `<something>.executeScoped(...)`.
 */
function isExecuteCall(node: ts.CallExpression) {
  const callee = node.expression;
  return (
    (ts.isIdentifier(callee) && executeNames.has(callee.text)) ||
    (ts.isPropertyAccessExpression(callee) &&
      callee.name.text === "executeScoped")
  );
}

function propertyName(name: ts.PropertyName) {
  return ts.isIdentifier(name) || ts.isStringLiteral(name) ? name.text : null;
}

/** The name of the method or function that holds the node. */
function enclosingMethodName(node: ts.Node) {
  for (let parent = node.parent; parent !== undefined; parent = parent.parent) {
    if (
      (ts.isMethodDeclaration(parent) ||
        ts.isFunctionDeclaration(parent) ||
        ts.isPropertyAssignment(parent)) &&
      parent.name !== undefined
    ) {
      return propertyName(parent.name);
    }
  }
  return null;
}

/** The string a `const operation = "..."` in an enclosing block holds. */
function declaredOperation(node: ts.Node) {
  for (let parent = node.parent; parent !== undefined; parent = parent.parent) {
    if (!ts.isBlock(parent)) continue;
    for (const statement of parent.statements) {
      if (!ts.isVariableStatement(statement)) continue;
      for (const declaration of statement.declarationList.declarations) {
        if (
          ts.isIdentifier(declaration.name) &&
          declaration.name.text === "operation" &&
          declaration.initializer !== undefined &&
          ts.isStringLiteralLike(declaration.initializer)
        ) {
          return declaration.initializer.text;
        }
      }
    }
  }
  return null;
}

/** The options whose value decides how the audit row is written. */
const auditOptions = new Set(["joinedAudit", "changesStoredData"]);

function booleanValue(initializer: ts.Expression, where: string, name: string) {
  if (initializer.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (initializer.kind === ts.SyntaxKind.FalseKeyword) return false;
  throw new Error(`${where}: ${name} must be the literal true or false`);
}

/**
 * Each execute call in one source file, read from the syntax tree. It throws
 * when a call has a shape it cannot read, so no call can pass unchecked.
 */
function readExecuteCalls(fileName: string, sourceText: string): ExecuteCall[] {
  const source = ts.createSourceFile(
    fileName,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
  );
  const calls: ExecuteCall[] = [];
  const visit = (node: ts.Node) => {
    // `const { executeScoped: write } = base` gives the function another
    // name, and the scan cannot follow it. Refuse it.
    if (
      ts.isBindingElement(node) &&
      node.propertyName !== undefined &&
      ts.isIdentifier(node.propertyName) &&
      executeNames.has(node.propertyName.text)
    ) {
      const line =
        source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
      throw new Error(
        `${fileName}:${line}: ${node.propertyName.text} must not be renamed`,
      );
    }
    if (ts.isCallExpression(node) && isExecuteCall(node)) {
      const line =
        source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
      const where = `${fileName}:${line}`;
      const options = node.arguments[0];
      if (
        node.arguments.length !== 1 ||
        options === undefined ||
        !ts.isObjectLiteralExpression(options)
      ) {
        throw new Error(`${where}: the call must take one object literal`);
      }
      let operation: string | null = null;
      let operationIsNamed = false;
      let joinedAudit = false;
      let changesStoredData: boolean | null = null;
      const seen = new Set<string>();
      for (const property of options.properties) {
        if (ts.isSpreadAssignment(property)) {
          throw new Error(`${where}: the options must not use a spread`);
        }
        // Every other property form has a name. The scan reads only a plain
        // identifier or string key, so it knows the name the runtime sees.
        const name =
          property.name === undefined ? null : propertyName(property.name);
        if (name === null) {
          throw new Error(
            `${where}: an option name must be a plain identifier or string`,
          );
        }
        if (seen.has(name)) {
          throw new Error(`${where}: the option ${name} is given twice`);
        }
        seen.add(name);
        if (ts.isShorthandPropertyAssignment(property)) {
          if (name === "operation") operationIsNamed = true;
          if (auditOptions.has(name)) {
            throw new Error(`${where}: ${name} must be the literal true or false`);
          }
          continue;
        }
        if (!ts.isPropertyAssignment(property)) {
          // A method, getter or setter. Only run() may have this form.
          if (auditOptions.has(name) || name === "operation") {
            throw new Error(
              `${where}: ${name} must be a plain property, not a method or accessor`,
            );
          }
          continue;
        }
        if (name === "operation") {
          operationIsNamed = true;
          if (ts.isStringLiteralLike(property.initializer)) {
            operation = property.initializer.text;
          }
        } else if (name === "joinedAudit") {
          joinedAudit = booleanValue(property.initializer, where, name);
        } else if (name === "changesStoredData") {
          changesStoredData = booleanValue(property.initializer, where, name);
        }
      }
      if (!operationIsNamed) {
        throw new Error(`${where}: the call has no operation`);
      }
      operation ??= declaredOperation(node);
      if (
        operation === null &&
        !joinedAudit &&
        enclosingMethodName(node) !== invalidInputRefusal
      ) {
        throw new Error(
          `${where}: a call without joinedAudit has no operation name this scan can read`,
        );
      }
      calls.push({ where, operation, joinedAudit, changesStoredData });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return calls;
}

function applicationExecuteCalls() {
  return readdirSync(applicationSource)
    .filter(
      (name) =>
        name.startsWith("mcp-") &&
        name.endsWith(".ts") &&
        !name.endsWith(".test.ts"),
    )
    .flatMap((name) =>
      readExecuteCalls(
        name,
        readFileSync(resolve(applicationSource, name), "utf8"),
      ),
    );
}

type RegisteredTool = Readonly<{ name: string; readOnly: boolean }>;

/** Every way the calls and the registry break the #452 audit rule. */
function coverageProblems(
  calls: ReadonlyArray<ExecuteCall>,
  tools: ReadonlyArray<RegisteredTool>,
) {
  const problems: string[] = [];
  for (const call of calls) {
    if (call.joinedAudit && call.changesStoredData !== null) {
      problems.push(`${call.where}: a joined call must not set changesStoredData`);
    }
    if (!call.joinedAudit && call.changesStoredData === null) {
      problems.push(`${call.where}: ${call.operation} must set changesStoredData`);
    } else if (
      !call.joinedAudit &&
      call.operation !== null &&
      nonJoinedWriteTools.includes(call.operation) &&
      call.changesStoredData !== true
    ) {
      problems.push(
        `${call.where}: write tool ${call.operation} must set changesStoredData: true`,
      );
    }
  }
  const marked = calls
    .filter((call) => call.changesStoredData === true)
    .map((call) => call.operation ?? "(no name)")
    .sort();
  if (JSON.stringify(marked) !== JSON.stringify(nonJoinedWriteTools)) {
    problems.push(
      `the calls marked as writes are ${JSON.stringify(marked)}, not the listed non-joined write tools`,
    );
  }
  const writes = tools
    .filter((tool) => !tool.readOnly)
    .map((tool) => tool.name)
    .sort();
  const listed = [...nonJoinedWriteTools, ...joinedWriteTools].sort();
  if (JSON.stringify(writes) !== JSON.stringify(listed)) {
    problems.push(
      `the registry write tools are ${JSON.stringify(writes)}, not the listed joined and non-joined write tools`,
    );
  }
  const reads = new Set(
    tools.filter((tool) => tool.readOnly).map((tool) => tool.name),
  );
  for (const call of calls) {
    if (call.operation === null) continue;
    if (reads.has(call.operation) && call.changesStoredData !== false) {
      problems.push(
        `${call.where}: read tool ${call.operation} must set changesStoredData: false`,
      );
    }
    if (!call.joinedAudit && joinedWriteTools.includes(call.operation)) {
      problems.push(
        `${call.where}: joined write tool ${call.operation} reaches execute() without joinedAudit`,
      );
    }
  }
  return problems;
}

function registeredTools(): RegisteredTool[] {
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
  return createMcpToolRegistry(application)
    .list({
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
    })
    .map((tool) => ({
      name: tool.name,
      readOnly: tool.annotations.readOnlyHint !== false,
    }));
}

/** A small source file with one execute call, for the regression cases. */
function oneCall(options: string) {
  return `export function createExample(base: Base) {
  return {
    archive(principal: Principal, context: Context) {
      return base.executeScoped({
${options}
        async run() {
          return {};
        },
      });
    },
  };
}
`;
}

describe("MCP write audit coverage (#452)", () => {
  it("reads every execute call in the MCP application files", () => {
    const calls = applicationExecuteCalls();
    expect(calls.length).toBeGreaterThan(20);
    expect(calls.filter((call) => call.joinedAudit).length).toBeGreaterThan(5);
  });

  it("lists every non-joined write tool, marks it as a write, and covers every registry write tool", () => {
    expect(
      coverageProblems(applicationExecuteCalls(), registeredTools()),
    ).toEqual([]);
  });

  describe("regression cases for the scan itself", () => {
    it("does not count a flag that is only in a comment", () => {
      const calls = readExecuteCalls(
        "example.ts",
        oneCall(`        principal,
        operation: "foundry.blog.archive",
        context,
        // changesStoredData: true,
        /* changesStoredData: true, */
        changesStoredData: false,`),
      );
      expect(calls).toEqual([
        expect.objectContaining({
          operation: "foundry.blog.archive",
          changesStoredData: false,
        }),
      ]);
      // Put this call in place of the real blog archive call: the write is
      // now marked as a read, and the coverage check reports it.
      const others = applicationExecuteCalls().filter(
        (call) => call.operation !== "foundry.blog.archive",
      );
      const problems = coverageProblems([...others, ...calls], registeredTools());
      expect(
        problems.some((problem) =>
          problem.startsWith("the calls marked as writes are"),
        ),
      ).toBe(true);
    });

    it("does not count a flag that is only in a comment when the real flag is missing", () => {
      const calls = readExecuteCalls(
        "example.ts",
        oneCall(`        principal,
        operation: "foundry.blog.archive",
        context,
        // changesStoredData: true,`),
      );
      expect(calls[0]?.changesStoredData).toBeNull();
      expect(coverageProblems(calls, registeredTools())).toContain(
        "example.ts:4: foundry.blog.archive must set changesStoredData",
      );
    });

    it("reports a write tool marked as a read", () => {
      const calls = applicationExecuteCalls().map((call) =>
        call.operation === "foundry.blog.archive"
          ? { ...call, changesStoredData: false }
          : call,
      );
      expect(
        coverageProblems(calls, registeredTools()).some((problem) =>
          problem.startsWith("the calls marked as writes are"),
        ),
      ).toBe(true);
    });

    it("refuses a computed option name that could override a flag", () => {
      expect(() =>
        readExecuteCalls(
          "example.ts",
          oneCall(`        operation: "foundry.blog.archive",
        changesStoredData: true,
        ["changes" + "StoredData"]: false,`),
        ),
      ).toThrow(
        "example.ts:4: an option name must be a plain identifier or string",
      );
    });

    it("refuses an option given twice", () => {
      expect(() =>
        readExecuteCalls(
          "example.ts",
          oneCall(`        operation: "foundry.blog.archive",
        changesStoredData: true,
        "changesStoredData": false,`),
        ),
      ).toThrow("example.ts:4: the option changesStoredData is given twice");
    });

    it("refuses a flag given as shorthand", () => {
      expect(() =>
        readExecuteCalls(
          "example.ts",
          oneCall(`        operation: "foundry.blog.archive",
        changesStoredData,`),
        ),
      ).toThrow(
        "example.ts:4: changesStoredData must be the literal true or false",
      );
    });

    it("refuses a flag given as a method, getter or setter", () => {
      for (const form of [
        "changesStoredData() { return false; },",
        "get changesStoredData() { return false; },",
        "set changesStoredData(value: boolean) {},",
      ]) {
        expect(() =>
          readExecuteCalls(
            "example.ts",
            oneCall(`        operation: "foundry.blog.archive",
        ${form}`),
          ),
          form,
        ).toThrow(
          "example.ts:4: changesStoredData must be a plain property, not a method or accessor",
        );
      }
    });

    it("reports a second call to a write tool marked as a read next to a correct one", () => {
      const extra = readExecuteCalls(
        "example.ts",
        oneCall(`        principal,
        operation: "foundry.blog.archive",
        context,
        changesStoredData: false,`),
      );
      const problems = coverageProblems(
        [...applicationExecuteCalls(), ...extra],
        registeredTools(),
      );
      expect(problems).toEqual([
        "example.ts:4: write tool foundry.blog.archive must set changesStoredData: true",
      ]);
    });

    it("reads a bare executeScoped call next to a correct one", () => {
      const calls = readExecuteCalls(
        "example.ts",
        `export function createExample(base: Base) {
  return {
    archive(principal: Principal, context: Context) {
      return base.executeScoped({
        operation: "foundry.blog.archive",
        changesStoredData: true,
        async run() {
          return {};
        },
      });
    },
    archiveAgain(principal: Principal, context: Context) {
      const { executeScoped } = base;
      return executeScoped({
        operation: "foundry.blog.archive",
        changesStoredData: false,
        async run() {
          return {};
        },
      });
    },
  };
}
`,
      );
      expect(calls).toHaveLength(2);
      const real = applicationExecuteCalls().filter(
        (call) => call.operation !== "foundry.blog.archive",
      );
      expect(coverageProblems([...real, ...calls], registeredTools())).toEqual([
        "example.ts:14: write tool foundry.blog.archive must set changesStoredData: true",
      ]);
    });

    it("refuses an execute function given another name", () => {
      expect(() =>
        readExecuteCalls(
          "example.ts",
          `export function archive(base: Base) {
  const { executeScoped: write } = base;
  return write({ operation: "foundry.blog.archive", changesStoredData: false });
}
`,
        ),
      ).toThrow("example.ts:2: executeScoped must not be renamed");
    });

    it("refuses a call shape it cannot read", () => {
      expect(() =>
        readExecuteCalls(
          "example.ts",
          "export const run = (base: Base, options: Options) => base.executeScoped(options);\n",
        ),
      ).toThrow("example.ts:1: the call must take one object literal");
      expect(() =>
        readExecuteCalls(
          "example.ts",
          oneCall(`        ...shared,
        operation: "foundry.blog.archive",
        changesStoredData: true,`),
        ),
      ).toThrow("example.ts:4: the options must not use a spread");
      expect(() =>
        readExecuteCalls(
          "example.ts",
          oneCall(`        operation: "foundry.blog.archive",
        changesStoredData: isWrite,`),
        ),
      ).toThrow(
        "example.ts:4: changesStoredData must be the literal true or false",
      );
      expect(() =>
        readExecuteCalls(
          "example.ts",
          oneCall(`        operation: name,
        changesStoredData: true,`),
        ),
      ).toThrow(
        "example.ts:4: a call without joinedAudit has no operation name this scan can read",
      );
    });
  });
});

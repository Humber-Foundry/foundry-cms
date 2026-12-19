import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// The D1 tests of the MCP write tools call createMcpProductionApplications,
// not the HTTP runtime. They prove production behaviour only while
// createProductionMcpRuntime serves exactly that assembly. This scan reads the
// source tree of the runtime module and fails if the HTTP runtime stops
// calling the exported assembly, or builds an MCP application itself (#446).

const runtimeSource = resolve(
  import.meta.dirname,
  "mcp-production-runtime.ts",
);

/** The builders that make an application the MCP endpoint serves. */
const applicationBuilders = new Set([
  "createSiteApplication",
  "createMcpReadApplication",
  "createMcpDraftApplication",
  "createMcpPublicationApplication",
  "createMcpBlogApplication",
  "createMcpCampaignApplication",
  "createMcpAnalyticsApplication",
  "createD1McpConnectionStore",
]);

function functionBody(sourceFile: ts.SourceFile, name: string) {
  let found: ts.FunctionDeclaration | undefined;
  sourceFile.forEachChild((node) => {
    if (ts.isFunctionDeclaration(node) && node.name?.text === name) {
      found = node;
    }
  });
  if (found?.body === undefined) {
    throw new Error(`function_not_found:${name}`);
  }
  return found.body;
}

/** The names of every function called anywhere inside the node. */
function calledNames(node: ts.Node) {
  const names: string[] = [];
  const visit = (child: ts.Node) => {
    if (ts.isCallExpression(child)) {
      const callee = child.expression;
      if (ts.isIdentifier(callee)) names.push(callee.text);
      else if (ts.isPropertyAccessExpression(callee)) {
        names.push(callee.name.text);
      }
    }
    child.forEachChild(visit);
  };
  visit(node);
  return names;
}

describe("the MCP production runtime serves the exported assembly (#446)", () => {
  const sourceFile = ts.createSourceFile(
    runtimeSource,
    readFileSync(runtimeSource, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );

  it("calls createMcpProductionApplications exactly once", () => {
    const calls = calledNames(
      functionBody(sourceFile, "createProductionMcpRuntime"),
    );

    expect(
      calls.filter((name) => name === "createMcpProductionApplications"),
    ).toHaveLength(1);
  });

  it("builds no MCP application of its own", () => {
    const calls = calledNames(
      functionBody(sourceFile, "createProductionMcpRuntime"),
    );

    expect(calls.filter((name) => applicationBuilders.has(name))).toEqual([]);
  });

  it("finds every application builder inside the exported assembly", () => {
    // If a builder is renamed, the scan above would pass while blind to it.
    const calls = new Set(
      calledNames(functionBody(sourceFile, "createMcpProductionApplications")),
    );

    expect([...applicationBuilders].filter((name) => !calls.has(name))).toEqual(
      [],
    );
  });
});

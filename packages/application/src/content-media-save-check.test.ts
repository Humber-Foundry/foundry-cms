import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// A photo change runs the query checkMediaOccurrenceSave before it writes the
// photo store, and saveMediaOccurrence then saves the draft. The two must run
// one shared check function, or the query can pass a save that the draft then
// refuses, after the photo store was written (#446). The parity cases in
// content-revisions.test.ts prove the two give equal refusals today. This
// scan reads the source and fails if either stops calling the shared
// function, or if the save starts to run a moved check of its own.

const source = ts.createSourceFile(
  "content-revisions.ts",
  readFileSync(resolve(import.meta.dirname, "content-revisions.ts"), "utf8"),
  ts.ScriptTarget.Latest,
  true,
);

/** The name of the function that holds every check made in advance. */
const sharedCheck = "checkMediaOccurrenceSave";

/** The calls that moved into the shared check and must not come back. */
const movedChecks = new Set([
  "requireUniqueSectionIds",
  "findPageByMediaOccurrenceId",
  "getRevision",
]);

function nodesNamed(name: string) {
  const found: ts.Node[] = [];
  const visit = (node: ts.Node) => {
    if (
      (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) &&
      node.name !== undefined &&
      ts.isIdentifier(node.name) &&
      node.name.text === name
    ) {
      found.push(node);
    }
    node.forEachChild(visit);
  };
  visit(source);
  return found;
}

function calledNames(node: ts.Node) {
  const names: string[] = [];
  const visit = (child: ts.Node) => {
    if (ts.isCallExpression(child)) {
      const callee = child.expression;
      if (ts.isIdentifier(callee)) names.push(callee.text);
      if (ts.isPropertyAccessExpression(callee)) names.push(callee.name.text);
    }
    child.forEachChild(visit);
  };
  node.forEachChild(visit);
  return names;
}

describe("the photo save and its check run one shared function (#446)", () => {
  it("has one shared check function", () => {
    expect(
      nodesNamed(sharedCheck).filter(ts.isFunctionDeclaration),
    ).toHaveLength(1);
  });

  it("answers the query by calling the shared function", () => {
    const [query, ...others] = nodesNamed(sharedCheck).filter(
      ts.isMethodDeclaration,
    );
    expect(others).toHaveLength(0);
    expect(calledNames(query!)).toStrictEqual([sharedCheck]);
  });

  it("saves a photo by calling the shared function, not a copy of its checks", () => {
    const [save, ...others] = nodesNamed("saveMediaOccurrence");
    expect(others).toHaveLength(0);
    const called = calledNames(save!);

    expect(called.filter((name) => name === sharedCheck)).toHaveLength(1);
    expect(called.filter((name) => movedChecks.has(name))).toStrictEqual([]);
  });
});

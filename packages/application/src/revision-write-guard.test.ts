import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * A stored draft that uses a section id more than once takes no write
 * (ADR-0072). The check runs in the two functions that write a revision:
 * `persistDefinitionMutationWithReplay` and `saveMediaOccurrence`. This scan
 * fails when a `.persist(` call appears anywhere else, so a new write path
 * cannot go around the check.
 */
const guardedWriters = new Set([
  "persistDefinitionMutationWithReplay",
  "saveMediaOccurrence",
]);

const repositoryRoot = join(import.meta.dirname, "../../..");
const scannedDirectories = ["packages", "apps"];
const skippedDirectories = new Set([
  "node_modules",
  ".next",
  ".open-next",
  "dist",
  ".wrangler",
]);

type PersistCall = Readonly<{ file: string; writer: string | null }>;

/** The name of the nearest named function or method around `node`. */
function enclosingWriter(node: ts.Node): string | null {
  for (let parent = node.parent; parent !== undefined; parent = parent.parent) {
    if (
      (ts.isFunctionDeclaration(parent) || ts.isMethodDeclaration(parent)) &&
      parent.name !== undefined
    ) {
      return parent.name.getText();
    }
  }
  return null;
}

/**
 * Every use of `persist` in `source`, with the function it is in: a call,
 * `store["persist"]`, a destructured `persist` and `.persist` read without a
 * call. It reads the syntax only, so a write reached some other way, such as
 * through a computed key, is not found.
 */
function persistCalls(file: string, source: string): PersistCall[] {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const calls: PersistCall[] = [];
  const visit = (node: ts.Node): void => {
    if (
      (ts.isPropertyAccessExpression(node) && node.name.text === "persist") ||
      (ts.isElementAccessExpression(node) &&
        ts.isStringLiteralLike(node.argumentExpression) &&
        node.argumentExpression.text === "persist") ||
      (ts.isBindingElement(node) &&
        (node.propertyName ?? node.name).getText() === "persist")
    ) {
      calls.push({ file, writer: enclosingWriter(node) });
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return calls;
}

/** The calls that are not inside a guarded writer. */
function unguarded(calls: ReadonlyArray<PersistCall>): PersistCall[] {
  return calls.filter(
    ({ file, writer }) =>
      !file.endsWith("packages/application/src/content-revisions.ts") ||
      writer === null ||
      !guardedWriters.has(writer),
  );
}

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      return skippedDirectories.has(entry.name) ? [] : sourceFiles(path);
    }
    return /\.(ts|tsx|mts)$/u.test(entry.name) &&
      !/\.test\.(ts|tsx)$/u.test(entry.name) &&
      !entry.name.endsWith(".d.ts")
      ? [path]
      : [];
  });
}

describe("the scan for revision writes outside the section id check (#434)", () => {
  it("finds every revision write inside a guarded writer", () => {
    const calls = scannedDirectories
      .flatMap((directory) => sourceFiles(join(repositoryRoot, directory)))
      .flatMap((file) =>
        persistCalls(
          relative(repositoryRoot, file).split("\\").join("/"),
          readFileSync(file, "utf8"),
        ),
      );

    expect(calls.map(({ writer }) => writer).sort()).toEqual([
      "persistDefinitionMutationWithReplay",
      "saveMediaOccurrence",
    ]);
    expect(unguarded(calls)).toEqual([]);
  });

  it("reports a write in any other function or file", () => {
    const file = "packages/application/src/content-revisions.ts";
    expect(
      unguarded(
        persistCalls(
          file,
          `async function saveSomethingElse(store) { await store.persist({}); }`,
        ),
      ),
    ).toEqual([{ file, writer: "saveSomethingElse" }]);
    for (const write of [
      `store["persist"](command)`,
      `const { persist } = store; persist(command)`,
      `const write = store.persist.bind(store)`,
    ]) {
      expect(
        unguarded(persistCalls(file, `function other(store, command) { ${write} }`)),
      ).toEqual([{ file, writer: "other" }]);
    }
    expect(
      unguarded(
        persistCalls(
          "packages/application/src/other.ts",
          `async function persistDefinitionMutationWithReplay(store) { await store.persist({}); }`,
        ),
      ),
    ).toHaveLength(1);
  });
});

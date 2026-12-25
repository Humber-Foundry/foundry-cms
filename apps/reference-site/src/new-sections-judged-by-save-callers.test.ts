import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * Only browser recovery may skip the scaffold check of a new section (#548).
 * The save judges that section later, with the stored originals. Any other
 * caller would let a protected value through with nothing to judge it.
 */

const repositoryRoot = resolve(import.meta.dirname, "../../..");
const option = "newSectionsJudgedBySave";
const sourceFile = /\.(ts|tsx|mts|mjs)$/u;
const testFile = /\.test\.(ts|tsx|mts|mjs)$/u;

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      return entry.name === "node_modules" || entry.name.startsWith(".") ? [] : sourceFiles(path);
    }
    return sourceFile.test(entry.name) && !testFile.test(entry.name) ? [path] : [];
  });
}

describe(`the ${option} option (#548)`, () => {
  it("is named only where it is defined and in browser recovery", () => {
    const naming = ["apps", "packages"]
      .flatMap((top) => sourceFiles(join(repositoryRoot, top)))
      .filter((path) => readFileSync(path, "utf8").includes(option))
      .map((path) => relative(repositoryRoot, path))
      .sort();

    expect(naming).toEqual([
      "apps/reference-site/src/content-editor-recovery.ts",
      "packages/site-definition/src/component-composition.ts",
    ]);
  });
});

import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * The page field browser tests (#441, #485) deliver another tab's save in a
 * task of its own, as the dashboard does: the dashboard gets a revision
 * head from its own fetch, never from inside an input event. A render made
 * inside a keystroke's own input event puts the old value back into a
 * controlled input before React's change handler reads it, so that
 * keystroke never reaches the editor (#485).
 *
 * This scan checks that premise in the product code of the reference site.
 * It fails when `flushSync`, or a native "input" or "beforeinput" listener,
 * is added to `components` or `src`. Tests and their support files are not
 * product code, so they are not scanned. Like the other scan tests, it
 * guards against an honest omission only: a pattern written another way is
 * not found.
 */

const appRoot = join(import.meta.dirname, "..");

/** The patterns the scan refuses, each with a name for the failure. */
const forbidden: ReadonlyArray<Readonly<{ name: string; pattern: RegExp }>> = [
  { name: "flushSync", pattern: /\bflushSync\b/u },
  {
    name: 'a native "input" or "beforeinput" listener',
    pattern: /addEventListener\(\s*["'`](?:before)?input["'`]/u,
  },
];

/** The names of the forbidden patterns that `source` holds. */
function forbiddenIn(source: string): string[] {
  return forbidden.filter(({ pattern }) => pattern.test(source)).map(({ name }) => name);
}

function productFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      return entry.name === "node_modules" ||
        entry.name.startsWith(".") ||
        entry.name === "test-support" ||
        entry.name === "__screenshots__"
        ? []
        : productFiles(path);
    }
    return /\.(ts|tsx|mts|mjs)$/u.test(entry.name) &&
      !/\.test\.(ts|tsx|mjs)$/u.test(entry.name) &&
      !entry.name.endsWith(".d.ts")
      ? [path]
      : [];
  });
}

describe("the scan for renders inside an input event (#485)", () => {
  it("finds flushSync", () => {
    expect(forbiddenIn('import { flushSync } from "react-dom";')).toEqual(["flushSync"]);
    expect(forbiddenIn("flushSync(() => root.render(element));")).toEqual(["flushSync"]);
  });

  it('finds a native "input" listener and a native "beforeinput" listener', () => {
    const listener = 'a native "input" or "beforeinput" listener';
    expect(forbiddenIn('field.addEventListener("input", onInput);')).toEqual([listener]);
    expect(forbiddenIn("field.addEventListener('beforeinput', guard, true);")).toEqual([listener]);
    expect(forbiddenIn("field.addEventListener(\n  `input`,\n  onInput,\n);")).toEqual([listener]);
  });

  it("allows React's own input props and other listeners", () => {
    expect(forbiddenIn("<input onInput={onInput} onChange={onChange} />")).toEqual([]);
    expect(forbiddenIn('field.addEventListener("inputmode", onMode);')).toEqual([]);
    expect(forbiddenIn('window.addEventListener("focus", onFocus);')).toEqual([]);
    expect(forbiddenIn("const syncFlush = flushSyncLater;")).toEqual([]);
  });
});

describe("the product code of the reference site's components and src", () => {
  const files = [
    ...productFiles(join(appRoot, "components")),
    ...productFiles(join(appRoot, "src")),
  ];

  it("scans the page editor's own files", () => {
    // Proves the walk reaches the files the rule is about, so the scan
    // cannot pass by reading nothing.
    const names = files.map((file) => relative(appRoot, file));
    expect(names).toContain(join("components", "content-editor.tsx"));
    expect(names).toContain(join("components", "page-field-changed-elsewhere.tsx"));
    expect(names.some((name) => name.includes("test-support"))).toBe(false);
  });

  it("never renders inside an input event: no flushSync and no native input listener", () => {
    const found = files.flatMap((file) =>
      forbiddenIn(readFileSync(file, "utf8")).map(
        (name) => `${relative(appRoot, file)}: ${name}`,
      ),
    );
    expect(found).toEqual([]);
  });
});

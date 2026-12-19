import { expect } from "vitest";

import {
  contentEditorAutosaveDelayMs,
  contentEditorAutosaveRetryMs,
} from "../content-editor-persistence";

declare module "vitest" {
  interface TaskMeta {
    /** The number of saves the test sent (#456). */
    saveCount?: number;
  }
}

type NamedTask = Readonly<{
  name: string;
  suite?: NamedTask | undefined;
}>;

/** A test: its name, and the metadata Vitest gives to reporters. */
type CountedTask = NamedTask & Readonly<{ meta: { saveCount?: number } }>;

/** A test's full name: its describe blocks and its own name, joined by " > ". */
export function fullTestName(task: NamedTask): string {
  const names: string[] = [];
  for (let current: NamedTask | undefined = task; current !== undefined; current = current.suite) {
    if (current.name !== "") names.unshift(current.name);
  }
  return names.join(" > ");
}

/**
 * Checks the exact number of saves a test sent (#456). It first waits one
 * autosave interval, the real delay and the real retry wait, so a save that
 * autosave starts after the test's last step is counted too. The count is
 * put in the test's metadata, which the JSON reporter writes for every test,
 * passed or failed. It is also written to the console, which browser mode
 * shows only for a failed test.
 *
 * `expected` maps each full test name to its count. While `recorded` is
 * false, a test with no entry only writes its count. Once it is true, every
 * test must have an entry.
 */
export async function checkSaveCount(
  task: CountedTask,
  expected: Readonly<Record<string, number>>,
  recorded: boolean,
  count: () => number,
): Promise<void> {
  await new Promise((resolve) =>
    window.setTimeout(resolve, contentEditorAutosaveDelayMs + contentEditorAutosaveRetryMs),
  );
  const name = fullTestName(task);
  const actual = count();
  task.meta.saveCount = actual;
  console.log(`#456 saves ${JSON.stringify({ name, actual })}`);
  if (!recorded && !(name in expected)) return;
  expect(name in expected, `no save count is recorded for "${name}"`).toBe(true);
  expect(actual, `saves sent by "${name}"`).toBe(expected[name]);
}

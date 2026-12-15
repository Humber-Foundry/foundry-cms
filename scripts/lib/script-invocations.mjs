/**
 * Find the scripts that the repository actually runs (#416).
 *
 * A script is run when one of these starts it with `node`:
 *
 * - a value in the `scripts` object of package.json;
 * - a `run:` value in a GitHub Actions workflow;
 * - a script that is itself run, through a string literal that holds the
 *   script's path (for example the path in a `spawn` call).
 *
 * A name in a comment does not count. Workflow comments and shell comment
 * lines are dropped. In a script, only string literals count, so a comment
 * that names another script is not a start.
 */
import { posix } from "node:path";

import ts from "typescript";

const nodeCommand = /(?:^|[\s;&|(])node\s+(?:-\S+\s+)*["']?([^\s"';&|)]+\.mjs)\b/g;

/** Make a path relative to the repository root, with forward slashes. */
function normalize(path) {
  return posix.normalize(path.replace(/^\.\//, ""));
}

/** Drop shell comments: whole comment lines, and text after " #". */
function withoutShellComments(command) {
  return command
    .split("\n")
    .filter((line) => !line.trim().startsWith("#"))
    .map((line) => line.replace(/\s#.*$/, ""))
    .join("\n");
}

/** Every `.mjs` path that a shell command starts with `node`. */
export function scriptsStartedByCommand(command) {
  const paths = [];
  for (const match of withoutShellComments(command).matchAll(nodeCommand)) {
    paths.push(normalize(match[1]));
  }
  return paths;
}

/**
 * Every `run:` value in a workflow file. It reads one-line values and `|` or
 * `>` block values. YAML comment lines never match, because they start
 * with "#".
 */
export function workflowRunCommands(workflowText) {
  const lines = workflowText.split("\n");
  const commands = [];
  for (let index = 0; index < lines.length; index += 1) {
    const match = /^(\s*)(?:-\s+)?run:\s*(.*)$/.exec(lines[index]);
    if (!match) continue;
    const keyIndent = match[1].length;
    const value = match[2].replace(/\s#.*$/, "").trim();
    if (/^[|>][+-]?$/.test(value)) {
      const block = [];
      while (
        index + 1 < lines.length &&
        (lines[index + 1].trim() === "" ||
          /^\s*/.exec(lines[index + 1])[0].length > keyIndent)
      ) {
        index += 1;
        block.push(lines[index]);
      }
      commands.push(block.join("\n"));
    } else {
      commands.push(value.replace(/^(["'])(.*)\1$/, "$2"));
    }
  }
  return commands;
}

/** Every string literal in a script that ends with a `.mjs` path. */
export function scriptPathsInStringLiterals(sourceText) {
  const source = ts.createSourceFile(
    "script.mjs",
    sourceText,
    ts.ScriptTarget.Latest,
    false,
    ts.ScriptKind.JS,
  );
  const paths = [];
  const visit = (node) => {
    if (
      (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) &&
      /^[^\s]+\.mjs$/.test(node.text)
    ) {
      paths.push(normalize(node.text));
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return paths;
}

/**
 * The set of script paths that are run.
 *
 * @param {object} input
 * @param {Record<string, string>} input.packageScripts The package.json
 *   `scripts` object.
 * @param {string[]} input.workflowTexts The text of each workflow file.
 * @param {(path: string) => string | undefined} input.readScript Returns the
 *   source of a script path, or undefined when there is no such file.
 */
export function scriptsThatRun({ packageScripts, workflowTexts, readScript }) {
  const commands = [
    ...Object.values(packageScripts),
    ...workflowTexts.flatMap(workflowRunCommands),
  ];
  const run = new Set();
  const toRead = commands.flatMap(scriptsStartedByCommand);
  while (toRead.length > 0) {
    const path = toRead.pop();
    if (run.has(path)) continue;
    run.add(path);
    const source = readScript(path);
    if (source === undefined) continue;
    for (const literal of scriptPathsInStringLiterals(source)) {
      // A literal names a script by its path from the repository root.
      if (readScript(literal) !== undefined) toRead.push(literal);
    }
  }
  return run;
}

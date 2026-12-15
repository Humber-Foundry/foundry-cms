/**
 * Find the scripts that a package.json script or a Product CI step starts
 * (#416).
 *
 * The rule is narrow on purpose. A script counts as started only in these
 * cases:
 *
 * - A shell command part has `node` as its command word (after any
 *   VAR=value prefixes), and the script path is its first argument that is
 *   not a flag. Parts are split on `&&`, `||`, `;` and `|`. When the first
 *   part of a command is `false`, no part after it counts.
 * - The command is a value in the `scripts` object of package.json, or a
 *   `run:` value of a workflow step. A step whose `if:` is `false` or
 *   `${{ false }}` counts nothing. Comments do not count.
 * - A started script passes the path as a string literal to a child process
 *   call (spawn, spawnSync, execFile, execFileSync, fork), directly or as an
 *   element of an array literal. For exec and execSync, the string literal
 *   is a shell command, and the first rule reads it.
 *
 * A path built by another call, such as join(root, "scripts/x.mjs"), does
 * not count.
 */
import { posix } from "node:path";

import ts from "typescript";

const childProcessPathCalls = new Set([
  "spawn",
  "spawnSync",
  "execFile",
  "execFileSync",
  "fork",
]);
const childProcessShellCalls = new Set(["exec", "execSync"]);

/** Make a path relative to the repository root, with forward slashes. */
function normalize(path) {
  return posix.normalize(path.replace(/^\.\//, ""));
}

function unquote(word) {
  return word.replace(/^(["'])(.*)\1$/, "$2");
}

/** Drop shell comments: whole comment lines, and text after " #". */
function withoutShellComments(command) {
  return command
    .split("\n")
    .filter((line) => !line.trim().startsWith("#"))
    .map((line) => line.replace(/\s#.*$/, ""));
}

/** The script path that one command part starts with node, if any. */
function scriptStartedByPart(part) {
  const words = part.trim().split(/\s+/).filter(Boolean).map(unquote);
  let index = 0;
  while (index < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[index])) {
    index += 1;
  }
  if (words[index] !== "node") return undefined;
  const firstArgument = words
    .slice(index + 1)
    .find((word) => !word.startsWith("-"));
  if (firstArgument === undefined || !/\.mjs$/.test(firstArgument)) {
    return undefined;
  }
  return normalize(firstArgument);
}

/** Every `.mjs` path that a shell command starts with `node`. */
export function scriptsStartedByCommand(command) {
  const paths = [];
  for (const line of withoutShellComments(command)) {
    const parts = line.split(/&&|\|\||;|\|/);
    if (parts[0].trim() === "false") continue;
    for (const part of parts) {
      const path = scriptStartedByPart(part);
      if (path !== undefined) paths.push(path);
    }
  }
  return paths;
}

function indentOf(line) {
  return /^\s*/.exec(line)[0].length;
}

function isNeverTrue(condition) {
  const value = unquote(condition.replace(/\s#.*$/, "").trim()).trim();
  return value === "false" || /^\$\{\{\s*false\s*\}\}$/.test(value);
}

/**
 * Whether the step that holds line `runIndex` has an `if:` that is never
 * true. A step starts at a "- " list item and ends at the next line with the
 * same or a smaller indent.
 */
function stepNeverRuns(lines, runIndex) {
  let start = runIndex;
  while (start >= 0 && !/^\s*-\s/.test(lines[start])) start -= 1;
  if (start < 0) return false;
  const dashIndent = indentOf(lines[start]);
  // The step's keys line up with the first key after "- ".
  const keyIndent = /^\s*-\s+/.exec(lines[start])[0].length;
  for (let index = start; index < lines.length; index += 1) {
    let line = lines[index];
    if (index === start) {
      line = " ".repeat(keyIndent) + line.slice(keyIndent);
    } else if (line.trim() !== "" && !line.trim().startsWith("#")) {
      if (indentOf(line) <= dashIndent) break;
    }
    const match = /^(\s*)if:\s*(.*)$/.exec(line);
    if (match && match[1].length === keyIndent && isNeverTrue(match[2])) {
      return true;
    }
  }
  return false;
}

/**
 * Every `run:` value in a workflow file. It reads one-line values and `|` or
 * `>` block values. YAML comment lines never match, because they start
 * with "#". A step whose `if:` is never true gives no value.
 */
export function workflowRunCommands(workflowText) {
  const lines = workflowText.split("\n");
  const commands = [];
  for (let index = 0; index < lines.length; index += 1) {
    const match = /^(\s*)(?:-\s+)?run:\s*(.*)$/.exec(lines[index]);
    if (!match) continue;
    const runIndex = index;
    const keyIndent = match[1].length;
    const value = match[2].replace(/\s#.*$/, "").trim();
    let command;
    if (/^[|>][+-]?$/.test(value)) {
      const block = [];
      while (
        index + 1 < lines.length &&
        (lines[index + 1].trim() === "" || indentOf(lines[index + 1]) > keyIndent)
      ) {
        index += 1;
        block.push(lines[index]);
      }
      command = block.join("\n");
    } else {
      command = unquote(value);
    }
    if (!stepNeverRuns(lines, runIndex)) commands.push(command);
  }
  return commands;
}

function calledName(expression) {
  if (ts.isIdentifier(expression)) return expression.text;
  if (ts.isPropertyAccessExpression(expression)) return expression.name.text;
  return undefined;
}

function isStringLiteral(node) {
  return ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node);
}

/** Every script path that a script passes to a child process call. */
export function scriptsStartedByChildProcess(sourceText) {
  const source = ts.createSourceFile(
    "script.mjs",
    sourceText,
    ts.ScriptTarget.Latest,
    false,
    ts.ScriptKind.JS,
  );
  const paths = [];
  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      const name = calledName(node.expression);
      const literals = node.arguments.flatMap((argument) => {
        if (isStringLiteral(argument)) return [argument.text];
        if (ts.isArrayLiteralExpression(argument)) {
          return argument.elements.filter(isStringLiteral).map((e) => e.text);
        }
        return [];
      });
      if (childProcessPathCalls.has(name)) {
        for (const literal of literals) {
          if (/^[^\s]+\.mjs$/.test(literal)) paths.push(normalize(literal));
        }
      } else if (childProcessShellCalls.has(name)) {
        for (const literal of literals) {
          paths.push(...scriptsStartedByCommand(literal));
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return paths;
}

/**
 * The set of script paths that are started.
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
  const started = new Set();
  const toRead = commands.flatMap(scriptsStartedByCommand);
  while (toRead.length > 0) {
    const path = toRead.pop();
    if (started.has(path)) continue;
    started.add(path);
    const source = readScript(path);
    if (source === undefined) continue;
    toRead.push(...scriptsStartedByChildProcess(source));
  }
  return started;
}

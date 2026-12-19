/**
 * Find the scripts that a package.json script or a Product CI step starts
 * (#416).
 *
 * The rule is narrow on purpose. A script counts as started only in these
 * cases:
 *
 * - A shell command part has `node` as its command word (after any
 *   VAR=value prefixes), and the script path is the first argument of node
 *   that is not a flag. The path must end at `.mjs`. Quotes are respected:
 *   a quoted string is one word, and `&&`, `||`, `;` and `|` inside quotes
 *   do not split. A line that ends in `\` continues on the next line. When
 *   the first part of a command is `false`, no part after it counts.
 * - If node has --check, -c, -e, --eval, -p, --print, -h, --help, -v or
 *   --version before the path, node does not run the path, so the part
 *   counts nothing. The value of a flag that takes a separate value (for
 *   example --import) is not read as the path.
 * - The command is a value in the `scripts` object of package.json, or a
 *   `run:` value of a workflow step. A step whose `if:` is `false` or
 *   `${{ false }}` counts nothing. Comments do not count.
 * - A started script starts a child process with node:
 *   spawn, spawnSync, execFile or execFileSync with the program "node" or
 *   process.execPath, and the path as a string literal in the argument
 *   array, read by the node argument rules above; or fork with the path as
 *   a string literal first argument. For exec and execSync, a string
 *   literal argument is a shell command, and the shell rules read it.
 *
 * A path built by another call, such as join(root, "scripts/x.mjs"), does
 * not count.
 */
import { posix } from "node:path";

import ts from "typescript";

const childProcessNodeCalls = new Set([
  "spawn",
  "spawnSync",
  "execFile",
  "execFileSync",
]);
const childProcessShellCalls = new Set(["exec", "execSync"]);

// With one of these, node does not run the script path.
const nodeFlagsThatRunNoScript = new Set([
  "--check",
  "-c",
  "-e",
  "--eval",
  "-p",
  "--print",
  "-h",
  "--help",
  "-v",
  "--version",
]);
// These take their value as the next word.
const nodeFlagsWithSeparateValue = new Set([
  "-r",
  "--require",
  "--import",
  "--loader",
  "--experimental-loader",
  "-C",
  "--conditions",
  "--input-type",
]);

/** Make a path relative to the repository root, with forward slashes. */
function normalize(path) {
  return posix.normalize(path.replace(/^\.\//, ""));
}

/**
 * The script path that node runs, from the words after `node`, or
 * undefined. A word is undefined when it is not a known string (a value
 * built in code); such a word in the path position counts nothing.
 */
function scriptRunByNodeArguments(words) {
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index];
    if (word === undefined) return undefined;
    if (word.startsWith("-")) {
      const name = word.split("=")[0];
      if (nodeFlagsThatRunNoScript.has(name)) return undefined;
      if (nodeFlagsWithSeparateValue.has(word)) index += 1;
      continue;
    }
    return /\.mjs$/.test(word) ? normalize(word) : undefined;
  }
  return undefined;
}

/**
 * Split shell text into commands, each a list of parts, each a list of
 * words. Single and double quotes are respected, a `#` that starts a word
 * starts a comment, and a backslash before a new line joins the lines.
 */
export function shellCommands(text) {
  const commands = [];
  let parts = [];
  let words = [];
  let word = "";
  let inWord = false;
  const endWord = () => {
    if (inWord) words.push(word);
    word = "";
    inWord = false;
  };
  const endPart = () => {
    endWord();
    parts.push(words);
    words = [];
  };
  const endCommand = () => {
    endPart();
    if (parts.some((part) => part.length > 0)) commands.push(parts);
    parts = [];
  };
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === "\\") {
      const next = text[index + 1];
      index += 1;
      if (next === "\n" || next === undefined) continue;
      word += next;
      inWord = true;
    } else if (char === "'" || char === '"') {
      const close = text.indexOf(char, index + 1);
      const end = close === -1 ? text.length : close;
      word += text.slice(index + 1, end);
      inWord = true;
      index = end;
    } else if (char === "#" && !inWord) {
      while (index + 1 < text.length && text[index + 1] !== "\n") index += 1;
    } else if (char === "\n") {
      endCommand();
    } else if (/\s/.test(char)) {
      endWord();
    } else if (char === ";") {
      endPart();
    } else if (char === "&" && text[index + 1] === "&") {
      endPart();
      index += 1;
    } else if (char === "|") {
      endPart();
      if (text[index + 1] === "|") index += 1;
    } else {
      word += char;
      inWord = true;
    }
  }
  endCommand();
  return commands;
}

/** The script path that one command part starts with node, if any. */
function scriptStartedByPart(words) {
  let index = 0;
  while (index < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[index])) {
    index += 1;
  }
  if (words[index] !== "node") return undefined;
  return scriptRunByNodeArguments(words.slice(index + 1));
}

/** Every `.mjs` path that a shell command starts with `node`. */
export function scriptsStartedByCommand(command) {
  const paths = [];
  for (const parts of shellCommands(command)) {
    if (parts[0].length === 1 && parts[0][0] === "false") continue;
    for (const part of parts) {
      const path = scriptStartedByPart(part);
      if (path !== undefined) paths.push(path);
    }
  }
  return paths;
}

function unquote(word) {
  return word.replace(/^(["'])(.*)\1$/, "$2");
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

/** Whether a call argument is the literal "node" or process.execPath. */
function isNodeProgram(argument) {
  if (argument === undefined) return false;
  if (isStringLiteral(argument)) return argument.text === "node";
  return (
    ts.isPropertyAccessExpression(argument) &&
    ts.isIdentifier(argument.expression) &&
    argument.expression.text === "process" &&
    argument.name.text === "execPath"
  );
}

/** Every script path that a script starts with node as a child process. */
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
      const [first, second] = node.arguments;
      if (
        childProcessNodeCalls.has(name) &&
        isNodeProgram(first) &&
        second !== undefined &&
        ts.isArrayLiteralExpression(second)
      ) {
        // An element that is not a string literal is a value built in
        // code. It is undefined here, so it never counts as the path.
        const words = second.elements.map((element) =>
          isStringLiteral(element) ? element.text : undefined,
        );
        const path = scriptRunByNodeArguments(words);
        if (path !== undefined) paths.push(path);
      } else if (
        name === "fork" &&
        first !== undefined &&
        isStringLiteral(first) &&
        /^[^\s]+\.mjs$/.test(first.text)
      ) {
        paths.push(normalize(first.text));
      } else if (
        childProcessShellCalls.has(name) &&
        first !== undefined &&
        isStringLiteral(first)
      ) {
        paths.push(...scriptsStartedByCommand(first.text));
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

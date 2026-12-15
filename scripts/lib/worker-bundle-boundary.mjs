/**
 * The custom Worker entry, `apps/reference-site/custom-worker.ts`, is bundled
 * by Wrangler outside Next's react-server build. There, `server-only` always
 * throws, and `foundry/site-definition.server.ts` must not load (#387). These
 * helpers read the esbuild metafile of the deploy bundle and name every such
 * module that the entry reaches, by static or dynamic import.
 *
 * The walk does not go into OpenNext's generated `.open-next/` files. Next
 * builds those with its own rules, and they are not the entry's own modules.
 */

export const serverOnlyThrowText =
  "This module cannot be imported from a Client Component module";

const forbiddenModulePattern =
  /(^|\/)node_modules\/server-only\/|(^|\/)foundry\/site-definition\.server\.tsx?$/u;

function isOpenNextOutput(path) {
  return /(^|\/)\.open-next\//u.test(path);
}

const workerEntryPattern = /(^|\/)custom-worker\.ts$/u;

/**
 * Every input the entry reaches, with the input that first imported it. It
 * does not go into OpenNext's output or past external imports.
 */
function walkFromEntry(metafile) {
  const inputs = metafile?.inputs ?? {};
  const entry = Object.keys(inputs).find((path) =>
    workerEntryPattern.test(path),
  );
  if (entry === undefined) {
    throw new Error("worker_bundle_entry_not_in_metafile");
  }
  const parent = new Map();
  const reached = new Set([entry]);
  const queue = [entry];
  while (queue.length > 0) {
    const path = queue.shift();
    for (const imported of inputs[path]?.imports ?? []) {
      if (
        imported.external === true ||
        reached.has(imported.path) ||
        isOpenNextOutput(imported.path)
      ) {
        continue;
      }
      reached.add(imported.path);
      parent.set(imported.path, path);
      if (inputs[imported.path] !== undefined) queue.push(imported.path);
    }
  }
  return { reached, parent };
}

/**
 * The chains from the entry to each forbidden module, as arrays of metafile
 * input paths. An empty array means the entry reaches none.
 */
export function forbiddenWorkerModuleChains(metafile) {
  const { reached, parent } = walkFromEntry(metafile);
  return [...reached]
    .filter((path) => forbiddenModulePattern.test(path))
    .sort()
    .map((path) => {
      const chain = [path];
      while (parent.has(chain[0])) chain.unshift(parent.get(chain[0]));
      return chain;
    });
}

/** The repository's own modules that the entry reaches, sorted. */
export function reachableOwnWorkerModules(metafile) {
  return [...walkFromEntry(metafile).reached]
    .filter((path) => !path.includes("node_modules/"))
    .sort();
}

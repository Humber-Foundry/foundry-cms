/**
 * The custom Worker entry, `apps/reference-site/custom-worker.ts`, is bundled
 * by Wrangler outside Next's react-server build. There, `server-only` always
 * throws, and `foundry/site-definition.server.ts` must not load (#387). These
 * helpers read the esbuild metafile of the deploy bundle and name every such
 * module that the entry reaches, by static or dynamic import.
 *
 * The walk does not go into OpenNext's generated `.open-next/` files. Next
 * builds those with its own rules, and they are not the entry's own modules.
 *
 * An import that esbuild leaves external has no input of its own, so the walk
 * does not follow it. It still checks the external specifier itself: an
 * external `server-only`, Site Definition module or `@opennextjs/cloudflare`
 * would load at run time.
 *
 * Known limit: a dynamic import whose path is not a literal string does not
 * appear in the metafile, so these helpers cannot see it.
 */

/**
 * The first sentence of the message that `node_modules/server-only/index.js`
 * throws. The package writes the message as two string parts. A bundler may
 * join them or keep them apart, and the first sentence is whole in both forms.
 * No module of ours may hold this sentence whole: the MCP failure report keeps
 * only a hash of the message (#387).
 */
export const serverOnlyThrowText =
  "This module cannot be imported from a Client Component module";

/** True when bundle text holds the message that server-only throws. */
export function bundleHoldsServerOnlyText(text) {
  return text.includes(serverOnlyThrowText);
}

const forbiddenModulePattern =
  /(^|\/)node_modules\/server-only\/|(^|\/)foundry\/site-definition\.server\.tsx?$/u;

const openNextOutputPattern = /(^|\/)\.open-next\//u;

const workerEntryPattern = /(^|\/)custom-worker\.ts$/u;

const forbiddenExternalPattern =
  /^server-only(\/|$)|(^|\/)site-definition\.server(\.tsx?)?$/u;

const cloudflareContextPackagePattern =
  /(^|\/)node_modules\/@opennextjs\/cloudflare\//u;

const cloudflareContextExternalPattern = /^@opennextjs\/cloudflare(\/|$)/u;

function isForbidden(path, external) {
  return external
    ? forbiddenExternalPattern.test(path)
    : forbiddenModulePattern.test(path);
}

/**
 * Every input the entry reaches, with the input that first imported it, and
 * every external import of a reached input.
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
  const externals = [];
  const queue = [entry];
  while (queue.length > 0) {
    const path = queue.shift();
    for (const imported of inputs[path]?.imports ?? []) {
      if (imported.external === true) {
        externals.push({ importer: path, specifier: imported.path });
        continue;
      }
      if (
        reached.has(imported.path) ||
        openNextOutputPattern.test(imported.path)
      ) {
        continue;
      }
      reached.add(imported.path);
      parent.set(imported.path, path);
      if (inputs[imported.path] !== undefined) queue.push(imported.path);
    }
  }
  return { reached, parent, externals };
}

/**
 * The chains from the entry to each forbidden module, as arrays of metafile
 * input paths. An empty array means the entry reaches none.
 */
export function forbiddenWorkerModuleChains(metafile) {
  const { reached, parent, externals } = walkFromEntry(metafile);
  const chainTo = (path) => {
    const chain = [path];
    while (parent.has(chain[0])) chain.unshift(parent.get(chain[0]));
    return chain;
  };
  const bundled = [...reached]
    .filter((path) => isForbidden(path, false))
    .map(chainTo);
  const external = externals
    .filter(({ specifier }) => isForbidden(specifier, true))
    .map(({ importer, specifier }) => [...chainTo(importer), specifier]);
  return [...bundled, ...external].sort((a, b) =>
    a.at(-1).localeCompare(b.at(-1)),
  );
}

/** The repository's own modules that the entry reaches, sorted. */
export function reachableOwnWorkerModules(metafile) {
  return [...walkFromEntry(metafile).reached]
    .filter((path) => !path.includes("node_modules/"))
    .sort();
}

/**
 * The repository's own modules that the entry reaches and that import
 * `@opennextjs/cloudflare`, the package of `getCloudflareContext`. That
 * function needs a request that OpenNext set up, which the custom Worker's
 * own routes do not have.
 */
export function cloudflareContextImporters(metafile) {
  const inputs = metafile?.inputs ?? {};
  return reachableOwnWorkerModules(metafile).filter((path) =>
    (inputs[path]?.imports ?? []).some((imported) =>
      imported.external === true
        ? cloudflareContextExternalPattern.test(imported.path)
        : cloudflareContextPackagePattern.test(imported.path),
    ),
  );
}

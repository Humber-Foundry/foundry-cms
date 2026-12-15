import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  forbiddenWorkerModuleChains,
  reachableOwnWorkerModules,
  serverOnlyThrowText,
} from "./lib/worker-bundle-boundary.mjs";
import { run, siteRoot } from "./lib/worker-harness.mjs";

/**
 * Proves that the custom Worker entry reaches no `server-only` module and no
 * `foundry/site-definition.server.ts` (#387). Run it after
 * `npm run build:worker`.
 *
 * 1. It makes the deploy bundle with `wrangler deploy --dry-run` and reads
 *    esbuild's metafile. It walks every static and dynamic import from
 *    `custom-worker.ts`, but not into OpenNext's generated `.open-next/`
 *    files, and fails on any forbidden module.
 * 2. It also fails if the bundle holds the text that `server-only` throws.
 *    OpenNext's own output does not hold that text, so a correct bundle
 *    passes.
 *
 * `--list` also prints every repository module the entry reaches.
 */

const directory = await mkdtemp(join(tmpdir(), "foundry-worker-boundary-"));
try {
  const metafilePath = join(directory, "meta.json");
  await run(
    "npx",
    [
      "wrangler",
      "deploy",
      "--dry-run",
      "--outdir",
      directory,
      "--metafile",
      metafilePath,
    ],
    { cwd: siteRoot, env: { ...process.env, CI: "1" } },
  );
  const metafile = JSON.parse(await readFile(metafilePath, "utf8"));
  if (process.argv.includes("--list")) {
    process.stdout.write(`${reachableOwnWorkerModules(metafile).join("\n")}\n`);
  }

  const failures = forbiddenWorkerModuleChains(metafile).map(
    (chain) => `the Worker entry reaches ${chain.at(-1)}: ${chain.join(" -> ")}`,
  );
  const bundles = (await readdir(directory)).filter((name) =>
    name.endsWith(".js"),
  );
  if (bundles.length === 0) {
    throw new Error("deploy_dry_run_wrote_no_bundle");
  }
  for (const name of bundles) {
    if ((await readFile(join(directory, name), "utf8")).includes(serverOnlyThrowText)) {
      failures.push(`${name} holds the text that server-only throws`);
    }
  }
  if (failures.length > 0) {
    throw new Error(`worker_bundle_boundary_failed:\n${failures.join("\n")}`);
  }
  process.stdout.write(
    "Worker bundle boundary: the custom Worker entry reaches no server-only module and no site-definition.server.ts.\n",
  );
} catch (error) {
  process.stderr.write(`${error?.stack ?? String(error)}\n`);
  process.exitCode = 1;
} finally {
  await rm(directory, { recursive: true, force: true });
}

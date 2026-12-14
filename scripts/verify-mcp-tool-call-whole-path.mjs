import { connectMcp, toolResult } from "./lib/mcp-client.mjs";
import { siteId, withWorkerHarness } from "./lib/worker-harness.mjs";

/**
 * An MCP client connects to the built Worker and calls two read tools.
 *
 * The client registers itself, the signed-in Owner approves the connection on
 * the consent screen, and the client exchanges the code for a token with PKCE.
 * Then it starts an MCP session and calls `foundry.site.get` and
 * `foundry.content.list`. The Worker runs in Wrangler's local runtime, which
 * refuses code made from strings as a deployed Worker does. So a tool input
 * check that compiles a schema at call time fails here with -32603 (#290).
 *
 * `--reuse-build` skips the build when the current source has just been
 * built, as Product CI does.
 */

try {
  await withWorkerHarness(
    { build: !process.argv.includes("--reuse-build") },
    async (harness) => {
      const visitor = await harness.newVisitorPage();
      const send = await connectMcp(harness, visitor.context().request, {
        scope: "site.read",
      });

      const site = toolResult(
        await send(2, "tools/call", {
          name: "foundry.site.get",
          arguments: {},
        }),
        "foundry.site.get",
      );
      if (site.siteId !== siteId) {
        throw new Error(`mcp_site_get_site:${site.siteId}`);
      }
      const content = toolResult(
        await send(3, "tools/call", {
          name: "foundry.content.list",
          arguments: { kind: null, limit: 20, cursor: null },
        }),
        "foundry.content.list",
      );
      if (!Array.isArray(content.items) || content.items.length === 0) {
        throw new Error(`mcp_content_list_items:${JSON.stringify(content)}`);
      }
      await visitor.context().close();

      if (harness.refusedOutbound.length > 0) {
        throw new Error(
          `worker_sent_unexpected_requests:${harness.refusedOutbound.join(", ")}`,
        );
      }
    },
  );
  process.stdout.write("MCP tool call whole path: ok\n");
} catch (error) {
  process.stderr.write(`${error?.stack ?? String(error)}\n`);
  process.exitCode = 1;
}

import { randomUUID } from "node:crypto";

import { connectMcp, toolResult } from "./lib/mcp-client.mjs";
import { siteId, withWorkerHarness } from "./lib/worker-harness.mjs";

/**
 * An MCP client connects to the built Worker and calls two read tools. A
 * second client, with the draft scope, then writes through MCP.
 *
 * The client registers itself, the signed-in Owner approves the connection on
 * the consent screen, and the client exchanges the code for a token with PKCE.
 * Then it starts an MCP session and calls `foundry.site.get` and
 * `foundry.content.list`. The Worker runs in Wrangler's local runtime, which
 * refuses code made from strings as a deployed Worker does. So a tool input
 * check that compiles a schema at call time fails here with -32603 (#290).
 *
 * The write steps open a draft workspace, change the home page title, upload
 * a photo and place it in a page's hero. They run the draft and media code
 * that the Worker loads only when a tool is called. A module there that the
 * Worker cannot load, such as one that imports `server-only`, makes the tool
 * answer TEMPORARILY_UNAVAILABLE (#387).
 *
 * `--reuse-build` skips the build when the current source has just been
 * built, as Product CI does.
 */

/** A small PNG the visitor's browser draws, as base64. */
async function drawnPhotoBase64(page) {
  return page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 640;
    canvas.height = 480;
    const context = canvas.getContext("2d");
    for (let column = 0; column < canvas.width; column += 32) {
      context.fillStyle = column % 64 === 0 ? "#14563d" : "#e7f0ea";
      context.fillRect(column, 0, 32, canvas.height);
    }
    const blob = await new Promise((resolve) => {
      canvas.toBlob(resolve, "image/png");
    });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let text = "";
    for (const byte of bytes) text += String.fromCharCode(byte);
    return btoa(text);
  });
}

async function writeThroughMcp(harness, visitor) {
  const send = await connectMcp(harness, visitor.context().request, {
    scope: "site.read content.draft",
  });
  const opened = toolResult(
    await send(2, "tools/call", {
      name: "foundry.workspace.open",
      arguments: { expectedRevision: 0, idempotencyKey: randomUUID() },
    }),
    "foundry.workspace.open",
  );
  if (typeof opened.workspaceId !== "string") {
    throw new Error(`mcp_workspace_open_id:${JSON.stringify(opened)}`);
  }
  const patched = toolResult(
    await send(3, "tools/call", {
      name: "foundry.content.patch",
      arguments: {
        workspaceId: opened.workspaceId,
        expectedRevision: opened.revision,
        idempotencyKey: randomUUID(),
        operations: [
          {
            op: "set",
            field: "section_hero.title",
            value: "A title written through MCP",
          },
        ],
      },
    }),
    "foundry.content.patch",
  );
  if (!(patched.revision > opened.revision)) {
    throw new Error(`mcp_content_patch_revision:${JSON.stringify(patched)}`);
  }
  const uploaded = toolResult(
    await send(4, "tools/call", {
      name: "foundry.media.upload",
      arguments: {
        fileName: "whole-path.png",
        bytesBase64: await drawnPhotoBase64(visitor),
        idempotencyKey: randomUUID(),
      },
    }),
    "foundry.media.upload",
  );
  if (uploaded.width !== 640 || uploaded.height !== 480) {
    throw new Error(`mcp_media_upload_size:${JSON.stringify(uploaded)}`);
  }
  const pages = toolResult(
    await send(5, "tools/call", {
      name: "foundry.content.list",
      arguments: { kind: "page", limit: 20, cursor: null },
    }),
    "foundry.content.list",
  );
  const page = pages.items?.[0];
  if (typeof page?.id !== "string") {
    throw new Error(`mcp_content_list_pages:${JSON.stringify(pages)}`);
  }
  const placed = toolResult(
    await send(6, "tools/call", {
      name: "foundry.media.place",
      arguments: {
        workspaceId: opened.workspaceId,
        expectedRevision: patched.revision,
        idempotencyKey: randomUUID(),
        pageId: page.id,
        slot: "hero",
        assetId: uploaded.assetId,
      },
    }),
    "foundry.media.place",
  );
  if (!(placed.revision > patched.revision)) {
    throw new Error(`mcp_media_place_revision:${JSON.stringify(placed)}`);
  }
}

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
      await writeThroughMcp(harness, visitor);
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

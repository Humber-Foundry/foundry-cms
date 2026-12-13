import { createHash, randomBytes } from "node:crypto";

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

const protocolVersion = "2025-11-25";
// The client's own loopback address. Nothing listens there: the check reads
// the code from the approval's redirect, and answers the address itself.
const redirectUri = "http://127.0.0.1:9/callback";

function base64Url(bytes) {
  return Buffer.from(bytes).toString("base64url");
}

async function expectStatus(response, status, label) {
  if (response.status() !== status) {
    throw new Error(
      `${label}_status:${response.status()}:${await response.text()}`,
    );
  }
}

async function registerClient(request, origin) {
  const response = await request.post(`${origin}/api/foundry-mcp/oauth/register`, {
    headers: { "content-type": "application/json" },
    data: {
      client_name: "Whole-path check",
      redirect_uris: [redirectUri],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code"],
      response_types: ["code"],
    },
  });
  await expectStatus(response, 201, "mcp_register");
  const registration = await response.json();
  if (typeof registration.client_id !== "string") {
    throw new Error(`mcp_register_client_id:${JSON.stringify(registration)}`);
  }
  return registration.client_id;
}

async function approveOnConsentScreen(harness, { clientId, challenge, state }) {
  const page = await harness.newSignedInPage();
  // Nothing listens at the client's address. The check answers it, so the
  // approval's redirect ends there.
  await page
    .context()
    .route(`${redirectUri}**`, (route) =>
      route.fulfill({ status: 200, body: "client callback" }),
    );
  const authorize = new URL(
    `${harness.origin}/api/foundry-cms/mcp/oauth/authorize`,
  );
  for (const [name, value] of Object.entries({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    resource: `${harness.origin}/api/foundry-mcp`,
    scope: "site.read",
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  })) {
    authorize.searchParams.set(name, value);
  }
  const consent = await page.goto(authorize.href, {
    waitUntil: "domcontentloaded",
  });
  if (consent?.status() !== 200) {
    throw new Error(`mcp_consent_status:${consent?.status()}`);
  }
  await page.getByRole("button", { name: "Approve this connection" }).waitFor();
  // The Owner's approval is the consent form's own fields, CSRF token
  // included. The check sends them with `fetch`. Clicking the button would
  // send them as a form, and Chromium refuses the form's 303 to the client's
  // address under the consent screen's `form-action 'self'` (#306).
  const approval = await page.locator("form").evaluate((form) =>
    new URLSearchParams(new FormData(form)).toString(),
  );
  // The consent screen allows no `fetch`, so the approval is sent from the
  // site's public page, which has the same origin.
  await page.goto(`${harness.origin}/`, { waitUntil: "domcontentloaded" });
  const approved = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === authorize.pathname,
  );
  await page.evaluate(
    ({ path, body }) =>
      fetch(path, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body,
        mode: "no-cors",
        // What happens after the redirect does not matter here. The check
        // reads the 303 itself below.
      }).then(
        () => undefined,
        () => undefined,
      ),
    { path: authorize.pathname, body: approval },
  );
  const answer = await approved;
  if (answer.status() !== 303) {
    throw new Error(`mcp_approval_status:${answer.status()}`);
  }
  const location = answer.headers().location;
  if (typeof location !== "string") {
    throw new Error(
      `mcp_approval_location_missing:${JSON.stringify(answer.headers())}`,
    );
  }
  const returned = new URL(location);
  const returnedState = returned.searchParams.get("state");
  if (returnedState !== state) {
    throw new Error(`mcp_approval_state_mismatch:${returnedState}`);
  }
  const code = returned.searchParams.get("code");
  if (code === null || code === "") {
    throw new Error(`mcp_approval_code_missing:${returned.href}`);
  }
  await page.context().close();
  return code;
}

async function exchangeCode(request, origin, { clientId, code, verifier }) {
  const response = await request.post(`${origin}/api/foundry-mcp/oauth/token`, {
    form: {
      grant_type: "authorization_code",
      code,
      client_id: clientId,
      redirect_uri: redirectUri,
      resource: `${origin}/api/foundry-mcp`,
      code_verifier: verifier,
    },
  });
  await expectStatus(response, 200, "mcp_token");
  const token = await response.json();
  if (typeof token.access_token !== "string") {
    // The token answer is not printed: it would hold a token.
    throw new Error(`mcp_token_access_token:${Object.keys(token).join(",")}`);
  }
  return token.access_token;
}

function mcpClient(request, origin, accessToken) {
  let sessionId;
  return async function send(id, method, params) {
    const response = await request.post(`${origin}/api/foundry-mcp`, {
      headers: {
        authorization: `Bearer ${accessToken}`,
        origin,
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
        "mcp-protocol-version": protocolVersion,
        ...(sessionId === undefined ? {} : { "mcp-session-id": sessionId }),
      },
      data: {
        jsonrpc: "2.0",
        ...(id === null ? {} : { id }),
        method,
        ...(params === undefined ? {} : { params }),
      },
    });
    if (id === null) {
      await expectStatus(response, 202, `mcp_${method}`);
      return null;
    }
    await expectStatus(response, 200, `mcp_${method}`);
    if (method === "initialize") {
      sessionId = response.headers()["mcp-session-id"];
      if (typeof sessionId !== "string" || sessionId === "") {
        throw new Error(
          `mcp_initialize_session_id:${JSON.stringify(response.headers())}`,
        );
      }
    }
    return response.json();
  };
}

/** The tool's structured result, or an error that says what came back. */
function toolResult(answer, toolName) {
  const result = answer?.result?.structuredContent?.result;
  if (answer?.result?.isError !== false || result === undefined) {
    throw new Error(`mcp_tool_call_failed:${toolName}:${JSON.stringify(answer)}`);
  }
  return result;
}

try {
  await withWorkerHarness(
    { build: !process.argv.includes("--reuse-build") },
    async (harness) => {
      const visitor = await harness.newVisitorPage();
      const request = visitor.context().request;
      const verifier = base64Url(randomBytes(48));
      const challenge = base64Url(
        createHash("sha256").update(verifier).digest(),
      );

      const clientId = await registerClient(request, harness.origin);
      const code = await approveOnConsentScreen(harness, {
        clientId,
        challenge,
        state: base64Url(randomBytes(16)),
      });
      const accessToken = await exchangeCode(request, harness.origin, {
        clientId,
        code,
        verifier,
      });

      const send = mcpClient(request, harness.origin, accessToken);
      await send(1, "initialize", {
        protocolVersion,
        capabilities: {},
        clientInfo: { name: "whole-path-check", version: "1" },
      });
      await send(null, "notifications/initialized");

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

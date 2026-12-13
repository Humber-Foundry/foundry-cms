import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

import {
  contentSecurityPolicyDirectives,
  dashboardPolicyShortfall,
} from "./lib/content-security-policy.mjs";
import { assertReferencePage } from "./lib/reference-page.mjs";

async function findAvailablePort() {
  const server = createServer();

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();

      if (typeof address === "string" || address === null) {
        server.close();
        reject(new Error("Could not determine an available local port."));
        return;
      }

      server.close(() => resolve(address.port));
    });
  });
}

async function waitForWorker(origin, process) {
  const deadline = Date.now() + 45_000;

  while (Date.now() < deadline) {
    if (process.exitCode !== null) {
      throw new Error(
        `The Cloudflare preview exited before it became ready (code ${process.exitCode}).`,
      );
    }

    try {
      const response = await fetch(origin);
      if (response.ok) {
        return response;
      }
    } catch {
      // Wrangler is still starting.
    }

    await delay(250);
  }

  throw new Error("Timed out waiting for the Cloudflare Workers preview.");
}

const port = await findAvailablePort();
const origin = `http://127.0.0.1:${port}`;
const preview = spawn(
  "npm",
  [
    "run",
    "preview:serve",
    "--workspace",
    "@humber-foundry/reference-site",
    "--",
    "--port",
    String(port),
    "--ip",
    "127.0.0.1",
  ],
  {
    detached: true,
    env: {
      ...process.env,
      CI: "1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  },
);

let previewOutput = "";
preview.stdout.on("data", (chunk) => {
  previewOutput += chunk;
});
preview.stderr.on("data", (chunk) => {
  previewOutput += chunk;
});

function stopPreview(signal) {
  if (preview.pid !== undefined) {
    try {
      process.kill(-preview.pid, signal);
    } catch (error) {
      if (error.code !== "ESRCH") {
        throw error;
      }
    }
  }
}

try {
  const publicResponse = await waitForWorker(origin, preview);
  const publicHtml = await publicResponse.text();

  assertReferencePage(publicHtml);

  // Public pages are static files (ADR-0051). A path with no file and no
  // Worker route gets the site's not-found page with status 404.
  const blogResponse = await fetch(`${origin}/blog`, { redirect: "manual" });
  if (blogResponse.status !== 200) {
    throw new Error(`The post list returned ${blogResponse.status}; expected 200.`);
  }
  // OpenNext answers 404 for `/404`. Only the static file answers 200, so
  // this proves the static copy step ran and the Worker is not falling back.
  const staticNotFound = await fetch(`${origin}/404`, { redirect: "manual" });
  await staticNotFound.body?.cancel();
  if (staticNotFound.status !== 200) {
    throw new Error(
      `The static not-found file returned ${staticNotFound.status}; expected ` +
        "200. The static copy step did not run.",
    );
  }
  const unknownResponse = await fetch(`${origin}/no-such-page`, {
    redirect: "manual",
  });
  const unknownHtml = await unknownResponse.text();
  if (
    unknownResponse.status !== 404 ||
    !unknownHtml.includes("This page is not available.")
  ) {
    throw new Error(
      `An unknown path returned ${unknownResponse.status} without the ` +
        "site's not-found page; expected 404 with that page.",
    );
  }
  // The sitemap and robots file are static files too (ADR-0058). They must
  // not get the not-found page, and OpenNext must not answer them.
  const searchFiles = [
    { path: "/sitemap.xml", start: '<?xml version="1.0"' },
    { path: "/robots.txt", start: "User-agent: *" },
  ];
  for (const file of searchFiles) {
    const response = await fetch(`${origin}${file.path}`, {
      redirect: "manual",
    });
    const text = await response.text();
    if (
      response.status !== 200 ||
      !text.startsWith(file.start) ||
      response.headers.get("x-opennext") !== null
    ) {
      throw new Error(
        `${file.path} returned ${response.status} without the static file; ` +
          "expected 200 with the file from the static copy step.",
      );
    }
  }
  const releaseResponse = await fetch(
    `${origin}/.well-known/foundry-release.json`,
    { redirect: "manual" },
  );
  // A build with no commit SHA answers 503 `release_marker_unavailable`. Both
  // answers are JSON from the Worker, which is what this check needs to see.
  const releaseType = releaseResponse.headers.get("content-type") ?? "";
  await releaseResponse.body?.cancel();
  if (
    ![200, 503].includes(releaseResponse.status) ||
    !releaseType.startsWith("application/json")
  ) {
    throw new Error(
      `The release marker returned ${releaseResponse.status} ` +
        `(${releaseType}); expected JSON from the Worker.`,
    );
  }

  const dashboardResponse = await fetch(`${origin}/dash`, {
    redirect: "manual",
  });

  if (dashboardResponse.status !== 404) {
    throw new Error(
      `Unconfigured production dashboard returned ${dashboardResponse.status}; expected 404.`,
    );
  }

  // The dashboard's Content Security Policy (#234, ADR-0049) is a
  // `next.config` header. This is the one place the built Worker is served,
  // so this is where it is proven to carry the policy, not only the dev
  // server. `/dash` itself is answered above by the Worker's own identity
  // boundary, before Next runs, so a path below it is the one to check.
  const designResponse = await fetch(`${origin}/dash/design`, {
    redirect: "manual",
  });
  const designPolicy = designResponse.headers.get("content-security-policy");
  const shortfall = dashboardPolicyShortfall(designPolicy);
  if (shortfall !== null) {
    throw new Error(
      `The Worker served /dash/design with a Content-Security-Policy that ` +
        `falls short: ${shortfall}.`,
    );
  }
  const dashboardPolicy = contentSecurityPolicyDirectives(designPolicy);
  if ((dashboardPolicy.get("script-src") ?? []).includes("'unsafe-eval'")) {
    throw new Error(
      "The Worker served /dash/design with 'unsafe-eval', which only the " +
        "development server needs.",
    );
  }
  if (publicResponse.headers.get("content-security-policy") !== null) {
    throw new Error(
      "The Worker served the public page with the dashboard's Content-Security-Policy.",
    );
  }

  const integrationCallbackResponse = await fetch(
    `${origin}/api/integrations/brevo/webhooks/transactional`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
      redirect: "manual",
    },
  );
  if (integrationCallbackResponse.status !== 401) {
    throw new Error(
      "Unauthenticated Brevo integration callback returned " +
        `${integrationCallbackResponse.status}; expected 401.`,
    );
  }

  // The public form and newsletter routes are answered by the Worker entry
  // before OpenNext, so they never load Next.js (#285). OpenNext marks each
  // answer it gives with `x-opennext`. Public pages are static files now
  // (ADR-0051), so `/dash/design` is the answer that must carry that mark.
  // Without it, the check below proves nothing.
  if (designResponse.headers.get("x-opennext") === null) {
    throw new Error(
      "The Worker served /dash/design with no x-opennext header, so this " +
        "check cannot tell which answers came from OpenNext.",
    );
  }
  const workerRoutes = [
    { method: "GET", path: "/api/forms/contact/submissions", status: 200 },
    {
      method: "POST",
      path: "/api/forms/contact/submissions",
      status: 400,
      headers: { "content-type": "text/plain" },
      body: "not a form envelope",
    },
    { method: "GET", path: "/api/newsletter/signup", status: 200 },
    { method: "GET", path: "/newsletter/confirm", status: 400 },
    { method: "GET", path: "/newsletter/unsubscribe", status: 400 },
  ];
  for (const route of workerRoutes) {
    const response = await fetch(`${origin}${route.path}`, {
      method: route.method,
      headers: route.headers,
      body: route.body,
      redirect: "manual",
    });
    await response.arrayBuffer();
    if (response.status !== route.status) {
      throw new Error(
        `${route.method} ${route.path} returned ${response.status}; ` +
          `expected ${route.status}.`,
      );
    }
    if (response.headers.get("x-opennext") !== null) {
      throw new Error(
        `${route.method} ${route.path} was answered by OpenNext; the Worker ` +
          "entry must answer it before Next.js loads.",
      );
    }
  }

  console.log(
    "Verified the public page, the sitemap and robots files, the " +
      "fail-closed dashboard with its " +
      "Content-Security-Policy, bearer-guarded public integration " +
      "callback, and the public form and newsletter routes answered " +
      "before OpenNext, in workerd.",
  );
} catch (error) {
  process.stderr.write(previewOutput);
  throw error;
} finally {
  stopPreview("SIGTERM");
  await Promise.race([
    new Promise((resolve) => preview.once("exit", resolve)),
    delay(5_000),
  ]);

  if (preview.exitCode === null) {
    stopPreview("SIGKILL");
  }
}

/**
 * Live acceptance for typing in a page field beside the canvas (issue #490).
 *
 * Runs the real dashboard, opens the page editor in edit mode, and types
 * about 30 characters into the site name one key at a time, at a normal
 * typing speed (50 ms between keys). After every key the same input must
 * still be in the page with the caret, and must show every character typed
 * so far. Then the save must carry the whole text. A draw of the canvas that
 * is too slow, or that rebuilds the side panel, drops keys or the caret, and
 * this check fails.
 *
 * Then it types "About us" into the page name the same way (#485). The
 * draft stores a page name trimmed, so after "About " the draft holds
 * "About". The field must still show the space while the Owner types, and
 * after the Owner leaves the field, the field and the save must both hold
 * "About us".
 */
import { createServer } from "node:net";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";

import { chromium } from "playwright";

import { startBrowserTestDevServer } from "./lib/browser-test-dev-server.mjs";

const repositoryRoot = resolve(import.meta.dirname, "..");
const screenshotDir = resolve(repositoryRoot, ".shots/verify-page-field-typing");
const typed = " and friends of the studio";
const pageName = "About us";
// The ruled typing speed: a short delay between keys, as a person types.
// It is not a wait for a result; each check below waits for what it reads.
const delayBetweenKeys = 50;

async function availablePort() {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.unref();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        server.close();
        reject(new Error("page_field_typing_port_unavailable"));
        return;
      }
      const { port } = address;
      server.close((error) => {
        if (error) reject(error);
        else resolvePort(port);
      });
    });
  });
}

async function waitForDashboard(origin, child, logs) {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(
        `page_field_typing_server_exited:${child.exitCode}\n${logs.join("")}`,
      );
    }
    try {
      const response = await fetch(`${origin}/dash`, { redirect: "manual" });
      if (response.status === 200) return;
    } catch {
      // Next has not bound the port yet.
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 250));
  }
  throw new Error(`page_field_typing_server_timeout\n${logs.join("")}`);
}

function stopServer(child) {
  if (child.exitCode !== null || child.pid === undefined) return;
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    child.kill("SIGTERM");
  }
}

/**
 * Types `text` into the input at `fieldSelector` one key at a time, at the
 * ruled speed. After every key, the same input must still be in the page,
 * with the caret, and must show `start` and every key typed so far.
 */
async function typeKeyByKey(page, fieldSelector, start, text, failure) {
  // Mark this input, so a rebuilt side panel shows as a new input.
  await page.evaluate((selector) => {
    document.querySelector(selector).dataset.typingCheck = "original";
  }, fieldSelector);
  let sofar = start;
  for (const key of text) {
    await page.keyboard.type(key);
    sofar += key;
    const seen = await page.evaluate((selector) => {
      const field = document.querySelector(selector);
      return {
        original: field?.dataset.typingCheck === "original",
        focused: field !== null && document.activeElement === field,
        value: field?.value ?? null,
      };
    }, fieldSelector);
    if (!seen.original || !seen.focused || seen.value !== sofar) {
      await page.screenshot({
        path: resolve(screenshotDir, `${failure}.png`),
        fullPage: false,
      });
      throw new Error(
        `page_field_typing_${failure}:${JSON.stringify({ expected: sofar, ...seen })}`,
      );
    }
    await page.waitForTimeout(delayBetweenKeys);
  }
  return sofar;
}

/** The path of the page field with this label, read from the page. */
async function fieldPathOf(page, labelText) {
  const label = page
    .locator(".editor-side-page")
    .getByLabel(labelText, { exact: true });
  await label.waitFor({ state: "visible" });
  const fieldPath = await label.evaluate((element) =>
    element.closest("[data-field-path]")?.getAttribute("data-field-path"),
  );
  if (typeof fieldPath !== "string") {
    throw new Error(`page_field_typing_path_missing:${labelText}`);
  }
  return fieldPath;
}

async function main() {
  await mkdir(screenshotDir, { recursive: true });
  const port = await availablePort();
  const origin = `http://127.0.0.1:${port}`;
  const logs = [];
  const server = startBrowserTestDevServer(
    ["--hostname", "127.0.0.1", "--port", String(port)],
    { FOUNDRY_PRIVATE_PREVIEW_ORIGIN: origin, NEXT_TELEMETRY_DISABLED: "1" },
  );
  const capture = (chunk) => {
    logs.push(String(chunk));
    while (logs.join("").length > 20_000) logs.shift();
  };
  server.stdout.on("data", capture);
  server.stderr.on("data", capture);

  let browser;
  try {
    await waitForDashboard(origin, server, logs);
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const page = await context.newPage();

    // Every site name the save route stored, in order, and the last stored
    // definition.
    const savedNames = [];
    let lastSaved = null;
    page.on("response", async (response) => {
      if (
        response.request().method() !== "POST" ||
        new URL(response.url()).pathname !== "/api/foundry-cms/revisions" ||
        response.status() !== 201
      ) {
        return;
      }
      try {
        const body = await response.json();
        if (typeof body.definition?.site?.name === "string") {
          savedNames.push(body.definition.site.name);
          lastSaved = body.definition;
        }
      } catch {
        // Not a revision body.
      }
    });

    await page.goto(`${origin}/dash`);
    await page.getByRole("link", { name: "Edit site" }).click();
    await page.waitForURL(
      /\/dash\/pages\?workspace=workspace_[a-f0-9]{24}&page=/u,
    );
    await page.getByRole("button", { name: "Edit", exact: true }).click();

    // The site name's path starts with the site's id, so the field is found
    // by its label, and its path is read from the page.
    const fieldPath = await fieldPathOf(page, "Site name");
    const fieldSelector = `.editor-side-page [data-field-path="${fieldPath}"] input`;
    const input = page.locator(fieldSelector);
    await input.waitFor({ state: "visible" });
    const start = await input.inputValue();
    // Select all, then a right arrow, leaves the caret at the end. (The End
    // key is not used: on macOS it did not move the caret to the end.)
    await input.click();
    await input.press("ControlOrMeta+a");
    await input.press("ArrowRight");
    const caret = await input.evaluate((element) => ({
      start: element.selectionStart,
      end: element.selectionEnd,
      length: element.value.length,
      focused: document.activeElement === element,
    }));
    if (!caret.focused || caret.start !== caret.length || caret.end !== caret.length) {
      throw new Error(`page_field_typing_caret_not_at_end:${JSON.stringify(caret)}`);
    }
    await typeKeyByKey(page, fieldSelector, start, typed, "caret-lost");

    const whole = `${start}${typed}`;
    const deadline = Date.now() + 15_000;
    while (savedNames.at(-1) !== whole) {
      if (Date.now() > deadline) {
        throw new Error(
          `page_field_typing_not_saved:${JSON.stringify({ expected: whole, saved: savedNames.at(-1) ?? null })}`,
        );
      }
      await new Promise((resolveWait) => setTimeout(resolveWait, 100));
    }

    // The page name, typed over its whole text (#485). Its path is
    // "<page id>.title".
    const titlePath = await fieldPathOf(page, "Page name");
    const pageId = titlePath.slice(0, -".title".length);
    const titleSelector = `.editor-side-page [data-field-path="${titlePath}"] input`;
    const titleInput = page.locator(titleSelector);
    await titleInput.click();
    await titleInput.press("ControlOrMeta+a");
    await typeKeyByKey(page, titleSelector, "", pageName, "page-name-key-lost");
    // The Owner leaves the field.
    await page.keyboard.press("Tab");
    const savedTitle = () =>
      lastSaved?.pages?.find((candidate) => candidate.id === pageId)?.title;
    const titleDeadline = Date.now() + 15_000;
    while (savedTitle() !== pageName) {
      if (Date.now() > titleDeadline) {
        throw new Error(
          `page_field_typing_page_name_not_saved:${JSON.stringify({ expected: pageName, saved: savedTitle() ?? null })}`,
        );
      }
      await new Promise((resolveWait) => setTimeout(resolveWait, 100));
    }
    const shownTitle = await titleInput.inputValue();
    if (shownTitle !== pageName) {
      throw new Error(
        `page_field_typing_page_name_not_shown:${JSON.stringify({ expected: pageName, shown: shownTitle })}`,
      );
    }

    await page.screenshot({
      path: resolve(screenshotDir, "typed-1440.png"),
      fullPage: false,
    });
    await context.close();

    process.stdout.write(
      `Page field typing browser acceptance passed at ${origin}: typed ` +
        `${typed.length} characters into the site name one key at a time, ` +
        `${delayBetweenKeys} ms apart; the same input kept the caret after ` +
        `every key, and the save stored "${whole}". The page name typed key by ` +
        `key as "${pageName}" kept its space, and after leaving the field the ` +
        `field and the save held "${pageName}". Screenshot: ${screenshotDir}\n`,
    );
  } finally {
    await browser?.close();
    stopServer(server);
  }
}

main().catch((error) => {
  process.stderr.write(
    `${error instanceof Error ? error.stack : String(error)}\n`,
  );
  process.exitCode = 1;
});

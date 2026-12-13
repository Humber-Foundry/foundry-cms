import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { resolve } from "node:path";

import { chromium } from "playwright";

const repositoryRoot = resolve(import.meta.dirname, "..");

/**
 * The contact form, driven the way a visitor drives it, and the Messages
 * screen the owner then reads. It also checks when the two public forms on the
 * home page (the contact form and the newsletter signup form) ask the Worker
 * whether they work: never on page load, and one time per form at the first
 * focus, input or scroll into view (#284, ADR-0001, ADR-0031).
 *
 * Two things this script cannot use on a development machine, and stands in
 * for instead:
 *
 * - The real Cloudflare Turnstile widget. It is served from Cloudflare and
 *   needs a real site key, so the script serves a stand-in script at the same
 *   address that hands the form a token straight away.
 * - The deployed D1 database and rate limiter. `next dev` has neither, so the
 *   form's status request and its send are answered by this script, which
 *   then checks the exact request the route would have received.
 *
 * What the real route does with that request is covered by
 * `app/api/forms/[formId]/submissions/route.test.ts`, and what the stored
 * message looks like in the inbox is covered by
 * `src/contact-form-to-inbox.test.ts` against a migrated database.
 */

const turnstileAddress =
  "https://challenges.cloudflare.com/turnstile/v0/api.js*";

const standInTurnstile = `
  window.turnstile = {
    render(element, options) {
      options.callback("browser-token");
      return "widget-1";
    },
    reset() {},
  };
`;

async function availablePort() {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.unref();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        server.close();
        reject(new Error("contact_form_port_unavailable"));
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

async function waitForSite(origin, child, logs) {
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(
        `contact_form_server_exited:${child.exitCode}\n${logs.join("")}`,
      );
    }
    try {
      const response = await fetch(`${origin}/`, { redirect: "manual" });
      if (response.status === 200) return;
    } catch {
      // Next has not bound the port yet.
    }
    await new Promise((wait) => setTimeout(wait, 250));
  }
  throw new Error(`contact_form_server_timeout\n${logs.join("")}`);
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
 * Answer the two requests a development machine cannot answer, and keep every
 * send so the script can check what the route would have received.
 */
async function standInForTheDeployment(page) {
  const sends = [];
  await page.route(turnstileAddress, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/javascript",
      body: standInTurnstile,
    }),
  );
  await page.route("**/api/forms/*/submissions", async (route) => {
    const request = route.request();
    if (request.method() === "GET") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          available: true,
          schemaVersion: "1.0.0",
          turnstileAction: "contact",
          turnstileSiteKey: "0xSTANDIN",
        }),
      });
      return;
    }
    sends.push({ url: request.url(), body: request.postDataJSON() });
    await route.fulfill({
      status: 201,
      contentType: "application/json",
      body: JSON.stringify({ receiptId: "receipt_standin" }),
    });
  });
  return sends;
}

async function verifyVisitorCanSendAMessage(page, origin, sends) {
  await page.goto(`${origin}/`, { waitUntil: "domcontentloaded" });
  await page.locator(".contact-form-section").waitFor();
  const heading = await page
    .locator(".contact-form-section h2")
    .first()
    .textContent();
  if ((heading ?? "").trim() === "") {
    throw new Error("contact_form_no_heading");
  }

  const name = page.locator('.contact-form-section [name="name"]');
  await name.waitFor();
  for (let attempt = 0; !(await name.isEnabled()); attempt += 1) {
    if (attempt > 120) throw new Error("contact_form_never_ready");
    await new Promise((wait) => setTimeout(wait, 100));
  }

  await name.fill("Ada");
  await page.locator('.contact-form-section [name="email"]').fill(
    "ada@example.com",
  );
  await page
    .locator('.contact-form-section [name="message"]')
    .fill("Please call me back about the workshop.");
  await page.locator(".contact-form-button").click();

  await page.getByText("Thank you", { exact: false }).waitFor();
  if ((await page.locator(".contact-form-fields").count()) !== 0) {
    throw new Error("contact_form_still_shown_after_send");
  }

  if (sends.length !== 1) {
    throw new Error(`contact_form_send_count:${sends.length}`);
  }
  const [sent] = sends;
  if (new URL(sent.url).pathname !== "/api/forms/contact/submissions") {
    throw new Error(`contact_form_wrong_address:${sent.url}`);
  }
  const expected = {
    name: "Ada",
    email: "ada@example.com",
    message: "Please call me back about the workshop.",
  };
  if (JSON.stringify(sent.body.fields) !== JSON.stringify(expected)) {
    throw new Error(
      `contact_form_wrong_fields:${JSON.stringify(sent.body.fields)}`,
    );
  }
  if (sent.body.honeypot !== "" || sent.body.turnstileToken !== "browser-token") {
    throw new Error("contact_form_missing_guard_values");
  }
  if (sent.body.schemaVersion !== "1.0.0") {
    throw new Error(`contact_form_wrong_schema:${sent.body.schemaVersion}`);
  }
}

const contactStatusPath = "/api/forms/contact/submissions";
const signupStatusPath = "/api/newsletter/signup";

/**
 * A page of the home page, with every form status request counted. `answer`
 * gives the answer for one status path: a JSON value, or `"fail"` to make the
 * request fail at the network.
 */
async function countedHomePage(browser, origin, viewport, answer) {
  const context = await browser.newContext({
    viewport: {
      width: viewport.width,
      height: viewport.height === "page" ? 900 : viewport.height,
    },
  });
  const page = await context.newPage();
  const asks = { [contactStatusPath]: 0, [signupStatusPath]: 0 };
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.route(turnstileAddress, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/javascript",
      body: standInTurnstile,
    }),
  );
  for (const path of [contactStatusPath, signupStatusPath]) {
    await page.route(`**${path}`, async (route) => {
      if (route.request().method() !== "GET") {
        await route.abort();
        return;
      }
      asks[path] += 1;
      const value = answer(path);
      if (value === "fail") {
        await route.abort("failed");
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(value),
      });
    });
  }
  await page.goto(`${origin}/`, { waitUntil: "load" });
  await page.locator(".contact-form-section").waitFor();
  await page.locator(".newsletter-signup").waitFor();
  if (viewport.height === "page") {
    // As tall as the page, so both forms are in view from the start and no
    // focus or input has to scroll the page. A form in view at load must
    // still wait to be used.
    const height = await page.evaluate(
      () => document.documentElement.scrollHeight,
    );
    await page.setViewportSize({ width: viewport.width, height });
  }
  // Time for any request made at load to show up.
  await page.waitForTimeout(1_500);
  return { context, page, asks, errors };
}

function expectAsks(asks, contact, signup, step) {
  if (asks[contactStatusPath] !== contact || asks[signupStatusPath] !== signup) {
    throw new Error(
      `form_status_requests:${step}:contact=${asks[contactStatusPath]},signup=${asks[signupStatusPath]}`,
    );
  }
}

async function waitForAsks(page, asks, contact, signup, step) {
  for (let attempt = 0; ; attempt += 1) {
    if (
      asks[contactStatusPath] >= contact &&
      asks[signupStatusPath] >= signup
    ) {
      break;
    }
    if (attempt > 100) expectAsks(asks, contact, signup, step);
    await page.waitForTimeout(50);
  }
  // Time for a second request, which must not come.
  await page.waitForTimeout(500);
  expectAsks(asks, contact, signup, step);
}

/**
 * Saves a screenshot of the whole page, with a panel added at the top that
 * says how many status requests each form made. The panel is for the reader of the
 * screenshot only.
 */
async function evidenceShot(page, asks, shotDirectory, name, caption) {
  if (shotDirectory === null) return;
  await page.evaluate(
    ({ text }) => {
      let panel = document.getElementById("form-status-evidence");
      if (panel === null) {
        panel = document.createElement("div");
        panel.id = "form-status-evidence";
        panel.style.cssText =
          "position:absolute;top:0;left:0;right:0;z-index:9999;padding:8px 12px;font:14px/1.4 monospace;background:#111;color:#fff;white-space:pre-wrap;overflow-wrap:anywhere";
        document.body.append(panel);
      }
      panel.textContent = text;
    },
    {
      text: `${caption}\nGET ${contactStatusPath}: ${asks[contactStatusPath]}    GET ${signupStatusPath}: ${asks[signupStatusPath]}`,
    },
  );
  await page.screenshot({ path: `${shotDirectory}/${name}.png`, fullPage: true });
}

const workingContact = {
  available: true,
  schemaVersion: "1.0.0",
  turnstileAction: "contact",
  turnstileSiteKey: "0xSTANDIN",
};
const workingSignup = { available: true, turnstileSiteKey: "0xSTANDIN" };
const working = (path) =>
  path === contactStatusPath ? workingContact : workingSignup;

async function sendEnabled(page, selector) {
  for (let attempt = 0; !(await page.locator(selector).isEnabled()); attempt += 1) {
    if (attempt > 100) throw new Error(`form_never_ready:${selector}`);
    await page.waitForTimeout(50);
  }
}

async function verifyStatusIsAskedOnFirstUse(browser, origin, shotDirectory) {
  const desktop = { width: 1440, height: "page" };
  const phone = { width: 390, height: 844 };

  // Load, then the first focus, then more use of the same form.
  {
    const { context, page, asks, errors } = await countedHomePage(
      browser,
      origin,
      desktop,
      working,
    );
    expectAsks(asks, 0, 0, "load");
    // A field takes input before any answer has come.
    if (!(await page.locator('.contact-form-section [name="name"]').isEnabled())) {
      throw new Error("contact_form_field_locked_before_use");
    }
    await evidenceShot(
      page,
      asks,
      shotDirectory,
      "01-load-no-status-request",
      "1. Page loaded. No form is used yet.",
    );

    await page.locator('.contact-form-section [name="name"]').focus();
    await waitForAsks(page, asks, 1, 0, "first-focus");
    await sendEnabled(page, ".contact-form-button");
    await evidenceShot(
      page,
      asks,
      shotDirectory,
      "02-first-focus-one-request",
      "2. First focus in the contact form: one status request.",
    );

    await page.locator('.contact-form-section [name="name"]').fill("Ada");
    await page.locator('.contact-form-section [name="email"]').focus();
    await page
      .locator('.contact-form-section [name="message"]')
      .fill("A second use of the same form.");
    await page.locator(".contact-form-section").scrollIntoViewIfNeeded();
    await waitForAsks(page, asks, 1, 0, "second-use");
    await evidenceShot(
      page,
      asks,
      shotDirectory,
      "05-second-use-no-second-request",
      "5. More focus, input and scroll in the contact form: still one request.",
    );
    if (errors.length > 0) throw new Error(`page_errors:${errors.join("|")}`);
    await context.close();
  }

  // The first input, with no focus first.
  {
    const { context, page, asks } = await countedHomePage(
      browser,
      origin,
      desktop,
      working,
    );
    expectAsks(asks, 0, 0, "load-before-input");
    await page.locator(".newsletter-signup input").evaluate((input) => {
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      ).set;
      setter.call(input, "ada@example.com");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await waitForAsks(page, asks, 0, 1, "first-input");
    await sendEnabled(page, ".newsletter-signup-button");
    await evidenceShot(
      page,
      asks,
      shotDirectory,
      "03-first-input-one-request",
      "3. First input in the signup form: one status request.",
    );
    await context.close();
  }

  // The visitor scrolls a form into view, on a phone.
  {
    const { context, page, asks } = await countedHomePage(
      browser,
      origin,
      phone,
      working,
    );
    const top = await page
      .locator(".newsletter-signup")
      .evaluate((element) => element.getBoundingClientRect().top);
    if (top < phone.height) throw new Error("signup_form_already_in_view");
    expectAsks(asks, 0, 0, "load-before-scroll");
    await page.mouse.wheel(0, top);
    for (let attempt = 0; asks[signupStatusPath] === 0; attempt += 1) {
      if (attempt > 100) throw new Error("signup_status_not_asked_on_scroll");
      await page.waitForTimeout(50);
    }
    // The contact form sits just below the signup form, so the same scroll
    // may bring it into view too. Each form asks at most one time.
    const atMostOneEach = (step) => {
      if (asks[signupStatusPath] !== 1 || asks[contactStatusPath] > 1) {
        throw new Error(
          `form_status_requests:${step}:contact=${asks[contactStatusPath]},signup=${asks[signupStatusPath]}`,
        );
      }
    };
    await page.waitForTimeout(500);
    atMostOneEach("scroll");
    await page.mouse.wheel(0, -top);
    await page.waitForTimeout(300);
    await page.mouse.wheel(0, top);
    await page.waitForTimeout(500);
    atMostOneEach("scroll-again");
    await evidenceShot(
      page,
      asks,
      shotDirectory,
      "04-scroll-into-view-one-request",
      "4. Phone: one scroll brings both forms into view: one status request each.",
    );
    await context.close();
  }

  // Both forms say they are not available when the answer says so.
  {
    const { context, page, asks } = await countedHomePage(
      browser,
      origin,
      desktop,
      (path) =>
        path === contactStatusPath
          ? {
              available: false,
              schemaVersion: null,
              turnstileAction: null,
              turnstileSiteKey: null,
            }
          : { available: false, turnstileSiteKey: null },
    );
    await page.locator('.contact-form-section [name="name"]').focus();
    await page.locator(".newsletter-signup input").focus();
    await page.getByText("This form is not ready yet").waitFor();
    await page.getByText("Signup is not available yet").waitFor();
    expectAsks(asks, 1, 1, "not-available");
    await evidenceShot(
      page,
      asks,
      shotDirectory,
      "06-not-available",
      "6. Status says the forms are not set up: both say they are not available.",
    );
    await context.close();
  }

  // A failed status request: the form says it is not ready, and the rest of
  // the page keeps working.
  {
    const { context, page, asks, errors } = await countedHomePage(
      browser,
      origin,
      desktop,
      (path) => (path === contactStatusPath ? "fail" : workingSignup),
    );
    await page.locator('.contact-form-section [name="name"]').focus();
    await page.getByText("This form is not ready yet").waitFor();
    await page.locator(".newsletter-signup input").focus();
    await sendEnabled(page, ".newsletter-signup-button");
    expectAsks(asks, 1, 1, "failed-request");
    if (errors.length > 0) throw new Error(`page_errors:${errors.join("|")}`);
    await evidenceShot(
      page,
      asks,
      shotDirectory,
      "07-failed-status-request",
      "7. Contact status request failed: that form says it is not ready. Signup still works.",
    );
    await context.close();
  }
}

async function verifyMessagesListsTheForm(page, origin) {
  await page.goto(`${origin}/dash/forms`, { waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { name: "Forms on your site" }).waitFor();
  const row = page
    .locator('ul[aria-label="Forms on your site"] .dash-row')
    .first();
  await row.waitFor();
  const name = (await row.locator(".dash-row-title").textContent()) ?? "";
  if (name.trim() !== "Contact form") {
    throw new Error(`contact_form_dashboard_name:${name}`);
  }
  // The send above was answered by this script, not stored, so the count is
  // still zero here. The stored count is read back in
  // `apps/reference-site/src/contact-form-to-inbox.test.ts`.
  const note = ((await row.locator(".dash-row-note").textContent()) ?? "").trim();
  if (!note.startsWith("Appears on ") || !note.endsWith(" No messages yet.")) {
    throw new Error(`contact_form_dashboard_note:${note}`);
  }
  if ((await row.locator(".dash-row-link").getAttribute("href")) !== "/") {
    throw new Error("contact_form_dashboard_wrong_page_link");
  }
}

async function main() {
  const shotDirectory = process.env.FOUNDRY_SHOT_DIRECTORY ?? null;
  const port = await availablePort();
  const origin = `http://127.0.0.1:${port}`;
  const logs = [];
  const server = spawn(
    "npm",
    [
      "run",
      "dev",
      "--workspace",
      "@humber-foundry/reference-site",
      "--",
      "--hostname",
      "127.0.0.1",
      "--port",
      String(port),
    ],
    {
      cwd: repositoryRoot,
      detached: true,
      env: {
        ...process.env,
        FOUNDRY_PRIVATE_PREVIEW_ORIGIN: origin,
        NEXT_TELEMETRY_DISABLED: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const capture = (chunk) => {
    logs.push(String(chunk));
    while (logs.join("").length > 20_000) logs.shift();
  };
  server.stdout.on("data", capture);
  server.stderr.on("data", capture);

  let browser;
  try {
    await waitForSite(origin, server, logs);
    browser = await chromium.launch({ headless: true });
    await verifyStatusIsAskedOnFirstUse(browser, origin, shotDirectory);

    for (const viewport of [
      { width: 1440, height: 900 },
      { width: 390, height: 844 },
    ]) {
      const context = await browser.newContext({ viewport });
      const page = await context.newPage();
      const sends = await standInForTheDeployment(page);
      await verifyVisitorCanSendAMessage(page, origin, sends);
      if (shotDirectory !== null) {
        await page.goto(`${origin}/`, { waitUntil: "domcontentloaded" });
        await page.locator(".contact-form-section").scrollIntoViewIfNeeded();
        await page.locator(".contact-form-section").screenshot({
          path: `${shotDirectory}/contact-form-${viewport.width}.png`,
        });
      }
      await verifyMessagesListsTheForm(page, origin);
      if (shotDirectory !== null) {
        await page.screenshot({
          path: `${shotDirectory}/messages-${viewport.width}.png`,
          fullPage: true,
        });
      }
      await context.close();
    }
    process.stdout.write("contact form and form status on first use: ok\n");
  } catch (error) {
    process.stderr.write(`${String(error)}\n${logs.join("")}\n`);
    process.exitCode = 1;
  } finally {
    if (browser !== undefined) await browser.close();
    stopServer(server);
  }
}

await main();

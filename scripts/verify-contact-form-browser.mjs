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

const workingContact = {
  available: true,
  schemaVersion: "1.0.0",
  turnstileAction: "contact",
  turnstileSiteKey: "0xSTANDIN",
};
const workingSignup = { available: true, turnstileSiteKey: "0xSTANDIN" };
const working = (path) =>
  path === contactStatusPath ? workingContact : workingSignup;

/**
 * A browser page on the home page, with every form status request counted.
 * `answer` gives the answer for one status path: a JSON value, or `"fail"` to
 * make the request fail at the network. A viewport height of `"page"` makes
 * the viewport as tall as the page.
 */
async function countedHomePage(browser, origin, viewport, answer, path = "/") {
  const context = await browser.newContext({
    viewport: {
      width: viewport.width,
      height: viewport.height === "page" ? 900 : viewport.height,
    },
  });
  const page = await context.newPage();
  const statusRequests = { [contactStatusPath]: 0, [signupStatusPath]: 0 };
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.route(turnstileAddress, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/javascript",
      body: standInTurnstile,
    }),
  );
  for (const statusPath of [contactStatusPath, signupStatusPath]) {
    await page.route(`**${statusPath}`, async (route) => {
      if (route.request().method() !== "GET") {
        await route.abort();
        return;
      }
      statusRequests[statusPath] += 1;
      const value = answer(statusPath);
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
  await page.goto(`${origin}${path}`, { waitUntil: "load" });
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
  // Time for any status request made at load to show up.
  await page.waitForTimeout(1_500);
  return { context, page, statusRequests, errors };
}

/** Waits until `read` returns true, and throws `code` after five seconds. */
async function pollUntil(page, read, code) {
  for (let attempt = 0; !(await read()); attempt += 1) {
    if (attempt > 100) throw new Error(code);
    await page.waitForTimeout(50);
  }
}

function statusRequestCounts(statusRequests) {
  const contact = statusRequests[contactStatusPath];
  const signup = statusRequests[signupStatusPath];
  return `contact=${contact},signup=${signup}`;
}

/**
 * Checks the status request count of each form. `contact` and `signup` are
 * each an exact count, or `"0 or 1"`.
 */
function expectStatusRequests(statusRequests, contact, signup, step) {
  const matches = (count, expected) =>
    expected === "0 or 1" ? count <= 1 : count === expected;
  if (
    !matches(statusRequests[contactStatusPath], contact) ||
    !matches(statusRequests[signupStatusPath], signup)
  ) {
    throw new Error(
      `form_status_requests:${step}:${statusRequestCounts(statusRequests)}`,
    );
  }
}

/**
 * Waits for the status requests a step must cause, then waits a little more
 * and checks that no other status request came.
 */
async function expectStatusRequestsAfter(page, statusRequests, contact, signup, step) {
  await pollUntil(
    page,
    () =>
      statusRequests[contactStatusPath] >= (contact === "0 or 1" ? 0 : contact) &&
      statusRequests[signupStatusPath] >= (signup === "0 or 1" ? 0 : signup),
    `form_status_requests:${step}:${statusRequestCounts(statusRequests)}`,
  );
  await page.waitForTimeout(500);
  expectStatusRequests(statusRequests, contact, signup, step);
}

function expectNoPageErrors(errors, step) {
  if (errors.length > 0) {
    throw new Error(`page_errors:${step}:${errors.join("|")}`);
  }
}

async function expectSendEnabled(page, selector) {
  await pollUntil(
    page,
    () => page.locator(selector).isEnabled(),
    `form_never_ready:${selector}`,
  );
}

/**
 * Saves a screenshot of the whole page, with a panel added at the top. The
 * panel says how many status requests each form made, and which element has
 * focus. The panel is for the reader
 * of the screenshot only.
 */
async function evidenceShot(page, statusRequests, shotDirectory, name, caption) {
  if (shotDirectory === null) return;
  await page.evaluate(
    ({ text }) => {
      const focused = document.activeElement;
      let focusLine = "Focus: none";
      if (focused !== null && focused !== document.body) {
        const role = focused.getAttribute("role");
        const roleText = role === null ? "" : ` role="${role}"`;
        const tag = focused.tagName.toLowerCase();
        focusLine = `Focus: <${tag} class="${focused.className}"${roleText}>`;
      }
      let panel = document.getElementById("form-status-evidence");
      if (panel === null) {
        panel = document.createElement("div");
        panel.id = "form-status-evidence";
        panel.style.cssText = [
          "position:absolute;top:0;left:0;right:0;z-index:9999",
          "padding:8px 12px;font:14px/1.4 monospace",
          "background:#111;color:#fff",
          "white-space:pre-wrap;overflow-wrap:anywhere",
        ].join(";");
        document.body.append(panel);
      }
      panel.textContent = `${text}\n${focusLine}`;
    },
    {
      text: [
        caption,
        `GET ${contactStatusPath}: ${statusRequests[contactStatusPath]}`,
        `GET ${signupStatusPath}: ${statusRequests[signupStatusPath]}`,
      ].join("\n"),
    },
  );
  await page.screenshot({ path: `${shotDirectory}/${name}.png`, fullPage: true });
}

async function verifyStatusIsAskedOnFirstUse(browser, origin, shotDirectory) {
  const desktop = { width: 1440, height: "page" };
  const phone = { width: 390, height: 844 };

  // Load, then the first focus, then more use of the same form.
  {
    const { context, page, statusRequests, errors } = await countedHomePage(
      browser,
      origin,
      desktop,
      working,
    );
    expectStatusRequests(statusRequests, 0, 0, "load");
    // A field takes input before any answer has come.
    const name = page.locator('.contact-form-section [name="name"]');
    if (!(await name.isEnabled())) {
      throw new Error("contact_form_field_locked_before_use");
    }
    await evidenceShot(
      page,
      statusRequests,
      shotDirectory,
      "01-load-no-status-request",
      "1. Page loaded. No form is used yet.",
    );

    await name.focus();
    await expectStatusRequestsAfter(page, statusRequests, 1, 0, "first-focus");
    await expectSendEnabled(page, ".contact-form-button");
    await evidenceShot(
      page,
      statusRequests,
      shotDirectory,
      "02-first-focus-one-request",
      "2. First focus in the contact form: one status request.",
    );

    await name.fill("Ada");
    await page.locator('.contact-form-section [name="email"]').focus();
    await page
      .locator('.contact-form-section [name="message"]')
      .fill("A second use of the same form.");
    await expectStatusRequestsAfter(page, statusRequests, 1, 0, "second-use");
    await evidenceShot(
      page,
      statusRequests,
      shotDirectory,
      "03-second-use-no-second-request",
      "3. More focus and input in the contact form: still one request.",
    );
    expectNoPageErrors(errors, "first-focus");
    await context.close();
  }

  // The first input, with no focus first.
  {
    const { context, page, statusRequests, errors } = await countedHomePage(
      browser,
      origin,
      desktop,
      working,
    );
    expectStatusRequests(statusRequests, 0, 0, "load-before-input");
    await page.locator(".newsletter-signup input").evaluate((input) => {
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      ).set;
      setter.call(input, "ada@example.com");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await expectStatusRequestsAfter(page, statusRequests, 0, 1, "first-input");
    await expectSendEnabled(page, ".newsletter-signup-button");
    await evidenceShot(
      page,
      statusRequests,
      shotDirectory,
      "04-first-input-one-request",
      "4. First input in the signup form: one status request.",
    );
    expectNoPageErrors(errors, "first-input");
    await context.close();
  }

  // The visitor scrolls the forms into view, on a phone.
  {
    const { context, page, statusRequests, errors } = await countedHomePage(
      browser,
      origin,
      phone,
      working,
    );
    const top = await page
      .locator(".newsletter-signup")
      .evaluate((element) => element.getBoundingClientRect().top);
    if (top < phone.height) throw new Error("signup_form_already_in_view");
    expectStatusRequests(statusRequests, 0, 0, "load-before-scroll");
    // The contact form sits just below the signup form, so the same scroll
    // may bring it into view too. Each form asks at most one time.
    await page.mouse.wheel(0, top);
    await expectStatusRequestsAfter(page, statusRequests, "0 or 1", 1, "scroll");
    await page.mouse.wheel(0, -top);
    await page.waitForTimeout(300);
    await page.mouse.wheel(0, top);
    await expectStatusRequestsAfter(
      page,
      statusRequests,
      "0 or 1",
      1,
      "scroll-again",
    );
    await evidenceShot(
      page,
      statusRequests,
      shotDirectory,
      "05-scroll-into-view-one-request",
      "5. Phone: one scroll brings both forms into view: one status request each.",
    );
    expectNoPageErrors(errors, "scroll");
    await context.close();
  }

  // The browser scrolls with no visitor input: to a #fragment in the address,
  // and back to the old position on a reload. Neither is a use.
  {
    const { context, page, statusRequests, errors } = await countedHomePage(
      browser,
      origin,
      phone,
      working,
      "/#section_contact_form",
    );
    if ((await page.evaluate(() => window.scrollY)) === 0) {
      throw new Error("fragment_did_not_scroll");
    }
    expectStatusRequests(statusRequests, 0, 0, "fragment");
    await page.reload({ waitUntil: "load" });
    await page.waitForTimeout(1_500);
    expectStatusRequests(statusRequests, 0, 0, "reload");
    expectNoPageErrors(errors, "fragment");
    await context.close();
  }

  // A form whose status says it is not set up, or whose status request fails,
  // says so in the note it had from the start. The field that had focus is
  // removed, so focus moves to that note. The other form keeps working.
  const notSetUp = (path) =>
    path === contactStatusPath
      ? {
          available: false,
          schemaVersion: null,
          turnstileAction: null,
          turnstileSiteKey: null,
        }
      : { available: false, turnstileSiteKey: null };
  const forms = [
    {
      key: "contact",
      name: "Contact",
      statusPath: contactStatusPath,
      field: '.contact-form-section [name="name"]',
      note: '.contact-form-note[role="status"]',
      notice: "This form is not ready yet",
      other: {
        field: ".newsletter-signup input",
        button: ".newsletter-signup-button",
      },
      counts: (own) => [own, 1],
    },
    {
      key: "signup",
      name: "Signup",
      statusPath: signupStatusPath,
      field: ".newsletter-signup input",
      note: '.newsletter-signup-note[role="status"]',
      notice: "Signup is not available yet",
      other: {
        field: '.contact-form-section [name="name"]',
        button: ".contact-form-button",
      },
      counts: (own) => [1, own],
    },
  ];
  const cases = [
    {
      key: "not-available",
      number: "06",
      answer: notSetUp,
      words: "status says the form is not set up",
    },
    {
      key: "failed",
      number: "07",
      answer: () => "fail",
      words: "status request failed",
    },
  ];
  for (const outcome of cases) {
    for (const form of forms) {
      const { context, page, statusRequests, errors } = await countedHomePage(
        browser,
        origin,
        desktop,
        (path) =>
          path === form.statusPath ? outcome.answer(path) : working(path),
      );
      // The note is in the page from the start. The same element must carry
      // the notice, so that a screen reader announces the new text.
      await page.locator(form.note).evaluate((note) => {
        window.__statusNote = note;
      });
      await page.locator(form.field).focus();
      await page.getByText(form.notice).waitFor();
      const focus = await page.locator(form.note).evaluate((note) => ({
        same: note === window.__statusNote,
        focused: document.activeElement === note,
        text: note.textContent,
      }));
      if (!focus.same || !focus.focused || !focus.text.includes(form.notice)) {
        throw new Error(
          `status_note:${outcome.key}:${form.key}:${JSON.stringify(focus)}`,
        );
      }
      // The rest of the page keeps working: the other form still gets ready.
      const [contactCount, signupCount] = form.counts(1);
      await evidenceShot(
        page,
        statusRequests,
        shotDirectory,
        `${outcome.number}-${outcome.key}-${form.key}-focus-on-note`,
        `${Number(outcome.number)}. ${form.name} form: ${outcome.words}. ` +
          "Focus moves to its note.",
      );
      await page.locator(form.other.field).focus();
      await expectSendEnabled(page, form.other.button);
      expectStatusRequests(
        statusRequests,
        contactCount,
        signupCount,
        `${outcome.key}-${form.key}`,
      );
      expectNoPageErrors(errors, `${outcome.key}-${form.key}`);
      await context.close();
    }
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
        // Start with no saved Turbopack dev cache (#404).
        FOUNDRY_BROWSER_TEST_DEV_CACHE: "off",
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

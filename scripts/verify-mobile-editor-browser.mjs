// Phone editor acceptance: on a narrow screen the page fills the screen and
// the editor chrome lives in slide-in sheets.
//
// The docked, desktop workflow is covered by verify-private-dashboard-browser.
// This test drives the phone layout: a floating Menu opens the top controls,
// Page options inside that menu opens the side panel as a bottom sheet, and
// Done closes it. It asserts the sheets actually move on and off screen, not
// merely that the markup exists.
//
// It also proves the owner's most basic canvas action (#510): a real click on
// a canvas text, then typing with the keyboard. The typed text must show in
// that canvas text and be in the saved draft, in English and in French. The
// Vitest browser tests cannot prove this: there, a click into the canvas frame
// does not move the focus, so their helper sets it.

import { mkdir } from "node:fs/promises";
import { createServer } from "node:net";
import { resolve } from "node:path";

import { chromium } from "playwright";

import { startBrowserTestDevServer } from "./lib/browser-test-dev-server.mjs";

const VIEWPORT = { width: 390, height: 844 };

function availablePort() {
  return new Promise((res, rej) => {
    const server = createServer();
    server.unref();
    server.on("error", rej);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => res(port));
    });
  });
}

async function waitForDashboard(origin, deadlineMs = 120_000) {
  const start = Date.now();
  for (;;) {
    try {
      const response = await fetch(`${origin}/dash`, { redirect: "manual" });
      if ([200, 307, 308].includes(response.status)) return;
    } catch {
      // Server not up yet.
    }
    if (Date.now() - start > deadlineMs) throw new Error("mobile_editor_dashboard_timeout");
    await new Promise((r) => setTimeout(r, 700));
  }
}

/** The element's bounding rect, or null when it is not in the document. */
function rectOf(page, selector) {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (el === null) return null;
    const r = el.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, height: r.height, width: r.width };
  }, selector);
}

// The editor menu is the one way into the page settings sheet on a phone: tap
// Menu, then Page options. There is no second floating button.
async function openPageOptions(page) {
  await page.locator(".editor-mobile-menu").click();
  await page.locator(".editor-menu-page-options").click();
}

/**
 * Waits for a sheet to settle after its slide transition, then returns the
 * rect. Polls the predicate so the check is not read mid-animation.
 */
async function settledRect(page, selector, predicate, failure, timeoutMs = 4000) {
  const start = Date.now();
  let rect = null;
  for (;;) {
    rect = await rectOf(page, selector);
    if (rect !== null && predicate(rect)) return rect;
    if (Date.now() - start > timeoutMs) {
      throw new Error(`${failure}:${JSON.stringify(rect)}`);
    }
    await page.waitForTimeout(120);
  }
}

const screenshotDir = resolve(import.meta.dirname, "..", ".shots/verify-mobile-editor");

// The canvas text the owner types into: the home page hero title (#510).
const heroTitlePath = "section_hero.title";
const heroTitleSelector = `[data-inline-edit][data-field-path="${heroTitlePath}"]`;
// Each typed text replaces the whole title. The English one still starts
// with "Turn a good idea", so the later steps find the heading by that name.
const typedEnglishTitle = "Turn a good idea into a page (typed on the phone)";
const typedFrenchTitle = "Une bonne idée devient une page utile.";

// How long each new wait in the canvas typing step (#510) waits: for a save
// answer, for the "Saved" label of that revision, and for the answer that
// turns on French. It is the Playwright default, which most waits in this
// script use without a value.
const ownerActionWaitMs = 30_000;

/**
 * What a canvas text shows, whether it is marked as having no translation,
 * whether it has the focus, and which element in the canvas has the focus.
 * It only reads; it moves no focus.
 */
function canvasTextState(field) {
  return field.evaluate((element) => {
    const active = element.ownerDocument.activeElement;
    const activePath = active?.getAttribute("data-field-path");
    return {
      shown: element.innerText,
      missing: element.classList.contains("inline-text-missing"),
      focused: active === element,
      // For example "span section_hero.eyebrow", or "body" when no text has
      // the focus.
      active: active === null
        ? null
        : [active.tagName.toLowerCase(), activePath].filter(Boolean).join(" "),
    };
  });
}

/**
 * The answer to the next save of the draft that carries an edit to `path`.
 * Call it before the key that leaves the text, so the answer cannot be an
 * earlier save.
 */
function nextSaveOf(page, origin, path) {
  return page.waitForResponse((response) => {
    const request = response.request();
    if (
      request.method() !== "POST" ||
      request.url() !== `${origin}/api/foundry-cms/revisions`
    ) {
      return false;
    }
    try {
      const body = JSON.parse(request.postData() ?? "{}");
      return Array.isArray(body.edits) &&
        body.edits.some((edit) => edit.path === path);
    } catch {
      return false;
    }
  }, { timeout: ownerActionWaitMs });
}

/**
 * The hero section in a saved draft, and the page that holds it, or
 * undefined. Only the home page has a section with the id "section_hero", so
 * the first page that has it is the page this script edits.
 */
function savedHero(definition) {
  for (const sitePage of definition?.pages ?? []) {
    const section = sitePage.sections?.find(({ id }) => id === "section_hero");
    if (section !== undefined) return { sitePage, section };
  }
  return undefined;
}

/**
 * The owner's canvas typing, with the keyboard only: select the whole text
 * the caret is in, type `text` over it, and leave the text with Tab, which
 * saves it. No script sets the focus. When the focus is not in the canvas
 * text, select-all selects the frame and the keys change no text, so the
 * first check fails.
 *
 * It returns the saved draft, read after the editor shows that revision as
 * saved, and what `field` shows at that time. `step` names the language in
 * every error and in the failure screenshot.
 */
async function typeOverAndSave(page, origin, field, text, step) {
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type(text);
  const typed = await canvasTextState(field);
  if (typed.shown !== text) {
    await mkdir(screenshotDir, { recursive: true });
    await page.screenshot({ path: resolve(screenshotDir, `${step}.png`) });
    throw new Error(
      `mobile_editor_canvas_typing_not_in_text:${JSON.stringify({ step, expected: text, ...typed })}`,
    );
  }

  const save = nextSaveOf(page, origin, heroTitlePath);
  await page.keyboard.press("Tab");
  const answer = await save;
  if (answer.status() !== 201) {
    throw new Error(
      `mobile_editor_canvas_typing_save_refused:${JSON.stringify({ step, status: answer.status() })}`,
    );
  }
  const { revision, definition } = await answer.json();
  if (typeof revision !== "number") {
    throw new Error(`mobile_editor_canvas_typing_revision_missing:${JSON.stringify({ step })}`);
  }
  // The answer body is there before the editor has used it. The "Saved"
  // label of this revision shows that the editor has used it.
  await page.locator(`.state-label.state-saved[data-revision="${revision}"]`)
    .waitFor({ state: "attached", timeout: ownerActionWaitMs });
  const afterSave = await canvasTextState(field);
  if (afterSave.shown !== text) {
    throw new Error(
      `mobile_editor_canvas_typing_lost_after_save:${JSON.stringify({ step, expected: text, ...afterSave })}`,
    );
  }
  return { saved: savedHero(definition), afterSave };
}

const port = await availablePort();
if (port === 3000) throw new Error("mobile_editor_origin_not_distinct");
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
  await waitForDashboard(origin);
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: VIEWPORT });
  const page = await context.newPage();
  await page.goto(`${origin}/dash`);

  // The dashboard creates the draft workspace on the server, so Overview's
  // site card opens the page editor on the home page straight away (#228).
  await page.getByRole("link", { name: "Edit site" }).click();
  await page.waitForURL(
    /\/dash\/pages\?workspace=workspace_[a-f0-9]{24}&page=[A-Za-z0-9_-]+$/u,
  );
  await page.getByRole("heading", { name: "Pages" }).waitFor();

  // Pages also opens on the list of every page, at this width as well, when
  // the address names no page. The owner taps a row to open that page.
  const workspaceId = new URL(page.url()).searchParams.get("workspace");
  await page.goto(`${origin}/dash/pages?workspace=${workspaceId}`);
  await page.locator(".dash-row-link").first().click();
  await page.waitForURL(
    /\/dash\/pages\?workspace=workspace_[a-f0-9]{24}&page=[A-Za-z0-9_-]+$/u,
  );
  await page.getByRole("heading", { name: "Pages" }).waitFor();
  // The address of this page in the editor. The French step opens it again.
  const editorAddress = new URL(page.url());

  // The floating Menu button is the only chrome on screen; the top bar controls
  // are off screen until it is tapped.
  const menu = page.locator(".editor-mobile-menu");
  await menu.waitFor({ state: "visible" });
  const topbarClosed = await rectOf(page, ".editor-topbar");
  if (topbarClosed !== null && topbarClosed.bottom > 8) {
    throw new Error(`mobile_editor_topbar_not_hidden:${JSON.stringify(topbarClosed)}`);
  }

  // Tapping Menu brings the controls on screen; the workflow buttons are there.
  await menu.click();
  await page.getByRole("button", { name: "Edit", exact: true }).waitFor({ state: "visible" });
  await page.getByRole("button", { name: "Undo" }).waitFor({ state: "visible" });
  // The way to another page is inside the same sheet, so it is reachable at
  // this width without a second menu.
  await page
    .getByLabel("Editing", { exact: true })
    .waitFor({ state: "visible" });
  await page.getByRole("link", { name: "All pages" }).waitFor({ state: "visible" });
  await settledRect(
    page, ".editor-topbar",
    (r) => r.top >= -1,
    "mobile_editor_topbar_not_shown",
  );

  // Enter Edit. The sheet closes and the page canvas fills the screen.
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const editorFrame = page.frameLocator(".puck-editor-frame iframe");
  await editorFrame.getByRole("heading", { name: "Turn a good idea" }).waitFor({ state: "visible" });
  const canvas = await rectOf(page, ".editor-canvas");
  if (canvas === null || canvas.height < VIEWPORT.height * 0.7) {
    throw new Error(`mobile_editor_canvas_too_small:${JSON.stringify(canvas)}`);
  }

  // The side panel starts off screen (its top is at or below the fold).
  await settledRect(
    page, ".editor-side",
    (r) => r.top >= VIEWPORT.height - 4,
    "mobile_editor_side_not_hidden",
  );

  // Menu -> Page options opens the side sheet with page settings.
  await openPageOptions(page);
  await settledRect(
    page, ".editor-side",
    (r) => r.top <= VIEWPORT.height - 120,
    "mobile_editor_side_not_shown",
  );
  // The Menu button steps aside while the sheet is open.
  if (await page.locator(".editor-mobile-menu").isVisible()) {
    throw new Error("mobile_editor_menu_not_hidden_behind_sheet");
  }
  // Done closes the sheet again.
  await page.locator(".editor-side-done").click();
  await settledRect(
    page, ".editor-side",
    (r) => r.top >= VIEWPORT.height - 4,
    "mobile_editor_side_not_closed",
  );

  // Tapping a section on the canvas selects it and leaves the canvas alone.
  // The owner edits the words by typing on the page, so a sheet must never
  // cover the text they just tapped. The section's controls stay one tap away
  // behind Menu -> Page options.
  // The title is the heading's only content, so this real click lands on the
  // title text. The focus is not in the title before the click, so the click
  // is what puts the caret there (#510).
  const heroTitle = editorFrame.locator(heroTitleSelector);
  if ((await canvasTextState(heroTitle)).focused) {
    throw new Error(
      `mobile_editor_canvas_typing_focused_before_click:${JSON.stringify({ step: "english" })}`,
    );
  }
  await editorFrame.getByRole("heading", { name: "Turn a good idea" }).click();
  await settledRect(
    page, ".editor-side",
    (r) => r.top >= VIEWPORT.height - 4,
    "mobile_editor_sheet_covered_canvas_on_selection",
  );

  // The owner types a new title on the page with the keyboard, then leaves
  // the text, which saves it (#510). The click above must have put the caret
  // in the title.
  const english = await typeOverAndSave(
    page, origin, heroTitle, typedEnglishTitle, "english",
  );
  if (english.saved?.section.title !== typedEnglishTitle) {
    throw new Error(
      `mobile_editor_canvas_typing_not_saved:${JSON.stringify({ step: "english", expected: typedEnglishTitle, saved: english.saved?.section.title ?? null })}`,
    );
  }

  // The selected section's controls are reachable, on demand, from the menu.
  await openPageOptions(page);
  await page.getByRole("button", { name: "Duplicate section" }).waitFor({ state: "visible" });
  await settledRect(
    page, ".editor-side",
    (r) => r.top <= VIEWPORT.height - 120,
    "mobile_editor_section_sheet_not_shown_on_request",
  );
  // Opening the sheet moves focus into it. The control that opened it lives in
  // the editor menu, and opening the sheet closes that menu, so focus left
  // behind would sit on a button that has slid off screen.
  const focusInSheet = await page.evaluate(() => {
    const panel = document.querySelector(".editor-side");
    return panel !== null && panel.contains(document.activeElement);
  });
  if (!focusInSheet) throw new Error("mobile_editor_sheet_did_not_take_focus");

  await page.locator(".editor-side-done").click();
  await settledRect(
    page, ".editor-side",
    (r) => r.top >= VIEWPORT.height - 4,
    "mobile_editor_section_sheet_not_closed",
  );

  // Leaving Edit with the sheet open must not strand the editor. The phone
  // stylesheet hides Menu while the panel sheet is up, so a flag left true by
  // an earlier edit hid Menu in Browse, where there is no sheet to close it —
  // no way back without a reload. Reached by opening the sheet, widening to
  // where the top bar is in view, switching to Browse, and narrowing again.
  await openPageOptions(page);
  await page.setViewportSize({ width: 1000, height: VIEWPORT.height });
  await page.getByRole("button", { name: "Browse", exact: true }).click();
  await page.setViewportSize(VIEWPORT);
  await page.locator(".editor-mobile-menu").waitFor({ state: "visible", timeout: 5000 })
    .catch(() => { throw new Error("mobile_editor_menu_lost_after_browse"); });
  // Back into Edit for the checks below.
  await page.locator(".editor-mobile-menu").click();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await editorFrame.getByRole("heading", { name: "Turn a good idea" })
    .waitFor({ state: "visible" });

  // A panel taller than the sheet must scroll rather than squeeze what is in
  // it. Left to shrink, a group compresses while a field inside keeps its own
  // height: the field paints over the controls below it and the sheet reports
  // nothing to scroll, so Add section at the foot cannot be reached at all.
  // The proof section carries the most fields; on a shorter phone its panel is
  // taller than the sheet.
  await page.setViewportSize({ width: VIEWPORT.width, height: 700 });
  await editorFrame
    .getByText("The best handoff is not a folder of files.", { exact: false })
    .click();
  await openPageOptions(page);
  await page.getByRole("button", { name: "Duplicate section" }).waitFor({ state: "visible" });
  const addSection = page.locator(".add-section-menu summary");
  await addSection.scrollIntoViewIfNeeded();
  // Polled: the sheet is still settling right after it scrolls, so one sample
  // can hit whatever was at that point mid-scroll.
  const uncovered = async () => addSection.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return hit === el || el.contains(hit);
  });
  const coveredDeadline = Date.now() + 4000;
  let addSectionReachable = await uncovered();
  while (!addSectionReachable && Date.now() < coveredDeadline) {
    await new Promise((r) => setTimeout(r, 150));
    await addSection.scrollIntoViewIfNeeded().catch(() => {});
    addSectionReachable = await uncovered();
  }
  if (!addSectionReachable) throw new Error("mobile_editor_add_section_covered");
  await addSection.click({ timeout: 10_000 });
  const addSectionOpen = await page.locator(".add-section-menu").evaluate((el) => el.open);
  if (!addSectionOpen) throw new Error("mobile_editor_add_section_did_not_open");

  // The squeeze is what puts a control out of reach, and it hides itself: a
  // sheet whose children have been compressed reports nothing to scroll even
  // though its content is taller than it is.
  const tallPanel = await page.locator(".editor-side").evaluate((el) => ({
    clientHeight: el.clientHeight,
    scrollHeight: el.scrollHeight,
  }));
  if (tallPanel.scrollHeight <= tallPanel.clientHeight) {
    throw new Error(
      `mobile_editor_tall_panel_squeezed_instead_of_scrolling:${JSON.stringify(tallPanel)}`,
    );
  }
  await page.setViewportSize(VIEWPORT);

  // The same canvas typing in French (#510). The owner turns on French in
  // Settings > Languages. This dev server keeps the draft in its own memory,
  // so French is on for this run only.
  await page.locator(".editor-side-done").click();
  await page.goto(`${origin}/dash/settings/languages`);
  await page.getByLabel("Add a language").selectOption("fr");
  const frenchAdded = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response.url() === `${origin}/api/foundry-cms/revisions`,
    { timeout: ownerActionWaitMs },
  );
  await page.getByRole("button", { name: "Add language" }).click();
  const frenchAddedAnswer = await frenchAdded;
  if (frenchAddedAnswer.status() !== 201) {
    throw new Error(
      `mobile_editor_canvas_typing_french_not_added:${JSON.stringify({ step: "french", status: frenchAddedAnswer.status() })}`,
    );
  }
  // The control reloads the page after a saved change.
  await page.waitForLoadState("load");
  await page.getByRole("button", { name: "Remove French" }).waitFor({ state: "visible" });

  // The same page in the editor, in French, in Edit.
  const frenchAddress = new URL(editorAddress);
  frenchAddress.searchParams.set("lang", "fr");
  await page.goto(frenchAddress.toString());
  await page.locator(".editor-mobile-menu").click();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await heroTitle.waitFor({ state: "visible" });
  // The title has no French yet: it shows the English title, marked.
  const frenchBefore = await canvasTextState(heroTitle);
  if (frenchBefore.shown !== typedEnglishTitle || !frenchBefore.missing) {
    throw new Error(
      `mobile_editor_canvas_typing_french_not_marked_missing:${JSON.stringify({ step: "french", ...frenchBefore })}`,
    );
  }
  if (frenchBefore.focused) {
    throw new Error(
      `mobile_editor_canvas_typing_focused_before_click:${JSON.stringify({ step: "french" })}`,
    );
  }
  await heroTitle.click();
  const french = await typeOverAndSave(
    page, origin, heroTitle, typedFrenchTitle, "french",
  );
  const frenchSaved =
    french.saved?.sitePage.translations?.fr?.[heroTitlePath]?.value;
  if (frenchSaved !== typedFrenchTitle) {
    throw new Error(
      `mobile_editor_canvas_typing_not_saved:${JSON.stringify({ step: "french", expected: typedFrenchTitle, saved: frenchSaved ?? null })}`,
    );
  }
  if (french.saved.section.title !== typedEnglishTitle) {
    throw new Error(
      `mobile_editor_canvas_typing_changed_english:${JSON.stringify({ step: "french", expected: typedEnglishTitle, saved: french.saved.section.title })}`,
    );
  }
  // Read after the editor shows the French save as saved.
  if (french.afterSave.missing) {
    throw new Error(
      `mobile_editor_canvas_typing_still_marked_missing:${JSON.stringify({ step: "french", ...french.afterSave })}`,
    );
  }

  console.log(
    `Mobile editor browser acceptance passed at ${origin}: the page fills a ${VIEWPORT.width}px screen, ` +
    "the Menu button opens the top controls sheet, selecting a section leaves the canvas clear, and " +
    "Page options in that one menu opens the selected section's controls as a bottom sheet that Done dismisses. "
    + "A panel taller than the sheet scrolls, and Add section at its foot stays reachable. "
    + "A real click on the hero title puts the caret in it: the typed title shows in that canvas text "
    + "and the saved draft holds it, in English and in French.",
  );
} catch (error) {
  console.error("MOBILE EDITOR ACCEPTANCE FAILED:", error?.message);
  console.error(logs.join("").slice(-3000));
  process.exitCode = 1;
} finally {
  try { browser && (await browser.close()); } catch {}
  try { process.kill(-server.pid); } catch {}
}

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import "../app/dash/dashboard.css";

import { type SiteDefinition, type SitePage } from "@humber-foundry/site-definition";

import { clearContentEditorOutbox } from "../src/content-editor-outbox";
import {
  editorStatus,
  fakeRevisionsRoute,
  inField,
  mount,
  unmountAll,
  waitFor,
  withFieldText,
} from "../src/test-support/page-field-harness";
import { secondPageId, withSecondPage } from "../src/test-support/two-page-site-definition";

/**
 * Issue #525 on a phone (375 x 800): a value that a merge left out, while
 * the panel sheet is closed and the field group was closed by the Owner.
 *
 * - With the panel closed, the status line names the value. The status
 *   line is in the Menu sheet, so it is on screen only after Menu opens.
 * - With the panel open, the group that holds the value is open, and the
 *   value is on screen at its field. The status line is off screen then:
 *   opening the panel closes Menu.
 * - A screen reader hears the value once.
 */

const teamPageId = "page_team";
const teamSlug = `${teamPageId}.slug`;
const aboutSlug = `${secondPageId}.slug`;
const reason = "Another page already sits at /contact.";
const sentence = `Not saved in Web address: “contact”. ${reason}`;
const atField = `Not saved: “contact”. ${reason}`;

function startSite(): SiteDefinition {
  const twoPages = withSecondPage();
  const team: SitePage = {
    id: teamPageId,
    slug: "team",
    title: "Team",
    seo: { title: "", description: "", keywords: [], shareImage: null },
    media: [],
    sections: [
      // One section, so the canvas has a page it accepts: a page with no
      // sections gives a refused composition, which is not part of these tests.
      {
        id: "section_team_intro",
        type: "proof",
        variant: "panel",
        quote: "This section only gives the Team page a section.",
        attribution: "Team page fixture",
        metrics: [],
      },
    ],
  };
  return { ...twoPages, pages: [...twoPages.pages, team] };
}

function one<T extends Element>(host: HTMLElement, selector: string): T {
  const element = host.querySelector<T>(selector);
  if (element === null) throw new Error(`no ${selector}`);
  return element;
}

function statusSentences(host: HTMLElement): string[] {
  return [...host.querySelectorAll("[data-merge-not-saved]")].map((element) => element.textContent ?? "");
}

function pageGroup(host: HTMLElement): HTMLElement {
  const group = [...host.querySelectorAll<HTMLElement>(".editor-group")].find(
    (candidate) => candidate.querySelector(".editor-group-name")?.textContent === "Page",
  );
  if (group === undefined) throw new Error("no Page group");
  return group;
}

/** Whether the Owner can see `element`: inside the window, and not under another element. */
function onScreen(element: Element): boolean {
  const box = element.getBoundingClientRect();
  if (box.width === 0 || box.height === 0) return false;
  if (box.bottom <= 0 || box.top >= window.innerHeight) return false;
  if (box.right <= 0 || box.left >= window.innerWidth) return false;
  const top = document.elementFromPoint(
    Math.min(Math.max(box.left + box.width / 2, 0), window.innerWidth - 1),
    Math.min(Math.max(box.top + box.height / 2, 0), window.innerHeight - 1),
  );
  return top !== null && (element === top || element.contains(top));
}

/**
 * Every text a polite status region took, in order: one entry per
 * announcement. A region hidden with `visibility` is not read by a screen
 * reader, so its text is not counted.
 */
function recordAnnouncements(host: HTMLElement): { texts: string[]; stop(): void } {
  const texts: string[] = [];
  const last = new Map<Element, string>();
  const read = () => {
    for (const region of host.querySelectorAll('[role="status"][aria-live="polite"]')) {
      // A hidden region is not read, and its text is not stored. So text in
      // a region that becomes visible counts as heard: a screen reader can
      // read a live region when it joins the accessibility tree with text.
      if (!region.checkVisibility({ visibilityProperty: true })) continue;
      const text = region.textContent ?? "";
      if (last.get(region) !== text) {
        last.set(region, text);
        if (text !== "") texts.push(text);
      }
    }
  };
  read();
  texts.length = 0;
  const observer = new MutationObserver(read);
  observer.observe(host, { subtree: true, childList: true, characterData: true });
  return { texts, stop: () => observer.disconnect() };
}

beforeEach(async () => {
  await page.viewport(375, 800);
});

afterEach(async () => {
  try {
    await unmountAll();
  } finally {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    await page.viewport(1440, 900);
  }
});

describe("a value a merge left out, on a phone (#525)", () => {
  it("names it in the Menu's status line while the panel is closed, shows it at its open group when the panel is open, and is heard once", async () => {
    const workspaceId = "workspace_page_field_phone_left_out";
    await clearContentEditorOutbox(workspaceId);
    const start = startSite();
    const route = fakeRevisionsRoute(start);
    const editor = mount(workspaceId, start, "en", teamPageId);
    const { host } = editor;
    const menu = () => one<HTMLButtonElement>(host, ".editor-mobile-menu");
    const statusLine = () => one(host, ".editor-notes-immersive");
    const openPanel = async () => {
      await userEvent.click(menu());
      await waitFor(() => onScreen(one(host, ".editor-menu-page-options")), "Page options on screen");
      await userEvent.click(one(host, ".editor-menu-page-options"));
      await waitFor(() => onScreen(one(host, ".editor-side-done")), "the open panel sheet");
    };
    const closePanel = async () => {
      await userEvent.click(one(host, ".editor-side-done"));
      await waitFor(() => !onScreen(one(host, ".editor-side-done")), "the closed panel sheet");
    };
    // Menu's sheet slides up for 0.18 s when it closes; this waits for the end.
    const menuClosed = () =>
      waitFor(() => one(host, ".editor-controls").getBoundingClientRect().bottom <= 0, "the closed Menu sheet");

    // The Owner opens Menu and chooses Edit.
    await userEvent.click(menu());
    const edit = [...host.querySelectorAll<HTMLButtonElement>(".mode-toggle button")].find(
      (button) => button.textContent === "Edit",
    )!;
    await waitFor(() => onScreen(edit), "Edit on screen");
    await userEvent.click(edit);

    // The Owner opens the panel and the Page group, types an address, then
    // closes the group and the panel. The save waits for its answer.
    await openPanel();
    await userEvent.click(one(pageGroup(host), ".editor-group-toggle"));
    await waitFor(() => inField(host, teamSlug, "input") !== null, "the Team web address");
    const input = () => inField<HTMLInputElement>(host, teamSlug, "input")!;
    route.holdAnswers();
    await userEvent.fill(input(), "contact");
    await waitFor(() => route.bodies().length > 0, "the held save");
    await userEvent.click(one(pageGroup(host), ".editor-group-toggle"));
    expect(pageGroup(host).dataset.open).toBe("false");
    await closePanel();
    // The closed sheet is hidden only when its slide ends. The merge comes
    // after that, as it would for an Owner who closed the panel a moment ago.
    await waitFor(
      () => getComputedStyle(one(host, ".editor-stage .editor-side")).visibility === "hidden",
      "the closed panel sheet hidden before the merge",
    );

    // Another tab saves About at /contact.
    const heard = recordAnnouncements(host);
    const elsewhere = withFieldText(route.stored(), aboutSlug, "en", "contact");
    editor.receive(elsewhere, route.saveElsewhere(elsewhere));
    const timesHeard = () => heard.texts.filter((text) => text.includes("“contact”")).length;

    // The panel is closed: the status line names the value, and the Owner
    // sees it after opening Menu.
    await waitFor(() => statusSentences(host).join("|") === sentence, "the sentence in the status line");
    // "Page options" closed Menu when the panel opened.
    await menuClosed();
    expect(onScreen(statusLine())).toBe(false);
    await userEvent.click(menu());
    await waitFor(() => onScreen(one(host, "[data-merge-not-saved]")), "the status line on screen after Menu opens");
    expect(timesHeard()).toBe(1);
    // A field in the closed panel sheet cannot take the focus. The sheet
    // is hidden only when its slide ends, so wait for that first.
    await waitFor(
      () => getComputedStyle(one(host, ".editor-stage .editor-side")).visibility === "hidden",
      "the closed panel sheet hidden",
    );
    input().focus();
    expect(document.activeElement).not.toBe(input());

    // The panel is open: the group is open, the value is on screen at its
    // field, and the status line is off screen.
    await userEvent.click(one(host, ".editor-menu-page-options"));
    await waitFor(() => onScreen(one(host, ".editor-side-done")), "the open panel sheet");
    expect(pageGroup(host).dataset.open).toBe("true");
    await waitFor(() => document.getElementById(`${teamSlug}-error`)?.textContent === atField, "the value at its field");
    const message = document.getElementById(`${teamSlug}-error`)!;
    message.scrollIntoView({ block: "nearest" });
    await waitFor(() => onScreen(message), "the value at its field on screen");
    expect(input().value).toBe("team");
    expect(statusSentences(host)).toEqual([]);
    // "Page options" closes Menu, and its sheet slides up and away.
    await menuClosed();
    expect(onScreen(statusLine())).toBe(false);

    // Closing and opening the panel changes nothing at the field.
    await closePanel();
    await waitFor(() => statusSentences(host).join("|") === sentence, "the sentence back in the status line");
    await openPanel();
    expect(document.getElementById(`${teamSlug}-error`)?.textContent).toBe(atField);
    expect(input().value).toBe("team");
    expect(timesHeard()).toBe(1);
    heard.stop();

    // The held save was sent from the revision before the other tab's
    // save, so its answer is late and only ends "saving" (#456).
    route.refuseNextWithConflict();
    route.release();
    await waitFor(() => editorStatus(host) === "saved", "the held save's late answer");
    await clearContentEditorOutbox(workspaceId);
  });
});

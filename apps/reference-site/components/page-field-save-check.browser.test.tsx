import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import { type SiteDefinition, type SitePage } from "@humber-foundry/site-definition";

import {
  clearContentEditorOutbox,
  outboxRecordEdits,
  readContentEditorOutbox,
} from "../src/content-editor-outbox";
import {
  editorStatus,
  enterEditMode,
  fakeRevisionsRoute,
  fieldText,
  hasCaret,
  inField,
  mount,
  savesOfPathSince,
  selectSectionByClick,
  unmountAll,
  waitFor,
  withFieldText,
  withFrench,
  type FakeRevisionsRoute,
  type Language,
  type MountedEditor,
} from "../src/test-support/page-field-harness";
import {
  secondPageId,
  secondPageSectionId,
  withSecondPage,
} from "../src/test-support/two-page-site-definition";

/**
 * Issue #525 in a real browser: a page field takes a text exactly when the
 * save takes it. A text the save would refuse is refused at the field, with
 * its reason, and never goes into a save. So the Owner's other changes are
 * still saved, and the save route refuses no save.
 *
 * Each case runs with the editor in English and in French. The other change
 * is the site name, in French its French text.
 */

const notSavedYet = "Not saved yet. If you leave this field now, it shows your draft's text again.";
const incompleteEmail = "Enter a complete email address, for example name@example.com.";
const shareImageUrl =
  "Enter a complete address that starts with https://, or a path on this site that starts with /.";
const siteAddressStart = "Enter only the start of the address, for example https://example.com.";
const tooLong = "Use at most 300 characters.";

function whileTyping(reason: string): string {
  return `${reason} ${notSavedYet}`;
}

function afterLeaving(typed: string, reason: string): string {
  return `Not saved: “${typed}”. ${reason}`;
}

const teamPageId = "page_team";
const navHref = "nav_work.href";
const siteName = "site_foundry_reference.name";
const shareImageAddress = `${secondPageId}.seo.shareImage.url`;
const seoTitle = `${secondPageId}.seo.title`;
const siteAddress = "site_foundry_reference.canonicalOrigin";
const aboutSlug = `${secondPageId}.slug`;
const teamSlug = `${teamPageId}.slug`;

const teamPage: SitePage = {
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

/**
 * The site with the pages "About" and "Team". In French, the site is in
 * English and French, "About" sits at /a-propos in French, and the site
 * name has French text.
 */
function startSite(language: Language): SiteDefinition {
  const twoPages = withSecondPage();
  let site: SiteDefinition = { ...twoPages, pages: [...twoPages.pages, teamPage] };
  if (language === "fr") {
    site = withFrench(site);
    site = withFieldText(site, aboutSlug, "fr", "a-propos");
    site = withFieldText(site, siteName, "fr", "Référence Foundry");
  }
  return site;
}

/** The text in a field's error slot. */
function errorText(path: string): string {
  return document.getElementById(`${path}-error`)?.textContent ?? "";
}

/** The values of every save of `path`, in order. */
function savedValues(route: FakeRevisionsRoute, path: string): string[] {
  return route
    .bodies()
    .flatMap((edits) => edits.filter((edit) => edit.path === path).map((edit) => edit.value));
}

/** The link picker's first list: the kind of link. */
function linkKind(host: HTMLElement): HTMLSelectElement {
  const select = inField<HTMLSelectElement>(host, navHref, "select");
  if (select === null) throw new Error("no link picker");
  return select;
}

function emailInput(host: HTMLElement): HTMLInputElement | null {
  return inField<HTMLInputElement>(host, navHref, 'input[type="email"]');
}

function textInput(host: HTMLElement, path: string): HTMLInputElement {
  const input = inField<HTMLInputElement>(host, path, "input");
  if (input === null) throw new Error(`no input for ${path}`);
  return input;
}

/**
 * Waits until the browser recovery record passes `holds`. `waitFor` takes
 * only a check that does not wait, and the record is read from IndexedDB.
 */
async function waitForRecord(
  workspaceId: string,
  holds: (record: Awaited<ReturnType<typeof readContentEditorOutbox>>) => boolean,
  what: string,
): Promise<void> {
  const end = performance.now() + 10_000;
  for (;;) {
    if (holds(await readContentEditorOutbox(workspaceId))) return;
    if (performance.now() >= end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => window.setTimeout(resolve, 20));
  }
}

beforeEach(async () => {
  await page.viewport(1440, 900);
});

afterEach(async () => {
  try {
    await unmountAll();
  } finally {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }
});

describe.each([
  { name: "English", language: "en" as const },
  { name: "French", language: "fr" as const },
])("a page field that the save would refuse, in $name (#525)", ({ language }) => {
  async function open(
    name: string,
    path: string,
    pageId: string = secondPageId,
  ): Promise<{ route: FakeRevisionsRoute; editor: MountedEditor; workspaceId: string }> {
    const workspaceId = `workspace_page_field_save_check_${name}_${language}`;
    await clearContentEditorOutbox(workspaceId);
    const start = startSite(language);
    const route = fakeRevisionsRoute(start);
    const editor = mount(workspaceId, start, language, pageId);
    await enterEditMode(editor.host);
    await waitFor(
      () => editor.host.querySelector(`.editor-side-page [data-field-path="${path}"]`) !== null,
      `the field ${path}`,
    );
    return { route, editor, workspaceId };
  }

  /**
   * The Owner adds "!" to the site name. The test waits until the route
   * stores it, and checks that the route refused no save.
   */
  async function changeSiteName(editor: MountedEditor, route: FakeRevisionsRoute): Promise<void> {
    const input = textInput(editor.host, siteName);
    const before = input.value;
    await userEvent.click(input);
    input.setSelectionRange(input.value.length, input.value.length);
    await userEvent.keyboard("!");
    await waitFor(
      () => fieldText(route.stored(), siteName, language) === `${before}!`,
      "the site name to be saved",
    );
    expect(route.fieldRefusals()).toBe(0);
  }

  it("B1: keeps the choice of an email address with nothing typed, says why, saves no link, and saves the site name", async () => {
    const { route, editor, workspaceId } = await open("email_empty", navHref);
    const draftLink = fieldText(route.stored(), navHref, "en");

    await userEvent.selectOptions(linkKind(editor.host), "email");
    await waitFor(
      () => errorText(navHref) === whileTyping(incompleteEmail),
      "the incomplete email message at the link",
    );
    expect(linkKind(editor.host).value).toBe("email");
    expect(emailInput(editor.host)).not.toBeNull();

    await changeSiteName(editor, route);
    expect(savedValues(route, navHref)).toEqual([]);
    expect(fieldText(route.stored(), navHref, "en")).toBe(draftLink);
    await clearContentEditorOutbox(workspaceId);
  });

  it("B2: says why name@ is not saved, quotes it as typed after the Owner leaves, and saves the site name", async () => {
    const { route, editor, workspaceId } = await open("email_partial", navHref);
    const draftLink = fieldText(route.stored(), navHref, "en");

    await userEvent.selectOptions(linkKind(editor.host), "email");
    const input = emailInput(editor.host)!;
    await userEvent.click(input);
    await userEvent.keyboard("name@");
    expect(input.value).toBe("name@");
    expect(errorText(navHref)).toBe(whileTyping(incompleteEmail));

    await changeSiteName(editor, route);
    await waitFor(
      () => errorText(navHref) === afterLeaving("name@", incompleteEmail),
      "the quoted email address at the link",
    );
    expect(linkKind(editor.host).value).not.toBe("email");
    expect(savedValues(route, navHref)).toEqual([]);
    expect(fieldText(route.stored(), navHref, "en")).toBe(draftLink);
    await clearContentEditorOutbox(workspaceId);
  });

  it("B3: shows the draft's link and quotes name@ when a conflict locks the editor", async () => {
    const { route, editor, workspaceId } = await open("email_conflict", navHref);
    await userEvent.selectOptions(linkKind(editor.host), "email");
    const input = emailInput(editor.host)!;
    route.holdAnswers();
    route.refuseNextWithConflict();

    // A complete address starts a save. Its answer, a conflict, waits.
    const bodiesBefore = route.bodies().length;
    await userEvent.fill(input, "name@example.org");
    await waitFor(() => route.bodies().length > bodiesBefore, "the save of the complete address");
    await userEvent.fill(input, "name@");
    expect(errorText(navHref)).toBe(whileTyping(incompleteEmail));

    route.release();
    await waitFor(() => editorStatus(editor.host) === "conflict", "the conflict");
    await waitFor(
      () => emailInput(editor.host)?.value === "name@example.org",
      "the draft's link in the picker",
    );
    await waitFor(
      () => errorText(navHref) === afterLeaving("name@", incompleteEmail),
      "the quoted email address at the link",
    );
    expect(savedValues(route, navHref)).not.toContain("mailto:name@");
    await clearContentEditorOutbox(workspaceId);
  });

  for (const { name, path, typed, reason } of [
    { name: "B4: a share image address", path: shareImageAddress, typed: "https:/", reason: shareImageUrl },
    { name: "B5: a site address", path: siteAddress, typed: "example.com", reason: siteAddressStart },
  ]) {
    it(`${name}: says why ${typed} is not saved, saves no such text, and saves the site name`, async () => {
      const { route, editor, workspaceId } = await open(path.replace(/\W/g, "_"), path);
      const input = textInput(editor.host, path);
      await userEvent.click(input);
      await userEvent.fill(input, typed);
      await waitFor(() => errorText(path) === whileTyping(reason), `the message at ${path}`);
      expect(input.value).toBe(typed);

      await changeSiteName(editor, route);
      expect(savedValues(route, path)).not.toContain(typed);
      await clearContentEditorOutbox(workspaceId);
    });
  }

  it("B6: keeps a pasted SEO title of 301 characters in the field, says the limit, and has no maxlength", async () => {
    const { route, editor, workspaceId } = await open("seo_title_long", seoTitle);
    const input = textInput(editor.host, seoTitle);
    const long = "a".repeat(301);
    await userEvent.click(input);
    await userEvent.fill(input, long);
    await waitFor(() => errorText(seoTitle) === whileTyping(tooLong), "the length message");
    expect(input.value).toHaveLength(301);
    expect(input.hasAttribute("maxlength")).toBe(false);
    expect(hasCaret(input)).toBe(true);

    await changeSiteName(editor, route);
    expect(savedValues(route, seoTitle)).not.toContain(long);
    await clearContentEditorOutbox(workspaceId);
  });

  it("B10: puts a value the merge left out into no save and no browser record", async () => {
    const { route, editor, workspaceId } = await open("merge_left_out", teamSlug, teamPageId);
    const input = textInput(editor.host, teamSlug);
    await userEvent.click(input);
    // Another tab puts "About" at /contact before this tab's save goes.
    input.addEventListener(
      "input",
      () => {
        window.setTimeout(() => {
          const elsewhere = withFieldText(route.stored(), aboutSlug, language, "contact");
          editor.receive(elsewhere, route.saveElsewhere(elsewhere));
        }, 0);
      },
      { capture: true, once: true },
    );
    await userEvent.fill(input, "contact");
    await waitFor(
      () => fieldText(route.stored(), aboutSlug, language) === "contact",
      "the other tab's save",
    );
    const leftOut = (record: Awaited<ReturnType<typeof readContentEditorOutbox>>) =>
      record === null
        ? []
        : outboxRecordEdits(record).filter(
            (edit) => edit.path === teamSlug && edit.value === "contact",
          );
    // The record is written after each change, so the write after the
    // merge comes after the write of the typed value.
    await waitForRecord(
      workspaceId,
      (record) => leftOut(record).length === 0,
      "no left-out value in the browser record",
    );

    const mark = route.bodies().length;
    await savesOfPathSince(editor.host, route, language, mark, teamSlug);
    expect(savedValues(route, teamSlug)).not.toContain("contact");
    expect(route.fieldRefusals()).toBe(0);
    expect(leftOut(await readContentEditorOutbox(workspaceId))).toEqual([]);
    await clearContentEditorOutbox(workspaceId);
  });
});

describe("a French page address that another page uses in French (#525)", () => {
  it("B7: says another page sits at /a-propos in French, and saves the site name", async () => {
    const workspaceId = "workspace_page_field_save_check_french_address";
    await clearContentEditorOutbox(workspaceId);
    const start = startSite("fr");
    const route = fakeRevisionsRoute(start);
    const editor = mount(workspaceId, start, "fr", teamPageId);
    await enterEditMode(editor.host);
    await waitFor(() => inField(editor.host, teamSlug, "input") !== null, "the Team web address");
    const input = textInput(editor.host, teamSlug);
    await userEvent.click(input);
    await userEvent.fill(input, "a-propos");
    await waitFor(
      () =>
        errorText(teamSlug) === whileTyping("Another page already sits at /a-propos in French."),
      "the French address message",
    );

    const name = textInput(editor.host, siteName);
    await userEvent.click(name);
    name.setSelectionRange(name.value.length, name.value.length);
    await userEvent.keyboard("!");
    await waitFor(
      () => fieldText(route.stored(), siteName, "fr") === "Référence Foundry!",
      "the French site name to be saved",
    );
    expect(route.fieldRefusals()).toBe(0);
    expect(savedValues(route, teamSlug)).not.toContain("a-propos");
    await clearContentEditorOutbox(workspaceId);
  });
});

/** The status line's sentences for values that merges left out (#525). */
function statusSentences(host: HTMLElement): string[] {
  return [...host.querySelectorAll<HTMLElement>("[data-merge-not-saved]")].map(
    (element) => element.textContent ?? "",
  );
}

/** Any "changed in another tab" notice in the page field list. */
function changedElsewhereNotices(host: HTMLElement): Element[] {
  return [...host.querySelectorAll(".editor-side-page [data-changed-elsewhere]")];
}

/** A toolbar button by its text. */
function toolbarButton(host: HTMLElement, text: string): HTMLButtonElement {
  const button = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (candidate) => candidate.textContent?.trim() === text,
  );
  if (button === undefined) throw new Error(`no ${text} button`);
  return button;
}

/**
 * Every text a polite status region in the editor took, in order. A screen
 * reader reads a region when its text changes, so each entry is one
 * announcement.
 */
function recordAnnouncements(host: HTMLElement): { texts: string[]; stop(): void } {
  const texts: string[] = [];
  const last = new Map<Element, string>();
  const read = () => {
    for (const region of host.querySelectorAll('[role="status"][aria-live="polite"]')) {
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

describe.each([
  { name: "English", language: "en" as const },
  { name: "French", language: "fr" as const },
])("a merge that leaves out the Owner's web address, in $name (#525)", ({ language }) => {
  const inFrench = language === "fr" ? " in French" : "";
  const reason = `Another page already sits at /contact${inFrench}.`;

  async function open(name: string, pageId: string, path: string) {
    const workspaceId = `workspace_page_field_merge_left_out_${name}_${language}`;
    await clearContentEditorOutbox(workspaceId);
    const start = startSite(language);
    const route = fakeRevisionsRoute(start);
    const editor = mount(workspaceId, start, language, pageId);
    await enterEditMode(editor.host);
    await waitFor(() => inField(editor.host, path, "input") !== null, `the field ${path}`);
    return { route, editor, workspaceId, input: textInput(editor.host, path) };
  }

  /**
   * The Owner types "contact" into `input`. Before this tab's save goes,
   * another tab saves `otherPath` at "contact". `beforeMerge` runs just
   * before the merge.
   */
  async function typeWhileOtherTabSaves(
    editor: MountedEditor,
    route: FakeRevisionsRoute,
    input: HTMLInputElement,
    otherPath: string,
    beforeMerge: () => void = () => undefined,
  ): Promise<void> {
    await userEvent.click(input);
    input.addEventListener(
      "input",
      () => {
        window.setTimeout(() => {
          beforeMerge();
          const elsewhere = withFieldText(route.stored(), otherPath, language, "contact");
          editor.receive(elsewhere, route.saveElsewhere(elsewhere));
        }, 0);
      },
      { capture: true, once: true },
    );
    await userEvent.fill(input, "contact");
    await waitFor(
      () => fieldText(route.stored(), otherPath, language) === "contact",
      "the other tab's save",
    );
  }

  it("B8: keeps the text under the caret with the typing message and no other-tab notice, then shows the draft's address", async () => {
    const { route, editor, workspaceId, input } = await open("caret", teamPageId, teamSlug);
    await typeWhileOtherTabSaves(editor, route, input, aboutSlug);

    await waitFor(() => errorText(teamSlug) === whileTyping(reason), "the typing message");
    expect(input.value).toBe("contact");
    expect(hasCaret(input)).toBe(true);
    expect(changedElsewhereNotices(editor.host)).toEqual([]);
    expect(statusSentences(editor.host)).toEqual([]);

    input.blur();
    await waitFor(() => input.value === "team", "the draft's address in the field");
    await waitFor(
      () => errorText(teamSlug) === afterLeaving("contact", reason),
      "the quoted address after leaving",
    );
    const name = textInput(editor.host, siteName);
    const before = name.value;
    await userEvent.click(name);
    name.setSelectionRange(name.value.length, name.value.length);
    await userEvent.keyboard("!");
    await waitFor(
      () => fieldText(route.stored(), siteName, language) === `${before}!`,
      "the next save",
    );
    expect(route.fieldRefusals()).toBe(0);
    await clearContentEditorOutbox(workspaceId);
  });

  it("B13: with the caret elsewhere, shows the draft's address and the quote at the field, and nothing in the status line", async () => {
    const { route, editor, workspaceId, input } = await open("on_screen", teamPageId, teamSlug);
    await typeWhileOtherTabSaves(editor, route, input, aboutSlug, () => input.blur());

    await waitFor(
      () => errorText(teamSlug) === afterLeaving("contact", reason),
      "the quoted address at the field",
    );
    expect(input.value).toBe("team");
    expect(statusSentences(editor.host)).toEqual([]);
    await clearContentEditorOutbox(workspaceId);
  });

  it("B9: puts the sentence in the status line while a section is selected, and the Owner can select its text", async () => {
    const { route, editor, workspaceId, input } = await open("off_screen", secondPageId, aboutSlug);
    await typeWhileOtherTabSaves(editor, route, input, teamSlug);
    await waitFor(() => errorText(aboutSlug) === whileTyping(reason), "the typing message");

    await selectSectionByClick(editor.host, secondPageSectionId, `${secondPageId}.${secondPageSectionId}.quote`);
    await waitFor(
      () => statusSentences(editor.host).length === 1,
      "the sentence in the status line",
    );
    expect(statusSentences(editor.host)).toEqual([
      `Not saved in Web address: “contact”. ${reason}`,
    ]);
    const line = editor.host.querySelector("[data-merge-not-saved]")!;
    expect(line.closest("[inert]")).toBeNull();
    await clearContentEditorOutbox(workspaceId);
  });

  it("B11a: keeps every draft valid through Undo and Redo after the merge, and the next save is accepted", async () => {
    const { route, editor, workspaceId, input } = await open("undo_after", teamPageId, teamSlug);
    await typeWhileOtherTabSaves(editor, route, input, aboutSlug);
    input.blur();
    await waitFor(() => input.value === "team", "the draft's address in the field");

    for (const step of ["Undo", "Redo"]) {
      const button = toolbarButton(editor.host, step);
      if (!button.disabled) await userEvent.click(button);
    }
    // The sentence stays: Undo and Redo do not end it.
    expect(errorText(teamSlug)).toBe(afterLeaving("contact", reason));
    const name = textInput(editor.host, siteName);
    const before = name.value;
    await userEvent.click(name);
    name.setSelectionRange(name.value.length, name.value.length);
    await userEvent.keyboard("!");
    await waitFor(
      () => fieldText(route.stored(), siteName, language) === `${before}!`,
      "the next save",
    );
    expect(route.fieldRefusals()).toBe(0);
    expect(savedValues(route, teamSlug)).not.toContain("contact");
    await clearContentEditorOutbox(workspaceId);
  });

  it("B11b: drops a Redo step that the merge would leave out, with the notice", async () => {
    const { route, editor, workspaceId, input } = await open("redo_dropped", teamPageId, teamSlug);
    await userEvent.click(input);
    await userEvent.fill(input, "contact");
    await waitFor(() => fieldText(route.stored(), teamSlug, language) === "contact", "the saved address");
    input.blur();
    await userEvent.click(toolbarButton(editor.host, "Undo"));
    await waitFor(
      () => fieldText(route.stored(), teamSlug, language) !== "contact",
      "the undone address to be saved",
    );

    const elsewhere = withFieldText(route.stored(), aboutSlug, language, "contact");
    editor.receive(elsewhere, route.saveElsewhere(elsewhere));
    await waitFor(
      () =>
        editor.host.textContent?.includes(
          "Some changes you undid cannot be redone, because the other tab changed the same part of the page.",
        ) === true,
      "the history notice",
    );
    expect(toolbarButton(editor.host, "Redo").disabled).toBe(true);
    await clearContentEditorOutbox(workspaceId);
  });

  it("B15: keeps the newer refused text when the merge leaves out the older address, and quotes it after leaving", async () => {
    const { route, editor, workspaceId, input } = await open("newer_refused", teamPageId, teamSlug);
    // The first save waits, so "contact" is still the Owner's own value
    // when the other tab's save comes.
    route.holdAnswers();
    await userEvent.click(input);
    await userEvent.fill(input, "contact");
    await waitFor(() => route.bodies().length > 0, "the held save");
    // The Owner types on. The field refuses "contact-" and keeps it on
    // screen with its own reason.
    input.setSelectionRange(input.value.length, input.value.length);
    await userEvent.keyboard("-");
    await waitFor(() => errorText(teamSlug) !== "", "the message for contact-");
    const typingMessage = errorText(teamSlug);
    expect(typingMessage.endsWith(` ${notSavedYet}`)).toBe(true);
    const ownReason = typingMessage.slice(0, -` ${notSavedYet}`.length);

    const elsewhere = withFieldText(route.stored(), aboutSlug, language, "contact");
    editor.receive(elsewhere, route.saveElsewhere(elsewhere));
    input.blur();
    // The merge put the stored address back into the draft.
    await waitFor(() => input.value === "team", "the draft's address in the field");
    // The quote is the Owner's latest text, not the older value the merge
    // left out. The Owner typed past that value, so it is not named again.
    expect(errorText(teamSlug)).toBe(afterLeaving("contact-", ownReason));
    expect(statusSentences(editor.host)).toEqual([]);

    // The held save was sent from the revision before the other tab's
    // save, so its answer is late and only ends "saving" (#456).
    route.refuseNextWithConflict();
    route.release();
    await waitFor(() => editorStatus(editor.host) === "saved", "the held save's late answer");
    await clearContentEditorOutbox(workspaceId);
  });

  it("B15 guard: replaces the quote of a refused text the Owner left with the address the merge left out", async () => {
    const { route, editor, workspaceId, input } = await open("left_refused", teamPageId, teamSlug);
    route.holdAnswers();
    await userEvent.click(input);
    await userEvent.fill(input, "contact");
    await waitFor(() => route.bodies().length > 0, "the held save");
    input.setSelectionRange(input.value.length, input.value.length);
    await userEvent.keyboard("-");
    await waitFor(() => errorText(teamSlug) !== "", "the message for contact-");
    const ownReason = errorText(teamSlug).slice(0, -` ${notSavedYet}`.length);
    input.blur();
    await waitFor(
      () => errorText(teamSlug) === afterLeaving("contact-", ownReason),
      "the quote of contact- after leaving",
    );
    // The field showed "contact" as taken. The Owner was told about
    // "contact-", but not that "contact" is gone, so its quote replaces it.
    expect(input.value).toBe("contact");

    const elsewhere = withFieldText(route.stored(), aboutSlug, language, "contact");
    editor.receive(elsewhere, route.saveElsewhere(elsewhere));
    await waitFor(() => input.value === "team", "the draft's address in the field");
    expect(errorText(teamSlug)).toBe(afterLeaving("contact", reason));

    route.refuseNextWithConflict();
    route.release();
    await waitFor(() => editorStatus(editor.host) === "saved", "the held save's late answer");
    await clearContentEditorOutbox(workspaceId);
  });
});

describe("two values that one merge leaves out, in field order and heard once (#525)", () => {
  it("B12 and B14: shows the English and the French address in field order, and a screen reader hears each value once", async () => {
    const workspaceId = "workspace_page_field_merge_left_out_two";
    await clearContentEditorOutbox(workspaceId);
    const start = startSite("fr");
    const route = fakeRevisionsRoute(start);
    const editor = mount(workspaceId, start, "fr", secondPageId);
    await enterEditMode(editor.host);
    await waitFor(() => inField(editor.host, aboutSlug, "input") !== null, "the About web address");
    const heard = recordAnnouncements(editor.host);

    // The first save waits, so both values are still the Owner's own when
    // the other tab's save comes. The French value is typed first.
    route.holdAnswers();
    const french = textInput(editor.host, aboutSlug);
    await userEvent.click(french);
    await userEvent.fill(french, "kontakt");
    await waitFor(() => route.bodies().length > 0, "the held save");
    await userEvent.click(editor.host.querySelector<HTMLButtonElement>('[aria-label="English"]')!);
    await waitFor(() => textInput(editor.host, aboutSlug).value === "about", "the English address");
    const english = textInput(editor.host, aboutSlug);
    await userEvent.click(english);
    await userEvent.fill(english, "contact");

    let elsewhere = withFieldText(route.stored(), teamSlug, "en", "contact");
    elsewhere = withFieldText(elsewhere, teamSlug, "fr", "kontakt");
    const otherTabRevision = route.saveElsewhere(elsewhere);
    editor.receive(elsewhere, otherTabRevision);
    const englishSentence =
      "Not saved in Web address: “contact”. Another page already sits at /contact.";
    const frenchSentence =
      "Not saved in Web address in French: “kontakt”. Another page already sits at /kontakt in French.";
    await waitFor(
      () => statusSentences(editor.host).join("|") === frenchSentence,
      "the French sentence in the status line",
    );
    await waitFor(
      () =>
        errorText(aboutSlug) ===
        whileTyping("Another page already sits at /contact."),
      "the English message at the field",
    );

    await selectSectionByClick(editor.host, secondPageSectionId, `${secondPageId}.${secondPageSectionId}.quote`);
    await waitFor(() => statusSentences(editor.host).length === 2, "both sentences");
    expect(statusSentences(editor.host)).toEqual([englishSentence, frenchSentence]);

    // Each value is heard once: the English one at its field, the French
    // one in the status line. Moving the English one to the status line is
    // not a new announcement.
    const count = (text: string) => heard.texts.filter((entry) => entry.includes(text)).length;
    expect(count(whileTyping("Another page already sits at /contact."))).toBe(1);
    expect(count(frenchSentence)).toBe(1);
    expect(count(englishSentence)).toBe(0);
    const before = heard.texts.length;
    // The same revision again: a new render with no new merge.
    editor.receive(elsewhere, otherTabRevision);
    await new Promise((resolve) => window.setTimeout(resolve, 100));
    expect(heard.texts.slice(before).filter((text) => text.startsWith("Not saved"))).toEqual([]);
    heard.stop();

    // The held save was sent from the revision before the other tab's
    // save, so its answer is late and only ends "saving" (#456).
    route.refuseNextWithConflict();
    route.release();
    await waitFor(() => editorStatus(editor.host) === "saved", "the held save's late answer");
    // The late answer does not remove the values the merge left out.
    expect(statusSentences(editor.host)).toEqual([englishSentence, frenchSentence]);
    await clearContentEditorOutbox(workspaceId);
  });
});

describe("left-out values and a switch of language, heard once (#525)", () => {
  it("B16: a field on screen at the merge announces its value once, and switching to French and back announces nothing again", async () => {
    const workspaceId = "workspace_page_field_merge_left_out_language_switch";
    await clearContentEditorOutbox(workspaceId);
    const start = startSite("fr");
    const route = fakeRevisionsRoute(start);
    const editor = mount(workspaceId, start, "fr", secondPageId);
    await enterEditMode(editor.host);
    await waitFor(() => inField(editor.host, aboutSlug, "input") !== null, "the About web address");
    const heard = recordAnnouncements(editor.host);
    const languageButton = (name: string) =>
      editor.host.querySelector<HTMLButtonElement>(`[aria-label="${name}"]`)!;

    // The first save waits, so both values are still the Owner's own when
    // the other tab's save comes. The French value is typed first. The
    // English field is on screen at the merge, without the caret.
    route.holdAnswers();
    const french = textInput(editor.host, aboutSlug);
    await userEvent.click(french);
    await userEvent.fill(french, "kontakt");
    await waitFor(() => route.bodies().length > 0, "the held save");
    await userEvent.click(languageButton("English"));
    await waitFor(() => textInput(editor.host, aboutSlug).value === "about", "the English address");
    const english = textInput(editor.host, aboutSlug);
    await userEvent.click(english);
    await userEvent.fill(english, "contact");
    english.blur();

    let elsewhere = withFieldText(route.stored(), teamSlug, "en", "contact");
    elsewhere = withFieldText(elsewhere, teamSlug, "fr", "kontakt");
    editor.receive(elsewhere, route.saveElsewhere(elsewhere));
    const englishReason = "Another page already sits at /contact.";
    const frenchReason = "Another page already sits at /kontakt in French.";
    const frenchSentence = `Not saved in Web address in French: “kontakt”. ${frenchReason}`;
    const englishQuote = afterLeaving("contact", englishReason);
    const frenchQuote = afterLeaving("kontakt", frenchReason);
    await waitFor(
      () => statusSentences(editor.host).join("|") === frenchSentence,
      "the French sentence in the status line",
    );
    await waitFor(() => errorText(aboutSlug) === englishQuote, "the English quote at the field");

    // Each view shows its own value at the field, twice in turn.
    for (const [name, quote] of [
      ["French", frenchQuote],
      ["English", englishQuote],
      ["French", frenchQuote],
    ] as const) {
      await userEvent.click(languageButton(name));
      await waitFor(() => errorText(aboutSlug) === quote, `the quote at the ${name} field`);
    }
    // The test ends in the French view. The English value has no field on
    // screen there, so the status line names it, as in B12.
    expect(statusSentences(editor.host)).toEqual([
      `Not saved in Web address in English: “contact”. ${englishReason}`,
    ]);

    // Each value was heard once: the English one at its field at the merge,
    // the French one in the status line. The switches add nothing.
    expect(heard.texts.filter((text) => text.includes("“kontakt”"))).toEqual([frenchSentence]);
    expect(heard.texts.filter((text) => text.includes("“contact”"))).toEqual([englishQuote]);
    heard.stop();

    // The held save was sent from the revision before the other tab's
    // save, so its answer is late and only ends "saving" (#456).
    route.refuseNextWithConflict();
    route.release();
    await waitFor(() => editorStatus(editor.host) === "saved", "the held save's late answer");
    await clearContentEditorOutbox(workspaceId);
  });
});

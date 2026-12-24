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
  unmountAll,
  waitFor,
  withFieldText,
  withFrench,
  type FakeRevisionsRoute,
  type Language,
  type MountedEditor,
} from "../src/test-support/page-field-harness";
import { secondPageId, withSecondPage } from "../src/test-support/two-page-site-definition";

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
  sections: [],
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
    expect(leftOut(await readContentEditorOutbox(workspaceId))).toEqual([]);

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

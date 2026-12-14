import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  referenceSiteDefinition,
  setTranslation,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

const mocks = vi.hoisted(() => ({
  settingsAccess: vi.fn(),
  mutationToken: vi.fn(),
  published: vi.fn(),
  workspace: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
}));
vi.mock("next/navigation", () => ({
  notFound() {
    throw new Error("not_found");
  },
  redirect() {
    throw new Error("redirect");
  },
}));
vi.mock("@/src/settings-page-context", () => ({
  requireAuthorizedSettingsAccess: mocks.settingsAccess,
}));
vi.mock("@/src/dashboard-page-context", () => ({
  loadMutationToken: mocks.mutationToken,
  loadPublishedDefinition: mocks.published,
  loadDashboardWorkspace: mocks.workspace,
}));

import DashboardSettingsLanguagesPage from "./page";

/**
 * Issue #376: Settings' Languages tab reads the owner's draft, says the
 * language settings in plain words, and offers the changes.
 */

function withLanguages(
  definition: SiteDefinition,
  languages: SiteDefinition["site"]["languages"],
): SiteDefinition {
  return { ...definition, site: { ...definition.site, languages } };
}

const english = withLanguages(referenceSiteDefinition, {
  default: "en",
  available: ["en"],
  addressMode: "single",
});
const englishAndFrench = withLanguages(referenceSiteDefinition, {
  default: "en",
  available: ["en", "fr"],
  addressMode: "single",
});

function draft(definition: SiteDefinition, overrides: object = {}) {
  return {
    workspaceId: "workspace_home",
    contentRevision: {
      workspaceId: "workspace_home",
      revision: 7,
      definition,
    },
    previewUrl: "/preview",
    contentStale: false,
    activeWorkspaceUrl: "/dash/settings/languages?workspace=workspace_home",
    ...overrides,
  };
}

async function render() {
  return renderToStaticMarkup(
    await DashboardSettingsLanguagesPage({
      searchParams: Promise.resolve({}),
    }),
  );
}

/** The markup with tags taken out, so a test reads the words. */
function words(markup: string): string {
  return markup
    .replace(/<[^>]+>/gu, " ")
    .replace(/\s+/gu, " ")
    .replace(/ ([,.])/gu, "$1");
}

describe("Settings: Languages (#376)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.settingsAccess.mockResolvedValue({
      membership: { id: "membership-owner", role: "owner" },
    });
    mocks.mutationToken.mockResolvedValue("token-1");
    mocks.published.mockResolvedValue(english);
    mocks.workspace.mockResolvedValue(draft(english));
  });

  it("marks the Languages tab as the current Settings section", async () => {
    const markup = await render();

    expect(markup).toContain(
      'href="/dash/settings/languages" aria-current="page"',
    );
  });

  it("says the languages and the addresses of a one-language site in plain words", async () => {
    const text = words(await render());

    expect(text).toContain("This site is in English.");
    expect(text).toContain("Visitors use the addresses you have today.");
    // French is offered, because the product ships French strings.
    expect(text).toContain("Add a language");
    expect(text).toContain("French");
    // The owner reads that a change waits for a publish.
    expect(text).toContain(
      "Changes here are saved in your draft. They reach the live site when you publish the draft from Pages.",
    );
  });

  it("lists each draft language with a Remove control except the default language", async () => {
    mocks.workspace.mockResolvedValue(draft(englishAndFrench));

    const text = words(await render());

    expect(text).toContain(
      "This site is in English and French. English is the default language.",
    );
    expect(text).toContain("Remove French");
    expect(text).not.toContain("Remove English");
    expect(text).toContain("Default language");
    expect(text).toContain("The site has all of them.");
  });

  it("says that the draft's languages are not live yet", async () => {
    mocks.workspace.mockResolvedValue(draft(englishAndFrench));

    const markup = await render();

    expect(words(markup)).toContain(
      "Your draft has language changes that are not on the live site yet.",
    );
    expect(markup).toContain('href="/dash/pages?workspace=workspace_home"');
  });

  it("locks the default language once the site has a translation, and says why", async () => {
    const translated = setTranslation(
      englishAndFrench,
      "fr",
      `${englishAndFrench.site.id}.name`,
      "Le site",
    );
    mocks.workspace.mockResolvedValue(draft(translated));

    const markup = await render();

    expect(words(markup)).toContain(
      "The default language cannot change, because the site has 1 translated text.",
    );
    expect(markup).toMatch(/<select name="language"[^>]*disabled=""/u);
    expect(words(markup)).toContain("1 translated text");
  });

  it("offers language addresses for the site's own pages", async () => {
    mocks.workspace.mockResolvedValue(draft(englishAndFrench));

    const text = words(await render());

    expect(text).toContain("Turn on language addresses");
  });

  it("sends the owner to Pages first when the draft cannot be changed", async () => {
    mocks.workspace.mockResolvedValue(draft(english, { contentStale: true }));

    const text = words(await render());

    expect(text).toContain(
      "Your draft is behind your live site. Open Pages to bring it up to date, then come back here.",
    );
    expect(text).not.toContain("Add language");
  });
});

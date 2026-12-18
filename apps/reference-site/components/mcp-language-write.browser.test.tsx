import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import {
  createContentRevisionApplication,
  createInMemoryContentRevisionStore,
  createInMemoryPublishedSiteRepository,
  createMcpDraftApplication,
  createMcpReadApplication,
  createPublishedSiteBundle,
  createSiteApplication,
  mcpContentDraftScope,
  mcpInitialScope,
  type ContentRevision,
  type ContentRevisionApplication,
  type ContentWorkspaceId,
  type McpConnectionPrincipal,
  type McpExecutionContext,
} from "@humber-foundry/application";
import {
  findTranslation,
  homePage,
  listTranslatableSiteFields,
  type PageComposition,
  type SiteDefinition,
  type SiteDefinitionEdit,
  type TranslationClear,
} from "@humber-foundry/site-definition";

// The stylesheets the dashboard loads, so the canvas draws as it does for the
// owner.
import "../app/globals.css";
import "../app/dash/dashboard.css";
import "../app/public.css";
import "@puckeditor/core/no-external.css";

import { ContentEditor } from "./content-editor";
import { clearContentEditorOutbox } from "../src/content-editor-outbox";
import { listEditorPages } from "../src/editor-page-selection";
import { installedPageComponentRegistry } from "../foundry/page-components";
import { installedSiteDefinition } from "../foundry/site-definition";
import { waitForSavesInFlight } from "../src/test-support/wait-for-saves-in-flight";

/**
 * Issue #298 in a real browser: an agent writes French through MCP, then the
 * owner edits French in the editor, on one draft.
 *
 * The MCP draft tools and the content revision application are the real
 * ones, held in memory. The editor's save request goes to the real save
 * command of that same draft. So both paths split French text into
 * translations with the one shared function, `translationSaveChanges`, and
 * the test checks that no English text changed.
 *
 * The ticket asked for this on the real dev server. A dev server has no MCP
 * connection, its site has one language, and no write can add a language, so
 * this test stands in for that script (see the pull request).
 */

const registry = installedPageComponentRegistry;
const now = "2026-12-14T12:00:00.000Z";
const workspaceId = "workspace_mcp_language_write" as ContentWorkspaceId;

const principal: McpConnectionPrincipal = {
  connectionId: "connection-298",
  actorId: "agent-298",
  clientId: "https://client.example/mcp.json",
  siteId: installedSiteDefinition.site.id,
  scopes: [mcpInitialScope, mcpContentDraftScope],
};

const uninterrupted: McpExecutionContext = {
  throwIfExpired() {},
  interruption: () => null,
  run: (operation) => operation(),
  finishDurably: (operation) => operation(),
};

/**
 * The installed site in English and French, with one installation-registered
 * section after the hero. Nothing is translated yet.
 */
function twoLanguageSite(): SiteDefinition {
  const story = {
    id: "section_story",
    type: "registered",
    component: "attentionStory",
    props: {
      title: "How it works",
      introduction: "People call it many things.",
      statementBefore: "What it comes down to is ",
      statementHighlight: "paying attention",
      body: "To what is said, and to what sits beneath it.",
      attentionLabel: "Worth paying attention to:",
      attentionHint: "go on, move them around",
      notes: [{ id: "note_space", body: "the space between people", tone: "green" }],
      quote: "That is not accidental.",
      imageSrc: "/foundry-workshop.svg",
      imageAlt: "A presenter writing on a whiteboard.",
    },
  } as unknown as SiteDefinition["pages"][number]["sections"][number];
  const home = homePage(installedSiteDefinition);
  return {
    ...installedSiteDefinition,
    site: {
      ...installedSiteDefinition.site,
      languages: { default: "en", available: ["en", "fr"], addressMode: "single" },
    },
    pages: installedSiteDefinition.pages.map((candidate) =>
      candidate.id === home.id
        ? {
            ...candidate,
            sections: [
              candidate.sections[0]!,
              story,
              ...candidate.sections.slice(1),
            ],
          }
        : candidate,
    ),
  };
}

type SaveBody = Readonly<{
  workspaceId: ContentWorkspaceId;
  schemaVersion: SiteDefinition["schemaVersion"];
  baseRevision: number;
  edits: ReadonlyArray<SiteDefinitionEdit>;
  compositions?: ReadonlyArray<PageComposition>;
  clearedTranslations?: ReadonlyArray<TranslationClear>;
}>;

/**
 * One draft, the MCP draft tools over it, and a save route that hands the
 * editor's save body to the draft's own save command, as the real revisions
 * route does.
 */
function fixture(site: SiteDefinition) {
  let draft: ContentRevisionApplication | undefined;
  let draftActor: Parameters<
    ContentRevisionApplication["commands"]["save"]
  >[0]["actorId"];
  const read = createMcpReadApplication({
    site: createSiteApplication({
      siteId: site.site.id,
      publishedSites: createInMemoryPublishedSiteRepository([
        createPublishedSiteBundle(site),
      ]),
    }),
    siteMetadata: {
      canonicalUrl: "https://foundry.example",
      locale: "en-CA",
      timeZone: "America/Vancouver",
      async getLiveRelease() {
        return null;
      },
    },
    connections: {
      async findCurrentConnection() {
        return { ...principal, status: "active" as const };
      },
      async recordInvocation() {},
    },
    cursors: {
      async encode() {
        return "cursor";
      },
      async decode() {
        throw new Error("no_cursor_in_this_test");
      },
    },
    pageComponents: registry,
    now: () => now,
  });
  function applicationFor(
    actorId: typeof draftActor,
  ): ContentRevisionApplication {
    if (draft !== undefined) return draft;
    draftActor = actorId;
    draft = createContentRevisionApplication({
      siteDefinition: site,
      store: createInMemoryContentRevisionStore(),
      workspaceId,
      actorId,
      rendererVersion: "renderer-298",
      productionBase: "c".repeat(40),
      pageComponents: registry,
      now: () => now,
    });
    return draft;
  }
  const drafts = createMcpDraftApplication({
    base: read,
    pageComponents: registry,
    runtime: {
      async replayMutation() {
        return null;
      },
      async recordMutationFailure(input) {
        return { error: input.error, observedAt: now, replayed: false };
      },
      async open(input) {
        const application = applicationFor(input.actorId);
        await application.commands.create({
          actorId: input.actorId,
          workspaceId,
          idempotencyKey: input.idempotencyKey,
        });
        return application;
      },
      async load(input) {
        return applicationFor(input.actorId);
      },
      humanReviewUrl(previewId) {
        return `https://foundry.example/review/${previewId}`;
      },
      async mediaLibraryHoldsAsset() {
        return false;
      },
      async listMediaAssets() {
        return [];
      },
      async uploadMediaAsset() {
        throw new Error("no_upload_in_this_test");
      },
      async placeMediaOccurrence() {
        throw new Error("no_media_in_this_test");
      },
      cursors: {
        async encode() {
          return "cursor";
        },
        async decode() {
          throw new Error("no_cursor_in_this_test");
        },
      },
      async replayPreview() {
        return null;
      },
      async preparePreview() {
        throw new Error("no_preview_in_this_test");
      },
    },
  });

  const saves: SaveBody[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/foundry-cms/publications")) {
        return Response.json({ publication: null });
      }
      if (
        url.endsWith("/api/foundry-cms/revisions") &&
        init?.method === "POST" &&
        typeof init.body === "string"
      ) {
        const body = JSON.parse(init.body) as SaveBody & { operation?: string };
        if (body.operation !== undefined) {
          return new Promise<Response>(() => undefined);
        }
        saves.push(body);
        const idempotencyKey =
          new Headers(init.headers).get("idempotency-key") ?? "";
        try {
          const saved = await draft!.commands.save({
            actorId: draftActor,
            workspaceId: body.workspaceId,
            schemaVersion: body.schemaVersion,
            baseRevision: body.baseRevision,
            edits: body.edits,
            ...(body.compositions === undefined
              ? {}
              : { compositions: body.compositions }),
            ...(body.clearedTranslations === undefined
              ? {}
              : { clearedTranslations: body.clearedTranslations }),
            idempotencyKey,
          });
          return Response.json(
            { ...saved, previewUrl: "/preview/mcp-language-write" },
            { status: 201 },
          );
        } catch (error) {
          return Response.json(
            { error: "validation_failed", detail: String(error) },
            { status: 422 },
          );
        }
      }
      return new Promise<Response>(() => undefined);
    }),
  );

  return {
    drafts,
    saves,
    current: (): Promise<ContentRevision> => draft!.queries.getCurrent(),
  };
}

const mounted: Array<{ host: HTMLElement; root: ReturnType<typeof createRoot> }> =
  [];

function mount(revision: ContentRevision, language?: string) {
  const host = document.createElement("div");
  host.className = "dashboard";
  document.body.append(host);
  const root = createRoot(host);
  flushSync(() => {
    root.render(
      createElement(ContentEditor, {
        csrfToken: "csrf-mcp-language-write",
        initialRevision: revision as never,
        initialPreviewUrl: "/preview/mcp-language-write",
        activeWorkspaceUrl: `/dash/pages?workspace=${workspaceId}`,
        heading: "Pages",
        fieldGroups: ["Page", "Navigation", "Footer", "SEO"],
        showComposition: true,
        selectedPageId: homePage(revision.definition).id,
        pages: listEditorPages(revision.definition),
        selectedLanguage: language,
        initialStale: false,
      }),
    );
  });
  const entry = { host, root };
  mounted.push(entry);
  return entry;
}

function unmount(entry: { host: HTMLElement; root: ReturnType<typeof createRoot> }) {
  const index = mounted.indexOf(entry);
  if (index >= 0) mounted.splice(index, 1);
  flushSync(() => entry.root.unmount());
  entry.host.remove();
}

async function waitFor(check: () => boolean | Promise<boolean>, what: string) {
  for (let index = 0; index < 250; index += 1) {
    if (await check()) return;
    await new Promise((resolve) => window.setTimeout(resolve, 20));
  }
  throw new Error(`timed out waiting for ${what}`);
}

function canvasOf(host: HTMLElement): Document | null | undefined {
  return host.querySelector("iframe")?.contentDocument;
}

function canvasText(host: HTMLElement, fieldPath: string): HTMLElement | null {
  return (
    canvasOf(host)?.querySelector<HTMLElement>(
      `[data-field-path="${fieldPath}"][data-inline-edit]`,
    ) ?? null
  );
}

async function enterEditMode(host: HTMLElement) {
  const edit = [...host.querySelectorAll<HTMLButtonElement>(".mode-toggle button")]
    .find((button) => button.textContent === "Edit");
  expect(edit).toBeDefined();
  await userEvent.click(edit!);
  await waitFor(
    () => canvasOf(host)?.querySelector(".site-canvas") != null,
    "the editor canvas",
  );
}

/** Types into a canvas text the way the owner does: the value commits on blur. */
async function typeOnCanvas(host: HTMLElement, fieldPath: string, next: string) {
  const target = canvasText(host, fieldPath);
  expect(target, fieldPath).not.toBeNull();
  target!.focus();
  target!.textContent = next;
  target!.dispatchEvent(new InputEvent("input", { bubbles: true }));
  target!.blur();
  await new Promise((resolve) => window.setTimeout(resolve, 20));
}

/** The default-language text of every translatable field, as stored. */
function englishTexts(definition: SiteDefinition): Record<string, string> {
  return Object.fromEntries(
    listTranslatableSiteFields(definition, registry).map(({ path, value }) => [
      path,
      JSON.stringify(value),
    ]),
  );
}

/**
 * The draft with every translation removed: everything every language
 * shares, and all the default-language text.
 */
function withoutTranslations(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutTranslations);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => key !== "translations")
      .map(([key, entry]) => [key, withoutTranslations(entry)]),
  );
}

/** The current default-language value of one field. */
function englishOf(definition: SiteDefinition, path: string) {
  return listTranslatableSiteFields(definition, registry).find(
    (field) => field.path === path,
  )?.value;
}

let addressBefore = "";

beforeEach(async () => {
  addressBefore = window.location.href;
  await page.viewport(1440, 900);
});

afterEach(async () => {
  try {
    while (mounted.length > 0) unmount(mounted[0]!);
    // A save that started before unmount finishes while this test's fetch
    // stand-in is still in place (#338).
    await waitForSavesInFlight();
  } finally {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    window.history.replaceState(null, "", addressBefore);
  }
});

describe("an MCP French write and an owner's French edit on one draft (#298)", () => {
  it("stores both as translations and changes no English text", async () => {
    await clearContentEditorOutbox(workspaceId);
    const site = twoLanguageSite();
    const { drafts, saves, current } = fixture(site);
    await drafts.openWorkspace(
      principal,
      { expectedRevision: 0, idempotencyKey: "open-mcp-language-write" },
      uninterrupted,
    );
    const before = (await current()).definition;
    const english = englishTexts(before);

    // The agent writes French through MCP: one built-in text and one text of
    // the installation-registered section.
    await drafts.patchContent(
      principal,
      {
        workspaceId,
        expectedRevision: 0,
        idempotencyKey: "patch-mcp-language-write",
        operations: [
          {
            op: "set",
            field: "section_hero.title",
            value: "Un site que vous pouvez faire évoluer",
            language: "fr",
          },
          {
            op: "set",
            field: "section_story.props.title",
            value: "Comment ça marche",
            language: "fr",
          },
        ],
      },
      uninterrupted,
    );
    const afterAgent = await current();
    expect(afterAgent.revision).toBe(1);
    expect(englishTexts(afterAgent.definition)).toEqual(english);
    expect(withoutTranslations(afterAgent.definition)).toEqual(
      withoutTranslations(before),
    );

    // The owner opens the draft in English and switches to French.
    const first = mount(afterAgent);
    await enterEditMode(first.host);
    await userEvent.click(
      first.host.querySelector<HTMLButtonElement>(
        '.language-switch button[aria-label="French"]',
      )!,
    );
    await waitFor(
      () =>
        canvasText(first.host, "section_story.props.title")?.textContent ===
          "Comment ça marche" &&
        canvasText(first.host, "section_hero.title")?.textContent ===
          "Un site que vous pouvez faire évoluer",
      "the agent's French on the canvas",
    );

    // The owner writes French into the registered section's introduction.
    await typeOnCanvas(
      first.host,
      "section_story.props.introduction",
      "On lui donne bien des noms.",
    );
    await waitFor(
      async () =>
        findTranslation(
          (await current()).definition,
          "fr",
          "section_story.props.introduction",
          registry,
        )?.value === "On lui donne bien des noms.",
      "the owner's French in the draft",
    );
    // The editor sent the French as a translation edit, not as English text.
    expect(
      saves.flatMap(({ edits }) => edits).filter(
        ({ path }) => path === "section_story.props.introduction",
      ),
    ).toEqual([
      {
        path: "section_story.props.introduction",
        format: "plainText",
        value: "On lui donne bien des noms.",
        language: "fr",
      },
    ]);
    unmount(first);

    // The editor opens again with French in the address, as after a reload.
    const stored = await current();
    const reopened = mount(stored, "fr");
    await enterEditMode(reopened.host);
    await waitFor(
      () =>
        canvasText(reopened.host, "section_story.props.introduction")
          ?.textContent === "On lui donne bien des noms." &&
        canvasText(reopened.host, "section_hero.title")?.textContent ===
          "Un site que vous pouvez faire évoluer",
      "the French texts after the reload",
    );
    await page.screenshot({
      path: "__screenshots__/cms-298-evidence/01-french-after-reload.png",
    });

    // Every English text is byte for byte what it was, and so is everything
    // the languages share.
    expect(englishTexts(stored.definition)).toEqual(english);
    expect(withoutTranslations(stored.definition)).toEqual(
      withoutTranslations(before),
    );
    // The agent's French and the owner's French are translations, each with
    // the English it was written against as its basis.
    for (const [path, french] of [
      ["section_hero.title", "Un site que vous pouvez faire évoluer"],
      ["section_story.props.title", "Comment ça marche"],
      ["section_story.props.introduction", "On lui donne bien des noms."],
    ] as const) {
      expect(findTranslation(stored.definition, "fr", path, registry), path).toEqual({
        value: french,
        basis: englishOf(before, path),
      });
    }
    await clearContentEditorOutbox(workspaceId);
  });
});

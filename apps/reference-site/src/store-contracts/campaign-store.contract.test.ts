import { describe, expect, it, vi } from "vitest";

import {
  campaignAudienceDefinition,
  configuredCampaignChannel,
  createCampaignApplication,
  createHumanMembershipId,
  createHumanUserId,
  createInMemoryCampaignStore,
  renderCampaignRevision,
  type CampaignEditableInput,
  type CampaignStore,
  type ExternalHumanIdentity,
} from "@humber-foundry/application";
import {
  createBlogPostId,
  createRichTextDocumentFromPlainText,
  createSiteId,
  referenceSiteDefinition,
  type BlogPost,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import { createD1CampaignStore } from "../d1-campaign-store";
import type { D1DatabaseBinding } from "../d1-human-access-store";
import { useMigratedTestDatabase } from "../test-support/migrated-test-database";

vi.mock("server-only", () => ({}));

// One case list for the campaign store. Every case runs against the
// in-memory store and the D1 store, so the two cannot drift apart (#429).
//
// The cases cover the writes #304 adds: a revision that holds its languages,
// the footer words of each language, and the text of each other language
// (ADR-0071). #432 adds the rest of the campaign store's cases here.

const { database } = useMigratedTestDatabase([
  "0001_human_access.sql",
  "0016_campaign_authoring.sql",
  "0021_campaign_test_delivery.sql",
]);

const siteId = createSiteId("site_reference");
const editor: ExternalHumanIdentity = {
  binding: { issuer: "https://access.example", subject: "editor" },
  email: "editor@example.com",
  nonce: "nonce",
};
const createdAt = "2026-12-15T07:00:00.000Z";

const bilingualSite: SiteDefinition = {
  ...referenceSiteDefinition,
  site: {
    ...referenceSiteDefinition.site,
    languages: {
      default: "en",
      available: ["en", "fr"],
      addressMode: "prefixed",
      blogWords: { fr: "blogue" },
    },
  },
};

const postId = createBlogPostId("00000000-0000-4000-8000-000000000009");
const sourcePostRevisionId = "10000000-0000-8000-8000-000000000001";
const sourcePost: BlogPost = {
  id: postId,
  revision: 3,
  collectionState: "active",
  targetVisibility: "public",
  slug: "harbour-news",
  title: "Harbour news",
  excerpt: "What changed at the harbour.",
  seo: {
    title: "Harbour news",
    description: "What changed at the harbour.",
    keywords: [],
    shareImage: null,
  },
  mainImage: null,
  body: createRichTextDocumentFromPlainText("The post body."),
  translations: {
    fr: {
      [`${postId}.title`]: { value: "Nouvelles du port" },
      [`${postId}.excerpt`]: { value: "Ce qui a changé au port." },
      [`${postId}.body`]: {
        value: createRichTextDocumentFromPlainText("Le corps du billet."),
      },
    },
  },
};

const englishInput: CampaignEditableInput = {
  subject: "A harbour update",
  previewText: "What changed this month.",
  headerImage: { url: "https://cdn.example.com/harbour.png", alt: "Dawn" },
  shareImage: null,
  callToAction: { label: "Read the update", href: "https://example.com/update" },
  emailContent: createRichTextDocumentFromPlainText("Email body."),
};

const frenchInput: CampaignEditableInput = {
  ...englishInput,
  subject: "Des nouvelles du port",
  previewText: "Ce qui a changé ce mois-ci.",
  headerImage: { url: "https://cdn.example.com/harbour.png", alt: "Aube" },
  callToAction: { label: "Lire la suite", href: "https://example.com/update" },
  emailContent: createRichTextDocumentFromPlainText("Corps du courriel."),
};

type CampaignStoreFactory = Readonly<{
  name: string;
  begin: () => Promise<CampaignStore>;
}>;

const storeFactories: ReadonlyArray<CampaignStoreFactory> = [
  {
    name: "in-memory",
    async begin() {
      return createInMemoryCampaignStore();
    },
  },
  {
    name: "D1",
    async begin() {
      await database.batch([
        database
          .prepare(
            `INSERT INTO human_users (id, email, created_at)
             VALUES ('user-editor', ?1, ?2)`,
          )
          .bind(editor.email, createdAt),
        database
          .prepare(
            `INSERT INTO human_memberships (
               id, site_id, user_id, email, identity_issuer,
               identity_subject, role, status, created_at, updated_at
             ) VALUES (
               'membership-editor', ?1, 'user-editor', ?2, ?3, ?4,
               'owner', 'active', ?5, ?5
             )`,
          )
          .bind(
            siteId,
            editor.email,
            editor.binding.issuer,
            editor.binding.subject,
            createdAt,
          ),
      ]);
      return createD1CampaignStore(database as unknown as D1DatabaseBinding);
    },
  },
];

describe.each(storeFactories)("campaign store ($name)", (factory) => {
  async function begin() {
    let id = 0;
    let campaignId = 0;
    const store = await factory.begin();
    const application = createCampaignApplication({
      siteId,
      store,
      authorize: async () => ({
        id: createHumanMembershipId("membership-editor"),
        siteId,
        userId: createHumanUserId("user-editor"),
        email: editor.email,
        identityBinding: editor.binding,
        role: "editor",
        status: "active",
      }),
      identifyActor: () => createHumanMembershipId("membership-editor"),
      findPostRevision: async (_siteId, revisionId) =>
        revisionId === sourcePostRevisionId ? sourcePost : null,
      resolveAudience: async () => ({ eligibleSubscriberCount: 3 }),
      readPublishedSite: async () => bilingualSite,
      campaignStrings: (language) =>
        language === "fr"
          ? { unsubscribe: "Se désabonner", readMore: "Lire la suite" }
          : { unsubscribe: "Unsubscribe", readMore: "Read more" },
      channelConfiguration: configuredCampaignChannel({
        senderIdentityId: "sender_primary",
        complianceFooter: {
          version: "footer-v1",
          content: "Harbour Street 1, Example Town.",
          unsubscribePlaceholder:
            "https://example.test/newsletter/unsubscribe" +
            "?token={{foundry.unsubscribe.token}}",
        },
        audienceDefinition: campaignAudienceDefinition,
      }),
      siteCanonicalOrigin: "https://example.test",
      rendererVersion: "1".repeat(40),
      schemaVersion: "1.8.0",
      clock: () => new Date(createdAt),
      createId: (kind) =>
        kind === "campaign"
          ? `20000000-0000-4000-8000-${String(++campaignId).padStart(12, "0")}`
          : `30000000-0000-4000-8000-${String(++id).padStart(12, "0")}`,
    });
    return { store, application };
  }

  it("stores a revision's languages and footer words and reads them back unchanged", async () => {
    const { store, application } = await begin();
    const created = await application.commands.createStandalone({
      actor: editor,
      requestId: "create-languages",
      input: englishInput,
    });

    const stored = await store.findRevision({
      siteId,
      campaignId: created.campaign.id,
      revisionNumber: 1,
    });
    expect(stored).toEqual(created.revision);
    expect(stored?.languages).toEqual({ default: "en", available: ["en", "fr"] });
    expect(stored?.emailStrings).toEqual({
      en: { unsubscribe: "Unsubscribe" },
      fr: { unsubscribe: "Se désabonner" },
    });
  });

  it("appends a revision with French text and reads back the same bytes to render", async () => {
    const { store, application } = await begin();
    const created = await application.commands.createStandalone({
      actor: editor,
      requestId: "create-for-french",
      input: englishInput,
    });
    const edited = await application.commands.edit({
      actor: editor,
      requestId: "edit-french",
      campaignId: created.campaign.id,
      expectedVersion: 1,
      input: frenchInput,
      language: "fr",
    });

    const stored = await store.findRevision({
      siteId,
      campaignId: created.campaign.id,
      revisionNumber: 2,
    });
    expect(stored).toEqual(edited.revision);
    expect(stored?.translations?.fr?.emailContent).toEqual({
      value: frenchInput.emailContent,
      basis: englishInput.emailContent,
    });
    const fromStore = await renderCampaignRevision(stored!, 3);
    const fromWrite = await renderCampaignRevision(edited.revision, 3);
    expect(fromStore.campaignFingerprint).toBe(fromWrite.campaignFingerprint);
    expect(fromStore.languages.map(({ language }) => language)).toEqual([
      "en",
      "fr",
    ]);
  });

  it("replays a language edit from its receipt with the same revision", async () => {
    const { application } = await begin();
    const created = await application.commands.createStandalone({
      actor: editor,
      requestId: "create-for-replay",
      input: englishInput,
    });
    const first = await application.commands.edit({
      actor: editor,
      requestId: "edit-french-replay",
      campaignId: created.campaign.id,
      expectedVersion: 1,
      input: frenchInput,
      language: "fr",
    });
    const replayed = await application.commands.edit({
      actor: editor,
      requestId: "edit-french-replay",
      campaignId: created.campaign.id,
      expectedVersion: 1,
      input: frenchInput,
      language: "fr",
    });

    expect(replayed.replayed).toBe(true);
    expect(replayed.revision).toEqual(first.revision);
  });

  it("refuses the same request key with another language", async () => {
    const { application } = await begin();
    const created = await application.commands.createStandalone({
      actor: editor,
      requestId: "create-for-key",
      input: englishInput,
    });
    await application.commands.edit({
      actor: editor,
      requestId: "edit-key",
      campaignId: created.campaign.id,
      expectedVersion: 1,
      input: frenchInput,
      language: "fr",
    });

    await expect(
      application.commands.edit({
        actor: editor,
        requestId: "edit-key",
        campaignId: created.campaign.id,
        expectedVersion: 1,
        input: frenchInput,
      }),
    ).rejects.toThrow("campaign_idempotency_key_reused");
  });

  it("stores a refused language edit as a rejected receipt and no revision", async () => {
    const { store, application } = await begin();
    const created = await application.commands.createStandalone({
      actor: editor,
      requestId: "create-for-refusal",
      input: englishInput,
    });

    await expect(
      application.commands.edit({
        actor: editor,
        requestId: "edit-refused",
        campaignId: created.campaign.id,
        expectedVersion: 1,
        input: frenchInput,
        language: "de",
      }),
    ).rejects.toThrow("campaign_language_unknown");
    expect(
      await store.findRevision({
        siteId,
        campaignId: created.campaign.id,
        revisionNumber: 2,
      }),
    ).toBeNull();
    const receipt = await store.findCommandReceipt({
      siteId,
      actorId: "membership-editor",
      commandName: "campaign.edit",
      requestId: "edit-refused",
    });
    expect(receipt).toMatchObject({
      outcome: "rejected",
      reason: "campaign_language_unknown",
    });
  });

  it("stores the translations a campaign derived from a post takes", async () => {
    const { store, application } = await begin();
    const created = await application.commands.createFromPost({
      actor: editor,
      requestId: "derive-french",
      sourcePostRevisionId,
    });

    const stored = await store.findRevision({
      siteId,
      campaignId: created.campaign.id,
      revisionNumber: 1,
    });
    expect(stored).toEqual(created.revision);
    expect(stored?.translations?.fr?.["callToAction.href"]?.value).toBe(
      "https://example.test/fr/blogue/harbour-news",
    );
  });
});

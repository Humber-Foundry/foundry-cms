import { describe, expect, it } from "vitest";

import {
  createBlogPostId,
  createRichTextDocumentFromPlainText,
  createSiteId,
  referenceSiteDefinition,
  type BlogPost,
  type RichTextDocument,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import {
  configuredCampaignChannel,
  createCampaignApplication,
  renderCampaignRevision,
  type CampaignApplicationDependencies,
  type CampaignEditableInput,
} from "./campaign";
import {
  createHumanMembershipId,
  createHumanUserId,
  type ExternalHumanIdentity,
  type HumanMembership,
} from "./human-access";
import { createInMemoryCampaignStore } from "./in-memory-campaign-store";

const siteId = createSiteId("site_reference");
const editor: ExternalHumanIdentity = {
  binding: { issuer: "https://access.example", subject: "editor" },
  email: "editor@example.com",
  nonce: "editor-nonce",
};
const editorMembership: HumanMembership = {
  id: createHumanMembershipId("membership-editor"),
  siteId,
  userId: createHumanUserId("user-editor"),
  email: editor.email,
  identityBinding: editor.binding,
  role: "editor",
  status: "active",
};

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
const frenchBody = createRichTextDocumentFromPlainText("Le corps du billet.");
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
  mainImage: { url: "https://cdn.example.com/harbour.png", alt: "The harbour" },
  body: createRichTextDocumentFromPlainText("The post body."),
  translations: {
    fr: {
      [`${postId}.slug`]: { value: "nouvelles-du-port", basis: "harbour-news" },
      [`${postId}.title`]: {
        value: "Nouvelles du port",
        basis: "Harbour news",
      },
      [`${postId}.excerpt`]: {
        value: "Ce qui a changé au port.",
        basis: "What changed at the harbour.",
      },
      [`${postId}.mainImage.alt`]: { value: "Le port", basis: "The harbour" },
      [`${postId}.body`]: { value: frenchBody },
    },
  },
};

const englishInput: CampaignEditableInput = {
  subject: "A harbour update",
  previewText: "What changed this month.",
  headerImage: null,
  shareImage: null,
  callToAction: {
    label: "Read the update",
    href: "https://example.com/update",
  },
  emailContent: createRichTextDocumentFromPlainText("Email body."),
};

const frenchInput: CampaignEditableInput = {
  ...englishInput,
  subject: "Des nouvelles du port",
  previewText: "Ce qui a changé ce mois-ci.",
  callToAction: { label: "Lire la suite", href: "https://example.com/update" },
  emailContent: createRichTextDocumentFromPlainText("Corps du courriel."),
};

const strings = {
  en: { unsubscribe: "Unsubscribe", readMore: "Read more" },
  fr: { unsubscribe: "Se désabonner", readMore: "Lire la suite" },
} as const;

function createFixture(
  site: SiteDefinition = bilingualSite,
  post = sourcePost,
  audience: Awaited<
    ReturnType<CampaignApplicationDependencies["resolveAudience"]>
  > = { eligibleSubscriberCount: 2 },
) {
  let id = 0;
  const application = createCampaignApplication({
    siteId,
    store: createInMemoryCampaignStore(),
    authorize: async () => editorMembership,
    identifyActor: () => editorMembership.id,
    findPostRevision: async (_siteId, revisionId) =>
      revisionId === sourcePostRevisionId ? post : null,
    resolveAudience: async () => audience,
    readPublishedSite: async () => site,
    campaignStrings: (language) =>
      strings[language as keyof typeof strings] ?? strings.en,
    channelConfiguration: configuredCampaignChannel({
      senderIdentityId: "sender_primary",
      complianceFooter: {
        version: "footer-v1",
        content: "Harbour Street 1, Example Town.",
        unsubscribePlaceholder:
          "https://example.test/newsletter/unsubscribe" +
          "?token={{foundry.unsubscribe.token}}",
      },
      audienceDefinition: {
        id: "canonical-consent-and-suppression",
        version: 1,
      },
    }),
    siteCanonicalOrigin: "https://example.test",
    rendererVersion: "1".repeat(40),
    schemaVersion: "1.8.0",
    clock: () => new Date("2026-12-15T07:00:00.000Z"),
    createId: () => `30000000-0000-4000-8000-${String(++id).padStart(12, "0")}`,
  });
  return application;
}

describe("a campaign written for the site's languages", () => {
  it("copies the published site's languages and each language's footer word into the revision", async () => {
    const application = createFixture();
    const created = await application.commands.createStandalone({
      actor: editor,
      requestId: "create-1",
      input: englishInput,
    });

    expect(created.revision.languages).toEqual({
      default: "en",
      available: ["en", "fr"],
    });
    expect(created.revision.emailStrings).toEqual({
      en: { unsubscribe: "Unsubscribe" },
      fr: { unsubscribe: "Se désabonner" },
    });
    expect(created.revision.translations).toBeUndefined();
  });

  it("refuses to create a campaign in a language that is not the default language", async () => {
    const application = createFixture();

    await expect(
      application.commands.createStandalone({
        actor: editor,
        requestId: "create-fr",
        input: frenchInput,
        language: "fr",
      }),
    ).rejects.toThrow("campaign_language_not_default");
  });

  it("accepts the default language named on create", async () => {
    const application = createFixture();
    const created = await application.commands.createStandalone({
      actor: editor,
      requestId: "create-en",
      input: englishInput,
      language: "en",
    });

    expect(created.revision.subject).toBe("A harbour update");
  });

  it("writes the French text as translations, with the default text as basis", async () => {
    const application = createFixture();
    const created = await application.commands.createStandalone({
      actor: editor,
      requestId: "create-2",
      input: englishInput,
    });
    const edited = await application.commands.edit({
      actor: editor,
      requestId: "edit-fr",
      campaignId: created.campaign.id,
      expectedVersion: 1,
      input: frenchInput,
      language: "fr",
    });

    expect(edited.revision.subject).toBe("A harbour update");
    expect(edited.revision.translations).toEqual({
      fr: {
        subject: { value: "Des nouvelles du port", basis: "A harbour update" },
        previewText: {
          value: "Ce qui a changé ce mois-ci.",
          basis: "What changed this month.",
        },
        "callToAction.label": {
          value: "Lire la suite",
          basis: "Read the update",
        },
        emailContent: {
          value: frenchInput.emailContent,
          basis: englishInput.emailContent,
        },
      },
    });
    const rendered = await renderCampaignRevision(edited.revision, 2);
    expect(rendered.languages.map(({ language }) => language)).toEqual([
      "en",
      "fr",
    ]);
  });

  it("keeps every translation when the default text is edited", async () => {
    const application = createFixture();
    const created = await application.commands.createStandalone({
      actor: editor,
      requestId: "create-3",
      input: englishInput,
    });
    const french = await application.commands.edit({
      actor: editor,
      requestId: "edit-fr-3",
      campaignId: created.campaign.id,
      expectedVersion: 1,
      input: frenchInput,
      language: "fr",
    });
    const english = await application.commands.edit({
      actor: editor,
      requestId: "edit-en-3",
      campaignId: created.campaign.id,
      expectedVersion: 2,
      input: { ...englishInput, subject: "A new subject" },
    });

    expect(english.revision.subject).toBe("A new subject");
    expect(english.revision.translations).toEqual(french.revision.translations);
  });

  it("refuses a language edit that changes a field every language shares", async () => {
    const application = createFixture();
    const created = await application.commands.createStandalone({
      actor: editor,
      requestId: "create-4",
      input: englishInput,
    });

    await expect(
      application.commands.edit({
        actor: editor,
        requestId: "edit-fr-4",
        campaignId: created.campaign.id,
        expectedVersion: 1,
        input: {
          ...frenchInput,
          callToAction: { label: "Lire", href: "https://example.com/autre" },
        },
        language: "fr",
      }),
    ).rejects.toThrow("campaign_shared_field_changed");
    await expect(
      application.commands.edit({
        actor: editor,
        requestId: "edit-fr-5",
        campaignId: created.campaign.id,
        expectedVersion: 1,
        input: {
          ...frenchInput,
          headerImage: {
            url: "https://cdn.example.com/other.png",
            alt: "Autre",
          },
        },
        language: "fr",
      }),
    ).rejects.toThrow("campaign_shared_field_changed");
  });

  it("refuses a language the published site does not have", async () => {
    const application = createFixture();
    const created = await application.commands.createStandalone({
      actor: editor,
      requestId: "create-6",
      input: englishInput,
    });

    await expect(
      application.commands.edit({
        actor: editor,
        requestId: "edit-de",
        campaignId: created.campaign.id,
        expectedVersion: 1,
        input: frenchInput,
        language: "de",
      }),
    ).rejects.toThrow("campaign_language_unknown");
  });

  it("writes the header image description as a translation, and the address stays shared", async () => {
    const application = createFixture();
    const withPicture = {
      ...englishInput,
      headerImage: { url: "https://cdn.example.com/harbour.png", alt: "Dawn" },
    };
    const created = await application.commands.createStandalone({
      actor: editor,
      requestId: "create-7",
      input: withPicture,
    });
    const edited = await application.commands.edit({
      actor: editor,
      requestId: "edit-fr-7",
      campaignId: created.campaign.id,
      expectedVersion: 1,
      input: {
        ...frenchInput,
        headerImage: {
          url: "https://cdn.example.com/harbour.png",
          alt: "Aube",
        },
      },
      language: "fr",
    });

    expect(edited.revision.headerImage).toEqual(withPicture.headerImage);
    expect(edited.revision.translations?.fr?.["headerImage.alt"]).toEqual({
      value: "Aube",
      basis: "Dawn",
    });
  });
});

describe("a campaign derived from a post takes every translation of the post", () => {
  it("copies the French title, summary, picture description and body", async () => {
    const application = createFixture();
    const created = await application.commands.createFromPost({
      actor: editor,
      requestId: "derive-1",
      sourcePostRevisionId,
    });

    expect(created.revision.callToAction).toEqual({
      label: "Read more",
      href: "https://example.test/en/blog/harbour-news",
    });
    expect(created.revision.translations).toEqual({
      fr: {
        subject: { value: "Nouvelles du port", basis: "Harbour news" },
        previewText: {
          value: "Ce qui a changé au port.",
          basis: "What changed at the harbour.",
        },
        "headerImage.alt": { value: "Le port", basis: "The harbour" },
        "callToAction.label": { value: "Lire la suite", basis: "Read more" },
        "callToAction.href": {
          value: "https://example.test/fr/blogue/nouvelles-du-port",
          basis: "https://example.test/en/blog/harbour-news",
        },
        emailContent: { value: frenchBody, basis: sourcePost.body },
      },
    });
    const rendered = await renderCampaignRevision(created.revision, 2);
    const french = rendered.languages.find(({ language }) => language === "fr");
    expect(french?.html.bytes).toContain(
      '<a href="https://example.test/fr/blogue/nouvelles-du-port">Lire la suite</a>',
    );
  });

  it("gives an absolute https link in the HTML and text parts of each language", async () => {
    const application = createFixture();
    const created = await application.commands.createFromPost({
      actor: editor,
      requestId: "derive-links",
      sourcePostRevisionId,
    });

    const rendered = await renderCampaignRevision(created.revision, 2);
    const links = {
      en: "https://example.test/en/blog/harbour-news",
      fr: "https://example.test/fr/blogue/nouvelles-du-port",
    };
    expect(rendered.languages.map(({ language }) => language)).toEqual([
      "en",
      "fr",
    ]);
    for (const { language, html, text } of rendered.languages) {
      const link = links[language as keyof typeof links];
      expect(html.bytes).toContain(`href="${link}"`);
      expect(text.bytes).toContain(link);
      expect(html.bytes).not.toMatch(/href="\//u);
    }
  });

  it("makes the pictures of a translated body absolute, as the default body's are", async () => {
    const frenchWithPicture = {
      version: "1.0.0",
      type: "document",
      children: [
        { type: "image", src: "/api/media/asset_port", alt: "Le port" },
      ],
    } as unknown as BlogPost["body"];
    const application = createFixture(bilingualSite, {
      ...sourcePost,
      translations: {
        fr: {
          ...sourcePost.translations!.fr!,
          [`${postId}.body`]: { value: frenchWithPicture },
        },
      },
    });
    const created = await application.commands.createFromPost({
      actor: editor,
      requestId: "derive-picture",
      sourcePostRevisionId,
    });

    const body = created.revision.translations!.fr!.emailContent!
      .value as RichTextDocument;
    expect(body.children[0]).toMatchObject({
      type: "image",
      src: "https://example.test/api/media/asset_port",
    });
  });

  it("refuses a translated title longer than a campaign subject may be, as for the default title", async () => {
    const application = createFixture(bilingualSite, {
      ...sourcePost,
      translations: {
        fr: {
          ...sourcePost.translations!.fr!,
          [`${postId}.title`]: {
            value: "N".repeat(201),
            basis: "Harbour news",
          },
        },
      },
    });

    await expect(
      application.commands.createFromPost({
        actor: editor,
        requestId: "derive-long-title",
        sourcePostRevisionId,
      }),
    ).rejects.toMatchObject({ message: "campaign_schema_invalid" });
  });

  it("uses the default slug in the French address when the post has no French slug", async () => {
    const { [`${postId}.slug`]: _slug, ...withoutSlug } =
      sourcePost.translations!.fr!;
    const application = createFixture(bilingualSite, {
      ...sourcePost,
      translations: { fr: withoutSlug },
    });
    const created = await application.commands.createFromPost({
      actor: editor,
      requestId: "derive-2",
      sourcePostRevisionId,
    });

    expect(
      created.revision.translations?.fr?.["callToAction.href"]?.value,
    ).toBe("https://example.test/fr/blogue/harbour-news");
  });

  it("takes only the languages the post is shown in", async () => {
    const application = createFixture(bilingualSite, {
      ...sourcePost,
      languages: ["en"],
    });
    const created = await application.commands.createFromPost({
      actor: editor,
      requestId: "derive-3",
      sourcePostRevisionId,
    });

    expect(created.revision.languages).toEqual({
      default: "en",
      available: ["en"],
    });
    expect(created.revision.translations).toBeUndefined();
  });

  it("copies only translations that exist, so a missing one leaves the language incomplete", async () => {
    const { [`${postId}.body`]: _body, ...withoutBody } =
      sourcePost.translations!.fr!;
    const application = createFixture(bilingualSite, {
      ...sourcePost,
      translations: { fr: withoutBody },
    });
    const created = await application.commands.createFromPost({
      actor: editor,
      requestId: "derive-4",
      sourcePostRevisionId,
    });

    expect(created.revision.translations?.fr?.emailContent).toBeUndefined();
    const rendered = await renderCampaignRevision(created.revision, 2);
    expect(rendered.incompleteLanguages).toEqual(["fr"]);
  });

  it("keeps the post languages of a derived campaign when it is edited", async () => {
    const application = createFixture(bilingualSite, {
      ...sourcePost,
      languages: ["en"],
    });
    const created = await application.commands.createFromPost({
      actor: editor,
      requestId: "derive-5",
      sourcePostRevisionId,
    });
    const edited = await application.commands.edit({
      actor: editor,
      requestId: "derive-5-edit",
      campaignId: created.campaign.id,
      expectedVersion: 1,
      input: { ...englishInput },
    });

    expect(edited.revision.languages?.available).toEqual(["en"]);
  });

  it("keeps the address a one-language site gives a post", async () => {
    const application = createFixture(referenceSiteDefinition);
    const created = await application.commands.createFromPost({
      actor: editor,
      requestId: "derive-6",
      sourcePostRevisionId,
    });

    expect(created.revision.callToAction.href).toBe(
      "https://example.test/blog/harbour-news",
    );
    expect(created.revision.translations).toBeUndefined();
  });
});

describe("the send review counts the people each language's email goes to", () => {
  const audience = {
    eligibleSubscriberCount: 4,
    eligibleByPreferredLanguage: [
      { preferredLanguage: null, count: 1 },
      { preferredLanguage: "en", count: 1 },
      { preferredLanguage: "fr", count: 1 },
      // No longer a site language: this reader gets the default email.
      { preferredLanguage: "de", count: 1 },
    ],
  };

  it("gives the exact count of each language that has an email", async () => {
    const application = createFixture(bilingualSite, sourcePost, audience);
    const created = await application.commands.createStandalone({
      actor: editor,
      requestId: "create-counts",
      input: englishInput,
    });
    await application.commands.edit({
      actor: editor,
      requestId: "edit-counts-fr",
      campaignId: created.campaign.id,
      expectedVersion: 1,
      input: frenchInput,
      language: "fr",
    });

    const rendered = await application.queries.render({
      actor: editor,
      campaignId: created.campaign.id,
    });

    expect(rendered.eligibleSubscriberCount).toBe(4);
    expect(rendered.eligibleSubscriberCountByLanguage).toEqual({
      en: 3,
      fr: 1,
    });
  });

  it("counts the readers of an incomplete language in the default language", async () => {
    const application = createFixture(bilingualSite, sourcePost, audience);
    const created = await application.commands.createStandalone({
      actor: editor,
      requestId: "create-counts-incomplete",
      input: englishInput,
    });

    const rendered = await application.queries.render({
      actor: editor,
      campaignId: created.campaign.id,
    });

    expect(rendered.incompleteLanguages).toEqual(["fr"]);
    expect(rendered.eligibleSubscriberCountByLanguage).toEqual({ en: 4 });
  });
});

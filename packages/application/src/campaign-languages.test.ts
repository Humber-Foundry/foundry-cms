import { describe, expect, it } from "vitest";

import {
  createRichTextDocumentFromPlainText,
  createSiteId,
} from "@humber-foundry/site-definition";

import {
  renderCampaignRevision,
  validateCampaignInput,
} from "./campaign-renderer";
import {
  campaignLanguageCompleteness,
  campaignLanguageView,
  campaignRevisionLanguages,
  recipientCampaignLanguage,
} from "./campaign-languages";
import {
  createCampaignId,
  createCampaignRevisionId,
  type CampaignEditableInput,
  type CampaignRevision,
  type CampaignTranslations,
} from "./campaign-types";

const channelConfiguration = {
  senderIdentityId: "sender_primary",
  complianceFooter: {
    version: "footer-v1",
    content: "You are receiving this update from Foundry.",
    unsubscribePlaceholder:
      "https://example.test/newsletter/unsubscribe" +
      "?token={{foundry.unsubscribe.token}}",
  },
  audienceDefinition: {
    id: "canonical-consent-and-suppression",
    version: 1,
  } as const,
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

const frenchText: CampaignTranslations = {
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
      value: createRichTextDocumentFromPlainText("Corps du courriel."),
      basis: createRichTextDocumentFromPlainText("Email body."),
    },
  },
};

function revisionOf(
  extra: Partial<CampaignRevision> = {},
  input: CampaignEditableInput = englishInput,
): CampaignRevision {
  return {
    ...validateCampaignInput(input, channelConfiguration),
    id: createCampaignRevisionId("30000000-0000-4000-8000-000000000001"),
    siteId: createSiteId("site_foundry_reference"),
    campaignId: createCampaignId("20000000-0000-4000-8000-000000000001"),
    revisionNumber: 1,
    provenance: { kind: "standalone" },
    schemaVersion: "1.8.0",
    rendererVersion: "1".repeat(40),
    createdAt: "2026-08-15T00:00:00.000Z",
    createdByActorId: "membership-editor",
    ...extra,
  };
}

const bilingual = {
  languages: { default: "en", available: ["en", "fr"] },
  emailStrings: {
    en: { unsubscribe: "Unsubscribe" },
    fr: { unsubscribe: "Se désabonner" },
  },
} as const;

// The bytes and fingerprints today's renderer gives this revision, recorded
// from main before #304. A campaign with no other language must keep them, so
// no open approval is refused after the upgrade.
const unchangedFingerprints = {
  campaign: "2a2d7745d461d04e2e26d312cab23ea8623ea72833a890800e1906b117d77c56",
  html: "c29a5a8f6b2dc7104ba11e63f68d811cb9b60938a31ad3f43aaff20d0075dcd4",
  text: "431f6cfd6cc1e7e931f758f8fa7717e4d494d036266defb9a0f61b389216cce1",
};

describe("one artifact pair per language (ADR-0071)", () => {
  it("renders a revision written before #304 to exactly the same bytes and fingerprints", async () => {
    const rendered = await renderCampaignRevision(revisionOf(), 2);

    expect(rendered.campaignFingerprint).toBe(unchangedFingerprints.campaign);
    expect(rendered.html.fingerprint).toBe(unchangedFingerprints.html);
    expect(rendered.text.fingerprint).toBe(unchangedFingerprints.text);
    expect(rendered.defaultLanguage).toBe("en");
    expect(rendered.languages.map(({ language }) => language)).toEqual(["en"]);
    expect(rendered.incompleteLanguages).toEqual([]);
  });

  it("keeps the fingerprints of an English campaign on a site that also has French but no French text", async () => {
    const rendered = await renderCampaignRevision(revisionOf(bilingual), 2);

    expect(rendered.campaignFingerprint).toBe(unchangedFingerprints.campaign);
    expect(rendered.languages.map(({ language }) => language)).toEqual(["en"]);
    expect(rendered.incompleteLanguages).toEqual(["fr"]);
  });

  it("renders two artifact pairs for a campaign with French text", async () => {
    const rendered = await renderCampaignRevision(
      revisionOf({ ...bilingual, translations: frenchText }),
      2,
    );

    expect(rendered.languages.map(({ language }) => language)).toEqual([
      "en",
      "fr",
    ]);
    const [english, french] = rendered.languages;
    expect(english!.html).toEqual(rendered.html);
    expect(english!.text).toEqual(rendered.text);
    expect(rendered.html.fingerprint).toBe(unchangedFingerprints.html);
    expect(french!.subject).toBe("Des nouvelles du port");
    expect(french!.previewText).toBe("Ce qui a changé ce mois-ci.");
    expect(french!.html.bytes).toBe(
      '<!doctype html><html lang="fr"><head><meta charset="utf-8">' +
        "<title>Des nouvelles du port</title></head><body>" +
        "<p>Ce qui a changé ce mois-ci.</p><p>Corps du courriel.</p>" +
        '<p><a href="https://example.com/update">Lire la suite</a></p>' +
        "<footer>You are receiving this update from Foundry. · " +
        '<a href="https://example.test/newsletter/unsubscribe?token=' +
        '{{foundry.unsubscribe.token}}">Se désabonner</a></footer>' +
        "</body></html>",
    );
    expect(french!.text.bytes).toBe(
      [
        "Des nouvelles du port",
        "",
        "Ce qui a changé ce mois-ci.",
        "",
        "Corps du courriel.",
        "",
        "Lire la suite: https://example.com/update",
        "",
        "You are receiving this update from Foundry.",
        "Se désabonner: https://example.test/newsletter/unsubscribe" +
          "?token={{foundry.unsubscribe.token}}",
        "",
      ].join("\n"),
    );
    expect(french!.html.fingerprint).not.toBe(english!.html.fingerprint);
    expect(rendered.incompleteLanguages).toEqual([]);
    expect(rendered.campaignFingerprint).not.toBe(
      unchangedFingerprints.campaign,
    );
  });

  it("changes the campaign fingerprint when only the French text changes", async () => {
    const first = await renderCampaignRevision(
      revisionOf({ ...bilingual, translations: frenchText }),
      2,
    );
    const changed = await renderCampaignRevision(
      revisionOf({
        ...bilingual,
        translations: {
          fr: {
            ...frenchText.fr,
            subject: { value: "Autre objet", basis: "A harbour update" },
          },
        },
      }),
      2,
    );

    expect(changed.html.fingerprint).toBe(first.html.fingerprint);
    expect(changed.campaignFingerprint).not.toBe(first.campaignFingerprint);
  });

  it("gives an incomplete language no email of its own and never mixes languages", async () => {
    const { emailContent: _missing, ...withoutBody } = frenchText.fr!;
    const rendered = await renderCampaignRevision(
      revisionOf({ ...bilingual, translations: { fr: withoutBody } }),
      2,
    );

    expect(rendered.languages.map(({ language }) => language)).toEqual(["en"]);
    expect(rendered.incompleteLanguages).toEqual(["fr"]);
    expect(rendered.campaignFingerprint).toBe(unchangedFingerprints.campaign);
  });

  it("writes the default language tag on the default email", async () => {
    const rendered = await renderCampaignRevision(
      revisionOf({
        languages: { default: "fr", available: ["fr"] },
        emailStrings: { fr: { unsubscribe: "Se désabonner" } },
      }),
      2,
    );

    expect(rendered.defaultLanguage).toBe("fr");
    expect(rendered.html.bytes).toContain('<html lang="fr">');
    expect(rendered.html.bytes).toContain(">Se désabonner</a>");
  });
});

describe("a complete language", () => {
  it("needs a translation of every field the default text fills", () => {
    expect(
      campaignLanguageCompleteness(
        revisionOf({ ...bilingual, translations: frenchText }),
      ),
    ).toEqual({ complete: ["fr"], incomplete: [] });
    const { subject: _subject, ...withoutSubject } = frenchText.fr!;
    expect(
      campaignLanguageCompleteness(
        revisionOf({ ...bilingual, translations: { fr: withoutSubject } }),
      ),
    ).toEqual({ complete: [], incomplete: ["fr"] });
  });

  it("needs the header image description only when the default text has one", () => {
    const withPicture: CampaignEditableInput = {
      ...englishInput,
      headerImage: {
        url: "https://cdn.example.com/harbour.png",
        alt: "The harbour at dawn",
      },
    };
    expect(
      campaignLanguageCompleteness(
        revisionOf({ ...bilingual, translations: frenchText }, withPicture),
      ),
    ).toEqual({ complete: [], incomplete: ["fr"] });
    const withoutDescription: CampaignEditableInput = {
      ...withPicture,
      headerImage: { url: "https://cdn.example.com/harbour.png", alt: "" },
    };
    expect(
      campaignLanguageCompleteness(
        revisionOf({ ...bilingual, translations: frenchText }, withoutDescription),
      ),
    ).toEqual({ complete: ["fr"], incomplete: [] });
  });

  it("does not count an empty translation as written", () => {
    expect(
      campaignLanguageCompleteness(
        revisionOf({
          ...bilingual,
          translations: {
            fr: { ...frenchText.fr, subject: { value: "  " } },
          },
        }),
      ),
    ).toEqual({ complete: [], incomplete: ["fr"] });
  });
});

describe("the language view of a campaign", () => {
  it("puts the translations into the fields and keeps the shared fields", () => {
    const withPicture: CampaignEditableInput = {
      ...englishInput,
      headerImage: {
        url: "https://cdn.example.com/harbour.png",
        alt: "The harbour at dawn",
      },
    };
    const view = campaignLanguageView(
      revisionOf(
        {
          ...bilingual,
          translations: {
            fr: {
              ...frenchText.fr,
              "headerImage.alt": {
                value: "Le port à l’aube",
                basis: "The harbour at dawn",
              },
            },
          },
        },
        withPicture,
      ),
      "fr",
    );

    expect(view.subject).toBe("Des nouvelles du port");
    expect(view.headerImage).toEqual({
      url: "https://cdn.example.com/harbour.png",
      alt: "Le port à l’aube",
    });
    expect(view.callToAction).toEqual({
      label: "Lire la suite",
      href: "https://example.com/update",
    });
  });

  it("uses a translated call-to-action address when the revision has one", () => {
    const view = campaignLanguageView(
      revisionOf({
        ...bilingual,
        translations: {
          fr: {
            ...frenchText.fr,
            "callToAction.href": {
              value: "/fr/blogue/mise-a-jour",
              basis: "/en/blog/update",
            },
          },
        },
      }),
      "fr",
    );

    expect(view.callToAction.href).toBe("/fr/blogue/mise-a-jour");
  });

  it("reads a revision written before #304 as one language, en", () => {
    expect(campaignRevisionLanguages(revisionOf())).toEqual({
      default: "en",
      available: ["en"],
    });
  });
});

describe("the language a recipient gets", () => {
  const rendered = ["en", "fr"];

  it("is the subscriber's language when the campaign has an email in it", () => {
    expect(recipientCampaignLanguage("fr", "en", rendered)).toBe("fr");
  });

  it("is the default language for a subscriber with no language", () => {
    expect(recipientCampaignLanguage(undefined, "en", rendered)).toBe("en");
  });

  it("is the default language when the campaign has no email in that language", () => {
    expect(recipientCampaignLanguage("de", "en", rendered)).toBe("en");
    expect(recipientCampaignLanguage("fr", "en", ["en"])).toBe("en");
  });
});

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const unsubscribe = vi.hoisted(() => ({ consume: vi.fn() }));

vi.mock("./human-access-configuration", () => ({
  readNewsletterDeliverySecret: () => "unsubscribe-test-secret-with-32-bytes",
}));
vi.mock("./newsletter-unsubscribe-token", () => ({
  createSignedNewsletterDeliveryAdapter: () => ({
    consumeUnsubscribeToken: unsubscribe.consume,
  }),
}));

import {
  NewsletterConfirmationExpiredError,
  createCampaignId,
  createCampaignRevisionId,
  createNewsletterSignupRequestId,
  renderCampaignRevision,
} from "@humber-foundry/application";
import {
  createBlogPostId,
  createRichTextDocumentFromPlainText,
  createSiteId,
  homePage,
  referenceSiteDefinition,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import { BlogIndex } from "../components/blog-index";
import { LanguageChooser } from "../components/language-chooser";
import { SiteRenderer } from "../components/site-renderer";
import { SiteNotFoundPage } from "../components/site-not-found";
import { BlogFooter, SiteHeader } from "../foundry/site-shell";
import { newsletterConfirmationEmail } from "./brevo-newsletter-confirmation-sender";
import { campaignStringsFor } from "./campaign-strings";
import {
  newsletterConfirmAction,
  newsletterConfirmPage,
} from "./newsletter-confirm-page";
import {
  newsletterUnsubscribeAction,
  newsletterUnsubscribePage,
} from "./newsletter-unsubscribe-page";
import { publicLanguageContext } from "./public-language";
import { untranslatedTwoLanguageSite } from "./test-support/two-language-site";
import {
  formatProductString,
  shippedProductStrings,
  type ProductStrings,
} from "./product-strings";

/**
 * Renders each product string in `fr` (#295). Each group of the catalogue is
 * drawn by the part of the public site that owns it, and every string of the
 * group must be in what that part drew.
 *
 * The two form groups need a browser, because their strings appear only after
 * the visitor uses the form. `product-strings.browser.test.tsx` renders them.
 */
const fr = shippedProductStrings.fr;

const groupsRenderedInTheBrowser = ["contactForm", "newsletterSignup"];

function expectEveryString(
  group: keyof ProductStrings,
  rendered: string,
  values: Readonly<Record<string, string>> = {},
) {
  for (const [key, text] of Object.entries(fr[group])) {
    expect(rendered, `${group}.${key}`).toContain(
      formatProductString(text, values),
    );
  }
}

const frenchSite: SiteDefinition = {
  ...referenceSiteDefinition,
  site: {
    ...referenceSiteDefinition.site,
    languages: { default: "fr", available: ["fr"], addressMode: "single" },
  },
  blog: {
    id: "blog",
    posts: [
      {
        id: createBlogPostId("00000000-0000-4000-8000-000000000295"),
        revision: 1,
        collectionState: "active",
        targetVisibility: "public",
        slug: "premier-article",
        title: "Premier article",
        excerpt: "Un article public.",
        seo: { title: "", description: "", keywords: [], shareImage: null },
        mainImage: null,
        body: createRichTextDocumentFromPlainText("Texte."),
      },
    ],
  },
};

const message = Object.freeze({
  requestId: createNewsletterSignupRequestId("newsletter_signup-295"),
  address: "lecteur@example.test",
  confirmationUrl: "https://example.test/newsletter/confirm?token=abc",
  senderIdentityId: "primary",
  legalFooter: "Studio · 1 rue, Ville",
  expiresAt: "2026-03-02T10:00:00.000Z",
  language: null,
});

function postWithToken(path: string, token: string) {
  return new Request(`https://example.test${path}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: `token=${token}`,
  });
}

describe("the French confirmation email", () => {
  it("writes the first day of a month as 1er", () => {
    const email = newsletterConfirmationEmail(
      { ...message, expiresAt: "2026-03-01T09:05:00.000Z" },
      "fr",
    );
    expect(email.text).toMatch(/jusqu’au 1er\smars\s2026\sà\s9\sh\s05 \(UTC\)\./u);
  });
});

describe("the French campaign email", () => {
  it("carries every campaign email string of the catalogue", async () => {
    const strings = campaignStringsFor("fr");
    const rendered = await renderCampaignRevision(
      {
        id: createCampaignRevisionId("30000000-0000-4000-8000-000000000304"),
        siteId: createSiteId("site_reference"),
        campaignId: createCampaignId("20000000-0000-4000-8000-000000000304"),
        revisionNumber: 1,
        provenance: { kind: "standalone" },
        subject: "Nouvelles du port",
        previewText: "Ce qui a changé.",
        headerImage: null,
        shareImage: null,
        // A campaign derived from a post takes `readMore` as its link label.
        callToAction: {
          label: strings.readMore,
          href: "https://example.test/fr/blogue/port",
        },
        emailContent: createRichTextDocumentFromPlainText("Le texte."),
        senderIdentityId: "primary",
        complianceFooter: {
          version: "footer-v1",
          content: "Studio · 1 rue, Ville",
          unsubscribePlaceholder:
            "https://example.test/unsubscribe?token={{foundry.unsubscribe.token}}",
        },
        audienceDefinition: {
          id: "canonical-consent-and-suppression",
          version: 1,
        },
        languages: { default: "fr", available: ["fr"] },
        emailStrings: { fr: strings },
        schemaVersion: "1.8.0",
        rendererVersion: "1".repeat(40),
        createdAt: "2026-12-15T00:00:00.000Z",
        createdByActorId: "membership-editor",
      },
      2,
    );
    expectEveryString("campaignEmail", rendered.html.bytes);
  });
});

describe("each product string, rendered in fr", () => {
  it("covers every group of the catalogue in this file or the browser test", () => {
    const groupsRenderedHere = [
      "siteShell",
      "languageChooser",
      "siteRenderer",
      "blogIndex",
      "proofSection",
      "notFound",
      "newsletterConfirmPage",
      "newsletterUnsubscribePage",
      "newsletterConfirmationEmail",
      "campaignEmail",
    ];
    expect([...groupsRenderedHere, ...groupsRenderedInTheBrowser].sort()).toEqual(
      Object.keys(fr).sort(),
    );
  });

  it("draws the site header and the blog footer in the default language of the site", () => {
    // A French page of a two-language site draws the language switch too.
    const twoLanguages = untranslatedTwoLanguageSite();
    const rendered =
      renderToStaticMarkup(<SiteHeader definition={frenchSite} />) +
      renderToStaticMarkup(<BlogFooter definition={frenchSite} />) +
      renderToStaticMarkup(
        <SiteHeader
          definition={twoLanguages}
          language="fr"
          publicLanguage={publicLanguageContext(twoLanguages, "fr", homePage(twoLanguages).id)}
        />,
      );
    expectEveryString("siteShell", rendered, {
      siteName: frenchSite.site.name,
    });
  });

  it("draws the home page post list in the default language of the site", () => {
    const rendered = renderToStaticMarkup(
      <SiteRenderer definition={frenchSite} page={homePage(frenchSite)} />,
    );
    expectEveryString("siteRenderer", rendered);
    expectEveryString("proofSection", rendered);
    expect(rendered).toContain(fr.siteShell.skipToContent);
  });

  it("draws the blog index, with posts and with none, in the default language of the site", () => {
    const rendered =
      renderToStaticMarkup(<BlogIndex definition={frenchSite} />) +
      renderToStaticMarkup(
        <BlogIndex definition={{ ...frenchSite, blog: { ...frenchSite.blog, posts: [] } }} />,
      );
    expectEveryString("blogIndex", rendered);
  });

  it("draws the page in the language it is given, not the default language", () => {
    const rendered = renderToStaticMarkup(
      <SiteRenderer
        definition={referenceSiteDefinition}
        page={homePage(referenceSiteDefinition)}
        language="fr"
      />,
    );
    expect(rendered).toContain(fr.siteShell.skipToContent);
  });

  it("draws the language chooser", () => {
    expectEveryString(
      "languageChooser",
      renderToStaticMarkup(<LanguageChooser definition={untranslatedTwoLanguageSite()} />),
    );
  });

  it("draws the not-found page", () => {
    expectEveryString(
      "notFound",
      renderToStaticMarkup(<SiteNotFoundPage language="fr" />),
    );
  });

  it("draws every state of the confirmation page", async () => {
    const options = { defaultLanguage: "fr", siteLanguages: ["fr"], loadApplication: async () => { throw new Error("not_used"); } };
    const pages = [
      newsletterConfirmPage(
        new Request("https://example.test/newsletter/confirm"),
        options,
      ),
      newsletterConfirmPage(
        new Request("https://example.test/newsletter/confirm?token=abc"),
        options,
      ),
      await newsletterConfirmAction(postWithToken("/newsletter/confirm", "abc"), {
        ...options,
        loadApplication: async () =>
          ({ confirmSignup: async () => ({ outcome: "confirmed" }) }) as never,
      }),
      await newsletterConfirmAction(postWithToken("/newsletter/confirm", "abc"), {
        ...options,
        loadApplication: async () =>
          ({
            confirmSignup: async () => {
              throw new NewsletterConfirmationExpiredError();
            },
          }) as never,
      }),
      await newsletterConfirmAction(postWithToken("/newsletter/confirm", "abc"), {
        ...options,
        loadApplication: async () =>
          ({
            confirmSignup: async () => {
              throw new Error("store down");
            },
          }) as never,
      }),
    ];
    const texts = await Promise.all(pages.map((page) => page.text()));
    for (const text of texts) {
      expect(text).toContain('<html lang="fr">');
    }
    expectEveryString("newsletterConfirmPage", texts.join("\n"));
  });

  it("draws every state of the unsubscribe page", async () => {
    const verified = {
      identityKey: "a".repeat(64),
      providerEventId: `unsubscribe:${"b".repeat(64)}`,
    };
    const dependencies = {
      language: "fr",
      loadEnvironment: async () =>
        ({
          FOUNDRY_CAMPAIGN_UNSUBSCRIBE_URL:
            "https://example.test/newsletter/unsubscribe",
        }) as never,
      loadApplication: async () =>
        ({
          provider: { ingestSuppressionByIdentityKey: async () => undefined },
        }) as never,
    };
    unsubscribe.consume.mockResolvedValue(verified);
    const pages = [
      await newsletterUnsubscribePage(
        new Request("https://example.test/newsletter/unsubscribe"),
        dependencies,
      ),
      await newsletterUnsubscribePage(
        new Request("https://example.test/newsletter/unsubscribe?token=abc"),
        dependencies,
      ),
      await newsletterUnsubscribeAction(
        postWithToken("/newsletter/unsubscribe", "abc"),
        dependencies,
      ),
    ];
    unsubscribe.consume.mockRejectedValue(
      new TypeError("newsletter_unsubscribe_token_invalid"),
    );
    pages.push(
      await newsletterUnsubscribePage(
        new Request("https://example.test/newsletter/unsubscribe?token=abc"),
        dependencies,
      ),
    );
    const texts = await Promise.all(pages.map((page) => page.text()));
    for (const text of texts) {
      expect(text).toContain('<html lang="fr">');
    }
    expectEveryString("newsletterUnsubscribePage", texts.join("\n"));
  });

  it("writes the confirmation email", () => {
    const email = newsletterConfirmationEmail(message, "fr");
    // The runtime's date data writes the spaces, so the test reads the date
    // back and checks its parts.
    const expires = /jusqu’au (.+) \(UTC\)\.\n/u.exec(email.text)?.[1] ?? "";
    expect(expires).toMatch(/^2\smars\s2026\sà\s10\sh\s00$/u);
    expectEveryString(
      "newsletterConfirmationEmail",
      `${email.subject}\n${email.text}`,
      { expires },
    );
  });
});

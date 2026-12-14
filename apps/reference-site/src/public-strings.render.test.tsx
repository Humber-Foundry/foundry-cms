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
  createNewsletterSignupRequestId,
} from "@humber-foundry/application";
import {
  createBlogPostId,
  createRichTextDocumentFromPlainText,
  homePage,
  referenceSiteDefinition,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import { SiteRenderer } from "../components/site-renderer";
import { SiteNotFoundPage } from "../components/site-not-found";
import { BlogFooter, SiteHeader } from "../foundry/site-shell";
import { newsletterConfirmationEmail } from "./brevo-newsletter-confirmation-sender";
import {
  newsletterConfirmAction,
  newsletterConfirmPage,
} from "./newsletter-confirm-page";
import {
  newsletterUnsubscribeAction,
  newsletterUnsubscribePage,
} from "./newsletter-unsubscribe-page";
import {
  formatPublicString,
  productPublicStrings,
  type PublicStrings,
} from "./public-strings";

/**
 * Renders each product string in `fr` (#295). Each group of the catalogue is
 * drawn by the part of the public site that owns it, and every string of the
 * group must be in what that part drew.
 *
 * The two form groups need a browser, because their strings appear only after
 * the visitor uses the form. `public-strings.browser.test.tsx` renders them.
 */
const fr = productPublicStrings.fr;

const groupsRenderedInTheBrowser = ["contactForm", "newsletterSignup"];

function expectEveryString(
  group: keyof PublicStrings,
  rendered: string,
  values: Readonly<Record<string, string>> = {},
) {
  for (const [key, text] of Object.entries(fr[group])) {
    expect(rendered, `${group}.${key}`).toContain(
      formatPublicString(text, values),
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
});

function postWithToken(path: string, token: string) {
  return new Request(`https://example.test${path}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: `token=${token}`,
  });
}

describe("each product string, rendered in fr", () => {
  it("covers every group of the catalogue in this file or the browser test", () => {
    const groupsRenderedHere = [
      "siteShell",
      "siteRenderer",
      "notFound",
      "newsletterConfirmPage",
      "newsletterUnsubscribePage",
      "newsletterConfirmationEmail",
    ];
    expect([...groupsRenderedHere, ...groupsRenderedInTheBrowser].sort()).toEqual(
      Object.keys(fr).sort(),
    );
  });

  it("draws the site header and the blog footer in the default language of the site", () => {
    const rendered =
      renderToStaticMarkup(<SiteHeader definition={frenchSite} />) +
      renderToStaticMarkup(<BlogFooter definition={frenchSite} />);
    expectEveryString("siteShell", rendered, {
      siteName: frenchSite.site.name,
    });
  });

  it("draws the home page post list in the default language of the site", () => {
    const rendered = renderToStaticMarkup(
      <SiteRenderer definition={frenchSite} page={homePage(frenchSite)} />,
    );
    expectEveryString("siteRenderer", rendered);
    expect(rendered).toContain(fr.siteShell.skipToContent);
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

  it("draws the not-found page", () => {
    expectEveryString(
      "notFound",
      renderToStaticMarkup(<SiteNotFoundPage language="fr" />),
    );
  });

  it("draws every state of the confirmation page", async () => {
    const options = { language: "fr" };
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
    // The date comes from the runtime's own French date format, so the test
    // reads it back and checks its parts.
    const expires = /jusqu’au (.+)\.\n/u.exec(email.text)?.[1] ?? "";
    expect(expires).toMatch(/^2 mars 2026 à 10(:| h )00 (UTC|TU)$/u);
    expectEveryString(
      "newsletterConfirmationEmail",
      `${email.subject}\n${email.text}`,
      { expires },
    );
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => ({
  loadEnvironment: vi.fn(),
  allow: vi.fn(),
  verifyTurnstile: vi.fn(),
  requestSignup: vi.fn(),
}));

vi.mock("../../../../src/newsletter-signup-runtime", () => ({
  loadNewsletterSignupEnvironment: mocks.loadEnvironment,
  allowNewsletterSignupAttempt: mocks.allow,
  loadNewsletterSignupApplication: async () => ({
    requestSignup: mocks.requestSignup,
  }),
}));
vi.mock("../../../../src/newsletter-consent-wordings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../src/newsletter-consent-wordings")>()),
  // A prefixed site: `/` is the language chooser, and every page has its
  // language in its address.
  newsletterConsentLanguages: () => ({
    default: "en",
    available: ["en", "fr"],
    addressMode: "prefixed",
  }),
  newsletterConsentBlocks: () => [
    block("page_home", "section_newsletter", "en", "", consentWording, "en"),
    block("page_home", "section_newsletter", "fr", "", frenchConsentWording, "fr"),
    // A French page whose block has no French sentence shows this one.
    block("page_about", "section_untranslated", "fr", "a-propos", untranslatedWording, "en"),
    // Another French page, with a sentence of its own.
    block("page_news", "section_news", "fr", "nouvelles", newsWording, "fr"),
    // One page with the same words in two blocks: block A shows its English
    // default text, block B has the same words typed in as its French text.
    block("page_twins", "section_a", "fr", "jumeaux", untranslatedWording, "en"),
    block("page_twins", "section_b", "fr", "jumeaux", untranslatedWording, "fr"),
    // One page with the same French words in two blocks.
    block("page_same", "section_c", "fr", "pareil", frenchConsentWording, "fr"),
    block("page_same", "section_d", "fr", "pareil", frenchConsentWording, "fr"),
  ],
}));
vi.mock("../../../../src/cloudflare-turnstile", () => ({
  createCloudflareTurnstileVerifier: () => ({ verify: mocks.verifyTurnstile }),
}));

import { GET, POST } from "./route";

function block(
  pageId: string,
  blockId: string,
  pageLanguage: string,
  slug: string,
  wording: string,
  wordingLanguage: string,
) {
  return { pageId, block: blockId, pageLanguage, slug, wording, wordingLanguage };
}

const secret = "a-secret-value-long-enough-for-this-check";
const origin = "https://example.test";
const address = "reader@example.test";
const consentWording =
  "We send you the newsletter and nothing else. Unsubscribe from any message.";
const frenchConsentWording =
  "Nous vous envoyons l’infolettre et rien d’autre. Désabonnez-vous depuis n’importe quel message.";
const untranslatedWording = "This block has no French sentence yet.";
const newsWording = "Recevez les nouvelles du studio, et rien d’autre.";

const connected = Object.freeze({
  FOUNDRY_CANONICAL_ORIGIN: origin,
  FOUNDRY_NEWSLETTER_DELIVERY_SECRET: secret,
  FOUNDRY_SUBSCRIBER_IDENTITY_SECRET: secret,
  FOUNDRY_TURNSTILE_SITE_KEY: "0xSITEKEY",
  FOUNDRY_TURNSTILE_SECRET: "turnstile-secret",
  FOUNDRY_BREVO_API_KEY: "api-key",
  FOUNDRY_BREVO_SENDERS_JSON: JSON.stringify({
    primary: { id: 1, email: "news@example.test", name: "Studio" },
  }),
  FOUNDRY_CAMPAIGN_SENDER_IDENTITY_ID: "primary",
  FOUNDRY_CAMPAIGN_COMPLIANCE_VERSION: "footer-v1",
  FOUNDRY_CAMPAIGN_LEGAL_NAME: "Studio",
  FOUNDRY_CAMPAIGN_POSTAL_ADDRESS: "1 Street, Town",
  FOUNDRY_CAMPAIGN_CONTACT_URL: "https://example.test/contact",
  FOUNDRY_CAMPAIGN_UNSUBSCRIBE_URL: `${origin}/newsletter/unsubscribe`,
});

function body(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: "1.0.0",
    submissionId: "3f6c2b3a-6f0f-4a19-9d2b-2f52f4a2a111",
    email: address,
    consentWording,
    collectionSurface: `${origin}/en/#section_newsletter`,
    turnstileToken: "turnstile-token",
    honeypot: "",
    startedAt: new Date(Date.now() - 10_000).toISOString(),
    ...overrides,
  };
}

function request(payload: unknown, headers: Record<string, string> = {}) {
  return new Request(`${origin}/api/newsletter/signup`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin,
      "cf-connecting-ip": "203.0.113.4",
      ...headers,
    },
    body: JSON.stringify(payload),
  });
}

describe("public newsletter signup route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.loadEnvironment.mockResolvedValue(connected);
    mocks.allow.mockResolvedValue(true);
    mocks.verifyTurnstile.mockResolvedValue({
      success: true,
      hostname: "example.test",
      action: "newsletter-signup",
    });
    mocks.requestSignup.mockResolvedValue({ outcome: "check_your_inbox" });
  });

  it("tells the form whether signup works, and gives no setting names", async () => {
    const response = await GET();
    expect(response.status).toBe(200);
    const value = await response.json();
    expect(value).toStrictEqual({
      available: true,
      turnstileSiteKey: "0xSITEKEY",
    });
    expect(JSON.stringify(value)).not.toContain("FOUNDRY_");
  });

  it("accepts a signup and says only to check the inbox", async () => {
    const response = await POST(
      request(body({ language: "en", block: "section_newsletter" })),
    );
    expect(response.status).toBe(202);
    expect(await response.json()).toStrictEqual({
      status: "check_your_inbox",
    });
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(mocks.requestSignup).toHaveBeenCalledWith({
      submissionId: "3f6c2b3a-6f0f-4a19-9d2b-2f52f4a2a111",
      email: address,
      disclosure: {
        wording: consentWording,
        surface: `${origin}/en/#section_newsletter`,
        language: "en",
      },
      language: "en",
    });
  });

  it("leaves the signup language unknown for a form built before #303", async () => {
    const response = await POST(request(body()));
    expect(response.status).toBe(202);
    const call = mocks.requestSignup.mock.calls[0]![0];
    expect(call.disclosure).toEqual({
      wording: consentWording,
      surface: `${origin}/en/#section_newsletter`,
      language: "en",
    });
    expect(call).not.toHaveProperty("language");
  });

  it("accepts a French sentence on a French page, and records both languages (#303)", async () => {
    const response = await POST(
      request(
        body({
          consentWording: frenchConsentWording,
          collectionSurface: `${origin}/fr/#section_newsletter`,
          language: "fr",
          block: "section_newsletter",
        }),
      ),
    );
    expect(response.status).toBe(202);
    expect(mocks.requestSignup.mock.calls[0]![0]).toMatchObject({
      disclosure: { wording: frenchConsentWording, language: "fr" },
      language: "fr",
    });
  });

  it("records the default-language sentence a French page shows in its own language (#303)", async () => {
    const response = await POST(
      request(
        body({
          consentWording: untranslatedWording,
          collectionSurface: `${origin}/fr/a-propos`,
          language: "fr",
        }),
      ),
    );
    expect(response.status).toBe(202);
    expect(mocks.requestSignup.mock.calls[0]![0]).toMatchObject({
      disclosure: { wording: untranslatedWording, language: "en" },
      language: "fr",
    });
  });

  it("refuses a sentence that the page language does not show (#303)", async () => {
    const french = `${origin}/fr/`;
    for (const payload of [
      body({ consentWording: frenchConsentWording, language: "en" }),
      body({ consentWording: frenchConsentWording }),
      body({ consentWording, collectionSurface: french, language: "fr" }),
      body({ consentWording, language: "fr" }),
      body({ consentWording, language: "de" }),
      body({ consentWording, language: 7 }),
      body({ consentWording, block: 7 }),
    ]) {
      const response = await POST(request(payload));
      expect(response.status).toBe(400);
    }
    expect(mocks.requestSignup).not.toHaveBeenCalled();
  });

  it("checks the sentence against the reported page, not the whole site (#303)", async () => {
    // The news page shows this sentence. The about page does not.
    const onAbout = await POST(
      request(
        body({
          consentWording: newsWording,
          collectionSurface: `${origin}/fr/a-propos`,
          language: "fr",
        }),
      ),
    );
    expect(onAbout.status).toBe(400);
    const onNews = await POST(
      request(
        body({
          consentWording: newsWording,
          collectionSurface: `${origin}/fr/nouvelles`,
          language: "fr",
        }),
      ),
    );
    expect(onNews.status).toBe(202);
    expect(mocks.requestSignup).toHaveBeenCalledTimes(1);
    expect(mocks.requestSignup.mock.calls[0]![0].disclosure).toMatchObject({
      wording: newsWording,
      surface: `${origin}/fr/nouvelles`,
    });
  });

  it("refuses the language chooser and an address with no language on a prefixed site (#303)", async () => {
    for (const collectionSurface of [`${origin}/`, `${origin}/a-propos`, `${origin}/en/en/`]) {
      const response = await POST(
        request(body({ collectionSurface, language: "en", block: "section_newsletter" })),
      );
      expect(response.status).toBe(400);
    }
    expect(mocks.requestSignup).not.toHaveBeenCalled();
  });

  it("refuses a page with no newsletter block (#303)", async () => {
    const response = await POST(
      request(
        body({
          consentWording: frenchConsentWording,
          collectionSurface: `${origin}/fr/contact`,
          language: "fr",
        }),
      ),
    );
    expect(response.status).toBe(400);
    expect(mocks.requestSignup).not.toHaveBeenCalled();
  });

  it("refuses a block that is not on the page, or that does not show the sentence (#303)", async () => {
    for (const payload of [
      // `section_news` is on the news page, not on the French home page.
      body({
        consentWording: frenchConsentWording,
        collectionSurface: `${origin}/fr/`,
        language: "fr",
        block: "section_news",
      }),
      // `section_a` is on this page, but shows the English default text.
      body({
        consentWording: frenchConsentWording,
        collectionSurface: `${origin}/fr/jumeaux`,
        language: "fr",
        block: "section_a",
      }),
    ]) {
      const response = await POST(request(payload));
      expect(response.status).toBe(400);
    }
    expect(mocks.requestSignup).not.toHaveBeenCalled();
  });

  it("records the language of the block the form names, when two blocks show the same words (#303)", async () => {
    for (const [blockId, language] of [
      ["section_a", "en"],
      ["section_b", "fr"],
    ] as const) {
      mocks.requestSignup.mockClear();
      const response = await POST(
        request(
          body({
            consentWording: untranslatedWording,
            collectionSurface: `${origin}/fr/jumeaux`,
            language: "fr",
            block: blockId,
          }),
        ),
      );
      expect(response.status).toBe(202);
      expect(mocks.requestSignup.mock.calls[0]![0].disclosure.language).toBe(language);
    }
  });

  it("refuses, and logs a fixed reason, when a form with no block reports words two blocks show in different languages (#303)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const response = await POST(
        request(
          body({
            consentWording: untranslatedWording,
            collectionSurface: `${origin}/fr/jumeaux`,
            language: "fr",
          }),
        ),
      );
      expect(response.status).toBe(400);
      expect(await response.json()).toStrictEqual({ error: "signup_rejected" });
      expect(mocks.requestSignup).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(
        "newsletter_signup_refused",
        JSON.stringify({ reason: "sentence_language_ambiguous" }),
      );
      const logged = JSON.stringify(warn.mock.calls);
      expect(logged).not.toContain(untranslatedWording);
      expect(logged).not.toContain(address);
      expect(logged).not.toContain("jumeaux");
    } finally {
      warn.mockRestore();
    }
  });

  it("accepts a form with no block when every block that shows the words shows them in one language (#303)", async () => {
    const response = await POST(
      request(
        body({
          consentWording: frenchConsentWording,
          collectionSurface: `${origin}/fr/pareil`,
          language: "fr",
        }),
      ),
    );
    expect(response.status).toBe(202);
    expect(mocks.requestSignup.mock.calls[0]![0].disclosure.language).toBe("fr");
  });

  it("never puts the address in the response", async () => {
    const response = await POST(request(body()));
    expect(await response.text()).not.toContain(address);
  });

  it("checks Turnstile on the server, using the submission id once", async () => {
    await POST(request(body()));
    expect(mocks.verifyTurnstile).toHaveBeenCalledWith({
      token: "turnstile-token",
      idempotencyKey: "3f6c2b3a-6f0f-4a19-9d2b-2f52f4a2a111",
    });
  });

  it("fails closed when the Turnstile check cannot run", async () => {
    mocks.verifyTurnstile.mockRejectedValue(new Error("turnstile_unavailable"));
    const response = await POST(request(body()));
    expect(response.status).toBe(503);
    expect(mocks.requestSignup).not.toHaveBeenCalled();
  });

  it("refuses a Turnstile token issued for another form", async () => {
    mocks.verifyTurnstile.mockResolvedValue({
      success: true,
      hostname: "example.test",
      action: "contact",
    });
    expect((await POST(request(body()))).status).toBe(400);
    expect(mocks.requestSignup).not.toHaveBeenCalled();
  });

  it("refuses a Turnstile token solved on another site", async () => {
    mocks.verifyTurnstile.mockResolvedValue({
      success: true,
      hostname: "attacker.test",
      action: "newsletter-signup",
    });
    expect((await POST(request(body()))).status).toBe(400);
  });

  it("holds the caller back when the rate limit is spent", async () => {
    mocks.allow.mockResolvedValue(false);
    const response = await POST(request(body()));
    expect(response.status).toBe(429);
    expect(mocks.verifyTurnstile).not.toHaveBeenCalled();
    expect(mocks.requestSignup).not.toHaveBeenCalled();
  });

  it("rate limits on the caller's address", async () => {
    await POST(request(body()));
    expect(mocks.allow).toHaveBeenCalledWith(connected, "203.0.113.4");
  });

  it("refuses a request from another origin", async () => {
    const response = await POST(
      request(body(), { origin: "https://attacker.test" }),
    );
    expect(response.status).toBe(400);
    expect(mocks.requestSignup).not.toHaveBeenCalled();
  });

  it("refuses a filled honeypot and a form filled too fast", async () => {
    expect((await POST(request(body({ honeypot: "bot" })))).status).toBe(400);
    expect(
      (await POST(request(body({ startedAt: new Date().toISOString() }))))
        .status,
    ).toBe(400);
    expect(mocks.requestSignup).not.toHaveBeenCalled();
  });

  it("refuses an envelope with an unexpected key or a wrong version", async () => {
    expect(
      (await POST(request({ ...body(), extra: "value" }))).status,
    ).toBe(400);
    expect(
      (await POST(request(body({ schemaVersion: "9.9.9" })))).status,
    ).toBe(400);
  });

  it("refuses a body that is not JSON", async () => {
    const response = await POST(
      new Request(`${origin}/api/newsletter/signup`, {
        method: "POST",
        headers: { "content-type": "text/plain", origin },
        body: "email=reader@example.test",
      }),
    );
    expect(response.status).toBe(400);
    expect(mocks.requestSignup).not.toHaveBeenCalled();
  });

  it("refuses a page that is not on this site as consent evidence", async () => {
    const response = await POST(
      request(body({ collectionSurface: "https://attacker.test/page" })),
    );
    expect(response.status).toBe(400);
    expect(mocks.requestSignup).not.toHaveBeenCalled();
  });

  it("refuses a consent sentence this site does not publish", async () => {
    const response = await POST(
      request(body({ consentWording: "We will sell your address." })),
    );
    expect(response.status).toBe(400);
    expect(mocks.requestSignup).not.toHaveBeenCalled();
  });

  it("sends the sentence that was on screen, so the version follows the words", async () => {
    await POST(request(body()));
    expect(mocks.requestSignup.mock.calls[0]![0].disclosure.wording).toBe(
      consentWording,
    );
  });

  it("says signup is not available, and reads no address, when a setting is missing", async () => {
    mocks.loadEnvironment.mockResolvedValue({
      ...connected,
      FOUNDRY_CAMPAIGN_LEGAL_NAME: "",
    });
    const response = await POST(request(body()));
    expect(response.status).toBe(503);
    expect(await response.json()).toStrictEqual({
      error: "signup_not_available",
    });
    expect(mocks.requestSignup).not.toHaveBeenCalled();
    expect(mocks.verifyTurnstile).not.toHaveBeenCalled();
  });

  it("tells the form no when a setting is missing", async () => {
    mocks.loadEnvironment.mockResolvedValue({
      ...connected,
      FOUNDRY_TURNSTILE_SITE_KEY: "",
    });
    expect(await (await GET()).json()).toStrictEqual({
      available: false,
      turnstileSiteKey: null,
    });
  });

  it("gives the same answer for a new address and one already on the list", async () => {
    const first = await POST(request(body()));
    const firstBody = await first.text();
    mocks.requestSignup.mockResolvedValue({ outcome: "check_your_inbox" });
    const second = await POST(
      request(body({ email: "already@example.test" })),
    );
    expect(second.status).toBe(first.status);
    expect(await second.text()).toBe(firstBody);
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * The public form and newsletter routes, answered by the Worker entry before
 * OpenNext (#285).
 *
 * Nothing here reads the bindings through OpenNext. If any of these routes
 * reached `getCloudflareContext`, it would load Next.js on a deployed Worker,
 * so the mock below fails the test instead.
 */
vi.mock("@opennextjs/cloudflare", () => ({
  getCloudflareContext: vi.fn(async () => {
    throw new Error("public_worker_route_reached_opennext");
  }),
}));

import { createPublicFormId, createPublicFormInboxPlan } from "@humber-foundry/application";

import { contactFormEnvelope } from "../components/contact-form-envelope";
import { installedPublicForms } from "../foundry/public-forms";
import { installedSiteDefinition } from "../foundry/site-definition";
import { newsletterSignupTurnstileAction } from "../foundry/newsletter-signup-contract";

import { createD1PublicFormNotificationStore } from "./d1-public-form-notification-store";
import { createNewsletterConfirmationToken } from "./newsletter-confirmation-token";
import { createNewsletterUnsubscribeToken } from "./newsletter-unsubscribe-token";
import { servePublicWorkerRoute } from "./public-worker-routes";
import { useMigratedTestDatabase } from "./test-support/migrated-test-database";

const { database } = useMigratedTestDatabase([
  "0002_subscriber_ledger.sql",
  "0003_public_forms.sql",
  "0004_public_form_notifications.sql",
  "0006_public_form_privacy.sql",
  "0026_public_form_inbox.sql",
  "0029_newsletter_signup.sql",
  "0039_site_sender_details.sql",
  "0041_form_and_newsletter_languages.sql",
]);

const origin = "https://foundry.example";
const siteverify = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const secret = "a-secret-value-long-enough-for-this-check";
const consentWording =
  "We send you the newsletter and nothing else. Unsubscribe from any message.";
const contactForm = installedPublicForms.find((form) => form.id === "contact")!;
const realFetch = globalThis.fetch;

const allowEveryAttempt = Object.freeze({
  async limit() {
    return { success: true };
  },
});

/** Every setting the contact form and newsletter signup need. */
function connectedEnvironment() {
  return {
    FOUNDRY_DB: database,
    FOUNDRY_FORM_RATE_LIMITER: allowEveryAttempt,
    FOUNDRY_CANONICAL_ORIGIN: origin,
    FOUNDRY_TURNSTILE_SITE_KEY: "0xSITEKEY",
    FOUNDRY_TURNSTILE_SECRET: "0xSECRET",
    FOUNDRY_NEWSLETTER_DELIVERY_SECRET: secret,
    FOUNDRY_SUBSCRIBER_IDENTITY_SECRET: secret,
    FOUNDRY_BREVO_API_KEY: "api-key",
    FOUNDRY_BREVO_SENDERS_JSON: JSON.stringify({
      primary: { id: 1, email: "news@example.test", name: "Studio" },
    }),
    FOUNDRY_CAMPAIGN_SENDER_IDENTITY_ID: "primary",
    FOUNDRY_CAMPAIGN_COMPLIANCE_VERSION: "footer-v1",
    FOUNDRY_CAMPAIGN_LEGAL_NAME: "Studio",
    FOUNDRY_CAMPAIGN_POSTAL_ADDRESS: "1 Street, Town",
    FOUNDRY_CAMPAIGN_CONTACT_URL: `${origin}/contact`,
    FOUNDRY_CAMPAIGN_UNSUBSCRIBE_URL: `${origin}/newsletter/unsubscribe`,
  };
}

/**
 * Cloudflare's siteverify answer for a token a real widget on this site would
 * give. The local test database answers on the loopback address. Every other
 * outbound call fails the test instead of reaching the network.
 */
function answerSiteverify(action: string) {
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname === "127.0.0.1" || url.hostname === "localhost") {
      return realFetch(input, init);
    }
    if (url.href !== siteverify) {
      throw new Error(`unexpected_outbound_request:${url.href}`);
    }
    calls.push(String(init?.body ?? ""));
    return Response.json({
      success: true,
      hostname: new URL(origin).hostname,
      action,
    });
  });
  return calls;
}

async function serve(
  request: Request,
  environment: Record<string, unknown> = connectedEnvironment(),
) {
  const response = await servePublicWorkerRoute(request, environment);
  if (response === null) throw new Error("route_not_answered");
  return response;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("which requests the Worker answers before OpenNext", () => {
  it.each([
    ["GET", "/api/forms/contact/submissions"],
    ["POST", "/api/forms/contact/submissions"],
    ["GET", "/api/newsletter/signup"],
    ["POST", "/api/newsletter/signup"],
    ["GET", "/newsletter/confirm"],
    ["POST", "/newsletter/confirm"],
    ["GET", "/newsletter/unsubscribe"],
    ["POST", "/newsletter/unsubscribe"],
  ])("answers %s %s", async (method, path) => {
    const response = await servePublicWorkerRoute(
      new Request(`${origin}${path}`, { method }),
      {},
    );
    expect(response).toBeInstanceOf(Response);
  });

  it.each([
    ["GET", "/"],
    ["GET", "/dash"],
    ["GET", "/about"],
    ["GET", "/api/media/asset_1"],
    ["POST", "/api/analytics/interactions"],
    ["POST", "/api/analytics/page-view"],
    ["GET", "/sitemap.xml"],
    ["GET", "/robots.txt"],
    ["GET", "/api/forms/contact/submissions/"],
    ["GET", "/api/forms/contact/other/submissions"],
    ["GET", "/api/forms//submissions"],
    ["GET", "/api/forms/%E0%A4%A/submissions"],
    ["GET", "/api/newsletter/signup/"],
    ["GET", "/newsletter/confirm/"],
    ["GET", "/newsletter/confirmed"],
    ["HEAD", "/newsletter/confirm"],
    ["OPTIONS", "/api/newsletter/signup"],
    ["PUT", "/api/forms/contact/submissions"],
    ["DELETE", "/newsletter/unsubscribe"],
  ])("leaves %s %s to OpenNext", async (method, path) => {
    expect(
      await servePublicWorkerRoute(
        new Request(`${origin}${path}`, { method }),
        {},
      ),
    ).toBeNull();
  });
});

describe("the public form route in the Worker", () => {
  it("tells the form it cannot take a message when a setting is missing", async () => {
    const response = await serve(
      new Request(`${origin}/api/forms/contact/submissions`),
      {},
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(await response.json()).toEqual({
      available: false,
      schemaVersion: null,
      turnstileAction: null,
      turnstileSiteKey: null,
    });
  });

  it("reads the form id from the path the way Next.js does", async () => {
    const response = await serve(
      new Request(`${origin}/api/forms/con%74act/submissions`),
    );
    expect(await response.json()).toEqual({
      available: true,
      schemaVersion: contactForm.schemaVersion,
      turnstileAction: contactForm.turnstileAction,
      turnstileSiteKey: "0xSITEKEY",
    });
  });

  it("refuses a body that is not JSON", async () => {
    const response = await serve(
      new Request(`${origin}/api/forms/contact/submissions`, {
        method: "POST",
        headers: { "content-type": "text/plain", origin },
        body: "hello",
      }),
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "submission_rejected" });
  });

  it("stores a message from the contact form, and Messages counts it", async () => {
    const siteverifyCalls = answerSiteverify(contactForm.turnstileAction);
    const status = await (
      await serve(new Request(`${origin}/api/forms/contact/submissions`))
    ).json();

    const envelope = contactFormEnvelope({
      schemaVersion: status.schemaVersion,
      submissionId: "00000000-0000-4000-8000-000000000285",
      language: "en",
      name: "Ada",
      email: "ada@example.com",
      message: "Please call me back about the workshop.",
      turnstileToken: "browser-token",
      startedAt: new Date(Date.now() - 60_000).toISOString(),
    });
    const response = await serve(
      new Request(`${origin}/api/forms/contact/submissions`, {
        method: "POST",
        headers: { "content-type": "application/json", origin },
        body: JSON.stringify(envelope),
      }),
    );
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({
      receiptId: expect.stringMatching(/^receipt_/u),
    });
    expect(siteverifyCalls).toHaveLength(1);
    expect(JSON.parse(siteverifyCalls[0]!)).toMatchObject({
      secret: "0xSECRET",
      response: "browser-token",
    });

    const store = createD1PublicFormNotificationStore(database, {
      inboxPlan: createPublicFormInboxPlan(
        installedPublicForms.map((form) => ({
          id: createPublicFormId(form.id),
          fields: form.fields,
        })),
      ),
    });
    const page = await store.listInbox({
      siteId: installedSiteDefinition.site.id,
      limit: 25,
      olderThanReceiptId: null,
    });
    expect(page.messages).toHaveLength(1);
    expect(page.messages[0]).toMatchObject({
      formId: "contact",
      senderName: "Ada",
      replyAddress: "ada@example.com",
    });
  });
});

describe("the newsletter routes in the Worker", () => {
  it("tells the signup form that signup is not available when a setting is missing", async () => {
    const response = await serve(
      new Request(`${origin}/api/newsletter/signup`),
      {},
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      available: false,
      turnstileSiteKey: null,
    });
  });

  it("asks for a confirmation link it was not given", async () => {
    const response = await serve(new Request(`${origin}/newsletter/confirm`));
    expect(response.status).toBe(400);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.text()).toContain("Confirmation link required");
  });

  it("answers 500 when the unsubscribe page cannot run, as OpenNext does", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await serve(
      new Request(`${origin}/newsletter/unsubscribe`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: "token=anything",
      }),
      { FOUNDRY_DB: database },
    );
    expect(response.status).toBe(500);
    expect(response.headers.get("cache-control")).toBe(
      "private, no-cache, no-store, max-age=0, must-revalidate",
    );
    expect(await response.text()).toBe("");
    expect(consoleError).toHaveBeenCalledWith(
      "public_worker_route_failed",
      JSON.stringify({ route: "/newsletter/unsubscribe" }),
    );
    consoleError.mockRestore();
  });

  it("takes a signup, confirms it and unsubscribes it", async () => {
    answerSiteverify(newsletterSignupTurnstileAction);

    const status = await (
      await serve(new Request(`${origin}/api/newsletter/signup`))
    ).json();
    expect(status).toEqual({ available: true, turnstileSiteKey: "0xSITEKEY" });

    const signup = await serve(
      new Request(`${origin}/api/newsletter/signup`, {
        method: "POST",
        headers: { "content-type": "application/json", origin },
        body: JSON.stringify({
          schemaVersion: "1.0.0",
          submissionId: "3f6c2b3a-6f0f-4a19-9d2b-2f52f4a2a285",
          email: "reader@example.test",
          consentWording,
          collectionSurface: `${origin}/#section_newsletter`,
          turnstileToken: "turnstile-token",
          honeypot: "",
          startedAt: new Date(Date.now() - 60_000).toISOString(),
        }),
      }),
    );
    expect(signup.status).toBe(202);
    expect(await signup.json()).toEqual({ status: "check_your_inbox" });

    const pending = await database
      .prepare(
        "SELECT id, identity_key, expires_at FROM newsletter_signup_requests WHERE state = 'pending'",
      )
      .first<{ id: string; identity_key: string; expires_at: string }>();
    expect(pending).not.toBeNull();

    const confirmToken = await createNewsletterConfirmationToken({
      requestId: pending!.id,
      identityKey: pending!.identity_key,
      expiresAt: pending!.expires_at,
      secret,
    });
    const confirmPage = await serve(
      new Request(
        `${origin}/newsletter/confirm?token=${encodeURIComponent(confirmToken)}`,
      ),
    );
    expect(confirmPage.status).toBe(200);
    expect(await confirmPage.text()).toContain('method="post"');

    const confirmed = await serve(
      new Request(`${origin}/newsletter/confirm`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token: confirmToken }).toString(),
      }),
    );
    expect(confirmed.status).toBe(200);
    expect(await confirmed.text()).toContain("You are on the list");
    const subscriberState = () =>
      database
        .prepare("SELECT state FROM subscribers WHERE identity_key = ?")
        .bind(pending!.identity_key)
        .first<{ state: string }>();
    expect(await subscriberState()).toEqual({ state: "active" });

    const unsubscribeToken = await createNewsletterUnsubscribeToken({
      identityKey: pending!.identity_key,
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      secret,
    });
    const unsubscribePage = await serve(
      new Request(
        `${origin}/newsletter/unsubscribe?token=${encodeURIComponent(unsubscribeToken)}`,
      ),
    );
    expect(unsubscribePage.status).toBe(200);
    expect(await unsubscribePage.text()).toContain('method="post"');

    const unsubscribed = await serve(
      new Request(`${origin}/newsletter/unsubscribe`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token: unsubscribeToken }).toString(),
      }),
    );
    expect(unsubscribed.status).toBe(200);
    expect(await unsubscribed.text()).toContain("You are unsubscribed");
    expect(await subscriberState()).toEqual({ state: "unsubscribed" });
  });
});

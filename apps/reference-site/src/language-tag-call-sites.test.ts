import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Issue #424: every place that checks a language tag, run with one table of
 * values. Each call site must accept and refuse what it did before #424,
 * except for the changes named in `deliberateChanges`, each with its reason.
 *
 * `before424` is what each call site did on main before #424 (c55264b1).
 * Commit 17403c4f ran this table against that code, with no deliberate
 * changes, and it passed.
 */

vi.mock("./newsletter-signup-runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./newsletter-signup-runtime")>()),
  allowNewsletterSignupAttempt: async () => true,
}));
vi.mock("./cloudflare-turnstile", () => ({
  createCloudflareTurnstileVerifier: () => ({
    verify: async () => ({
      success: true,
      hostname: "example.test",
      action: "newsletter-signup",
    }),
  }),
}));
vi.mock("./newsletter-consent-wordings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./newsletter-consent-wordings")>()),
  // A prefixed site in English and French, with one newsletter block on the
  // home page of each language.
  newsletterConsentLanguages: () => ({
    default: "en",
    available: ["en", "fr"],
    addressMode: "prefixed",
  }),
  newsletterConsentBlocks: () => [
    consentBlock("en", englishWording),
    consentBlock("fr", frenchWording),
  ],
}));

import {
  createInMemoryNewsletterSignupStore,
  createInMemorySubscriberLedgerStore,
  createNewsletterSignupApplication,
  createPublicFormApplication,
  createPublicFormId,
  createPublicFormReceiptId,
  isAllowedAnalyticsDimension,
  mcpContentDraftScope,
  mcpInitialScope,
  type PublicFormAcceptance,
} from "@humber-foundry/application";
import { createSiteId, referenceSiteDefinition } from "@humber-foundry/site-definition";

import { createMcpToolRegistry, type McpReadApplication } from "./mcp-tool-registry";
import { newsletterSignupResponse } from "./newsletter-signup-endpoint";
import { publicFormSubmissionResponse } from "./public-form-endpoint";

const origin = "https://example.test";
const englishWording = "We send you the newsletter and nothing else.";
const frenchWording = "Nous vous envoyons l’infolettre et rien d’autre.";

function consentBlock(language: string, wording: string) {
  return {
    pageId: "page_home",
    block: "section_newsletter",
    pageLanguage: language,
    slug: "",
    wording,
    wordingLanguage: language,
  };
}

/** The values every call site is run with. */
const values = [
  // In the stored form.
  "en",
  "fr",
  "fr-CA",
  "zh-Hant-TW",
  "es-419",
  "de",
  // In the stored form after `normalizeLanguageTag`: only the case differs.
  "FR",
  "fr-ca",
  "EN-us",
  "zh-hant-tw",
  // Shaped like a tag by the #303 or #305 rule, but not in the stored form.
  "english",
  "de-DE-1996",
  "en-x-test",
  "en-1",
  "fr-a1",
  "en-US-u-ca-gregory",
  // Not a tag by any rule.
  "fr_CA",
  "",
  "x".repeat(36),
] as const;

type Value = (typeof values)[number];

/** `refused`, or the value the call site keeps. */
type Outcome = "refused" | { kept: string };

const refused = "refused" as const;
const kept = (value: string): Outcome => ({ kept: value });


const callSites = [
  "form service",
  "newsletter service",
  "newsletter service disclosure",
  "analytics language dimension",
  "MCP input schema",
  "MCP handler",
  "MCP handler, translation operation",
  "MCP handler, page language list",
  "public form route",
  "public newsletter route, English page",
  "public newsletter route, French page",
] as const;

type CallSite = (typeof callSites)[number];

/** The #303 rule refused only these values of the table. */
function byRule303(value: Value): Outcome {
  return ["fr_CA", "", "x".repeat(36)].includes(value) ? refused : kept(value);
}

/** The Site Definition schema rule accepted only these values of the table. */
function bySchemaRule(value: Value): Outcome {
  return ["en", "fr", "fr-CA", "zh-Hant-TW", "es-419", "de"].includes(value)
    ? kept(value)
    : refused;
}

/**
 * What each call site did before #424. The form and newsletter services used
 * the #303 rule `^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$` (at most 35
 * characters) and kept the value as sent. The analytics dimension used the
 * #305 rule `^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$`. MCP used the Site
 * Definition schema rule. The public routes take only a language of the site
 * (`en` or `fr` here), and the newsletter route only the language of the page.
 */
const before424: Readonly<Record<CallSite, (value: Value) => Outcome>> = {
  "form service": (value) => byRule303(value),
  "newsletter service": (value) => byRule303(value),
  "newsletter service disclosure": (value) => byRule303(value),
  "analytics language dimension": (value) =>
    [
      "en",
      "fr",
      "fr-CA",
      "zh-Hant-TW",
      "es-419",
      "de",
      "fr-ca",
      "zh-hant-tw",
      "de-DE-1996",
      "fr-a1",
    ].includes(value)
      ? kept(value)
      : refused,
  "MCP input schema": (value) => bySchemaRule(value),
  "MCP handler": (value) => bySchemaRule(value),
  "MCP handler, translation operation": (value) => bySchemaRule(value),
  "MCP handler, page language list": (value) => bySchemaRule(value),
  "public form route": (value) =>
    value === "en" || value === "fr" ? kept(value) : refused,
  "public newsletter route, English page": (value) =>
    value === "en" ? kept(value) : refused,
  "public newsletter route, French page": (value) =>
    value === "fr" ? kept(value) : refused,
};

const services: ReadonlyArray<CallSite> = [
  "form service",
  "newsletter service",
  "newsletter service disclosure",
];
const keptInStoredCase =
  "The service normalizes input, then checks the stored form, so it keeps " +
  "the tag in its stored case. The public routes never sent it this value.";
const refusedByStoredForm =
  "The one check refuses a tag that is not in the stored form, even after " +
  "normalizing. The public routes never sent it this value.";
const analyticsStoredForm =
  "The analytics language label is stored data, so it gets the stored-form " +
  "check. The collector writes only a site language, which is in that form.";

/** The changes #424 makes on purpose, each with its reason. */
const deliberateChanges: ReadonlyArray<
  Readonly<{ callSites: ReadonlyArray<CallSite>; value: Value; now: Outcome; reason: string }>
> = [
  { callSites: services, value: "FR", now: kept("fr"), reason: keptInStoredCase },
  { callSites: services, value: "fr-ca", now: kept("fr-CA"), reason: keptInStoredCase },
  { callSites: services, value: "EN-us", now: kept("en-US"), reason: keptInStoredCase },
  {
    callSites: services,
    value: "zh-hant-tw",
    now: kept("zh-Hant-TW"),
    reason: keptInStoredCase,
  },
  ...(["english", "de-DE-1996", "en-x-test", "en-1", "fr-a1", "en-US-u-ca-gregory"] as const).map(
    (value) => ({ callSites: services, value, now: refused, reason: refusedByStoredForm }),
  ),
  ...(["fr-ca", "zh-hant-tw", "de-DE-1996", "fr-a1"] as const).map((value) => ({
    callSites: ["analytics language dimension"] as const,
    value,
    now: refused,
    reason: analyticsStoredForm,
  })),
];

function expected(callSite: CallSite, value: Value): Outcome {
  const change = deliberateChanges.find(
    (candidate) => candidate.value === value && candidate.callSites.includes(callSite),
  );
  return change === undefined ? before424[callSite](value) : change.now;
}

async function outcomeOf(run: () => Promise<string | undefined>): Promise<Outcome> {
  try {
    const value = await run();
    return value === undefined ? refused : kept(value);
  } catch {
    return refused;
  }
}

const siteId = createSiteId("site_reference");
const formDefinition = {
  id: createPublicFormId("contact"),
  schemaVersion: "1.0.0",
  allowedOrigin: origin,
  turnstileHostname: "example.test",
  turnstileAction: "contact",
  fields: [{ id: "message", required: true, maximumLength: 2_000 }],
} as const;

function formHarness() {
  const stored: PublicFormAcceptance[] = [];
  const application = createPublicFormApplication({
    siteId,
    definitions: [formDefinition],
    store: {
      findReceipt: async () => null,
      async accept(acceptance) {
        stored.push(acceptance);
        return {
          outcome: "accepted" as const,
          receiptId: createPublicFormReceiptId("receipt_01J00000000000000000000000"),
        };
      },
    },
    rateLimiter: { allow: async () => true },
    turnstile: {
      verify: async () => ({ success: true, hostname: "example.test", action: "contact" }),
    },
    clock: () => new Date("2026-07-27T20:00:00.000Z"),
    createId: (kind) => `${kind}_01J00000000000000000000000`,
    hash: async () => "payload-sha256",
  });
  return { application, stored };
}

const formEnvelope = {
  schemaVersion: "1.0.0",
  submissionId: "00000000-0000-4000-8000-000000000424",
  fields: { message: "Hello" },
  turnstileToken: "browser-token",
  honeypot: "",
  startedAt: "2026-07-27T19:59:00.000Z",
};

function newsletterHarness() {
  const store = createInMemoryNewsletterSignupStore();
  let counter = 0;
  const application = createNewsletterSignupApplication({
    siteId,
    store,
    ledgerStore: createInMemorySubscriberLedgerStore(),
    createIdentityKey: async () => "a".repeat(64),
    confirmationLinks: {
      createConfirmationUrl: async () => `${origin}/newsletter/confirm?token=t`,
      consumeConfirmationToken: async () => {
        throw new TypeError("not used");
      },
    },
    sender: { send: async () => ({ outcome: "sent" as const }) },
    readDelivery: async () => ({ senderIdentityId: "primary", legalFooter: "Studio" }),
    clock: () => new Date("2026-03-01T10:00:00.000Z"),
    createId: (kind) => {
      counter += 1;
      return `${kind}-${counter}`;
    },
  });
  return { application, store };
}

const submissionId = "3f6c2b3a-6f0f-4a19-9d2b-2f52f4a2a424";

const connectedNewsletter = Object.freeze({
  FOUNDRY_CANONICAL_ORIGIN: origin,
  FOUNDRY_NEWSLETTER_DELIVERY_SECRET: "a-secret-value-long-enough-for-this-check",
  FOUNDRY_SUBSCRIBER_IDENTITY_SECRET: "a-secret-value-long-enough-for-this-check",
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
  FOUNDRY_CAMPAIGN_CONTACT_URL: `${origin}/contact`,
  FOUNDRY_CAMPAIGN_UNSUBSCRIBE_URL: `${origin}/newsletter/unsubscribe`,
});

async function newsletterRoute(page: "en" | "fr", language: string) {
  const { application, store } = newsletterHarness();
  const response = await newsletterSignupResponse(
    new Request(`${origin}/api/newsletter/signup`, {
      method: "POST",
      headers: { "content-type": "application/json", origin },
      body: JSON.stringify({
        schemaVersion: "1.0.0",
        submissionId,
        email: "reader@example.test",
        consentWording: page === "en" ? englishWording : frenchWording,
        collectionSurface: `${origin}/${page}/#section_newsletter`,
        turnstileToken: "turnstile-token",
        honeypot: "",
        startedAt: new Date(Date.now() - 10_000).toISOString(),
        language,
      }),
    }),
    {
      loadEnvironment: async () => connectedNewsletter,
      loadApplication: async () => application,
    },
  );
  if (response.status !== 202 && response.status !== 200) return undefined;
  const signups = store.listSignups();
  expect(signups).toHaveLength(1);
  return signups[0]!.signupLanguage ?? undefined;
}

const mcpPrincipal = {
  connectionId: "connection-424",
  actorId: "actor-424",
  clientId: "https://client.example/metadata.json",
  siteId: referenceSiteDefinition.site.id,
  scopes: [mcpInitialScope, mcpContentDraftScope],
};

function mcpTool(name: string) {
  const reached: Array<Readonly<{ method: string; input: unknown }>> = [];
  const application = new Proxy(
    {},
    {
      get:
        (_target, name) =>
        async (_principal: unknown, input: unknown) => {
          reached.push({ method: String(name), input });
          return {};
        },
    },
  ) as unknown as McpReadApplication;
  return { entry: createMcpToolRegistry(application).get(name)!, reached };
}

/**
 * Runs one MCP tool with `input`, through its input schema and its handler.
 * It gives the input the application received from `method`, or `undefined`
 * when the tool refused the input before the application.
 */
async function mcpReached(name: string, method: string, input: unknown) {
  const { entry, reached } = mcpTool(name);
  await entry.execute(mcpPrincipal, input, {
    throwIfExpired() {},
    run: (operation) => operation(),
    finishDurably: (operation) => operation(),
  });
  const [call] = reached;
  return call?.method === method ? call.input : undefined;
}

const draftWrite = {
  workspaceId: "workspace_a",
  expectedRevision: 0,
  idempotencyKey: "11111111-1111-4111-8111-111111111111",
};

const run: Readonly<Record<CallSite, (value: Value) => Promise<Outcome>>> = {
  "form service": (value) =>
    outcomeOf(async () => {
      const { application, stored } = formHarness();
      await application.commands.accept({
        formId: "contact",
        ...formEnvelope,
        pageLanguage: value,
        origin,
        bodySize: 128,
        abuseKey: "contact:203.0.113.4",
      });
      return stored[0]!.pageLanguage ?? undefined;
    }),
  "newsletter service": (value) =>
    outcomeOf(async () => {
      const { application, store } = newsletterHarness();
      await application.requestSignup({
        submissionId,
        email: "reader@example.test",
        disclosure: { wording: englishWording, surface: `${origin}/en/` },
        language: value,
      });
      return store.listSignups()[0]!.signupLanguage ?? undefined;
    }),
  "newsletter service disclosure": (value) =>
    outcomeOf(async () => {
      const { application, store } = newsletterHarness();
      await application.requestSignup({
        submissionId,
        email: "reader@example.test",
        disclosure: { wording: englishWording, surface: `${origin}/en/`, language: value },
      });
      return store.listSignups()[0]!.disclosureLanguage ?? undefined;
    }),
  "analytics language dimension": async (value) =>
    isAllowedAnalyticsDimension({ key: "language", value }) ? kept(value) : refused,
  "MCP input schema": async (value) =>
    mcpTool("foundry.site.get").entry.inputIsValid({ language: value })
      ? kept(value)
      : refused,
  "MCP handler": (value) =>
    outcomeOf(async () => {
      const input = await mcpReached("foundry.site.get", "getSite", { language: value });
      return (input as { language: string } | undefined)?.language;
    }),
  "MCP handler, translation operation": (value) =>
    outcomeOf(async () => {
      const input = await mcpReached("foundry.content.patch", "patchContent", {
        ...draftWrite,
        operations: [{ op: "set", field: "section_hero.title", value: "Bonjour", language: value }],
      });
      return (input as { operations: Array<{ language: string }> } | undefined)
        ?.operations[0]?.language;
    }),
  "MCP handler, page language list": (value) =>
    outcomeOf(async () => {
      const input = await mcpReached("foundry.page.create", "createPage", {
        ...draftWrite,
        title: "About",
        slug: "about",
        startingLayout: "blank",
        languages: [value],
      });
      return (input as { languages: string[] } | undefined)?.languages[0];
    }),
  "public form route": (value) =>
    outcomeOf(async () => {
      const { application, stored } = formHarness();
      const response = await publicFormSubmissionResponse(
        new Request(`${origin}/api/forms/contact/submissions`, {
          method: "POST",
          headers: { "content-type": "application/json", origin },
          body: JSON.stringify({ ...formEnvelope, language: value }),
        }),
        "contact",
        {
          readStatus: vi.fn(),
          accept: (command) => application.commands.accept(command),
          siteLanguages: ["en", "fr"],
        },
      );
      return response.status === 201 ? (stored[0]!.pageLanguage ?? undefined) : undefined;
    }),
  "public newsletter route, English page": (value) =>
    outcomeOf(() => newsletterRoute("en", value)),
  "public newsletter route, French page": (value) =>
    outcomeOf(() => newsletterRoute("fr", value)),
};

describe("every language-tag call site keeps its result from before #424, except the named changes", () => {
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  const cases = callSites.flatMap((callSite) =>
    values.map((value) => ({ callSite, value })),
  );

  it.each(cases)("$callSite with $value", async ({ callSite, value }) => {
    expect(await run[callSite](value)).toStrictEqual(expected(callSite, value));
  });

  it("lists only real changes as deliberate changes", () => {
    for (const change of deliberateChanges) {
      for (const callSite of change.callSites) {
        expect(change.now, `${callSite} ${change.value}`).not.toStrictEqual(
          before424[callSite](change.value),
        );
      }
    }
  });
});

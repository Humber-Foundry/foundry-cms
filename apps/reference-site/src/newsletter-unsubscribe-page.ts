import {
  SubscriberNotFoundError,
  type SubscriberLedgerApplication,
} from "@humber-foundry/application";

import {
  readNewsletterDeliverySecret,
  type HumanAccessEnvironment,
} from "./human-access-configuration";
import {
  escapeHtmlAttribute,
  escapeText,
  newsletterPublicPage,
} from "./newsletter-public-page";
import { publicStringsFor, type PublicStrings } from "./public-strings";
import { createSignedNewsletterDeliveryAdapter } from "./newsletter-unsubscribe-token";

/**
 * The page a person reaches from the unsubscribe link in a message,
 * `/newsletter/unsubscribe`.
 *
 * `GET` checks the link and shows a button. `POST` records the unsubscribe in
 * the subscriber ledger.
 *
 * The Worker entry and the Next.js route file both run this code. See
 * `public-worker-routes.ts`.
 *
 * This module has no `server-only` marker, because that marker throws outside
 * a Next.js server component.
 *
 * Importers: `public-worker-routes.ts` and the Next.js route file.
 * No browser code imports it.
 */

/**
 * How the caller reads its Cloudflare bindings and builds the subscriber
 * ledger application.
 */
export type NewsletterUnsubscribePageDependencies = Readonly<{
  loadEnvironment(): Promise<HumanAccessEnvironment>;
  loadApplication(): Promise<SubscriberLedgerApplication>;
  /** The language of the page. The caller passes the default language. */
  language: string;
}>;

type UnsubscribeStrings = PublicStrings["newsletterUnsubscribePage"];

function pageFor(language: string) {
  const strings = publicStringsFor(language).newsletterUnsubscribePage;
  const text = (key: keyof UnsubscribeStrings) => escapeText(strings[key]);
  const html = (body: string, status = 200) =>
    newsletterPublicPage({ language, title: strings.title, body, status });
  const invalidPage = () =>
    html(`<main><h1>${text("linkInvalid")}</h1></main>`, 400);
  return { text, html, invalidPage };
}

function tokenFromUrl(request: Request) {
  return new URL(request.url).searchParams.get("token") ?? "";
}

function deliveryAdapter(environment: HumanAccessEnvironment) {
  return createSignedNewsletterDeliveryAdapter({
    unsubscribeUrl: environment.FOUNDRY_CAMPAIGN_UNSUBSCRIBE_URL ?? "",
    secret: readNewsletterDeliverySecret(environment),
  });
}

export async function newsletterUnsubscribePage(
  request: Request,
  dependencies: NewsletterUnsubscribePageDependencies,
): Promise<Response> {
  const { text, html, invalidPage } = pageFor(dependencies.language);
  const token = tokenFromUrl(request);
  if (token === "") {
    return html(`<h1>${text("linkRequired")}</h1>`, 400);
  }
  try {
    const environment = await dependencies.loadEnvironment();
    await deliveryAdapter(environment).consumeUnsubscribeToken(token);
  } catch {
    return invalidPage();
  }
  return html(
    `<main><h1>${text("question")}</h1>` +
      `<form method="post">` +
      `<input type="hidden" name="token" value="${escapeHtmlAttribute(token)}">` +
      `<button type="submit">${text("button")}</button></form></main>`,
  );
}

/**
 * Records the unsubscribe. A bad link gets a 400 page. Any other failure is
 * thrown to the caller: Next.js answers it with a 500, and so does the Worker
 * entry.
 */
export async function newsletterUnsubscribeAction(
  request: Request,
  dependencies: NewsletterUnsubscribePageDependencies,
): Promise<Response> {
  const { text, html, invalidPage } = pageFor(dependencies.language);
  try {
    const form = await request.formData();
    const token = String(form.get("token") ?? "");
    const environment = await dependencies.loadEnvironment();
    const verified =
      await deliveryAdapter(environment).consumeUnsubscribeToken(token);
    const application = await dependencies.loadApplication();
    await application.provider.ingestSuppressionByIdentityKey({
      provider: "foundry_unsubscribe",
      providerEventId: verified.providerEventId,
      identityKey: verified.identityKey,
      reason: "unsubscribed",
      occurredAt: new Date().toISOString(),
    });
    return html(
      `<main><h1>${text("doneTitle")}</h1><p>${text("doneBody")}</p></main>`,
    );
  } catch (error) {
    if (error instanceof TypeError || error instanceof SubscriberNotFoundError) {
      return invalidPage();
    }
    throw error;
  }
}

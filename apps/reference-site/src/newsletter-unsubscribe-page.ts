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
  newsletterPublicPage,
} from "./newsletter-public-page";
import { createSignedNewsletterDeliveryAdapter } from "./newsletter-unsubscribe-token";

/**
 * This module has no `server-only` marker, because that marker throws outside
 * a Next.js server component. The Worker entry reaches this module through
 * `public-worker-routes.ts`.
 *
 * Importers: `public-worker-routes.ts` and the Next.js route file.
 * No browser code imports it.
 */

/**
 * The page a person reaches from the unsubscribe link in a message,
 * `/newsletter/unsubscribe`.
 *
 * `GET` checks the link and shows a button. `POST` records the unsubscribe in
 * the subscriber ledger.
 *
 * The Worker entry and the Next.js route file both run this code. See
 * `public-worker-routes.ts`. Each caller passes in how it reads its Cloudflare
 * bindings and how it builds the subscriber ledger application.
 */
export type NewsletterUnsubscribePageDependencies = Readonly<{
  loadEnvironment(): Promise<HumanAccessEnvironment>;
  loadApplication(): Promise<SubscriberLedgerApplication>;
}>;

const html = (body: string, status = 200) =>
  newsletterPublicPage({ title: "Newsletter preferences", body, status });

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
  const token = tokenFromUrl(request);
  if (token === "") {
    return html("<h1>Unsubscribe link required</h1>", 400);
  }
  try {
    const environment = await dependencies.loadEnvironment();
    await deliveryAdapter(environment).consumeUnsubscribeToken(token);
  } catch {
    return html(
      "<main><h1>This unsubscribe link is invalid or expired</h1></main>",
      400,
    );
  }
  return html(
    `<main><h1>Unsubscribe from this newsletter?</h1>` +
      `<form method="post">` +
      `<input type="hidden" name="token" value="${escapeHtmlAttribute(token)}">` +
      `<button type="submit">Unsubscribe</button></form></main>`,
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
      "<main><h1>You are unsubscribed</h1><p>No further action is required.</p></main>",
    );
  } catch (error) {
    if (error instanceof TypeError || error instanceof SubscriberNotFoundError) {
      return html(
        "<main><h1>This unsubscribe link is invalid or expired</h1></main>",
        400,
      );
    }
    throw error;
  }
}

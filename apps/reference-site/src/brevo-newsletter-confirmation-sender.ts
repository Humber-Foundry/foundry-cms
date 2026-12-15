import type {
  NewsletterConfirmationMessage,
  NewsletterConfirmationSender,
} from "@humber-foundry/application";

import {
  formatProductString,
  productStringsFor,
  shippedLanguageFor,
} from "./product-strings";

const defaultBaseUrl = "https://api.brevo.com/v3";

type Fetcher = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export type BrevoSenderIdentity = Readonly<{
  id: number;
  email: string;
  name: string;
}>;

/**
 * The confirmation message a person receives after using the signup form.
 *
 * It is a transactional message, so it goes one at a time through the
 * provider's transactional endpoint rather than through a campaign. It still
 * carries the campaign legal footer, because the law that asks for a footer on
 * a campaign asks for the same footer here.
 */
export function newsletterConfirmationEmail(
  message: NewsletterConfirmationMessage,
  language: string,
) {
  const strings = productStringsFor(language).newsletterConfirmationEmail;
  const expires = linkExpiry(message.expiresAt, language);
  const text = [
    strings.intro,
    "",
    strings.openLink,
    message.confirmationUrl,
    "",
    formatProductString(strings.expiry, { expires }),
    strings.notYou,
    "",
    message.legalFooter,
  ].join("\n");
  return Object.freeze({ subject: strings.subject, text });
}

/**
 * The time a confirmation link stops working, in UTC, written for the
 * language of the product strings the message uses.
 *
 * - `en` keeps the `toUTCString()` form: "Mon, 02 Mar 2026 10:00:00 GMT".
 * - `fr` uses the French date: "2 mars 2026 à 10 h 00", and "1er" for the
 *   first day of a month. The `fr` string says "(UTC)" after it.
 */
function linkExpiry(expiresAt: string, language: string) {
  const date = new Date(expiresAt);
  if (shippedLanguageFor(language) !== "fr") return date.toUTCString();
  return new Intl.DateTimeFormat("fr-CA", {
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: "UTC",
  })
    .formatToParts(date)
    .map((part) =>
      part.type === "day" && part.value === "1" ? "1er" : part.value,
    )
    .join("");
}

function retryableStatus(status: number) {
  return status === 408 || status === 429 || status >= 500;
}

export function createBrevoNewsletterConfirmationSender({
  apiKey,
  senders,
  defaultLanguage,
  fetcher = fetch,
  baseUrl = defaultBaseUrl,
}: {
  apiKey: string;
  senders: Readonly<Record<string, BrevoSenderIdentity>>;
  /**
   * The default language of the site. A message is written in its signup
   * language, and in this language when it has none (a signup from before
   * #303).
   */
  defaultLanguage: string;
  fetcher?: Fetcher;
  baseUrl?: string;
}): NewsletterConfirmationSender {
  if (apiKey.trim() === "") throw new Error("brevo_api_key_missing");
  const endpoint = baseUrl.replace(/\/+$/u, "");

  const sender: NewsletterConfirmationSender = {
    async send(message) {
      const senderIdentity = senders[message.senderIdentityId];
      if (senderIdentity === undefined) {
        // A message with no verified sender can never be delivered. Say so once
        // rather than retry for a day.
        return { outcome: "permanent_failure" };
      }
      const { subject, text } = newsletterConfirmationEmail(
        message,
        message.language ?? defaultLanguage,
      );
      let response: Response;
      try {
        response = await fetcher(`${endpoint}/smtp/email`, {
          method: "POST",
          headers: {
            accept: "application/json",
            "api-key": apiKey,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            sender: {
              email: senderIdentity.email,
              name: senderIdentity.name,
            },
            to: [{ email: message.address }],
            subject,
            textContent: text,
            // Carries the request id back on the provider's delivery events,
            // so a bounce or a complaint can be matched to the request that
            // caused it. It is not an idempotency key, and the provider makes
            // no promise about repeats: the protection against a second message
            // is the lease on the job, which treats an outcome it never learned
            // as a failure rather than trying again.
            headers: { "X-Mailin-Custom": `foundry-confirm:${message.requestId}` },
          }),
          signal: AbortSignal.timeout(10_000),
        });
      } catch {
        return { outcome: "retry" };
      }
      if (response.ok) return { outcome: "sent" };
      return {
        outcome: retryableStatus(response.status) ? "retry" : "permanent_failure",
      };
    },
  };
  return Object.freeze(sender);
}

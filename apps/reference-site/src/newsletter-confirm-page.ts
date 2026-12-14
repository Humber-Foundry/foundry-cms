import {
  NewsletterConfirmationExpiredError,
  NewsletterConfirmationLinkInvalidError,
  type NewsletterSignupApplication,
} from "@humber-foundry/application";

import {
  escapeHtmlAttribute,
  escapeText,
  newsletterPublicPage,
} from "./newsletter-public-page";
import { publicStringsFor, type PublicStrings } from "./public-strings";

/**
 * The page a person reaches from the confirmation message,
 * `/newsletter/confirm`.
 *
 * `GET` shows a button and `POST` does the work, so a mail scanner that opens
 * every link in a message cannot subscribe somebody. The page is plain HTML and
 * works with JavaScript turned off.
 *
 * No address appears in this page, in its URL, or in any error it returns.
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

/** The language of the page. The caller passes the default language. */
export type NewsletterConfirmPageOptions = Readonly<{ language: string }>;

/** How the caller builds the signup application, and the page language. */
export type NewsletterConfirmPageDependencies = NewsletterConfirmPageOptions &
  Readonly<{
    loadApplication(): Promise<NewsletterSignupApplication>;
  }>;

type ConfirmStrings = PublicStrings["newsletterConfirmPage"];

function pageFor(language: string) {
  const strings = publicStringsFor(language).newsletterConfirmPage;
  const text = (key: keyof ConfirmStrings) => escapeText(strings[key]);
  const html = (body: string, status = 200) =>
    newsletterPublicPage({ language, title: strings.title, body, status });
  const expiredPage = () =>
    html(
      `<main><h1>${text("expiredTitle")}</h1>` +
        `<p>${text("expiredBody")}</p></main>`,
      400,
    );
  return { text, html, expiredPage };
}

export function newsletterConfirmPage(
  request: Request,
  { language }: NewsletterConfirmPageOptions,
): Response {
  const { text, html } = pageFor(language);
  const token = new URL(request.url).searchParams.get("token") ?? "";
  if (token === "") {
    return html(`<main><h1>${text("linkRequired")}</h1></main>`, 400);
  }
  return html(
    `<main><h1>${text("title")}</h1>` +
      `<p>${text("confirmBody")}</p>` +
      `<form method="post">` +
      `<input type="hidden" name="token" value="${escapeHtmlAttribute(token)}">` +
      `<button type="submit">${text("confirmButton")}</button></form></main>`,
  );
}

export async function newsletterConfirmAction(
  request: Request,
  dependencies: NewsletterConfirmPageDependencies,
): Promise<Response> {
  const { text, html, expiredPage } = pageFor(dependencies.language);
  let token = "";
  try {
    const form = await request.formData();
    token = String(form.get("token") ?? "");
  } catch {
    return expiredPage();
  }
  if (token === "") return expiredPage();

  try {
    const application = await dependencies.loadApplication();
    await application.confirmSignup({ token });
  } catch (error) {
    // Only a link this site refuses is reported as a bad link. Anything else
    // is a fault in this code, and a visitor must not be told their link was
    // wrong when it was not.
    if (
      error instanceof NewsletterConfirmationLinkInvalidError ||
      error instanceof NewsletterConfirmationExpiredError
    ) {
      return expiredPage();
    }
    return html(
      `<main><h1>${text("failedTitle")}</h1>` +
        `<p>${text("failedBody")}</p></main>`,
      503,
    );
  }
  return html(
    `<main><h1>${text("confirmedTitle")}</h1>` +
      `<p>${text("confirmedBody")}</p></main>`,
  );
}

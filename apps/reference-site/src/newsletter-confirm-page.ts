import {
  NewsletterConfirmationExpiredError,
  NewsletterConfirmationLinkInvalidError,
  type NewsletterSignupApplication,
} from "@humber-foundry/application";

import {
  escapeHtmlAttribute,
  newsletterPageText,
} from "./newsletter-public-page";
import { productStringsFor } from "./product-strings";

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

/** How the caller builds the signup application, and the page languages. */
export type NewsletterConfirmPageDependencies = Readonly<{
  loadApplication(): Promise<NewsletterSignupApplication>;
  /** The default language of the site. See `newsletter-language.ts`. */
  defaultLanguage: string;
  /** The languages of the site. The link may name one of them. */
  siteLanguages: ReadonlyArray<string>;
}>;

/**
 * The language of the page: the `lang` value of the link when it is a
 * language of the site, else the default language.
 *
 * The confirmation message puts the signup language in the link (#303). The
 * value is not signed, so it chooses only the words of the page. It never
 * changes what the page does: the signed token alone decides that.
 */
function pageLanguage(
  request: Request,
  { defaultLanguage, siteLanguages }: NewsletterConfirmPageDependencies,
): string {
  const requested = new URL(request.url).searchParams.get("lang");
  return requested !== null && siteLanguages.includes(requested)
    ? requested
    : defaultLanguage;
}

function pageFor(language: string) {
  const { text, html } = newsletterPageText(
    language,
    productStringsFor(language).newsletterConfirmPage,
  );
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
  dependencies: NewsletterConfirmPageDependencies,
): Response {
  const { text, html } = pageFor(pageLanguage(request, dependencies));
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
  const { text, html, expiredPage } = pageFor(pageLanguage(request, dependencies));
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

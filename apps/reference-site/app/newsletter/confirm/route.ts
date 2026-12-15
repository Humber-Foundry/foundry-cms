import {
  newsletterConfirmAction,
  newsletterConfirmPage,
  type NewsletterConfirmPageDependencies,
} from "../../../src/newsletter-confirm-page";
import { loadNewsletterSignupApplication } from "../../../src/newsletter-signup-runtime";
import { newsletterLanguage, newsletterLanguages } from "../../../src/newsletter-language";

/**
 * A deployed Worker answers this route in `custom-worker.ts`, before OpenNext
 * (#285). This file answers it under `next dev`, with the same code. The page
 * is described in `src/newsletter-confirm-page.ts`.
 */
const dependencies: NewsletterConfirmPageDependencies = {
  loadApplication: loadNewsletterSignupApplication,
  defaultLanguage: newsletterLanguage,
  siteLanguages: newsletterLanguages,
};

export async function GET(request: Request) {
  return newsletterConfirmPage(request, dependencies);
}

export async function POST(request: Request) {
  return newsletterConfirmAction(request, dependencies);
}

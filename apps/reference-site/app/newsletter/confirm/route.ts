import {
  newsletterConfirmAction,
  newsletterConfirmPage,
  type NewsletterConfirmPageDependencies,
} from "../../../src/newsletter-confirm-page";
import { loadNewsletterSignupApplication } from "../../../src/newsletter-signup-runtime";

/**
 * A deployed Worker answers this route in `custom-worker.ts`, before OpenNext
 * (#285). This file answers it under `next dev`, with the same code. The page
 * is described in `src/newsletter-confirm-page.ts`.
 */
const dependencies: NewsletterConfirmPageDependencies = {
  loadApplication: loadNewsletterSignupApplication,
};

export async function GET(request: Request) {
  return newsletterConfirmPage(request);
}

export async function POST(request: Request) {
  return newsletterConfirmAction(request, dependencies);
}

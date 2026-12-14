import { loadHumanAccessEnvironment } from "../../../src/human-access-environment";
import {
  newsletterUnsubscribeAction,
  newsletterUnsubscribePage,
  type NewsletterUnsubscribePageDependencies,
} from "../../../src/newsletter-unsubscribe-page";
import { loadSubscriberLedgerIntegrationApplication } from "../../../src/subscriber-ledger-runtime";
import { newsletterLanguage } from "../../../src/newsletter-language";

/**
 * A deployed Worker answers this route in `custom-worker.ts`, before OpenNext
 * (#285). This file answers it under `next dev`, with the same code. The page
 * is described in `src/newsletter-unsubscribe-page.ts`.
 */
const dependencies: NewsletterUnsubscribePageDependencies = {
  loadEnvironment: loadHumanAccessEnvironment,
  loadApplication: loadSubscriberLedgerIntegrationApplication,
  language: newsletterLanguage,
};

export async function GET(request: Request) {
  return newsletterUnsubscribePage(request, dependencies);
}

export async function POST(request: Request) {
  return newsletterUnsubscribeAction(request, dependencies);
}

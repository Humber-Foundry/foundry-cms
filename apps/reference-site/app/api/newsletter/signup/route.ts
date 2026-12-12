import {
  newsletterSignupResponse,
  newsletterSignupStatusResponse,
  type NewsletterSignupEndpointDependencies,
} from "../../../../src/newsletter-signup-endpoint";
import {
  loadNewsletterSignupApplication,
  loadNewsletterSignupEnvironment,
} from "../../../../src/newsletter-signup-runtime";

/**
 * A deployed Worker answers this route in `custom-worker.ts`, before OpenNext
 * (#285). This file answers it under `next dev`, with the same code. The rules
 * the route applies are described in `src/newsletter-signup-endpoint.ts`.
 */
const dependencies: NewsletterSignupEndpointDependencies = {
  loadEnvironment: loadNewsletterSignupEnvironment,
  loadApplication: loadNewsletterSignupApplication,
};

/** Tells the public form whether signup works, and nothing else. */
export async function GET() {
  return newsletterSignupStatusResponse(dependencies);
}

export async function POST(request: Request) {
  return newsletterSignupResponse(request, dependencies);
}

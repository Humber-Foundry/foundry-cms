import "server-only";

import { getCloudflareContext } from "@opennextjs/cloudflare";
import type { AcceptPublicFormCommand } from "@humber-foundry/application";

import {
  acceptPublicFormSubmissionFromBindings,
  publicFormStatusFromBindings,
  type PublicFormEnvironment,
} from "./public-form-intake";
import {
  publicFormPublicStatus,
  type PublicFormPublicStatus,
} from "./public-form-public-status";

/**
 * Public form intake inside Next.js. It reads the Cloudflare bindings through
 * OpenNext and hands them to `public-form-intake.ts`.
 */

async function loadEnvironment(): Promise<PublicFormEnvironment> {
  const { env } = await getCloudflareContext({ async: true });
  return env as PublicFormEnvironment;
}

export async function readPublicFormStatus(
  formId: string,
): Promise<PublicFormPublicStatus> {
  let environment: PublicFormEnvironment;
  try {
    environment = await loadEnvironment();
  } catch {
    return publicFormPublicStatus(undefined, {});
  }
  return publicFormStatusFromBindings(environment, formId);
}

export async function acceptPublicFormSubmission(
  command: AcceptPublicFormCommand,
) {
  return acceptPublicFormSubmissionFromBindings(await loadEnvironment(), command);
}

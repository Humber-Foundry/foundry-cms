import {
  PublicFormConflictError,
  publicFormMaximumBodySize,
  PublicFormRejectedError,
  PublicFormUnavailableError,
  type AcceptPublicFormCommand,
} from "@humber-foundry/application";

import type { PublicFormPublicStatus } from "./public-form-public-status";

/**
 * This module has no `server-only` marker, because that marker throws outside
 * a Next.js server component. The Worker entry reaches this module through
 * `public-worker-routes.ts`.
 *
 * Importers: `public-worker-routes.ts` and the Next.js route file.
 * No browser code imports it.
 */

/**
 * The public form route, `/api/forms/<formId>/submissions`.
 *
 * The Worker entry and the Next.js route file both run this code. See
 * `public-worker-routes.ts`. Each caller passes in how it reads the form status
 * and how it accepts a submission.
 */
export type PublicFormEndpointDependencies = Readonly<{
  readStatus(formId: string): Promise<PublicFormPublicStatus>;
  accept(
    command: AcceptPublicFormCommand,
  ): Promise<Readonly<{ receiptId: string }>>;
}>;

const envelopeKeys = [
  "schemaVersion",
  "submissionId",
  "fields",
  "turnstileToken",
  "honeypot",
  "startedAt",
] as const;

type PublicFormEnvelope = Readonly<{
  schemaVersion: string;
  submissionId: string;
  fields: Readonly<Record<string, unknown>>;
  turnstileToken: string;
  honeypot: string;
  startedAt: string;
}>;

function isPublicFormEnvelope(value: unknown): value is PublicFormEnvelope {
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    Object.keys(value).length !== envelopeKeys.length ||
    envelopeKeys.some((key) => !(key in value))
  ) {
    return false;
  }
  const envelope = value as Record<string, unknown>;
  return (
    typeof envelope.schemaVersion === "string" &&
    typeof envelope.submissionId === "string" &&
    typeof envelope.fields === "object" &&
    envelope.fields !== null &&
    !Array.isArray(envelope.fields) &&
    typeof envelope.turnstileToken === "string" &&
    typeof envelope.honeypot === "string" &&
    typeof envelope.startedAt === "string"
  );
}

async function readBoundedJson(
  request: Request,
): Promise<{ value: unknown; bodySize: number }> {
  if (
    !request.headers
      .get("content-type")
      ?.toLowerCase()
      .startsWith("application/json")
  ) {
    throw new PublicFormRejectedError();
  }
  const declaredLength = request.headers.get("content-length");
  if (
    declaredLength !== null &&
    (!/^\d+$/u.test(declaredLength) ||
      Number(declaredLength) > publicFormMaximumBodySize)
  ) {
    throw new PublicFormRejectedError();
  }
  if (request.body === null) {
    throw new PublicFormRejectedError();
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let bodySize = 0;
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) {
      break;
    }
    bodySize += chunk.value.byteLength;
    if (bodySize > publicFormMaximumBodySize) {
      await reader.cancel();
      throw new PublicFormRejectedError();
    }
    chunks.push(chunk.value);
  }
  const bytes = new Uint8Array(bodySize);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return {
      value: JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)),
      bodySize,
    };
  } catch {
    throw new PublicFormRejectedError();
  }
}

function publicError(
  error: string,
  status: number,
  retryable: boolean,
): Response {
  const headers = { "cache-control": "no-store" };
  return Response.json(
    retryable ? { error, retryable: true } : { error },
    { status, headers },
  );
}

/**
 * Tells a form block on the site whether this form can take a message, and
 * nothing else. It reads no body and needs no caller identity.
 */
export async function publicFormStatusResponse(
  formId: string,
  dependencies: PublicFormEndpointDependencies,
): Promise<Response> {
  return Response.json(await dependencies.readStatus(formId), {
    status: 200,
    headers: { "cache-control": "no-store", "referrer-policy": "no-referrer" },
  });
}

export async function publicFormSubmissionResponse(
  request: Request,
  formId: string,
  dependencies: PublicFormEndpointDependencies,
): Promise<Response> {
  try {
    const { value, bodySize } = await readBoundedJson(request);
    if (!isPublicFormEnvelope(value)) {
      throw new PublicFormRejectedError();
    }
    const result = await dependencies.accept({
      formId,
      ...value,
      origin: request.headers.get("origin") ?? "",
      bodySize,
      abuseKey: `${formId}:${request.headers.get("cf-connecting-ip") ?? "unknown"}`,
    });
    return Response.json(
      { receiptId: result.receiptId },
      { status: 201, headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    if (error instanceof PublicFormRejectedError) {
      return publicError("submission_rejected", 400, false);
    }
    if (error instanceof PublicFormConflictError) {
      return publicError("submission_identity_conflict", 409, false);
    }
    if (error instanceof PublicFormUnavailableError) {
      return publicError(
        "temporarily_unavailable",
        error.code === "rate_limited" ? 429 : 503,
        true,
      );
    }
    return publicError("temporarily_unavailable", 503, true);
  }
}

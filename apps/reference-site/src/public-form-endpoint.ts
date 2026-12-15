import {
  PublicFormConflictError,
  publicFormMaximumBodySize,
  PublicFormRejectedError,
  PublicFormUnavailableError,
  type AcceptPublicFormCommand,
} from "@humber-foundry/application";

import type { PublicFormPublicStatus } from "./public-form-public-status";

/**
 * The public form route, `/api/forms/<formId>/submissions`.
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

/** How the caller reads the form status and accepts a submission. */
export type PublicFormEndpointDependencies = Readonly<{
  readStatus(formId: string): Promise<PublicFormPublicStatus>;
  accept(
    command: AcceptPublicFormCommand,
  ): Promise<Readonly<{ receiptId: string }>>;
  /** The site languages. A message may name only one of these. */
  siteLanguages: ReadonlyArray<string>;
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
  /** The language of the page the form is on. */
  language?: string;
}>;

/**
 * Whether a request body is an envelope this route takes.
 *
 * `language` is optional. A page cached from before page languages sends the
 * old keys only, and its message is stored with no language. When `language`
 * is there, it must name a site language.
 */
function isPublicFormEnvelope(
  value: unknown,
  siteLanguages: ReadonlyArray<string>,
): value is PublicFormEnvelope {
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    envelopeKeys.some((key) => !(key in value))
  ) {
    return false;
  }
  const hasLanguage = "language" in value;
  if (
    Object.keys(value).length !==
    envelopeKeys.length + (hasLanguage ? 1 : 0)
  ) {
    return false;
  }
  const envelope = value as Record<string, unknown>;
  return (
    (!hasLanguage ||
      (typeof envelope.language === "string" &&
        siteLanguages.includes(envelope.language))) &&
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
    if (!isPublicFormEnvelope(value, dependencies.siteLanguages)) {
      throw new PublicFormRejectedError();
    }
    const { language, ...envelope } = value;
    const result = await dependencies.accept({
      formId,
      ...envelope,
      // No language means "not known". The key is left out, so the message
      // is stored with none and its request hash stays as it was.
      ...(language === undefined ? {} : { pageLanguage: language }),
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

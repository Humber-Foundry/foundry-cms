import {
  contentPublicationHasUnresolvedGitOutcome,
  contentPublicationStatuses,
  type ContentPublicationHistoryEntry,
} from "@humber-foundry/application";

/**
 * The sentence the publications route sends when only the Owner may make
 * this change to the site languages (#376), or `null` for any other answer.
 */
export function ownerOnlyRefusal(body: unknown): string | null {
  if (
    typeof body === "object" &&
    body !== null &&
    "error" in body &&
    body.error === "language_settings_owner_only" &&
    "message" in body &&
    typeof body.message === "string"
  ) {
    return body.message;
  }
  return null;
}

/**
 * The sentence the publication routes send when the draft uses one section id
 * more than once (#434), or `null` for any other answer. It names the id and
 * every page that holds it (ADR-0072).
 */
export function repeatedSectionIdRefusal(body: unknown): string | null {
  if (
    typeof body === "object" &&
    body !== null &&
    "error" in body &&
    body.error === "site_section_id_repeated" &&
    "message" in body &&
    typeof body.message === "string"
  ) {
    return body.message;
  }
  return null;
}

/** A plain sentence for the owner, and the technical detail behind it. */
export type OwnerMessageWithDetail = Readonly<{
  message: string;
  technicalDetail: string;
}>;

/**
 * What the owner sees when the publications route refuses a publish because
 * the check before the claim found no release marker on the live site
 * (#386), or `null` for any other answer. A site gets its release marker from
 * a normal build, so the message says to wait for the next one. The code
 * stays in `technicalDetail`, which the dashboard keeps behind "Technical
 * details" (ADR-0046 section 2).
 */
export function releaseMarkerRefusal(
  body: unknown,
): OwnerMessageWithDetail | null {
  if (
    typeof body === "object" &&
    body !== null &&
    "error" in body &&
    body.error === "release_marker_unavailable"
  ) {
    return {
      message:
        "This site's current build is not ready for publishing yet. Publishing will work after the next normal build finishes.",
      technicalDetail:
        "The live site has no release marker: /.well-known/foundry-release.json did not answer with a release (release_marker_unavailable). Nothing was published.",
    };
  }
  return null;
}

export type ContentPublicationAttempt = Readonly<{
  body: string;
  idempotencyKey: string;
}>;

export function contentPublicationHistoryRefreshKey(
  publication: Readonly<{
    id: string;
    status: string;
    updatedAt: string;
  }> | null,
) {
  return publication === null
    ? ""
    : `${publication.id}:${publication.status}:${publication.updatedAt}`;
}

type Fetcher = typeof fetch;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isStringOrNull(value: unknown): value is string | null {
  return typeof value === "string" || value === null;
}

function hasStringFields(
  value: Record<string, unknown>,
  fields: ReadonlyArray<string>,
) {
  return fields.every((field) => typeof value[field] === "string");
}

function isPublicationStatus(
  value: unknown,
): value is ContentPublicationHistoryEntry["publication"]["status"] {
  return (
    typeof value === "string" &&
    contentPublicationStatuses.some((status) => status === value)
  );
}

/**
 * One publication attempt as the history read sends it. Next to each stored
 * time, the server writes that time as text in the site's time zone. The
 * history view shows the text and does not work the time out again (#390).
 */
export type PublicationHistoryRow = Omit<
  ContentPublicationHistoryEntry,
  "events"
> &
  Readonly<{
    requestedAtText: string;
    events: ReadonlyArray<
      ContentPublicationHistoryEntry["events"][number] &
        Readonly<{ occurredAtText: string }>
    >;
  }>;

function isPublicationHistoryEntry(
  value: unknown,
): value is PublicationHistoryRow {
  if (
    !isRecord(value) ||
    !isRecord(value.publication) ||
    typeof value.requestedAtText !== "string"
  ) {
    return false;
  }
  const publication = value.publication;
  if (
    !hasStringFields(publication, [
      "id",
      "workspaceId",
      "approvalId",
      "fingerprint",
      "idempotencyKey",
      "requestedBy",
      "expectedHead",
      "requestedAt",
      "updatedAt",
    ]) ||
    !Number.isSafeInteger(publication.revision) ||
    !Array.isArray(publication.contributors) ||
    !publication.contributors.every(
      (contributor) => typeof contributor === "string",
    ) ||
    !isPublicationStatus(publication.status) ||
    ![
      publication.commitSha,
      publication.deploymentId,
      publication.deploymentRequestedAt,
      publication.detail,
      publication.leaseToken,
      publication.leaseExpiresAt,
    ].every(isStringOrNull)
  ) {
    return false;
  }
  if (!isRecord(value.approval)) {
    return false;
  }
  const approval = value.approval;
  const fingerprint = approval.fingerprint;
  if (!isRecord(fingerprint)) {
    return false;
  }
  if (
    !hasStringFields(approval, [
      "id",
      "workspaceId",
      "approvedBy",
      "approvedAt",
    ]) ||
    !Number.isSafeInteger(approval.revision) ||
    !isStringOrNull(approval.invalidatedAt) ||
    !hasStringFields(fingerprint, [
      "value",
      "channel",
      "channelConfigurationHash",
      "contentHash",
      "designHash",
      "schemaVersion",
      "rendererVersion",
      "productionBase",
      "artifactHash",
      "serializationVersion",
    ]) ||
    !Array.isArray(value.events)
  ) {
    return false;
  }
  return value.events.every(
    (event) =>
      isRecord(event) &&
      isPublicationStatus(event.status) &&
      isStringOrNull(event.detail) &&
      isStringOrNull(event.commitSha) &&
      isStringOrNull(event.deploymentId) &&
      hasStringFields(event, [
        "approvalFingerprint",
        "occurredAt",
        "occurredAtText",
      ]),
  );
}

export function contentPublicationCanRetry(publication: {
  status: string;
  detail: string | null;
  commitSha: string | null;
}) {
  return (
    publication.status === "failed" &&
    (publication.commitSha !== null ||
      contentPublicationHasUnresolvedGitOutcome(publication))
  );
}

export function contentPublicationPollDelay(attempt: number) {
  const boundedAttempt = Math.min(
    Math.max(0, Number.isSafeInteger(attempt) ? attempt : 0),
    4,
  );
  return Math.min(2_500 * 2 ** boundedAttempt, 30_000);
}

async function send(
  attempt: ContentPublicationAttempt,
  mutationToken: string,
  fetcher: Fetcher,
) {
  const response = await fetcher("/api/foundry-cms/publications", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "idempotency-key": attempt.idempotencyKey,
      "x-foundry-csrf": mutationToken,
    },
    body: attempt.body,
  });
  return { response, body: (await response.json()) as unknown };
}

export async function sendContentPublicationAttempt({
  attempt,
  mutationToken,
  fetcher = fetch,
}: {
  attempt: ContentPublicationAttempt;
  mutationToken: string;
  fetcher?: Fetcher;
}) {
  let result = await send(attempt, mutationToken, fetcher);
  if (
    result.response.status !== 403 ||
    typeof result.body !== "object" ||
    result.body === null ||
    !("error" in result.body) ||
    result.body.error !== "request_check_failed"
  ) {
    return { ...result, mutationToken };
  }
  const refresh = await fetcher("/api/foundry-cms/revisions", {
    cache: "no-store",
  });
  const refreshed: unknown = await refresh.json();
  if (
    !refresh.ok ||
    typeof refreshed !== "object" ||
    refreshed === null ||
    !("mutationToken" in refreshed) ||
    typeof refreshed.mutationToken !== "string"
  ) {
    throw new Error("content_publication_token_refresh_failed");
  }
  result = await send(attempt, refreshed.mutationToken, fetcher);
  return { ...result, mutationToken: refreshed.mutationToken };
}

export async function loadContentPublication({
  workspaceId,
  publicationId,
  fetcher = fetch,
}: {
  workspaceId: string;
  publicationId?: string;
  fetcher?: Fetcher;
}) {
  const query = new URLSearchParams({ workspaceId });
  if (publicationId !== undefined) {
    query.set("publicationId", publicationId);
  }
  const response = await fetcher(
    `/api/foundry-cms/publications?${query.toString()}`,
    { cache: "no-store" },
  );
  if (!response.ok) {
    throw new Error("content_publication_refresh_failed");
  }
  return (await response.json()) as unknown;
}

export async function loadContentPublicationHistory({
  fetcher = fetch,
}: {
  fetcher?: Fetcher;
} = {}) {
  const response = await fetcher(
    "/api/foundry-cms/publications?view=history",
    { cache: "no-store" },
  );
  if (!response.ok) {
    throw new Error("content_publication_history_failed");
  }
  const result: unknown = await response.json();
  if (
    !isRecord(result) ||
    !Array.isArray(result.history) ||
    !result.history.every(isPublicationHistoryEntry)
  ) {
    throw new Error("content_publication_history_invalid");
  }
  return {
    history: result.history,
  } satisfies {
    history: ReadonlyArray<PublicationHistoryRow>;
  };
}

export function restoreContentPublication({
  publicationId,
  mutationToken,
  idempotencyKey,
  fetcher = fetch,
}: {
  publicationId: string;
  mutationToken: string;
  idempotencyKey: string;
  fetcher?: Fetcher;
}) {
  return sendContentPublicationAttempt({
    attempt: {
      body: JSON.stringify({
        operation: "restore",
        sourcePublicationId: publicationId,
      }),
      idempotencyKey,
    },
    mutationToken,
    fetcher,
  });
}

export function refreshContentPublication({
  workspaceId,
  publicationId,
  mutationToken,
  fetcher = fetch,
}: {
  workspaceId: string;
  publicationId: string;
  mutationToken: string;
  fetcher?: Fetcher;
}) {
  return sendContentPublicationAttempt({
    attempt: {
      body: JSON.stringify({
        operation: "refresh",
        workspaceId,
        publicationId,
      }),
      idempotencyKey: crypto.randomUUID(),
    },
    mutationToken,
    fetcher,
  });
}

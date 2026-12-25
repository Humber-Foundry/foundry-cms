import { isRepeatedSectionIdSentence } from "@humber-foundry/site-definition";

export type ContentRevisionAttempt = Readonly<{
  body: string;
  idempotencyKey: string;
}>;

type Fetcher = typeof fetch;

async function send(
  url: string,
  attempt: ContentRevisionAttempt,
  mutationToken: string,
  fetcher: Fetcher,
) {
  const response = await fetcher(url, {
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

/**
 * Sends one mutation attempt to a `/api/foundry-cms/*` route, and retries
 * it once with a fresh mutation token if the first attempt is rejected for
 * a stale token. Every human-mutation route under `/api/foundry-cms` reads
 * the same per-identity token, so refreshing it through the revisions route
 * is correct even when `url` points elsewhere.
 */
export async function sendHumanMutationAttempt({
  url,
  attempt,
  mutationToken,
  fetcher = fetch,
}: {
  url: string;
  attempt: ContentRevisionAttempt;
  mutationToken: string;
  fetcher?: Fetcher;
}) {
  let result = await send(url, attempt, mutationToken, fetcher);
  const { response, body } = result;
  if (
    response.status !== 403 ||
    typeof body !== "object" ||
    body === null ||
    !("error" in body) ||
    body.error !== "request_check_failed"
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
    throw new Error("content_revision_token_refresh_failed");
  }
  mutationToken = refreshed.mutationToken;
  result = await send(url, attempt, mutationToken, fetcher);
  return { ...result, mutationToken };
}

export async function sendContentRevisionAttempt({
  attempt,
  mutationToken,
  fetcher = fetch,
}: {
  attempt: ContentRevisionAttempt;
  mutationToken: string;
  fetcher?: Fetcher;
}) {
  return sendHumanMutationAttempt({
    url: "/api/foundry-cms/revisions",
    attempt,
    mutationToken,
    fetcher,
  });
}

/**
 * What the editor says when a save is refused field by field. A repeated
 * section id refusal names no field the editor can highlight, so its
 * sentence, which names the id and the pages (ADR-0072), is the message.
 * A refusal of the whole draft (`draft`) names no field either, so its
 * sentence is the message too (#525). Any other refusal is shown beside its
 * field.
 */
export function saveRefusalMessage(
  fields: Readonly<Record<string, string>>,
): string {
  return (
    Object.values(fields).find(isRepeatedSectionIdSentence) ??
    (typeof fields.draft === "string" ? fields.draft : undefined) ??
    "Review the highlighted fields."
  );
}

/** One sentence for a refusal that names no single box. */
export function revisionRefusalSentence(
  status: number,
  body: Record<string, unknown> | null,
): string {
  const reason = typeof body?.error === "string" ? body.error : "";
  if (status === 409 && reason === "revision_conflict") {
    return "This draft changed somewhere else — maybe in another tab. Reload this page before trying again.";
  }
  if (status === 409 && reason === "revision_stale") {
    return "This draft is behind your live site. Reload this page to start from the latest.";
  }
  if (status === 409) {
    return "That change was already sent with different details. Reload this page and try again.";
  }
  if (status === 403) {
    return "We could not check that request. Reload this page and try again.";
  }
  return "That did not work. Reload this page and try again.";
}

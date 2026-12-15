"use client";

import { useEffect, useRef, useState } from "react";

import type {
  ContentPublication,
  ContentPublicationHistoryEntry,
  ContentPublicationStatus,
} from "@humber-foundry/application";

import {
  loadContentPublicationHistory,
  ownerOnlyRefusal,
  restoreContentPublication,
} from "../src/content-publication-client";
import { HelpTip } from "./help-tip";

export type PublicationRecord = ContentPublication;

/**
 * The publish pipeline in the owner's words. The stages are real — request,
 * commit, build, deploy, live check — but the owner only needs to know
 * whether it is still working, finished, or stopped.
 */
export const publicationLabels: Readonly<
  Record<ContentPublicationStatus, string>
> = {
  requested: "Publishing…",
  committed: "Publishing — your changes are recorded",
  building: "Publishing — the site is being rebuilt",
  deployed: "Almost done — checking the live site",
  "verified-live": "Live — your site is up to date",
  blocked: "Publishing stopped before anything went live",
  failed: "Publishing failed — check the live site before trying again",
  unknown: "Checking what happened to the last publish…",
};

export function PublicationHistory({
  mutationToken,
  onMutationToken,
  onMessage,
  refreshKey,
}: {
  mutationToken: string;
  onMutationToken(value: string): void;
  onMessage(value: string): void;
  refreshKey: string;
}) {
  const [history, setHistory] = useState<
    ReadonlyArray<ContentPublicationHistoryEntry>
  >([]);
  const [historyState, setHistoryState] = useState<
    "loading" | "loaded" | "unavailable"
  >("loading");
  const [restoringPublicationId, setRestoringPublicationId] =
    useState<string | null>(null);
  const restoreAttempts = useRef(new Map<string, string>());

  useEffect(() => {
    let cancelled = false;
    setHistoryState("loading");
    void loadContentPublicationHistory()
      .then((result) => {
        if (!cancelled) {
          setHistory(result.history);
          setHistoryState("loaded");
        }
      })
      .catch(() => {
        if (!cancelled) {
          setHistoryState("unavailable");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [refreshKey]);

  async function restorePublishedVersion(publicationId: string) {
    setRestoringPublicationId(publicationId);
    try {
      let idempotencyKey = restoreAttempts.current.get(publicationId);
      if (idempotencyKey === undefined) {
        idempotencyKey = crypto.randomUUID();
        restoreAttempts.current.set(publicationId, idempotencyKey);
      }
      const result = await restoreContentPublication({
        publicationId,
        mutationToken,
        idempotencyKey,
      });
      onMutationToken(result.mutationToken);
      const refusal = ownerOnlyRefusal(result.body);
      if (refusal !== null) {
        // Only the Owner may restore a version with other site languages
        // (#376).
        restoreAttempts.current.delete(publicationId);
        onMessage(refusal);
        setRestoringPublicationId(null);
        return;
      }
      if (!result.response.ok) {
        restoreAttempts.current.delete(publicationId);
        throw new Error("content_publication_restore_failed");
      }
      if (
        typeof result.body !== "object" ||
        result.body === null ||
        !("draft" in result.body) ||
        typeof result.body.draft !== "object" ||
        result.body.draft === null ||
        !("workspaceId" in result.body.draft) ||
        typeof result.body.draft.workspaceId !== "string"
      ) {
        throw new Error("content_publication_restore_failed");
      }
      const query = new URLSearchParams({
        workspace: result.body.draft.workspaceId,
      });
      // The restored draft opens where the owner already is.
      window.location.assign(
        `${window.location.pathname}?${query.toString()}`,
      );
    } catch {
      onMessage(
        "That published version could not be restored safely. No live content was changed.",
      );
      setRestoringPublicationId(null);
    }
  }

  return (
    <section
      className="publication-history"
      aria-labelledby="publication-history-heading"
    >
      <div>
        <h3 id="publication-history-heading">
          Published history
          <HelpTip label="What do these technical records mean?">
            These are technical records of each publish, kept for support and
            developers. Revision is which saved version of your content was
            published. Commit is where the change was saved in the site's
            history. Content and Approval prove exactly which draft was
            approved. Build is the site rebuild that made it live. You do not
            need any of them for ordinary publishing.
          </HelpTip>
        </h3>
        <p>
          Every publish is recorded here, with its build evidence. Restoring
          an older published version creates a new draft — nothing goes live
          until you publish it.
        </p>
      </div>
      {historyState === "loading" ? (
        <p>Loading publication history…</p>
      ) : historyState === "unavailable" ? (
        <p>
          Publication history is temporarily unavailable. No release
          evidence has been discarded.
        </p>
      ) : history.length === 0 ? (
        <p>No publication attempts are recorded yet.</p>
      ) : (
        <ol>
          {history.map((entry) => (
            <li key={entry.publication.id}>
              <div>
                <strong>
                  {publicationLabels[entry.publication.status]}
                </strong>
                <span>
                  Revision {entry.publication.revision ?? "—"} ·{" "}
                  {entry.publication.requestedAt ?? "Time unavailable"}
                </span>
              </div>
              <dl>
                <div>
                  <dt>Commit</dt>
                  <dd>
                    <code>
                      {entry.publication.commitSha ?? "Not created"}
                    </code>
                  </dd>
                </div>
                <div>
                  <dt>Content</dt>
                  <dd>
                    <code>{entry.approval.fingerprint.contentHash}</code>
                  </dd>
                </div>
                <div>
                  <dt>Build</dt>
                  <dd>
                    <code>
                      {entry.publication.deploymentId ?? "Not requested"}
                    </code>
                  </dd>
                </div>
              </dl>
              <ol aria-label="Release evidence">
                {entry.events.map((event, index) => (
                  <li key={`${event.occurredAt}:${event.status}:${index}`}>
                    {publicationLabels[event.status]} · {event.occurredAt}
                    {event.detail === null ? "" : ` · ${event.detail}`}
                    <span>
                      Commit {event.commitSha ?? "—"} · Build{" "}
                      {event.deploymentId ?? "—"} · Approval{" "}
                      {event.approvalFingerprint}
                    </span>
                  </li>
                ))}
              </ol>
              {entry.publication.status === "verified-live" ? (
                <button
                  type="button"
                  className="copy-button"
                  disabled={restoringPublicationId !== null}
                  onClick={() =>
                    void restorePublishedVersion(entry.publication.id)
                  }
                >
                  {restoringPublicationId === entry.publication.id
                    ? "Restoring…"
                    : "Restore as new draft"}
                </button>
              ) : null}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

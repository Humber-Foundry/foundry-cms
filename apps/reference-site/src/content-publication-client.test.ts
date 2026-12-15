import { describe, expect, it, vi } from "vitest";

import {
  contentPublicationCanRetry,
  contentPublicationHistoryRefreshKey,
  contentPublicationPollDelay,
  loadContentPublication,
  loadContentPublicationHistory,
  ownerOnlyRefusal,
  repeatedSectionIdRefusal,
  releaseMarkerRefusal,
  refreshContentPublication,
  restoreContentPublication,
  sendContentPublicationAttempt,
} from "./content-publication-client";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("content publication client", () => {
  it.each([
    ["recorded commit", "c".repeat(40), null],
    [
      "retained candidate",
      null,
      `git_reference_not_advanced:${"c".repeat(40)}`,
    ],
    [
      "ambiguous retained candidate",
      null,
      `git_reference_result_unknown:${"c".repeat(40)}`,
    ],
  ])("offers an exact deployment retry for a %s", (_label, commitSha, detail) => {
    expect(
      contentPublicationCanRetry({
        status: "failed",
        commitSha,
        detail,
      }),
    ).toBe(true);
  });

  it("does not offer a retry without exact commit evidence", () => {
    expect(
      contentPublicationCanRetry({
        status: "failed",
        commitSha: null,
        detail: "deployment_retry_timeout",
      }),
    ).toBe(false);
  });

  it("backs active publication polling off to a bounded interval", () => {
    expect(
      [0, 1, 2, 3, 4, 20].map(contentPublicationPollDelay),
    ).toEqual([2_500, 5_000, 10_000, 20_000, 30_000, 30_000]);
  });

  it("refreshes history when publication evidence changes without a status change", () => {
    const publication = {
      id: "publish_evidence",
      status: "building",
      updatedAt: "2026-07-27T10:01:00.000Z",
    } as const;

    expect(
      contentPublicationHistoryRefreshKey({
        ...publication,
        updatedAt: "2026-07-27T10:02:00.000Z",
      }),
    ).not.toBe(contentPublicationHistoryRefreshKey(publication));
  });

  it("retries the exact mutation once with a refreshed human token", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json({ error: "request_check_failed" }, 403))
      .mockResolvedValueOnce(json({ mutationToken: "fresh-token" }))
      .mockResolvedValueOnce(json({ approval: { id: "approval" } }, 201));
    const attempt = {
      body: JSON.stringify({ operation: "approve" }),
      idempotencyKey: "approve-client-0001",
    };

    await expect(
      sendContentPublicationAttempt({
        attempt,
        mutationToken: "stale-token",
        fetcher,
      }),
    ).resolves.toEqual({
      response: expect.objectContaining({ status: 201 }),
      body: { approval: { id: "approval" } },
      mutationToken: "fresh-token",
    });
    expect(fetcher.mock.calls[0]![1]).toEqual(
      expect.objectContaining({
        body: attempt.body,
        headers: expect.objectContaining({
          "idempotency-key": attempt.idempotencyKey,
          "x-foundry-csrf": "stale-token",
        }),
      }),
    );
    expect(fetcher.mock.calls[2]![1]).toEqual(
      expect.objectContaining({
        body: attempt.body,
        headers: expect.objectContaining({
          "idempotency-key": attempt.idempotencyKey,
          "x-foundry-csrf": "fresh-token",
        }),
      }),
    );
  });

  it("refreshes one explicit publication without cache", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(json({ publication: { status: "building" } }));

    await loadContentPublication({
      workspaceId: "workspace_publish",
      publicationId: "publish_123",
      fetcher,
    });

    expect(fetcher).toHaveBeenCalledWith(
      "/api/foundry-cms/publications?workspaceId=workspace_publish&publicationId=publish_123",
      { cache: "no-store" },
    );
  });

  it("loads the latest durable workspace publication after a dashboard reload", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(json({ publication: { status: "deployed" } }));

    await loadContentPublication({
      workspaceId: "workspace_publish",
      fetcher,
    });

    expect(fetcher).toHaveBeenCalledWith(
      "/api/foundry-cms/publications?workspaceId=workspace_publish",
      { cache: "no-store" },
    );
  });

  it("loads published history without a workspace-scoped query", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(json({ history: [] }));

    await expect(
      loadContentPublicationHistory({ fetcher }),
    ).resolves.toEqual({ history: [] });

    expect(fetcher).toHaveBeenCalledWith(
      "/api/foundry-cms/publications?view=history",
      { cache: "no-store" },
    );
  });

  it("rejects incomplete publication history evidence", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        json({ history: [{ publication: { status: "verified-live" } }] }),
      );

    await expect(
      loadContentPublicationHistory({ fetcher }),
    ).rejects.toThrow("content_publication_history_invalid");
  });

  it("restores a published version through the protected mutation path", async () => {
    const publicationId = `publish_${"2".repeat(32)}`;
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        json(
          {
            draft: {
              workspaceId: "workspace_restored",
              revision: 0,
              sourcePublicationId: publicationId,
            },
          },
          201,
        ),
      );

    await restoreContentPublication({
      publicationId,
      mutationToken: "mutation-token",
      idempotencyKey: "restore-client-history-1",
      fetcher,
    });

    expect(fetcher).toHaveBeenCalledWith(
      "/api/foundry-cms/publications",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          "idempotency-key": "restore-client-history-1",
          "x-foundry-csrf": "mutation-token",
        }),
        body: JSON.stringify({
          operation: "restore",
          sourcePublicationId: publicationId,
        }),
      }),
    );
  });

  it("refreshes durable status only through the protected mutation path", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        json({ publication: { status: "verified-live" } }),
      );

    await refreshContentPublication({
      workspaceId: "workspace_publish",
      publicationId: "publish_123",
      mutationToken: "mutation-token",
      fetcher,
    });

    expect(fetcher).toHaveBeenCalledWith(
      "/api/foundry-cms/publications",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          "x-foundry-csrf": "mutation-token",
        }),
        body: JSON.stringify({
          operation: "refresh",
          workspaceId: "workspace_publish",
          publicationId: "publish_123",
        }),
      }),
    );
  });
});

describe("ownerOnlyRefusal (#376)", () => {
  it("gives the route's sentence when only the Owner may change the site languages", () => {
    expect(
      ownerOnlyRefusal({
        error: "language_settings_owner_only",
        message: "Only the Owner can publish a change to the site languages.",
      }),
    ).toBe("Only the Owner can publish a change to the site languages.");
  });

  it("gives nothing for any other answer", () => {
    expect(ownerOnlyRefusal({ error: "approval_stale" })).toBeNull();
    expect(ownerOnlyRefusal(null)).toBeNull();
  });
});

describe("releaseMarkerRefusal (#386)", () => {
  it("tells the owner in plain words to wait for the first build, with the code kept for the technical details", () => {
    const refusal = releaseMarkerRefusal({
      error: "release_marker_unavailable",
    });

    expect(refusal).toEqual({
      message:
        "This site's current build is not ready for publishing yet. Publishing will work after the next normal build finishes.",
      technicalDetail: expect.stringContaining("release_marker_unavailable"),
    });
    expect(refusal!.message).not.toMatch(/release|marker|_|503/iu);
  });

  it("gives nothing for any other answer", () => {
    expect(releaseMarkerRefusal({ error: "approval_stale" })).toBeNull();
    expect(releaseMarkerRefusal(null)).toBeNull();
  });
});

describe("repeatedSectionIdRefusal (#434)", () => {
  it("gives the route's sentence when the draft repeats a section id", () => {
    const sentence =
      'Section id section_hero is on the home page and page "About" (/about). Remove one of these sections, then save again.';
    expect(
      repeatedSectionIdRefusal({
        error: "site_section_id_repeated",
        path: "section_hero",
        message: sentence,
      }),
    ).toBe(sentence);
  });

  it("gives nothing for any other answer", () => {
    expect(
      repeatedSectionIdRefusal({ error: "site_field_path_duplicate", path: "x" }),
    ).toBeNull();
    expect(repeatedSectionIdRefusal(null)).toBeNull();
  });
});

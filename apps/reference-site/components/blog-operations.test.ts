import { describe, expect, it, vi } from "vitest";

import type { BlogPostOperationalSummary } from "@humber-foundry/application";
import {
  createBlogPostId,
  type BlogPost,
  type BlogPostId,
} from "@humber-foundry/site-definition";

import {
  blogHasPendingSitePublish,
  blogPostExecutionFailureNote,
  blogPostLifecycleAction,
  blogPostScheduleStanding,
  confirmArchiveWithdrawal,
  declineScheduleRequestCommand,
  formatLocalScheduleTime,
  openArchiveWithdrawalPreview,
  pendingScheduleRequestNote,
  refusedSaveSentence,
  withUnsavedTextNote,
} from "./blog-operations";
import * as blogOperations from "./blog-operations";

describe("blog post lifecycle controls", () => {
  const postId = createBlogPostId(
    "00000000-0000-4000-8000-00000000000f",
  );
  const verified = new Set<BlogPostId>([postId]);
  const absent = new Set<BlogPostId>();

  function post(targetVisibility: BlogPost["targetVisibility"]) {
    return { id: postId, targetVisibility };
  }

  it("offers unpublish only for a post verified public", () => {
    expect(blogPostLifecycleAction(post("public"), verified)).toBe(
      "unpublish_blog_post",
    );
    expect(blogPostLifecycleAction(post("public"), absent)).toBeNull();
  });

  it("offers republish only after public absence is verified", () => {
    expect(blogPostLifecycleAction(post("unpublished"), absent)).toBe(
      "republish_blog_post",
    );
    expect(
      blogPostLifecycleAction(post("unpublished"), verified),
    ).toBeNull();
  });
});

describe("blog site-publish nudge", () => {
  const postId = createBlogPostId(
    "00000000-0000-4000-8000-00000000000a",
  );

  it("is pending when a public post has not been verified live", () => {
    expect(
      blogHasPendingSitePublish(
        [{ id: postId, targetVisibility: "public" }],
        new Set(),
      ),
    ).toBe(true);
  });

  it("is not pending once every post matches its verified state", () => {
    expect(
      blogHasPendingSitePublish(
        [{ id: postId, targetVisibility: "public" }],
        new Set([postId]),
      ),
    ).toBe(false);
  });
});

describe("blog schedule standing", () => {
  const postId = createBlogPostId(
    "00000000-0000-4000-8000-00000000000b",
  );

  function summary(
    overrides: Partial<BlogPostOperationalSummary>,
  ): BlogPostOperationalSummary {
    return {
      siteId: "site_test",
      postId,
      workspaceId: "workspace_test" as BlogPostOperationalSummary["workspaceId"],
      contentRevision: 1,
      postRevision: 1,
      postRevisionId: "revision-1",
      collectionState: "active",
      workflowState: "editing",
      liveRevisionId: null,
      version: 1,
      archiveRequestId: null,
      activeSchedule: null,
      latestExecution: null,
      pendingScheduleProposal: null,
      ...overrides,
    };
  }

  it("is eligible to schedule regardless of the cached workflow state", () => {
    // Whether a preview has actually been inspected this session is a
    // session fact the component tracks itself (`previewedRevision`), not
    // something this summary-only function can see — it only rules out a
    // post that is archived or already scheduled.
    expect(blogPostScheduleStanding(summary({ workflowState: "editing" })))
      .toEqual({ line: null, canSchedule: true });
    expect(blogPostScheduleStanding(summary({ workflowState: "approved" })))
      .toEqual({ line: null, canSchedule: true });
  });

  it("shows the active schedule's local time instead of the schedule control", () => {
    const standing = blogPostScheduleStanding(
      summary({
        workflowState: "scheduled",
        activeSchedule: {
          id: "schedule-1",
          siteId: "site_test",
          postId,
          workspaceId: "workspace_test" as BlogPostOperationalSummary["workspaceId"],
          contentRevision: 1,
          postRevisionId: "revision-1",
          approvalId: "approval-1" as never,
          approvalFingerprint: "fingerprint",
          authorityPostRevisionId: "revision-1",
          authorityVersion: 1,
          localDateTime: "2026-11-01T01:30:00",
          ianaTimeZone: "America/Vancouver",
          utcOffsetChoice: "-07:00",
          executeAtUtc: "2026-11-01T08:30:00.000Z",
          timeZoneDatabaseVersion: "2026a",
          createdBy: "membership-owner" as never,
          activatedBy: "membership-owner" as never,
          activationAuditId: "audit-1",
          activatedAt: "2026-10-01T00:00:00.000Z",
          state: "active",
          detail: null,
        },
      }),
    );
    expect(standing.canSchedule).toBe(false);
    expect(standing.line).toContain(
      formatLocalScheduleTime("2026-11-01T01:30:00", "America/Vancouver"),
    );
  });

  it("returns no note for an archived post", () => {
    expect(
      blogPostScheduleStanding(summary({ collectionState: "archived" })),
    ).toEqual({ line: null, canSchedule: false });
  });

  it("returns no note when the post has no summary yet", () => {
    expect(blogPostScheduleStanding(undefined)).toEqual({
      line: null,
      canSchedule: false,
    });
  });
});

describe("blog execution failure note", () => {
  const postId = createBlogPostId(
    "00000000-0000-4000-8000-00000000000c",
  );

  function summary(
    overrides: Partial<BlogPostOperationalSummary>,
  ): BlogPostOperationalSummary {
    return {
      siteId: "site_test",
      postId,
      workspaceId: "workspace_test" as BlogPostOperationalSummary["workspaceId"],
      contentRevision: 1,
      postRevision: 1,
      postRevisionId: "revision-1",
      collectionState: "active",
      workflowState: "failed",
      liveRevisionId: null,
      version: 1,
      archiveRequestId: null,
      activeSchedule: null,
      latestExecution: null,
      pendingScheduleProposal: null,
      ...overrides,
    };
  }

  function execution(
    state: "failed" | "blocked" | "completed",
  ): NonNullable<BlogPostOperationalSummary["latestExecution"]> {
    return {
      executionId: "execution-1",
      scheduleId: "schedule-1",
      publicationIdempotencyKey: "key-1",
      scheduledInstant: "2026-11-01T08:30:00.000Z",
      attempt: 1,
      attemptActorId: "membership-owner",
      attemptRequestId: "request-1",
      leaseExpiresAt: "2026-11-01T08:35:00.000Z",
      state,
      detail: null,
      claimedAt: "2026-11-01T08:30:00.000Z",
      updatedAt: "2026-11-01T08:31:00.000Z",
    };
  }

  it("says the previous version remains live when a live post's update fails", () => {
    expect(
      blogPostExecutionFailureNote(
        summary({
          liveRevisionId: "revision-0",
          latestExecution: execution("failed"),
        }),
      ),
    ).toBe("Update failed; the previous version remains live.");
  });

  it("says the first publication is not live when a never-published post fails", () => {
    expect(
      blogPostExecutionFailureNote(
        summary({ liveRevisionId: null, latestExecution: execution("blocked") }),
      ),
    ).toBe("First publication failed; it is not live yet.");
  });

  it("is null when the latest execution has not failed", () => {
    expect(
      blogPostExecutionFailureNote(
        summary({ latestExecution: execution("completed") }),
      ),
    ).toBeNull();
  });

  it("is null when there is no summary yet", () => {
    expect(blogPostExecutionFailureNote(undefined)).toBeNull();
  });

});

describe("an app's pending schedule request", () => {
  const postId = createBlogPostId(
    "00000000-0000-4000-8000-00000000000d",
  );
  const proposal = {
    id: "proposal-1",
    localDateTime: "2026-10-01T09:00",
    ianaTimeZone: "America/Vancouver",
  } as const;

  it("says who asked, and when, in one sentence", () => {
    expect(pendingScheduleRequestNote("Draft Assistant", proposal)).toBe(
      `Draft Assistant asked to publish this at ${formatLocalScheduleTime(
        "2026-10-01T09:00",
        "America/Vancouver",
      )}.`,
    );
    expect(pendingScheduleRequestNote(null, proposal)).toMatch(/^An app asked/u);
  });

  it("builds the one decline command both Blog screens send", () => {
    expect(declineScheduleRequestCommand(postId, proposal)).toEqual({
      body: {
        operation: "decline_schedule_proposal",
        postId,
        proposalId: "proposal-1",
      },
      operation: "decline-blog-post-schedule-proposal",
    });
  });
});

function jsonBody(call: unknown[]): Record<string, unknown> {
  const init = call[1] as { body: string };
  return JSON.parse(init.body) as Record<string, unknown>;
}

describe("openArchiveWithdrawalPreview", () => {
  it("recovers access and opens the exact preview of the withdrawal revision", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({
          archiveRequestId: "archive-0001",
          withdrawal: { workspaceId: "workspace_withdrawal", revision: 3 },
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          previewUrl: "/__foundry/preview/workspace_withdrawal/3?capability=x",
        }),
      );

    const result = await openArchiveWithdrawalPreview({
      postId: "post-0001",
      archiveRequestId: "archive-0001",
      mutationToken: "csrf-token",
      fetcher,
    });

    expect(result).toEqual({
      outcome: "opened",
      withdrawal: { workspaceId: "workspace_withdrawal", revision: 3 },
      previewUrl: "/__foundry/preview/workspace_withdrawal/3?capability=x",
      mutationToken: "csrf-token",
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
    const [recoverUrl] = fetcher.mock.calls[0]!;
    expect(recoverUrl).toBe("/api/foundry-cms/blog-operations");
    expect(jsonBody(fetcher.mock.calls[0]!)).toMatchObject({
      operation: "recover_archive_withdrawal_access",
      postId: "post-0001",
      archiveRequestId: "archive-0001",
    });
    const [previewUrl] = fetcher.mock.calls[1]!;
    expect(previewUrl).toBe("/api/foundry-cms/revisions");
    expect(jsonBody(fetcher.mock.calls[1]!)).toMatchObject({
      operation: "open_preview",
      workspaceId: "workspace_withdrawal",
      revision: 3,
    });
  });

  it("reports a plain-words failure and never opens a preview when access cannot be recovered", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({ error: "human_authority_required" }, { status: 422 }),
      );

    const result = await openArchiveWithdrawalPreview({
      postId: "post-0001",
      archiveRequestId: "archive-0001",
      mutationToken: "csrf-token",
      fetcher,
    });

    expect(result).toEqual({
      outcome: "failed",
      message:
        "You do not have access to finish this. Ask an owner or editor to help.",
      mutationToken: "csrf-token",
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("reports a failure when the preview itself could not be opened", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({
          archiveRequestId: "archive-0001",
          withdrawal: { workspaceId: "workspace_withdrawal", revision: 3 },
        }),
      )
      .mockResolvedValueOnce(
        Response.json({ error: "preview_unavailable" }, { status: 409 }),
      );

    const result = await openArchiveWithdrawalPreview({
      postId: "post-0001",
      archiveRequestId: "archive-0001",
      mutationToken: "csrf-token",
      fetcher,
    });

    expect(result).toEqual({
      outcome: "failed",
      message: "The preview could not be opened. Try again.",
      mutationToken: "csrf-token",
    });
  });
});

describe("confirmArchiveWithdrawal", () => {
  const withdrawal = { workspaceId: "workspace_withdrawal", revision: 3 };

  it("confirms and continues using exactly the withdrawal location it is given, with no separate recover-access request", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ id: "approval-withdrawal-1" }))
      .mockResolvedValueOnce(
        Response.json({ archiveRequestId: "archive-0001" }, { status: 202 }),
      );

    const result = await confirmArchiveWithdrawal({
      postId: "post-0001",
      archiveRequestId: "archive-0001",
      withdrawal,
      mutationToken: "csrf-token",
      fetcher,
    });

    expect(result).toEqual({
      outcome: "continued",
      mutationToken: "csrf-token",
    });
    // Exactly the two steps that confirm and continue — no separate
    // recover-access request; the caller is responsible for only reaching
    // this function once a preview of `withdrawal` was already opened.
    expect(fetcher).toHaveBeenCalledTimes(2);
    const [approveUrl] = fetcher.mock.calls[0]!;
    expect(approveUrl).toBe("/api/foundry-cms/publications");
    expect(jsonBody(fetcher.mock.calls[0]!)).toMatchObject({
      operation: "approve",
      workspaceId: "workspace_withdrawal",
      revision: 3,
      previewConfirmed: true,
    });
    const [continueUrl] = fetcher.mock.calls[1]!;
    expect(continueUrl).toBe("/api/foundry-cms/blog-operations");
    expect(jsonBody(fetcher.mock.calls[1]!)).toMatchObject({
      operation: "continue_archive_withdrawal",
      postId: "post-0001",
      archiveRequestId: "archive-0001",
      withdrawalApprovalId: "approval-withdrawal-1",
    });
  });

  it("reports a failure and stops when the withdrawal cannot be confirmed", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json(
          { error: "preview_confirmation_required" },
          { status: 422 },
        ),
      );

    const result = await confirmArchiveWithdrawal({
      postId: "post-0001",
      archiveRequestId: "archive-0001",
      withdrawal,
      mutationToken: "csrf-token",
      fetcher,
    });

    expect(result).toEqual({
      outcome: "failed",
      message:
        "The site could not confirm this archive step. Refresh the page and try again.",
      mutationToken: "csrf-token",
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("reports the server's exact reason when continuing the withdrawal is rejected", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ id: "approval-withdrawal-1" }))
      .mockResolvedValueOnce(
        Response.json(
          { error: "archive_publication_mismatch" },
          { status: 422 },
        ),
      );

    const result = await confirmArchiveWithdrawal({
      postId: "post-0001",
      archiveRequestId: "archive-0001",
      withdrawal,
      mutationToken: "csrf-token",
      fetcher,
    });

    expect(result).toEqual({
      outcome: "failed",
      message:
        "The site changed since this archive started. Refresh the page and try again.",
      mutationToken: "csrf-token",
    });
  });
});

describe("formatLocalScheduleTime", () => {
  it("renders the exact civil time with its time zone name", () => {
    const formatted = formatLocalScheduleTime(
      "2026-11-01T01:30:00",
      "America/Vancouver",
    );
    expect(formatted).toContain("November 1, 2026");
    expect(formatted).toContain("1:30 AM");
    expect(formatted).toContain("(America/Vancouver)");
  });
});

describe("the sentence for a refused save", () => {
  const changedOrRemoved =
    "Your text is not saved. The draft was changed somewhere else, or this post was removed. Copy your text before you refresh.";
  const notSaved = "Your text is not saved. Copy your text before you refresh.";

  it("names a change elsewhere or a removed post for a saved post", () => {
    expect(
      refusedSaveSentence(409, { error: "revision_conflict", currentRevision: 5 }, false),
    ).toBe(changedOrRemoved);
    expect(
      refusedSaveSentence(422, { error: "validation_failed", fields: { blog: "post_not_found" } }, false),
    ).toBe(changedOrRemoved);
  });

  it("names only a change elsewhere for a post that was never saved", () => {
    expect(
      refusedSaveSentence(409, { error: "revision_conflict", currentRevision: 5 }, true),
    ).toBe(
      "Your text is not saved, because the draft was changed somewhere else. Copy your text before you refresh.",
    );
  });

  it("says the site was updated for a stale draft", () => {
    expect(refusedSaveSentence(409, { error: "revision_stale" }, false)).toBe(
      "Your text is not saved, because the site was updated. Copy your text before you refresh.",
    );
  });

  it("asks for another web address when another post uses it", () => {
    expect(
      refusedSaveSentence(422, { error: "validation_failed", fields: { blog: "slug_already_exists" } }, true),
    ).toBe(
      "Your text is not saved. Another post already uses this web address. Change it under “SEO and sharing”, and save again.",
    );
  });

  it("shows the server's own sentence for a deleted photo", () => {
    const media =
      "A photo in this draft was deleted. Choose another photo before saving.";
    expect(
      refusedSaveSentence(422, { error: "validation_failed", fields: { media } }, false),
    ).toBe(media);
  });

  it("says only that the text is not saved for every other refusal", () => {
    expect(
      refusedSaveSentence(422, { error: "validation_failed", fields: { blog: "schema_invalid" } }, false),
    ).toBe(notSaved);
    expect(refusedSaveSentence(409, { error: "idempotency_key_conflict" }, false)).toBe(notSaved);
    expect(refusedSaveSentence(403, { error: "request_check_failed" }, false)).toBe(notSaved);
    expect(refusedSaveSentence(400, null, false)).toBe(notSaved);
  });

  it("treats a 503 as a result that is not known", () => {
    expect(
      refusedSaveSentence(503, { error: "request_check_unavailable" }, false),
    ).toBeNull();
  });
});

describe("a message while the form holds unsaved text", () => {
  const notSaved = "Your text is not saved. Copy your text before you refresh.";
  // Every message the module exports, read from the module itself, so a
  // message added later is checked too.
  const messages = [
    ...Object.values(blogOperations),
    ...Object.values(blogOperations.blogOperationErrorMessages),
  ].filter((value): value is string => typeof value === "string");
  const withAdvice = messages.filter((message) => /Refresh/u.test(message));

  it("takes out the advice to refresh and says the text is not saved", () => {
    expect(withUnsavedTextNote("The change was not accepted. Refresh and try again.", true)).toBe(
      "The change was not accepted. Your text is not saved. Copy your text before you refresh.",
    );
    expect(
      withUnsavedTextNote(
        "The site changed since this archive started. Refresh the page and try again.",
        true,
      ),
    ).toBe(
      "The site changed since this archive started. Your text is not saved. Copy your text before you refresh.",
    );
  });

  it("gives every message with the advice the same form", () => {
    // The five known today; a message added later is checked as well.
    expect(withAdvice.length).toBeGreaterThanOrEqual(5);
    for (const message of withAdvice) {
      const reason = message.slice(0, message.indexOf(" Refresh"));
      expect(withUnsavedTextNote(message, true)).toBe(`${reason} ${notSaved}`);
      expect(withUnsavedTextNote(message, false)).toBe(message);
    }
  });

  it("keeps a message with no advice to refresh, and every save refusal", () => {
    for (const message of messages.filter((value) => !withAdvice.includes(value))) {
      expect(withUnsavedTextNote(message, true)).toBe(message);
    }
    const refusal = refusedSaveSentence(409, { error: "revision_stale" }, false)!;
    expect(withUnsavedTextNote(refusal, true)).toBe(refusal);
    expect(withUnsavedTextNote(notSaved, true)).toBe(notSaved);
  });
});

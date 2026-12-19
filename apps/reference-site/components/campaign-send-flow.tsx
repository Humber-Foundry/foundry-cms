"use client";

import { useState } from "react";

import {
  bulkSendRetryCanHelp,
  campaignTestRecipientLimit,
  type HumanRole,
} from "@humber-foundry/application";

import { ConnectionStatus } from "./connection-status";
import {
  testConfirmed,
  testCoversCurrentEmail,
  testRecipientLanguageLimitSentence,
  type CampaignSendReport,
  type CampaignSendSummary,
  type DeliveryReadiness,
  type SendFlowCommand,
} from "./campaign-operations";
import {
  CampaignSendReview,
  sendLaterLabel,
  sendNowLabel,
} from "./campaign-send-review";
import {
  browserTimeZone,
  resolveSendTime,
} from "./schedule-send-time";

/** One step in the list, with what it still needs and what to do about it. */
function SendStep({
  number,
  name,
  state,
  need,
  children,
}: {
  number: number;
  name: string;
  state: "done" | "now" | "later";
  need: string;
  children?: React.ReactNode;
}) {
  return (
    <li className="send-step" data-state={state}>
      <p className="send-step-name">
        {number}. {name}
      </p>
      <p className="send-step-need">{need}</p>
      {children}
    </li>
  );
}

/**
 * The four steps between a written email and a sent one.
 *
 * Every step reads its state from the server's own report. The send steps stay
 * shut until the server says a test of this exact email was delivered and the
 * Owner confirmed it arrived, which is the same rule the server applies to the
 * commands themselves. Nothing here decides that a step is done.
 *
 * Confirming a test and sending are the Owner's steps. That is not a choice
 * made here: the server grants `campaign.test.confirm` and bulk sending to an
 * Owner only, so an Editor is told plainly whose step it is.
 */
export function CampaignSendFlow({
  report,
  delivery,
  role,
  busy,
  editBlocked,
  testProblem,
  shownRevisionId,
  onCommand,
  onEdit,
}: {
  report: CampaignSendReport;
  delivery: DeliveryReadiness | null;
  role: HumanRole;
  busy: boolean;
  /**
   * Why the last test did not go out, in plain words, or "" while there is
   * nothing to say. Drawn on the test step, under its button, so the reason
   * sits beside the control that was pressed.
   */
  testProblem: string;
  /**
   * True while this installation has no sender details, so no revision can be
   * stored. The server refuses the save either way; the step says so instead
   * of offering a writing box whose save always fails.
   */
  editBlocked: boolean;
  /**
   * The revision the screen around this is showing. The review before a send
   * is offered only while the report describes that same revision, so the
   * review can never name a subject nobody is looking at.
   */
  shownRevisionId: string;
  onCommand(command: SendFlowCommand): void;
  onEdit(): void;
}) {
  const [reviewed, setReviewed] = useState(false);
  const [sendAt, setSendAt] = useState("");
  const [timeProblem, setTimeProblem] = useState("");

  const campaignId = report.rendered.campaignId;
  // The one delivered test the server named. Both the confirmation and the
  // approval act on this exact execution, never on a test chosen here.
  const testEvidence = report.testEvidence;
  // Delivery is connected only when the server says so. Local development is
  // not connected either: it holds no provider credentials and its adapters
  // refuse every send. While readiness could not be read at all, this says
  // nothing about the connection and leaves the server to refuse.
  const notConnected =
    delivery !== null && delivery.state !== "connected";
  const localDevelopment = delivery?.state === "local_development";
  const tested = testCoversCurrentEmail(report);
  const confirmed = testConfirmed(report);
  const isOwner = role === "owner";
  const { authorization, schedule } = report.bulkState;
  // A send that never reached the email provider, made under an approval
  // that is no longer the current one, does not hold this step. The Owner
  // tests, approves and sends again, and a new send replaces it (#440). Its
  // reason stays on screen as one line above the send controls.
  const reportedSendOperation = report.bulkState.sendOperation;
  const sendOperation =
    reportedSendOperation?.canSendAgain === true ? null : reportedSendOperation;
  const replacedSendReason =
    reportedSendOperation?.canSendAgain === true
      ? reportedSendOperation.ownerReason
      : null;
  const testRecipientIds =
    report.testRecipients.yours === null
      ? report.testRecipients.ids
      : [report.testRecipients.yours];
  const testStaleAfterEdit = report.testEvidence !== null && !tested;
  // A test goes out in every language, and one test holds at most five
  // emails. Stop the request here when it cannot fit, with the same words the
  // server would answer (ADR-0071).
  const languageCount = report.rendered.languages.length;
  const testOverLanguageLimit =
    testRecipientIds.length > campaignTestRecipientLimit(languageCount);
  // The review describes one exact revision. While the report and the screen
  // hold different ones, no send control is offered at all, because the review
  // would otherwise name a subject nobody is reading.
  const reviewSummary: CampaignSendSummary | null =
    report.sendSummary.campaignRevisionId === shownRevisionId
      ? report.sendSummary
      : null;
  // The test goes to a verified address. Only a site owner holds one, so an
  // Editor's test lands in the owner's inbox and the step must not promise
  // the Editor a copy. The step and its button carry the same name.
  const testStepName =
    report.testRecipients.yours === null
      ? "Send the site owner a test"
      : "Send me a test";

  // The tick is one reading of one review, and it is spent on one step.
  //
  // It clears whenever the email, the approval, the schedule or the send
  // changes. A changed email has not been read. Approving, scheduling and
  // sending are each a step: without this, the tick that opened "Approve
  // this email for sending" would still be ticked when the same screen turns
  // into "Send to 412 people now", or a schedule called off would bring back
  // a send control on the reading the schedule already spent. The tick is
  // cleared during the drawing that shows the change, not after it, so no
  // drawing ever shows a control open on the old tick. It clears on every
  // change, so an email changed and then changed back must be read again.
  const reviewKey = [
    report.rendered.campaignFingerprint,
    authorization?.id ?? "",
    schedule?.id ?? "",
    sendOperation?.id ?? "",
  ].join("|");
  const [reviewTick, setReviewTick] = useState({
    key: reviewKey,
    ticked: false,
  });
  if (reviewTick.key !== reviewKey) {
    setReviewTick({ key: reviewKey, ticked: false });
  }
  const sendReviewed = reviewTick.key === reviewKey && reviewTick.ticked;

  function testNeed(): string {
    if (localDevelopment) {
      // The line under this step names the state and keeps the missing
      // settings behind a disclosure. This says the one thing that line does
      // not: nothing here is broken.
      return (
        "No test can go out from here. Nothing is broken: a test goes out as " +
        "soon as this site is connected to an email provider."
      );
    }
    if (notConnected) {
      return (
        "Email is not connected yet, so no test can go out. Someone with " +
        "access to the site's settings has to finish connecting it."
      );
    }
    if (testStaleAfterEdit) {
      return (
        "You changed the email after the last test, so that test no longer " +
        "counts. Send a new one."
      );
    }
    if (tested) return "A test of this exact email was delivered.";
    if (testOverLanguageLimit) {
      return testRecipientLanguageLimitSentence(languageCount);
    }
    if (report.testReadiness.state === "evaluation_only") {
      return "This site is not set up yet to send to a real address.";
    }
    if (report.testReadiness.state === "provider_unhealthy") {
      return "The email provider is not answering right now.";
    }
    // Only a site owner holds a verified test address, so an Editor's test
    // lands in the owner's inbox. Say so rather than promising a copy that
    // never arrives.
    return report.testRecipients.yours === null
      ? "Send a test to the site owner's verified address. They read it."
      : "Send a test to your own verified address, then read it.";
  }

  function confirmNeed(): string {
    if (confirmed) return "You confirmed the test arrived and looked right.";
    if (!isOwner) {
      return (
        "The site owner has to confirm the test arrived. Ask them to check " +
        "their inbox and confirm it."
      );
    }
    if (!tested) return "Send a test first, then read the one that arrives.";
    return "Open the test email in your inbox and read it right through.";
  }

  /**
   * What the send step is on, decided once and used for both the sentence and
   * the controls.
   *
   * A send operation or an active schedule is reported before anything else,
   * because the server still holds it. Editing the email invalidates the
   * approval, and if the screen tested the approval first, the edit would hide
   * the very controls that call a scheduled send off or retry a failed one.
   */
  function sendStage() {
    if (sendOperation !== null) {
      if (sendOperation.state === "sent") return "sent" as const;
      if (sendOperation.state === "ambiguous") return "uncertain" as const;
      return sendOperation.state === "failed" ||
        sendOperation.state === "blocked"
        ? ("failed" as const)
        : ("sending" as const);
    }
    if (schedule !== null) return "scheduled" as const;
    // Whose step it is comes after what is true. An Editor who cannot act
    // still has to read what this campaign is doing.
    if (!isOwner) return "not_yours" as const;
    if (notConnected) return "not_connected" as const;
    if (!confirmed) return "needs_test" as const;
    return authorization === null
      ? ("needs_approval" as const)
      : ("ready" as const);
  }

  const stage = sendStage();

  /**
   * The shared connection-status line: whether email is connected, which
   * settings are missing, where the setup steps are written down, and in
   * local development which Settings screen shows the connection on a live
   * site.
   */
  const setupGuideNote =
    notConnected && delivery !== null ? (
      <ConnectionStatus kind="email" readiness={delivery} />
    ) : null;

  const sendNeeds: Readonly<Record<ReturnType<typeof sendStage>, string>> = {
    not_yours:
      "Only the site owner can send an email to subscribers. Ask them to " +
      "finish this step.",
    sent: `Sent to ${sendOperation?.recipientCount ?? 0} people.`,
    failed:
      "The send did not finish. Nobody else will be sent to until you try " +
      "again.",
    sending: "The send is under way.",
    // The provider gave an answer nobody can act on. Sending again could
    // deliver the email twice, so this offers no retry until the provider's
    // own record has been read back.
    uncertain:
      "The email provider's answer was uncertain, so nobody knows yet " +
      "whether this went out. Do not send it again. It is being checked " +
      "against the provider's own record.",
    scheduled: "This email is set to send at the time below.",
    not_connected:
      "Nothing can be sent from here until email is connected. Step 2 says " +
      "why, and where the steps to connect it are written down.",
    needs_test: "Send a test and confirm it arrived first.",
    needs_approval: "Approve this email, then send it now or pick a time.",
    ready: "Send it now, or pick a time to send it.",
  };

  function sendStepState(): "done" | "now" | "later" {
    if (stage === "sent") return "done";
    return stage === "not_yours" ||
      stage === "needs_test" ||
      stage === "not_connected"
      ? "later"
      : "now";
  }

  /**
   * The review and its tick, shown above whichever control the send step is
   * offering. Approving and sending each need the same reading, so they show
   * the same block rather than two that could drift apart.
   */
  function review(summary: CampaignSendSummary) {
    return (
      <CampaignSendReview
        summary={summary}
        reviewed={sendReviewed}
        busy={busy}
        onReviewed={(ticked) => setReviewTick({ key: reviewKey, ticked })}
      />
    );
  }

  function scheduleThisEmail() {
    if (authorization === null) return;
    const resolved = resolveSendTime({
      chosenDateTime: sendAt,
      ianaTimeZone: browserTimeZone(),
      now: new Date(),
    });
    if (resolved.outcome !== "resolved") {
      setTimeProblem(
        resolved.outcome === "already_past"
          ? "That time has already passed. Pick a later one."
          : resolved.outcome === "no_such_time"
            ? "The clocks change that morning, so that time does not exist. Pick another."
            : resolved.outcome === "unknown_time_zone"
              ? "This browser could not read your time zone."
              : "Pick a date and a time.",
      );
      return;
    }
    setTimeProblem("");
    onCommand({
      action: "activate_bulk_schedule",
      campaignId,
      authorizationId: authorization.id,
      resolvedTime: resolved.time,
    });
  }

  return (
    <section className="send-flow" aria-label="Sending steps">
      <h2>Sending steps</h2>
      <ol className="send-flow-steps">
        <SendStep
          number={1}
          name="Write the email"
          state="done"
          need="Saved. You can keep changing it until a test is confirmed."
        >
          <button
            type="button"
            className="dash-button dash-button-plain"
            disabled={busy || editBlocked}
            onClick={onEdit}
          >
            Change the email
          </button>
        </SendStep>

        <SendStep
          number={2}
          name={testStepName}
          state={tested ? "done" : "now"}
          need={testNeed()}
        >
          {tested ? null : (
            <button
              type="button"
              className="dash-button dash-button-plain"
              disabled={
                busy ||
                notConnected ||
                testRecipientIds.length === 0 ||
                testOverLanguageLimit
              }
              onClick={() =>
                onCommand({
                  action: "request_test",
                  campaignId,
                  testRecipientIds,
                })
              }
            >
              {testStepName}
            </button>
          )}
          {testProblem === "" ? null : (
            <p className="send-step-reason" role="status">
              {testProblem}
            </p>
          )}
          {setupGuideNote}
          {notConnected || testRecipientIds.length > 0 ? null : (
            <p className="send-step-need">
              There is no verified test address on file, so a test cannot go
              out.
            </p>
          )}
        </SendStep>

        <SendStep
          number={3}
          name="Confirm the test arrived"
          state={confirmed ? "done" : tested && isOwner ? "now" : "later"}
          need={confirmNeed()}
        >
          {confirmed || !tested || !isOwner || testEvidence === null ? null : (
            <div className="send-step-confirm">
              <label className="send-step-check">
                <input
                  type="checkbox"
                  checked={reviewed}
                  disabled={busy}
                  onChange={(event) => setReviewed(event.target.checked)}
                />
                <span>I opened the test email and it reads right.</span>
              </label>
              <button
                type="button"
                className="dash-button dash-button-plain"
                disabled={busy || !reviewed}
                onClick={() =>
                  onCommand({
                    action: "confirm_test_receipt",
                    // The server named this exact delivered test. Confirming
                    // any other one would approve content nobody read.
                    executionId: testEvidence.executionId,
                  })
                }
              >
                Confirm the test arrived
              </button>
            </div>
          )}
        </SendStep>

        <SendStep
          number={4}
          name="Send it, or pick a time"
          state={sendStepState()}
          need={sendNeeds[stage]}
        >
          {/*
            An Editor reads the state but is offered no control, because only
            an Owner may send, schedule, cancel or retry. The server refuses
            them either way; showing a button an Editor cannot use would only
            promise something this screen cannot deliver.
          */}
          {!isOwner ? (
            <p className="send-step-reason">
              Only the site owner can start, change or call off a send.
            </p>
          ) : null}
          {replacedSendReason === null ? null : (
            <p className="send-step-reason">{replacedSendReason}</p>
          )}
          {sendOperation !== null ? (
            <div className="send-step-outcome">
              {sendOperation.detail === null ? null : (
                <p className="send-step-reason">
                  Reason: {sendOperation.detail}
                </p>
              )}
              <p className="send-step-reason">
                Attempt {sendOperation.attempt}, last changed{" "}
                {report.sendOperationUpdatedAtText}.
              </p>
              {/* A button that cannot succeed does not show (#440). */}
              {stage === "failed" &&
              isOwner &&
              bulkSendRetryCanHelp(sendOperation.detail) ? (
                <button
                  type="button"
                  className="dash-button dash-button-plain"
                  // Retrying reaches the provider, so it needs a connected
                  // installation. Calling a send off does not, which is why
                  // the schedule below stays cancellable either way.
                  disabled={busy || notConnected}
                  onClick={() =>
                    onCommand({
                      action: "retry_bulk_send",
                      campaignId,
                      operationId: sendOperation.id,
                    })
                  }
                >
                  Try the send again
                </button>
              ) : null}
            </div>
          ) : schedule !== null ? (
            <div className="send-step-outcome">
              <p className="send-step-need">
                Set to send on {schedule.localDateTime.replace("T", " at ")} (
                {schedule.ianaTimeZone}).
              </p>
              {confirmed ? null : (
                <p className="send-step-reason">
                  You changed the email after this send was set up. Call it off
                  if you do not want the earlier version to go out.
                </p>
              )}
              {isOwner ? (
                <button
                  type="button"
                  className="dash-button dash-button-plain"
                  onClick={() =>
                    onCommand({
                      action: "cancel_bulk_schedule",
                      scheduleId: schedule.id,
                    })
                  }
                  disabled={busy}
                >
                  Call this send off
                </button>
              ) : null}
            </div>
          ) : stage === "not_yours" ||
            stage === "needs_test" ||
            stage === "not_connected" ? (
            // Nothing more to add. Step 2 already carries the connection line
            // and the settings, and the sentence above sends the reader
            // there; repeating the list of setting names here would show
            // it twice.
            null
          ) : reviewSummary === null ? (
            // The server is describing a different version of this email from
            // the one on screen, which happens when somebody or an app has
            // just changed it. Offering a send here would send something
            // nobody has read.
            <p className="send-step-reason">
              This email changed since the page opened. Reload the page and
              read it again before you send it.
            </p>
          ) : stage === "needs_approval" ? (
            testEvidence === null ? null : (
              <div className="send-step-outcome">
                {review(reviewSummary)}
                <button
                  type="button"
                  className="dash-button dash-button-primary"
                  disabled={busy || notConnected || !sendReviewed}
                  onClick={() =>
                    onCommand({
                      action: "authorize_bulk",
                      campaignId,
                      testExecutionId: testEvidence.executionId,
                    })
                  }
                >
                  Approve this email for sending
                </button>
              </div>
            )
          ) : authorization === null ? null : (
            <div className="send-step-outcome">
              {review(reviewSummary)}
              <button
                type="button"
                className="dash-button dash-button-primary"
                disabled={busy || notConnected || !sendReviewed}
                onClick={() =>
                  onCommand({
                    action: "send_bulk_now",
                    campaignId,
                    authorizationId: authorization.id,
                  })
                }
              >
                {sendNowLabel(reviewSummary.recipientCount)}
              </button>
              <div className="send-step-time">
                <label>
                  <span>Or send it at</span>
                  <input
                    type="datetime-local"
                    name="sendAt"
                    value={sendAt}
                    disabled={busy}
                    onChange={(event) => setSendAt(event.target.value)}
                  />
                </label>
                <button
                  type="button"
                  className="dash-button dash-button-plain"
                  disabled={busy || sendAt === "" || !sendReviewed}
                  onClick={scheduleThisEmail}
                >
                  {sendLaterLabel(reviewSummary.recipientCount)}
                </button>
              </div>
              {timeProblem === "" ? null : (
                <p className="send-step-reason">{timeProblem}</p>
              )}
            </div>
          )}
        </SendStep>
      </ol>
    </section>
  );
}

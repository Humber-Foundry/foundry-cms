import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { commands as browserCommands, page, userEvent } from "vitest/browser";

import type { Campaign, CampaignRevision } from "@humber-foundry/application";
import {
  createSiteId,
  type RichTextDocument,
} from "@humber-foundry/site-definition";

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: () => undefined,
    refresh: () => undefined,
  }),
}));

import { campaignPreviewContentSecurityPolicy } from "./campaign-operations";
import { CampaignScreen } from "./campaign-screen";

declare module "vitest/browser" {
  interface BrowserCommands {
    serverDashboardMoment(value: string, timeZone: string): Promise<string>;
  }
}

const richEmailContent: RichTextDocument = Object.freeze({
  version: "1.0.0",
  type: "document",
  children: Object.freeze([
    Object.freeze({
      type: "heading",
      level: 2,
      children: Object.freeze([
        Object.freeze({
          type: "text",
          text: "News",
          marks: ["bold"] as const,
        }),
      ]),
    }),
  ]),
});

describe("one campaign's screen, browser acceptance", () => {
  let root: ReturnType<typeof createRoot> | undefined;

  afterEach(() => {
    vi.unstubAllGlobals();
    if (root !== undefined) flushSync(() => root!.unmount());
    root = undefined;
    document.body.replaceChildren();
  });

  /**
   * One fake server for this campaign's screen.
   *
   * It answers the two reads the screen makes and records every command. A
   * test moves the campaign forward by changing what the read returns, exactly
   * as a real server would, so nothing on the screen can look finished unless
   * the server says it is.
   */
  function fakeNewsletterServer(
    options: {
      deliveryState?: string;
      deliveryMissingSettings?: ReadonlyArray<string>;
      senderDetailsState?: string;
      /** The revision the server's send review describes, when not this one. */
      sendSummaryRevisionId?: string;
      /** The provider's answer to a test, when it is not a delivery. */
      testFailureCode?: string;
      /**
       * The fingerprint is a hash of what the email says, so an email edited
       * back to its first words has its first fingerprint again.
       */
      fingerprintFollowsSubject?: boolean;
      /** A campaign with a complete French email (ADR-0071). */
      bilingual?: boolean;
      /** The count of people for each language, when not the usual one. */
      recipientCountByLanguage?: Readonly<Record<string, number>>;
      /** The verified test recipients, when not the owner alone. */
      testRecipientIds?: ReadonlyArray<string>;
    } = {},
  ) {
    const campaign = {
      id: "20000000-0000-4000-8000-000000000002",
      siteId: createSiteId("site_reference"),
      lifecycleState: "draft",
      currentRevisionId: "30000000-0000-4000-8000-000000000002",
      version: 1,
      createdAt: "2026-09-01T00:00:00.000Z",
      updatedAt: "2026-09-01T00:00:00.000Z",
    } as Campaign;
    const revision = {
      id: campaign.currentRevisionId,
      siteId: campaign.siteId,
      campaignId: campaign.id,
      revisionNumber: 1,
      provenance: { kind: "standalone" },
      subject: "September news",
      previewText: "Preview",
      callToAction: { label: "Read", href: "https://example.org" },
      emailContent: richEmailContent,
      senderIdentityId: "sender-primary",
      complianceFooter: {
        version: "v1",
        content: "Compliance",
        unsubscribePlaceholder:
          "https://example.test/unsubscribe?token={{foundry.unsubscribe.token}}",
      },
      audienceDefinition: {
        id: "canonical-consent-and-suppression",
        version: 1,
      },
      schemaVersion: "1.8.0",
      rendererVersion: "1".repeat(40),
      createdAt: campaign.createdAt,
      createdByActorId: "membership-owner",
    } as CampaignRevision;
    const executionId = "40000000-0000-4000-8000-000000000001";
    const commands: Array<Record<string, unknown>> = [];
    const state = {
      campaignFingerprint: "fingerprint-one",
      testedFingerprint: null as string | null,
      readiness: "live_test_required",
      authorizationId: null as string | null,
      schedule: null as Record<string, unknown> | null,
      sendOperation: null as Record<string, unknown> | null,
      sendOperationUpdatedAtText: null as string | null,
    };

    const englishHtml = {
      channel: "html",
      bytes:
        '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
        "<title>September news</title></head><body><p>Preview</p>" +
        "<h2><strong>News</strong></h2></body></html>",
      fingerprint: "html-one",
      schemaVersion: "1.8.0",
      rendererVersion: revision.rendererVersion,
    };
    const englishText = {
      channel: "text",
      bytes: "News",
      fingerprint: "text-one",
      schemaVersion: "1.8.0",
      rendererVersion: revision.rendererVersion,
    };
    const frenchHtml = {
      channel: "html",
      bytes:
        '<!doctype html><html lang="fr"><head><meta charset="utf-8">' +
        "<title>Nouvelles de septembre</title></head><body><p>Aperçu</p>" +
        "<h2><strong>Nouvelles</strong></h2></body></html>",
      fingerprint: "html-fr",
      schemaVersion: "1.8.0",
      rendererVersion: revision.rendererVersion,
    };
    const frenchText = {
      channel: "text",
      bytes: "Nouvelles",
      fingerprint: "text-fr",
      schemaVersion: "1.8.0",
      rendererVersion: revision.rendererVersion,
    };

    function report() {
      return {
        rendered: {
          campaignId: campaign.id,
          campaignRevisionId: revision.id,
          revisionNumber: 1,
          html: englishHtml,
          text: englishText,
          campaignFingerprint: state.campaignFingerprint,
          eligibleSubscriberCount: 412,
          defaultLanguage: "en",
          languages: [
            {
              language: "en",
              subject: revision.subject,
              previewText: revision.previewText,
              html: englishHtml,
              text: englishText,
            },
            ...(options.bilingual === true
              ? [
                  {
                    language: "fr",
                    subject: "Nouvelles de septembre",
                    previewText: "Aperçu",
                    html: frenchHtml,
                    text: frenchText,
                  },
                ]
              : []),
          ],
          incompleteLanguages: options.bilingual === true ? ["de"] : [],
        },
        sendSummary: {
          campaignRevisionId: options.sendSummaryRevisionId ?? revision.id,
          recipientCount: 412,
          recipientCountByLanguage:
            options.recipientCountByLanguage ??
            (options.bilingual === true ? { en: 400, fr: 12 } : { en: 412 }),
          defaultLanguage: "en",
          emailLanguages: options.bilingual === true ? ["en", "fr"] : ["en"],
          incompleteLanguages: options.bilingual === true ? ["de"] : [],
          subject: revision.subject,
          senderName: "Example News",
          senderAddress: "news@example.test",
          replyAddress: "news@example.test",
          footer:
            "Example News \u00b7 1 Harbour Road \u00b7 Contact: https://example.test/",
          unsubscribeAddress:
            "https://example.test/unsubscribe?token={{foundry.unsubscribe.token}}",
        },
        testEvidence:
          state.testedFingerprint === null
            ? null
            : {
                executionId,
                campaignId: campaign.id,
                campaignRevisionId: revision.id,
                campaignFingerprint: state.testedFingerprint,
                providerCampaignId: "provider-1",
                providerMessageId: "message-1",
                providerReceiptHash: "receipt-hash",
                acceptedAt: "2026-09-01T01:00:00.000Z",
              },
        testReadiness: {
          state: state.readiness,
          testDeliveryReady: state.readiness === "ready",
          provider: "brevo",
          configurationFingerprint: "0".repeat(64),
          ownershipEvidenceId: "evidence-1",
        },
        bulkState: {
          authorization:
            state.authorizationId === null
              ? null
              : {
                  id: state.authorizationId,
                  campaignFingerprint: state.campaignFingerprint,
                  testExecutionId: executionId,
                  state: "active",
                  authorizedAt: "2026-09-01T02:00:00.000Z",
                },
          schedule: state.schedule,
          sendOperation: state.sendOperation,
        },
        sendOperationUpdatedAtText: state.sendOperationUpdatedAtText,
        testRecipients: {
          ids: options.testRecipientIds ?? ["membership-owner"],
          yours:
            options.testRecipientIds === undefined ? "membership-owner" : null,
        },
      };
    }

    vi.stubGlobal(
      "fetch",
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (init?.method === "POST") {
          const command = JSON.parse(String(init.body)) as Record<
            string,
            unknown
          >;
          commands.push(command);
          if (command.action === "request_test") {
            if (options.testFailureCode !== undefined) {
              return Response.json({
                executionId,
                state: "failed",
                failureCode: options.testFailureCode,
              });
            }
            state.testedFingerprint = state.campaignFingerprint;
            state.readiness = "owner_confirmation_required";
            return Response.json({ executionId, state: "accepted" });
          }
          if (command.action === "confirm_test_receipt") {
            state.readiness = "ready";
            return Response.json({ executionId });
          }
          if (command.action === "authorize_bulk") {
            state.authorizationId = "50000000-0000-4000-8000-000000000001";
            return Response.json({
              authorization: { id: state.authorizationId },
            });
          }
          if (command.action === "edit") {
            // A new revision renders to a new fingerprint, so the delivered
            // test no longer covers what the email says.
            const input = (command.input ?? {}) as Record<string, unknown>;
            state.campaignFingerprint =
              options.fingerprintFollowsSubject === true &&
              input.subject === revision.subject
                ? "fingerprint-one"
                : "fingerprint-two";
            return Response.json({
              campaign: { ...campaign, version: 2 },
              revision: { ...revision, ...input, revisionNumber: 2 },
            });
          }
          return Response.json({});
        }
        if (url.includes("readiness=delivery")) {
          const senderDetailsState = options.senderDetailsState ?? "connected";
          return Response.json({
            delivery: {
              state: options.deliveryState ?? "connected",
              missingSettings: options.deliveryMissingSettings ?? [],
              providerHealth: null,
              setupGuide: "docs/operations/brevo-test-delivery-readiness.md",
            },
            senderDetails: {
              state: senderDetailsState,
              missingSettings:
                senderDetailsState === "not_configured"
                  ? [
                      "FOUNDRY_CAMPAIGN_LEGAL_NAME",
                      "FOUNDRY_CAMPAIGN_POSTAL_ADDRESS",
                    ]
                  : [],
              setupGuide: "docs/operations/brevo-test-delivery-readiness.md",
            },
          });
        }
        return Response.json(report());
      },
    );
    return { campaign, revision, commands, state, report };
  }

  function mount(revision: CampaignRevision, role: "owner" | "editor") {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    flushSync(() => {
      root!.render(
        createElement(CampaignScreen, {
          csrfToken: "csrf",
          role,
          media: {
            csrfToken: "csrf",
            workspaceId: "workspace_000000000000000000000001",
            siteImages: [],
          },
          initialRevision: revision,
        }),
      );
    });
    return host;
  }

  const buttonNamed = (host: HTMLElement, name: string) =>
    Array.from(host.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === name,
    );

  it("preserves rich email content when editing another campaign field", async () => {
    const server = fakeNewsletterServer();
    const host = mount(server.revision, "owner");

    await vi.waitFor(() =>
      expect(buttonNamed(host, "Change the email")).toBeDefined(),
    );
    await userEvent.click(buttonNamed(host, "Change the email")!);
    const editSubject = Array.from(
      host.querySelectorAll<HTMLInputElement>('input[name="subject"]'),
    ).find(({ value }) => value === "September news");
    expect(editSubject).toBeDefined();
    await userEvent.fill(editSubject!, "Updated subject");
    await userEvent.click(page.getByRole("button", { name: "Save changes" }));

    await vi.waitFor(() =>
      expect(
        server.commands.some(({ action }) => action === "edit"),
      ).toBe(true),
    );
    expect(server.commands.at(-1)).toMatchObject({
      action: "edit",
      input: {
        subject: "Updated subject",
        emailContent: richEmailContent,
      },
    });
  });

  it("draws the exact email the provider will send, at two widths", async () => {
    const server = fakeNewsletterServer();
    const host = mount(server.revision, "owner");

    // The frame draws the server's own rendered bytes, not a second drawing
    // of the same content in the dashboard's styles.
    const frame = await vi.waitFor(() => {
      const found = host.querySelector<HTMLIFrameElement>(
        "section.email-preview iframe",
      );
      expect(found).not.toBeNull();
      return found!;
    });
    expect(frame.srcdoc).toContain("<title>September news</title>");
    expect(frame.srcdoc).toContain("<h2><strong>News</strong></h2>");
    // Nothing in the frame may run or reach off this site.
    expect(frame.srcdoc).toContain("default-src 'none'");
    expect(frame.sandbox.value).toBe("allow-same-origin");

    // An email is built for 600 pixels. The phone width is the same email at
    // 390, never a scaled picture of the wider one.
    expect(frame.style.width).toBe("600px");
    await userEvent.click(buttonNamed(host, "On a phone")!);
    expect(frame.style.width).toBe("390px");
    expect(buttonNamed(host, "On a phone")!.getAttribute("aria-pressed")).toBe(
      "true",
    );
    await userEvent.click(buttonNamed(host, "On a computer")!);
    expect(frame.style.width).toBe("600px");

    // The rendered text and the content fingerprint arrive with the report.
    await vi.waitFor(() =>
      expect(host.textContent).toContain("html-one"),
    );
  });

  it("says why a test cannot go out in local development, and does not look broken", async () => {
    const server = fakeNewsletterServer({
      deliveryState: "local_development",
      deliveryMissingSettings: [
        "FOUNDRY_BREVO_API_KEY",
        "FOUNDRY_CAMPAIGN_TEST_RECIPIENTS_JSON",
      ],
    });
    const host = mount(server.revision, "owner");

    // The button stays on the step, and the step says exactly why it cannot
    // work here.
    await vi.waitFor(() =>
      expect(buttonNamed(host, "Send me a test")).toBeDefined(),
    );
    await vi.waitFor(() =>
      expect(buttonNamed(host, "Send me a test")!.disabled).toBe(true),
    );
    expect(host.textContent).toContain(
      "No test can go out from here. Nothing is broken: a test goes out as " +
        "soon as this site is connected to an email provider.",
    );
    // One plain sentence on the line says why.
    expect(host.textContent).toContain(
      "Email is off in local development, because no Brevo credentials are " +
        "set.",
    );
    expect(host.textContent).toContain(
      "On a live site, Settings → Email shows whether email is connected.",
    );
    const settingsLink = Array.from(
      host.querySelectorAll<HTMLAnchorElement>("a"),
    ).find((link) => link.textContent === "Settings → Email");
    expect(settingsLink?.getAttribute("href")).toBe("/dash/settings/email");
    const guideLink = Array.from(
      host.querySelectorAll<HTMLAnchorElement>("a"),
    ).find((link) => link.textContent === "How to connect email");
    expect(guideLink).toBeDefined();
    // The line is plain status, not an alert: nothing here is a fault.
    expect(host.querySelector(".connection-status-missing")).toBeNull();

    // The missing setting names are technical details, shown on demand. A
    // closed disclosure under the line names every one of them, and nothing
    // outside it names a setting, so the open screen stays plain.
    const disclosure = host.querySelector<HTMLDetailsElement>(
      "details.connection-status-details",
    );
    expect(disclosure).not.toBeNull();
    expect(disclosure!.open).toBe(false);
    expect(disclosure!.querySelector("summary")?.textContent).toBe(
      "Technical details",
    );
    expect(disclosure!.textContent).toContain("These settings are missing:");
    expect(disclosure!.textContent).toContain("FOUNDRY_BREVO_API_KEY");
    expect(disclosure!.textContent).toContain(
      "FOUNDRY_CAMPAIGN_TEST_RECIPIENTS_JSON",
    );
    const outsideDisclosure = host.textContent!.replace(
      disclosure!.textContent!,
      "",
    );
    expect(outsideDisclosure).not.toContain("FOUNDRY_");
    // Nothing was sent, and nothing reads as a fault.
    expect(server.commands).toHaveLength(0);
  });

  it("says on the test step why the provider did not take a test", async () => {
    const server = fakeNewsletterServer({
      testFailureCode: "provider_rate_limited",
    });
    const host = mount(server.revision, "owner");

    await vi.waitFor(() =>
      expect(buttonNamed(host, "Send me a test")).toBeDefined(),
    );
    await userEvent.click(buttonNamed(host, "Send me a test")!);
    expect(server.commands).toContainEqual({
      action: "request_test",
      campaignId: server.campaign.id,
      testRecipientIds: ["membership-owner"],
    });

    // The reason sits on the step itself, in plain words, and the step stays
    // where it was: no test was delivered, so nothing reads as done.
    const step = await vi.waitFor(() => {
      const found = Array.from(host.querySelectorAll("li.send-step")).find(
        (item) => item.textContent?.includes("2. Send me a test"),
      );
      expect(found?.textContent).toContain(
        "The email provider is taking too many requests right now. Wait a " +
          "few minutes, then send the test again.",
      );
      return found!;
    });
    expect(step.getAttribute("data-state")).toBe("now");
    expect(buttonNamed(host, "Send me a test")).toBeDefined();
    // The step is the one place that says it.
    const saidAt = Array.from(host.querySelectorAll('[role="status"]')).filter(
      (element) => element.textContent?.includes("too many requests"),
    );
    expect(saidAt).toHaveLength(1);
    expect(step.contains(saidAt[0]!)).toBe(true);
  });

  it("makes the owner read the same review before it will approve", async () => {
    const server = fakeNewsletterServer();
    server.state.testedFingerprint = "fingerprint-one";
    server.state.readiness = "ready";
    const host = mount(server.revision, "owner");

    const approve = await vi.waitFor(() => {
      const found = buttonNamed(host, "Approve this email for sending");
      expect(found).toBeDefined();
      return found!;
    });
    expect(host.querySelector(".send-review")!.textContent).toContain(
      "Going to 412 people.",
    );
    expect(approve.disabled).toBe(true);

    await userEvent.click(host.querySelector('input[name="sendReviewed"]')!);
    expect(approve.disabled).toBe(false);
    // Watch every change to the screen from here. The send control must
    // never be open, not even for one drawing, until the review is read
    // again.
    let sendOpenedEarly = false;
    const watcher = new MutationObserver(() => {
      const sendNow = buttonNamed(host, "Send to 412 people now");
      if (sendNow !== undefined && !sendNow.disabled) sendOpenedEarly = true;
    });
    watcher.observe(host, { subtree: true, childList: true, attributes: true });
    await userEvent.click(approve);
    expect(server.commands).toContainEqual({
      action: "authorize_bulk",
      campaignId: server.campaign.id,
      testExecutionId: "40000000-0000-4000-8000-000000000001",
    });

    // One tick opens one step. Approving is a step, so the send that follows
    // needs its own reading; otherwise the same tick would send the email.
    const send = await vi.waitFor(() => {
      const found = buttonNamed(host, "Send to 412 people now");
      expect(found).toBeDefined();
      return found!;
    });
    expect(
      host.querySelector<HTMLInputElement>('input[name="sendReviewed"]')!
        .checked,
    ).toBe(false);
    expect(send.disabled).toBe(true);
    watcher.disconnect();
    expect(sendOpenedEarly).toBe(false);
  });

  it("does not keep a review tick through an edit that is later undone", async () => {
    const server = fakeNewsletterServer({ fingerprintFollowsSubject: true });
    server.state.testedFingerprint = "fingerprint-one";
    server.state.readiness = "ready";
    const host = mount(server.revision, "owner");

    await vi.waitFor(() =>
      expect(buttonNamed(host, "Approve this email for sending")).toBeDefined(),
    );
    await userEvent.click(host.querySelector('input[name="sendReviewed"]')!);
    expect(buttonNamed(host, "Approve this email for sending")!.disabled).toBe(
      false,
    );

    // Change the subject, then change it back. The email says the same words
    // as before, but the review was read for an email that then changed, so
    // it has to be read again.
    async function changeSubject(from: string, to: string) {
      await userEvent.click(buttonNamed(host, "Change the email")!);
      const subject = Array.from(
        host.querySelectorAll<HTMLInputElement>('input[name="subject"]'),
      ).find(({ value }) => value === from);
      await userEvent.fill(subject!, to);
      await userEvent.click(page.getByRole("button", { name: "Save changes" }));
      await vi.waitFor(() =>
        expect(buttonNamed(host, "Change the email")).toBeDefined(),
      );
    }
    await changeSubject("September news", "October news");
    await vi.waitFor(() =>
      expect(
        buttonNamed(host, "Approve this email for sending"),
      ).toBeUndefined(),
    );
    await changeSubject("October news", "September news");

    const approve = await vi.waitFor(() => {
      const found = buttonNamed(host, "Approve this email for sending");
      expect(found).toBeDefined();
      return found!;
    });
    expect(
      host.querySelector<HTMLInputElement>('input[name="sendReviewed"]')!
        .checked,
    ).toBe(false);
    expect(approve.disabled).toBe(true);
  });

  it("asks for a new reading after a scheduled send is called off", async () => {
    const server = fakeNewsletterServer();
    server.state.testedFingerprint = "fingerprint-one";
    server.state.readiness = "ready";
    server.state.authorizationId = "50000000-0000-4000-8000-000000000001";
    const host = mount(server.revision, "owner");

    await vi.waitFor(() =>
      expect(buttonNamed(host, "Send to 412 people then")).toBeDefined(),
    );
    await userEvent.click(host.querySelector('input[name="sendReviewed"]')!);
    await userEvent.fill(
      host.querySelector<HTMLInputElement>('input[name="sendAt"]')!,
      "2030-01-15T09:00",
    );

    // The tick is spent on scheduling. The server now holds the schedule.
    server.state.schedule = {
      id: "70000000-0000-4000-8000-000000000001",
      state: "active",
      localDateTime: "2030-01-15T09:00:00",
      ianaTimeZone: "America/Vancouver",
      utcOffsetChoice: "-08:00",
      executeAtUtc: "2030-01-15T17:00:00.000Z",
    };
    await userEvent.click(buttonNamed(host, "Send to 412 people then")!);
    await vi.waitFor(() =>
      expect(buttonNamed(host, "Call this send off")).toBeDefined(),
    );

    // Calling it off brings the send controls back. The same approval still
    // stands, but the reading was spent, so sending now needs a new one.
    server.state.schedule = null;
    await userEvent.click(buttonNamed(host, "Call this send off")!);
    const sendNow = await vi.waitFor(() => {
      const found = buttonNamed(host, "Send to 412 people now");
      expect(found).toBeDefined();
      return found!;
    });
    expect(
      host.querySelector<HTMLInputElement>('input[name="sendReviewed"]')!
        .checked,
    ).toBe(false);
    expect(sendNow.disabled).toBe(true);
  });

  it("offers no send while the server reviews a different revision", async () => {
    const server = fakeNewsletterServer({
      sendSummaryRevisionId: "30000000-0000-4000-8000-000000000099",
    });
    server.state.testedFingerprint = "fingerprint-one";
    server.state.readiness = "ready";
    server.state.authorizationId = "50000000-0000-4000-8000-000000000001";
    const host = mount(server.revision, "owner");

    // The review would name a subject nobody is reading, so the screen asks
    // for a reload instead and offers no control that could send.
    await vi.waitFor(() =>
      expect(host.textContent).toContain(
        "This email changed since the page opened. Reload the page and read " +
          "it again before you send it.",
      ),
    );
    expect(host.querySelector(".send-review")).toBeNull();
    expect(buttonNamed(host, "Send to 412 people now")).toBeUndefined();
    expect(host.querySelector('input[name="sendReviewed"]')).toBeNull();
    expect(server.commands).toHaveLength(0);
  });

  it("makes the owner read a review naming the list before it will send", async () => {
    const server = fakeNewsletterServer();
    server.state.testedFingerprint = "fingerprint-one";
    server.state.readiness = "ready";
    server.state.authorizationId = "50000000-0000-4000-8000-000000000001";
    const host = mount(server.revision, "owner");

    const confirm = await vi.waitFor(() => {
      const found = buttonNamed(host, "Send to 412 people now");
      expect(found).toBeDefined();
      return found!;
    });

    // Everything the owner has to read before a send, from the revision that
    // would go out.
    const review = host.querySelector(".send-review")!;
    expect(review.textContent).toContain("Going to 412 people.");
    expect(review.textContent).toContain("September news");
    expect(review.textContent).toContain("Example News");
    expect(review.textContent).toContain("news@example.test");
    expect(review.textContent).toContain("1 Harbour Road");
    // The unsubscribe address reads as an address, with no token marker.
    expect(review.textContent).toContain("https://example.test/unsubscribe");
    expect(review.textContent).not.toContain("foundry.unsubscribe.token");

    // Nothing goes out until the owner says they read it.
    const scheduleButton = buttonNamed(host, "Send to 412 people then")!;
    expect(confirm.disabled).toBe(true);
    expect(scheduleButton.disabled).toBe(true);
    await userEvent.click(
      host.querySelector('input[name="sendReviewed"]')!,
    );
    expect(confirm.disabled).toBe(false);
    expect(server.commands).toHaveLength(0);

    await userEvent.click(confirm);
    expect(server.commands).toContainEqual({
      action: "send_bulk_now",
      campaignId: server.campaign.id,
      authorizationId: "50000000-0000-4000-8000-000000000001",
    });
  });

  it("opens sending only after a delivered test is confirmed, and closes it again on an edit", async () => {
    const server = fakeNewsletterServer();
    const host = mount(server.revision, "owner");

    await vi.waitFor(() =>
      expect(buttonNamed(host, "Send me a test")).toBeDefined(),
    );

    // Nothing can be approved or sent before a test exists.
    expect(buttonNamed(host, "Approve this email for sending")).toBeUndefined();
    expect(buttonNamed(host, "Send it now")).toBeUndefined();
    expect(host.textContent).toContain(
      "Send a test and confirm it arrived first.",
    );

    await userEvent.click(buttonNamed(host, "Send me a test")!);
    await vi.waitFor(() =>
      expect(buttonNamed(host, "Confirm the test arrived")).toBeDefined(),
    );

    // The delivered test alone is not a review. Approving stays shut until a
    // person says they opened it.
    expect(buttonNamed(host, "Approve this email for sending")).toBeUndefined();
    expect(buttonNamed(host, "Confirm the test arrived")!.disabled).toBe(true);
    expect(
      server.commands.some(({ action }) => action === "confirm_test_receipt"),
    ).toBe(false);

    await userEvent.click(host.querySelector("input[type=checkbox]")!);
    expect(buttonNamed(host, "Confirm the test arrived")!.disabled).toBe(false);
    await userEvent.click(buttonNamed(host, "Confirm the test arrived")!);

    await vi.waitFor(() =>
      expect(
        buttonNamed(host, "Approve this email for sending"),
      ).toBeDefined(),
    );
    expect(server.commands).toContainEqual({
      action: "confirm_test_receipt",
      executionId: "40000000-0000-4000-8000-000000000001",
    });

    // Changing the email makes a new revision, so the confirmed test stops
    // covering it and the steps go back to asking for a test.
    await userEvent.click(buttonNamed(host, "Change the email")!);
    const subject = Array.from(
      host.querySelectorAll<HTMLInputElement>('input[name="subject"]'),
    ).find(({ value }) => value === "September news");
    await userEvent.fill(subject!, "October news");
    await userEvent.click(page.getByRole("button", { name: "Save changes" }));

    // The save closes the writing box and the steps come back, now asking for
    // a new test.
    await vi.waitFor(() =>
      expect(buttonNamed(host, "Send me a test")).toBeDefined(),
    );
    expect(buttonNamed(host, "Approve this email for sending")).toBeUndefined();
    expect(host.textContent).toContain(
      "You changed the email after the last test, so that test no longer counts.",
    );
  });

  it("keeps a scheduled send cancellable and a failed send retryable after an edit", async () => {
    // The server still holds the schedule and the send operation, so the
    // screen must keep showing them. Testing the approval first would hide the
    // controls exactly when they are needed.
    const scheduled = {
      id: "70000000-0000-4000-8000-000000000001",
      state: "active",
      localDateTime: "2026-09-25T09:00:00",
      ianaTimeZone: "America/Vancouver",
      utcOffsetChoice: "-07:00",
      executeAtUtc: "2026-09-25T16:00:00.000Z",
    };
    const failed = {
      id: "60000000-0000-4000-8000-000000000001",
      state: "failed",
      attempt: 1,
      scheduledInstant: null,
      recipientCount: 128,
      detail: "provider_timeout",
      updatedAt: "2026-09-18T11:00:00.000Z",
    };
    const server = fakeNewsletterServer();
    // The email was changed after it was approved, so no confirmed test covers
    // it any more.
    server.state.testedFingerprint = "fingerprint-one";
    server.state.campaignFingerprint = "fingerprint-two";
    server.state.readiness = "ready";
    server.state.schedule = scheduled;
    const host = mount(server.revision, "owner");

    await vi.waitFor(() =>
      expect(buttonNamed(host, "Call this send off")).toBeDefined(),
    );
    expect(host.textContent).toContain("2026-09-25 at 09:00:00");

    // The same rule holds for a send that failed. The screen reads the whole
    // report back after every step, so calling the schedule off is what brings
    // the server's next answer onto the screen.
    server.state.schedule = null;
    server.state.sendOperation = failed;
    await userEvent.click(buttonNamed(host, "Call this send off")!);
    expect(server.commands).toContainEqual({
      action: "cancel_bulk_schedule",
      scheduleId: scheduled.id,
    });
    await vi.waitFor(() =>
      expect(buttonNamed(host, "Try the send again")).toBeDefined(),
    );
    expect(host.textContent).toContain("Reason: provider_timeout");
    await userEvent.click(buttonNamed(host, "Try the send again")!);
    expect(server.commands).toContainEqual({
      action: "retry_bulk_send",
      campaignId: server.campaign.id,
      operationId: failed.id,
    });
  });

  it("shows when a send attempt last changed as the server wrote it (#390)", async () => {
    // From late 2026, Node's time zone data (2026e) and the test browser's
    // older data disagree about America/Vancouver by one hour. The server
    // writes the time in the site's time zone and the screen shows that text.
    const updatedAt = "2026-12-15T00:23:00.000Z";
    const updatedAtText = await browserCommands.serverDashboardMoment(
      updatedAt,
      "America/Vancouver",
    );
    const server = fakeNewsletterServer();
    server.state.readiness = "ready";
    server.state.sendOperation = {
      id: "60000000-0000-4000-8000-000000000001",
      state: "failed",
      attempt: 1,
      scheduledInstant: null,
      recipientCount: 128,
      detail: "provider_timeout",
      updatedAt,
    };
    server.state.sendOperationUpdatedAtText = updatedAtText;
    const host = mount(server.revision, "owner");

    await vi.waitFor(() =>
      expect(host.textContent).toContain("Reason: provider_timeout"),
    );
    expect(host.textContent).toContain(
      `Attempt 1, last changed ${updatedAtText}.`,
    );
  });

  it("shows a send the link check stopped as a failed send with the Owner's words, and no retry (ADR-0071, #440)", async () => {
    // The state report gives `blocked` and the sentence for
    // `bulk_send_link_cannot_open` (campaignBulkStateReport).
    const notSent =
      "This campaign has a link that cannot open in an email. Open the " +
      "campaign and save it, then send again.";
    const server = fakeNewsletterServer();
    server.state.readiness = "ready";
    server.state.sendOperation = {
      id: "60000000-0000-4000-8000-000000000001",
      state: "blocked",
      attempt: 1,
      scheduledInstant: "2026-09-25T16:00:00.000Z",
      recipientCount: null,
      detail: notSent,
      updatedAt: "2026-09-25T16:00:01.000Z",
    };
    const host = mount(server.revision, "owner");

    await vi.waitFor(() =>
      expect(host.textContent).toContain(`Reason: ${notSent}`),
    );
    // A retry cannot fix a link. Only a save and a new send can (#440).
    expect(buttonNamed(host, "Try the send again")).toBeUndefined();
  });

  it("shows a send stopped because its approving owner lost access, and no retry (#440)", async () => {
    const revoked =
      "This campaign was not sent, because the owner who approved it no " +
      "longer has access. Another owner can approve it and send it.";
    const server = fakeNewsletterServer();
    server.state.readiness = "ready";
    server.state.sendOperation = {
      id: "60000000-0000-4000-8000-000000000441",
      state: "blocked",
      attempt: 1,
      scheduledInstant: null,
      recipientCount: null,
      detail: revoked,
      ownerReason: revoked,
      canSendAgain: false,
      updatedAt: "2026-09-25T16:00:01.000Z",
    };
    const host = mount(server.revision, "owner");

    await vi.waitFor(() =>
      expect(host.textContent).toContain(`Reason: ${revoked}`),
    );
    expect(buttonNamed(host, "Try the send again")).toBeUndefined();
  });

  it("shows a send stopped because its campaign was changed while it was prepared, and no retry (#440)", async () => {
    const changed =
      "This campaign was not sent, because it was changed while the send " +
      "was being prepared. Send a test, approve it, then send it again.";
    const server = fakeNewsletterServer();
    server.state.readiness = "ready";
    server.state.sendOperation = {
      id: "60000000-0000-4000-8000-000000000443",
      state: "blocked",
      attempt: 1,
      scheduledInstant: null,
      recipientCount: null,
      detail: changed,
      ownerReason: changed,
      canSendAgain: false,
      updatedAt: "2026-09-25T16:00:01.000Z",
    };
    const host = mount(server.revision, "owner");

    await vi.waitFor(() =>
      expect(host.textContent).toContain(`Reason: ${changed}`),
    );
    expect(buttonNamed(host, "Try the send again")).toBeUndefined();
  });

  it("offers the retry for a send stopped because an earlier attempt may have gone out (#440)", async () => {
    const notRuledOut =
      "This campaign was not sent, because an earlier attempt to send it " +
      "may have gone out. Sending it now could send it twice. Check the " +
      "earlier attempt in your email provider's account. Try the send again " +
      "later. It is sent only when the provider shows that the earlier " +
      "attempt did not go out.";
    const server = fakeNewsletterServer();
    server.state.readiness = "ready";
    server.state.sendOperation = {
      id: "60000000-0000-4000-8000-000000000442",
      state: "failed",
      attempt: 1,
      scheduledInstant: null,
      recipientCount: null,
      detail: notRuledOut,
      ownerReason: notRuledOut,
      canSendAgain: false,
      updatedAt: "2026-09-25T16:00:01.000Z",
    };
    const host = mount(server.revision, "owner");

    await vi.waitFor(() =>
      expect(host.textContent).toContain(`Reason: ${notRuledOut}`),
    );
    expect(buttonNamed(host, "Try the send again")).toBeDefined();
  });

  it("offers the approval again for a send that can be replaced, with its reason as one line (#440)", async () => {
    const reason =
      "This campaign was not sent, because it was changed while the send " +
      "was being prepared. Send a test, approve it, then send it again.";
    const server = fakeNewsletterServer();
    server.state.testedFingerprint = "fingerprint-one";
    server.state.readiness = "ready";
    server.state.sendOperation = {
      id: "60000000-0000-4000-8000-000000000440",
      state: "blocked",
      attempt: 1,
      scheduledInstant: null,
      recipientCount: null,
      detail: reason,
      ownerReason: reason,
      canSendAgain: true,
      updatedAt: "2026-09-25T16:00:01.000Z",
    };
    const host = mount(server.revision, "owner");

    await vi.waitFor(() =>
      expect(
        buttonNamed(host, "Approve this email for sending"),
      ).toBeDefined(),
    );
    // The reason alone, once, and no control for the old send.
    expect(host.textContent!.split(reason)).toHaveLength(2);
    expect(host.textContent).not.toContain(`Reason: ${reason}`);
    expect(buttonNamed(host, "Try the send again")).toBeUndefined();
  });

  it("tells an Editor which steps belong to the site owner", async () => {
    const server = fakeNewsletterServer();
    const host = mount(server.revision, "editor");

    await vi.waitFor(() =>
      expect(buttonNamed(host, "Send me a test")).toBeDefined(),
    );

    expect(host.textContent).toContain(
      "Only the site owner can send an email to subscribers.",
    );
    expect(host.textContent).toContain(
      "The site owner has to confirm the test arrived.",
    );
    expect(buttonNamed(host, "Approve this email for sending")).toBeUndefined();
    expect(buttonNamed(host, "Send it now")).toBeUndefined();
  });

  it("shows an Editor a scheduled send without offering to call it off", async () => {
    const server = fakeNewsletterServer();
    server.state.schedule = {
      id: "70000000-0000-4000-8000-000000000001",
      state: "active",
      localDateTime: "2026-09-25T09:00:00",
      ianaTimeZone: "America/Vancouver",
      utcOffsetChoice: "-07:00",
      executeAtUtc: "2026-09-25T16:00:00.000Z",
    };
    const host = mount(server.revision, "editor");

    await vi.waitFor(() =>
      expect(host.textContent).toContain("2026-09-25 at 09:00:00"),
    );

    // An Editor reads the true state and is offered no control over it.
    expect(host.textContent).toContain(
      "Only the site owner can start, change or call off a send.",
    );
    expect(buttonNamed(host, "Call this send off")).toBeUndefined();
  });

  it("keeps the test and send steps shut while email is not connected", async () => {
    const server = fakeNewsletterServer({ deliveryState: "not_configured" });
    const host = mount(server.revision, "owner");

    await vi.waitFor(() =>
      expect(buttonNamed(host, "Send me a test")).toBeDefined(),
    );

    await vi.waitFor(() =>
      expect(buttonNamed(host, "Send me a test")!.disabled).toBe(true),
    );
    expect(host.textContent).toContain(
      "Email is not connected yet, so no test can go out.",
    );
    // The person who can fix it gets a real link to the setup document, not
    // a bare repository path they cannot open.
    const setupLink = Array.from(
      host.querySelectorAll<HTMLAnchorElement>("a"),
    ).find((link) => link.textContent === "How to connect email");
    expect(setupLink).toBeDefined();
    expect(setupLink!.getAttribute("href")).toBe(
      "https://github.com/Humber-Foundry/foundry-cms/blob/main/" +
        "docs/operations/brevo-test-delivery-readiness.md",
    );
    expect(setupLink!.target).toBe("_blank");
    expect(server.commands).toHaveLength(0);
  });

  it("offers no way to change the email while the sender details are missing", async () => {
    const server = fakeNewsletterServer({
      senderDetailsState: "not_configured",
    });
    const host = mount(server.revision, "owner");

    await vi.waitFor(() =>
      expect(host.textContent).toContain(
        "Foundry does not yet have the name and postal address that must " +
          "appear at the bottom of every email, so no campaign can be " +
          "written or sent.",
      ),
    );

    // Nothing that would store a revision is offered.
    await vi.waitFor(() =>
      expect(buttonNamed(host, "Change the email")!.disabled).toBe(true),
    );
    expect(host.querySelector("form.composer")).toBeNull();
    expect(server.commands).toHaveLength(0);
  });

  it("draws each language's exact email, byte for byte, from the language switch (ADR-0071)", async () => {
    const server = fakeNewsletterServer({ bilingual: true });
    const host = mount(server.revision, "owner");
    const previewHead =
      `<meta http-equiv="Content-Security-Policy" content="${campaignPreviewContentSecurityPolicy}">` +
      '<base target="_blank">';
    const frame = () =>
      host.querySelector<HTMLIFrameElement>("section.email-preview iframe")!;

    await vi.waitFor(() => expect(frame()).not.toBeNull());
    // Only the languages that have an email are offered. German has missing
    // translations, so it has none.
    const switchGroup = host.querySelector('[role="group"][aria-label="Language"]')!;
    expect(
      [...switchGroup.querySelectorAll("button")].map((b) => b.textContent),
    ).toEqual(["EN", "FR"]);
    expect(frame().srcdoc.replace(previewHead, "")).toBe(
      server.report().rendered.html.bytes,
    );

    await userEvent.click(buttonNamed(host, "FR")!);
    await vi.waitFor(() =>
      expect(frame().srcdoc.replace(previewHead, "")).toBe(
        server.report().rendered.languages[1]!.html.bytes,
      ),
    );
    expect(host.textContent).toContain("html-fr");

    await userEvent.click(buttonNamed(host, "EN")!);
    await vi.waitFor(() =>
      expect(frame().srcdoc.replace(previewHead, "")).toBe(
        server.report().rendered.html.bytes,
      ),
    );
  });

  it("shows the owner the exact count of each language, and the language with missing translations", async () => {
    const server = fakeNewsletterServer({ bilingual: true });
    server.state.testedFingerprint = "fingerprint-one";
    server.state.readiness = "ready";
    server.state.authorizationId = "50000000-0000-4000-8000-000000000001";
    const host = mount(server.revision, "owner");

    await vi.waitFor(() =>
      expect(buttonNamed(host, "Send to 412 people now")).toBeDefined(),
    );
    const review = host.querySelector(".send-review")!;
    expect(review.textContent).toContain("Going to 412 people.");
    expect(
      [...review.querySelectorAll(".send-review-languages li")].map(
        (line) => line.textContent,
      ),
    ).toEqual(["In English: 400 people.", "In French: 12 people."]);
    expect(review.textContent).toContain(
      "German has missing translations, so its readers get the English email.",
    );
  });

  it("names each language's count when every person gets one language, not the default (ADR-0071)", async () => {
    const server = fakeNewsletterServer({
      bilingual: true,
      recipientCountByLanguage: { fr: 412 },
    });
    server.state.testedFingerprint = "fingerprint-one";
    server.state.readiness = "ready";
    server.state.authorizationId = "50000000-0000-4000-8000-000000000001";
    const host = mount(server.revision, "owner");

    await vi.waitFor(() =>
      expect(buttonNamed(host, "Send to 412 people now")).toBeDefined(),
    );
    const review = host.querySelector(".send-review")!;
    // The review's subject is the English one, so the review must say that
    // every person gets the French email.
    expect(
      [...review.querySelectorAll(".send-review-languages li")].map(
        (line) => line.textContent,
      ),
    ).toEqual(["In English: 0 people.", "In French: 412 people."]);
  });

  it("says 1 person for one and people for any other count, 0 included (ADR-0071)", async () => {
    const server = fakeNewsletterServer({
      bilingual: true,
      recipientCountByLanguage: { fr: 1 },
    });
    server.state.testedFingerprint = "fingerprint-one";
    server.state.readiness = "ready";
    server.state.authorizationId = "50000000-0000-4000-8000-000000000001";
    const host = mount(server.revision, "owner");

    await vi.waitFor(() =>
      expect(host.querySelector(".send-review-languages")).not.toBeNull(),
    );
    const review = host.querySelector(".send-review")!;
    expect(
      [...review.querySelectorAll(".send-review-languages li")].map(
        (line) => line.textContent,
      ),
    ).toEqual(["In English: 0 people.", "In French: 1 person."]);
  });

  it("adds no language line to a campaign in one language", async () => {
    const server = fakeNewsletterServer();
    server.state.testedFingerprint = "fingerprint-one";
    server.state.readiness = "ready";
    server.state.authorizationId = "50000000-0000-4000-8000-000000000001";
    const host = mount(server.revision, "owner");

    await vi.waitFor(() =>
      expect(buttonNamed(host, "Send to 412 people now")).toBeDefined(),
    );
    const review = host.querySelector(".send-review")!;
    expect(review.textContent).toContain("Going to 412 people.");
    expect(review.querySelector(".send-review-languages")).toBeNull();
  });

  it("stops a test before the request when the test recipients do not fit every language", async () => {
    const server = fakeNewsletterServer({
      bilingual: true,
      testRecipientIds: ["membership-a", "membership-b", "membership-c"],
    });
    server.state.readiness = "ready";
    const host = mount(server.revision, "editor");

    await vi.waitFor(() =>
      expect(host.textContent).toContain(
        "A test email goes out in every language. This campaign has 2 " +
          "languages, so one test can go to at most 2 people. Choose fewer " +
          "test recipients.",
      ),
    );
    expect(buttonNamed(host, "Send the site owner a test")!.disabled).toBe(true);
    expect(server.commands).toHaveLength(0);
  });
});

import { describe, expect, it } from "vitest";

import {
  brevoAcceptedMessageIds,
  brevoCampaignMessageBody,
} from "./brevo-campaign-message-request";

const english = {
  language: "en",
  subject: "A harbour update",
  htmlContent: "<html lang=\"en\">English</html>",
  textContent: "English",
};
const french = {
  language: "fr",
  subject: "Des nouvelles du port",
  htmlContent: "<html lang=\"fr\">Français</html>",
  textContent: "Français",
};
const sender = { email: "sender@example.test", name: "Foundry Sender" };
const envelope = {
  tag: "operation-1",
  idempotencyKey: "operation-1",
  custom: "foundry_bulk_operation:operation-1|foundry_bulk_proof:proof",
};

describe("one Brevo request for every language (ADR-0071)", () => {
  it("puts the default email in the global parameters and overrides only another language's versions", () => {
    const body = brevoCampaignMessageBody({
      sender,
      emails: [english, french],
      versions: [
        { addresses: ["one@example.test"], language: "en" },
        { addresses: ["two@example.test"], language: "fr" },
      ],
      ...envelope,
    });

    expect(body).toEqual({
      sender,
      messageVersions: [
        { to: [{ email: "one@example.test" }] },
        {
          to: [{ email: "two@example.test" }],
          subject: french.subject,
          htmlContent: french.htmlContent,
          textContent: french.textContent,
        },
      ],
      subject: english.subject,
      htmlContent: english.htmlContent,
      textContent: english.textContent,
      tags: ["operation-1"],
      headers: {
        "Idempotency-Key": "operation-1",
        "X-Mailin-custom": envelope.custom,
      },
    });
  });

  it("sends nothing new about a person: no attribute, tag, list or parameter in a version", () => {
    const body = brevoCampaignMessageBody({
      sender,
      emails: [english, french],
      versions: [{ addresses: ["two@example.test"], language: "fr" }],
      ...envelope,
    }) as { messageVersions: ReadonlyArray<Record<string, unknown>> };

    for (const version of body.messageVersions) {
      expect(Object.keys(version).sort()).toEqual(
        ["htmlContent", "subject", "textContent", "to"].sort(),
      );
    }
    expect(JSON.stringify(body)).not.toContain('"fr"');
    expect(body).not.toHaveProperty("params");
    expect(body).not.toHaveProperty("listIds");
    expect(body).not.toHaveProperty("attributes");
  });

  it("refuses a version in a language that has no email", () => {
    expect(() =>
      brevoCampaignMessageBody({
        sender,
        emails: [english],
        versions: [{ addresses: ["two@example.test"], language: "fr" }],
        ...envelope,
      }),
    ).toThrow("brevo_message_version_language_unknown");
  });

  it("reads one message id per version, or nothing", () => {
    expect(brevoAcceptedMessageIds({ messageIds: ["<a>", "<b>"] }, 2)).toEqual([
      "<a>",
      "<b>",
    ]);
    expect(brevoAcceptedMessageIds({ messageIds: ["<a>"] }, 2)).toBeNull();
    expect(brevoAcceptedMessageIds({ messageIds: ["<a>", "<a>"] }, 2)).toBeNull();
    expect(brevoAcceptedMessageIds({ messageId: "<a>" }, 1)).toBeNull();
  });
});

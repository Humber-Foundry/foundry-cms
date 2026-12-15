import { describe, expect, it } from "vitest";

import { newsletterSignupEnvelope } from "./newsletter-signup-envelope";

describe("newsletterSignupEnvelope", () => {
  const input = {
    schemaVersion: "1.0.0",
    submissionId: "3f6c2b3a-6f0f-4a19-9d2b-2f52f4a2a111",
    email: "lecteur@example.test",
    consentWording: "Nous vous envoyons l’infolettre.",
    collectionSurface: "https://example.test/fr/",
    turnstileToken: "token",
    startedAt: "2026-03-01T10:00:00.000Z",
    language: "fr",
  };

  it("sends the language of the page with the sentence on screen (#303)", () => {
    expect(newsletterSignupEnvelope(input)).toStrictEqual({
      schemaVersion: "1.0.0",
      submissionId: input.submissionId,
      email: input.email,
      consentWording: input.consentWording,
      collectionSurface: input.collectionSurface,
      turnstileToken: "token",
      honeypot: "",
      startedAt: input.startedAt,
      language: "fr",
    });
  });

  it("sends the block the form is in, when it has one (#303)", () => {
    expect(newsletterSignupEnvelope({ ...input, block: "section_newsletter" })).toMatchObject({
      language: "fr",
      block: "section_newsletter",
    });
    expect(newsletterSignupEnvelope(input)).not.toHaveProperty("block");
  });
});

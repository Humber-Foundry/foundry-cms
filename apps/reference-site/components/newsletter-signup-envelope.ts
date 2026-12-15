/**
 * The body the newsletter signup block sends to `/api/newsletter/signup`.
 *
 * `language` is the language of the page, and `block` is the newsletter
 * block the form is in. The route keeps the consent sentence only when that
 * block on the reported page shows it in that language, and gives the signup
 * that language (#303). The route also takes a body with neither, from a page
 * built before #303.
 */
export type NewsletterSignupEnvelopeInput = Readonly<{
  schemaVersion: string;
  submissionId: string;
  email: string;
  /** The consent sentence on screen, as it stands. */
  consentWording: string;
  /** The address of the page the form is on. */
  collectionSurface: string;
  turnstileToken: string;
  /** When the visitor first saw the form, as an ISO-8601 instant. */
  startedAt: string;
  language: string;
  /** The newsletter block the form is in: its section id. */
  block?: string;
}>;

export function newsletterSignupEnvelope(input: NewsletterSignupEnvelopeInput) {
  return {
    schemaVersion: input.schemaVersion,
    submissionId: input.submissionId,
    email: input.email,
    consentWording: input.consentWording,
    collectionSurface: input.collectionSurface,
    turnstileToken: input.turnstileToken,
    honeypot: "",
    startedAt: input.startedAt,
    language: input.language,
    ...(input.block === undefined ? {} : { block: input.block }),
  };
}

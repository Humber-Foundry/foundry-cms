/**
 * The one Brevo request a campaign email goes out in, for a test and for a
 * bulk send alike (ADR-0071, amending ADR-0006).
 *
 * The body uses `messageVersions`. The default-language email is in the
 * global `subject`, `htmlContent` and `textContent`. Brevo documents that a
 * version may set its own `htmlContent` and `textContent` only when the
 * global parameters hold at least one of them, so both are always global. A
 * version in another language sets its own subject, HTML and text.
 *
 * A version carries the recipients and that content only. It carries no
 * contact attribute, tag, list or parameter, so nothing new about a person
 * reaches Brevo: not even the language, except as the words of the email.
 *
 * A test uses the same builder as a bulk send, so the Owner's confirmed test
 * in each language shows what Brevo really does with this request before any
 * approval.
 */

export type BrevoCampaignEmail = Readonly<{
  language: string;
  subject: string;
  htmlContent: string;
  textContent: string;
}>;

export type BrevoCampaignMessageVersion = Readonly<{
  addresses: ReadonlyArray<string>;
  language: string;
}>;

export function brevoCampaignMessageBody({
  sender,
  emails,
  versions,
  tag,
  idempotencyKey,
  custom,
}: {
  sender: Readonly<{ email: string; name: string }>;
  /** The default-language email first, then each other language. */
  emails: ReadonlyArray<BrevoCampaignEmail>;
  versions: ReadonlyArray<BrevoCampaignMessageVersion>;
  tag: string;
  idempotencyKey: string;
  custom: string;
}): Readonly<Record<string, unknown>> {
  const defaultEmail = emails[0];
  if (defaultEmail === undefined) {
    throw new Error("brevo_message_default_email_missing");
  }
  const byLanguage = new Map(emails.map((email) => [email.language, email]));
  return {
    sender: { email: sender.email, name: sender.name },
    messageVersions: versions.map(({ addresses, language }) => {
      const email = byLanguage.get(language);
      if (email === undefined) {
        throw new Error("brevo_message_version_language_unknown");
      }
      const to = addresses.map((address) => ({ email: address }));
      return email === defaultEmail
        ? { to }
        : {
            to,
            subject: email.subject,
            htmlContent: email.htmlContent,
            textContent: email.textContent,
          };
    }),
    subject: defaultEmail.subject,
    htmlContent: defaultEmail.htmlContent,
    textContent: defaultEmail.textContent,
    tags: [tag],
    headers: {
      "Idempotency-Key": idempotencyKey,
      "X-Mailin-custom": custom,
    },
  };
}

function messageId(value: unknown) {
  return typeof value === "string" && value.length > 0 && value.length <= 512
    ? value
    : null;
}

/**
 * The message ids Brevo gives a `messageVersions` request: one distinct id
 * per version, in order, or null when the answer is anything else.
 */
export function brevoAcceptedMessageIds(
  body: unknown,
  expectedVersions: number,
): ReadonlyArray<string> | null {
  if (typeof body !== "object" || body === null) return null;
  const ids = "messageIds" in body ? body.messageIds : null;
  if (!Array.isArray(ids) || ids.length !== expectedVersions) return null;
  const normalized = ids.map(messageId);
  return normalized.some((id) => id === null) ||
    new Set(normalized).size !== normalized.length
    ? null
    : (normalized as ReadonlyArray<string>);
}

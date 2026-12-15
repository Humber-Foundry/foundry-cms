"use client";

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { langAttribute, languageMarkedText, type TextLanguages } from "./language-text";

import {
  fallbackProductLanguage,
  productStringsFor,
  type ProductStrings,
} from "../src/product-strings";
import { contactFormEnvelope } from "./contact-form-envelope";
import { loadTurnstile } from "./turnstile";
import { useFirstUse, useHydrated } from "./use-first-use";
import { useStatusNote } from "./use-status-note";

/**
 * The public contact form.
 *
 * A visitor writes their name, an address to reply to, and a message. The form
 * posts to the site's own public form route, which checks the message for
 * automated traffic before it saves anything. The saved message then appears in
 * Messages in the dashboard.
 *
 * The form asks the server whether it works only when a visitor starts to use
 * it: the first focus or input in the form, or the visitor scrolls (wheel,
 * touch, pointer or key) and the form is then in view. A form that is already
 * in view when the page loads does not count as use. The form asks at most one
 * time per page view, and a page load alone asks nothing. Once the page has
 * hydrated, the fields take input while the answer is on its way. The send
 * button waits for the answer. When the answer says the form does not work, or no answer
 * comes, the form says that it is not ready. The newsletter signup form does
 * the same. See ADR-0001.
 *
 * On an editing surface — the page editor and the Design preview — the form
 * sends nothing at all. See ADR-0044.
 */

/**
 * What the server said this form needs before it can send: the site key the
 * widget draws with, the action name the check must claim, and the form's
 * schema version. The server refuses a message that claims any other action,
 * so none of these is guessed here.
 */
type FormContract = Readonly<{
  siteKey: string;
  turnstileAction: string;
  schemaVersion: string;
}>;

type Status =
  // The server has not said yet whether the form works: the visitor has not
  // started to use the form, or the answer is on its way.
  | { state: "unknown" }
  | { state: "unavailable" }
  | ({ state: "ready" } & FormContract)
  | ({ state: "sending" } & FormContract)
  | { state: "done" }
  | ({ state: "error"; message: ContactFormErrorKey } & FormContract);

type ContactFormStrings = ProductStrings["contactForm"];

/** The product strings the form shows when a message cannot be sent. */
type ContactFormErrorKey = keyof Pick<
  ContactFormStrings,
  "finishCheck" | "tooManyTries" | "notTakingMessages" | "sendFailed" | "serverUnreachable"
>;

/** The product string of the form's one status note in each state. */
function noteKey(status: Status): keyof ContactFormStrings {
  switch (status.state) {
    case "done":
      return "sent";
    case "unavailable":
      return "unavailable";
    case "error":
      return status.message;
    default:
      return "privacyNote";
  }
}

export type ContactFormProps = Readonly<{
  /** The declared public form this block sends to. */
  formId: string;
  title: string;
  body: string;
  actionLabel: string;
  /** The id the section's `aria-labelledby` points at. */
  titleId?: string;
  /** True inside the dashboard editor, where the form must not send anything. */
  previewOnly?: boolean;
  /** The language of the page, for the form's fixed text. Defaults to `en`. */
  language?: string;
  /** See `TextLanguages`. Absent on a page in the default language. */
  textLanguages?: TextLanguages<"title" | "body" | "actionLabel">;
  /**
   * Each owner text as the editor canvas draws it: dimmed with its "needs
   * French" mark when it has no translation (#341). Set only on the editor
   * canvas. The form still sends the plain text.
   */
  canvasText?: Partial<Record<"title" | "body" | "actionLabel", ReactNode>>;
  /**
   * The language of each product string that is not in the page language
   * (`productStringMarks`). Set only on a page with a language in its
   * address (ADR-0061).
   */
  stringLanguages?: TextLanguages<keyof ContactFormStrings>;
}>;

export function ContactForm({
  formId,
  title,
  body,
  actionLabel,
  titleId,
  previewOnly = false,
  language = fallbackProductLanguage,
  textLanguages,
  stringLanguages,
  canvasText,
}: ContactFormProps) {
  const strings = productStringsFor(language).contactForm;
  /** One product string, marked with its language when that is not the page language. */
  const productText = (key: keyof ContactFormStrings) =>
    languageMarkedText(stringLanguages?.[key], strings[key]);
  const nameId = useId();
  const emailId = useId();
  const messageId = useId();
  const statusId = useId();
  const [status, setStatus] = useState<Status>(
    previewOnly
      ? { state: "ready", siteKey: "", turnstileAction: "", schemaVersion: "" }
      : { state: "unknown" },
  );
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [message, setMessage] = useState("");
  const startedAt = useRef(new Date().toISOString());
  const challenge = useRef<HTMLDivElement | null>(null);
  const widgetId = useRef<string | undefined>(undefined);
  const token = useRef("");
  const endpoint = `/api/forms/${encodeURIComponent(formId)}/submissions`;

  // The status check runs later, at the first use, so `checkStatus` exists
  // by then.
  const firstUse = useFirstUse<HTMLDivElement>(!previewOnly, (signal) => {
    void checkStatus(signal);
  });

  // A change to "unavailable" removes the fields, and focus may be in one of
  // them. So every such change goes through here, and the focus is read
  // first.
  const { note, readFocus } = useStatusNote(
    status.state === "unavailable",
    firstUse.ref,
  );
  const becomeUnavailable = useCallback(() => {
    readFocus();
    setStatus({ state: "unavailable" });
  }, [readFocus]);

  const checkStatus = useCallback(async (signal: AbortSignal) => {
    try {
      const response = await fetch(endpoint, {
        headers: { accept: "application/json" },
        signal,
      });
      const value = (await response.json()) as {
        available?: boolean;
        schemaVersion?: string | null;
        turnstileAction?: string | null;
        turnstileSiteKey?: string | null;
      };
      if (signal.aborted) return;
      if (
        value.available !== true ||
        !value.turnstileSiteKey ||
        !value.turnstileAction ||
        !value.schemaVersion
      ) {
        becomeUnavailable();
        return;
      }
      setStatus({
        state: "ready",
        siteKey: value.turnstileSiteKey,
        turnstileAction: value.turnstileAction,
        schemaVersion: value.schemaVersion,
      });
    } catch {
      if (!signal.aborted) becomeUnavailable();
    }
  }, [becomeUnavailable, endpoint]);

  const siteKey = "siteKey" in status ? status.siteKey : "";
  const turnstileAction =
    "turnstileAction" in status ? status.turnstileAction : "";

  useEffect(() => {
    if (previewOnly || siteKey === "" || challenge.current === null) return;
    if (widgetId.current !== undefined) return;
    let cancelled = false;
    void (async () => {
      try {
        await loadTurnstile();
        if (cancelled || challenge.current === null) return;
        widgetId.current = window.turnstile?.render(challenge.current, {
          sitekey: siteKey,
          action: turnstileAction,
          // Flexible sizing fills the widget's container, so the check stays
          // as wide as the fields above it.
          size: "flexible",
          callback: (value: string) => {
            token.current = value;
          },
          "expired-callback": () => {
            token.current = "";
          },
        });
      } catch {
        if (!cancelled) becomeUnavailable();
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [becomeUnavailable, previewOnly, siteKey, turnstileAction]);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // A refused try must be tryable again. `error` keeps everything the server
    // said, so the form is still able to send.
    if (previewOnly || (status.state !== "ready" && status.state !== "error")) {
      return;
    }
    const contract: FormContract = {
      siteKey,
      turnstileAction,
      schemaVersion: status.schemaVersion,
    };
    if (token.current === "") {
      setStatus({
        state: "error",
        ...contract,
        message: "finishCheck",
      });
      return;
    }
    setStatus({ state: "sending", ...contract });
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(
          contactFormEnvelope({
            schemaVersion: contract.schemaVersion,
            submissionId: crypto.randomUUID(),
            name,
            email,
            message,
            turnstileToken: token.current,
            startedAt: startedAt.current,
            language,
          }),
        ),
      });
      if (response.status === 201) {
        setStatus({ state: "done" });
        return;
      }
      window.turnstile?.reset(widgetId.current);
      token.current = "";
      setStatus({
        state: "error",
        ...contract,
        message:
          response.status === 429
            ? "tooManyTries"
            : response.status === 503
              ? "notTakingMessages"
              : "sendFailed",
      });
    } catch {
      window.turnstile?.reset(widgetId.current);
      token.current = "";
      setStatus({
        state: "error",
        ...contract,
        message: "serverUnreachable",
      });
    }
  }

  // Once the page has hydrated, the fields take input before the answer
  // comes, so a visitor can start. A message is sent only after the server has
  // said the form works.
  const hydrated = useHydrated();
  const busy = previewOnly || !hydrated || status.state === "sending";
  const cannotSend = busy || status.state === "unknown";

  return (
    <div
      className="contact-form"
      ref={firstUse.ref}
      onFocus={firstUse.onFocus}
      onInput={firstUse.onInput}
    >
      <h2 className="contact-form-title" id={titleId} lang={textLanguages?.title}>
        {canvasText?.title ?? title}
      </h2>
      <p className="contact-form-body" lang={textLanguages?.body}>{canvasText?.body ?? body}</p>

      {status.state === "done" || status.state === "unavailable" ? null : (
        <form className="contact-form-fields" onSubmit={submit} noValidate>
          <label className="contact-form-label" htmlFor={nameId}>
            {productText("nameLabel")}
          </label>
          <input
            className="contact-form-input"
            id={nameId}
            name="name"
            type="text"
            autoComplete="name"
            maxLength={100}
            required
            value={name}
            onChange={(event) => setName(event.target.value)}
            disabled={busy}
          />

          <label className="contact-form-label" htmlFor={emailId}>
            {productText("emailLabel")}
          </label>
          <input
            className="contact-form-input"
            id={emailId}
            name="email"
            type="email"
            inputMode="email"
            autoComplete="email"
            maxLength={254}
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            disabled={busy}
          />

          <label className="contact-form-label" htmlFor={messageId}>
            {productText("messageLabel")}
          </label>
          <textarea
            className="contact-form-input contact-form-message"
            id={messageId}
            name="message"
            rows={5}
            maxLength={2_000}
            required
            value={message}
            aria-describedby={statusId}
            onChange={(event) => setMessage(event.target.value)}
            disabled={busy}
          />

          {previewOnly ? null : (
            <div className="contact-form-check" ref={challenge} />
          )}
          <button
            className="contact-form-button"
            type="submit"
            disabled={cannotSend}
          >
            {status.state === "sending" ? (
              productText("sending")
            ) : canvasText?.actionLabel !== undefined ? (
              canvasText.actionLabel
            ) : textLanguages?.actionLabel === undefined ? (
              actionLabel
            ) : (
              <span lang={textLanguages.actionLabel}>{actionLabel}</span>
            )}
          </button>
          <noscript>
            <p className="contact-form-note">{productText("needsJavaScript")}</p>
          </noscript>
        </form>
      )}
      <p
        className="contact-form-note"
        id={statusId}
        ref={note}
        role="status"
        tabIndex={-1}
        {...langAttribute(stringLanguages?.[noteKey(status)])}
      >
        {strings[noteKey(status)]}
      </p>
    </div>
  );
}

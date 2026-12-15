"use client";

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { languageMarkedText, type TextLanguages } from "./language-text";
import { newsletterSignupEnvelope } from "./newsletter-signup-envelope";

import {
  newsletterSignupSchemaVersion,
  newsletterSignupTurnstileAction,
} from "../foundry/newsletter-signup-contract";
import {
  fallbackProductLanguage,
  productStringsFor,
  type ProductStrings,
} from "../src/product-strings";
import { loadTurnstile } from "./turnstile";
import { useFirstUse, useHydrated } from "./use-first-use";
import { useStatusNote } from "./use-status-note";

/**
 * The public newsletter signup form.
 *
 * A visitor types an address and gets one answer: check your inbox. Nothing is
 * added to the list until they open the link in the message, so this form never
 * says whether an address is already subscribed.
 *
 * The form asks the server whether signup works only when a visitor starts to
 * use it: the first focus or input in the form, or the visitor scrolls (wheel,
 * touch, pointer or key) and the form is then in view. A form that is already
 * in view when the page loads does not count as use. The form asks at most one
 * time per page view, and a page load alone asks nothing. Once the page has
 * hydrated, the field takes input while the answer is on its way, and the
 * button waits for the answer. When a setting is missing, or no answer comes,
 * the form says plainly that signup is not available and takes no address,
 * because an address it cannot confirm is an address it must not hold. See
 * ADR-0031.
 */

type Status =
  // The server has not said yet whether signup works: the visitor has not
  // started to use the form, or the answer is on its way.
  | { state: "unknown" }
  | { state: "unavailable" }
  | { state: "ready"; siteKey: string }
  | { state: "sending"; siteKey: string }
  | { state: "done" }
  | { state: "error"; siteKey: string; message: NewsletterSignupErrorKey };

type NewsletterSignupStrings = ProductStrings["newsletterSignup"];

/** The product strings the form shows when a signup fails. */
type NewsletterSignupErrorKey = keyof Pick<
  NewsletterSignupStrings,
  "finishCheck" | "tooManyTries" | "checkAddress" | "serverUnreachable"
>;

/**
 * The product string of the form's one status note in each state, or
 * `null` until something happens: then the note is the consent sentence
 * the owner wrote.
 */
function noteKey(status: Status): keyof NewsletterSignupStrings | null {
  switch (status.state) {
    case "done":
      return "confirmationSent";
    case "unavailable":
      return "unavailable";
    case "error":
      return status.message;
    default:
      return null;
  }
}

export type NewsletterSignupFormProps = Readonly<{
  title: string;
  body: string;
  consentNote: string;
  actionLabel: string;
  /** The id the section's `aria-labelledby` points at. */
  titleId?: string;
  /**
   * The newsletter block this form is in: its section id. The signup route
   * checks the sentence against this block (#303).
   */
  block?: string;
  /** True inside the dashboard editor, where the form must not send anything. */
  previewOnly?: boolean;
  /** The language of the page, for the form's fixed text. Defaults to `en`. */
  language?: string;
  /** See `TextLanguages`. Absent on a page in the default language. */
  textLanguages?: TextLanguages<"title" | "body" | "actionLabel" | "consentNote">;
  /**
   * Each owner text as the editor canvas draws it: dimmed with its "needs
   * French" mark when it has no translation (#341). Set only on the editor
   * canvas. The form still sends the plain text.
   */
  canvasText?: Partial<Record<"title" | "body" | "actionLabel" | "consentNote", ReactNode>>;
  /**
   * The language of each product string that is not in the page language
   * (`productStringMarks`). Set only on a page with a language in its
   * address (ADR-0061).
   */
  stringLanguages?: TextLanguages<keyof NewsletterSignupStrings>;
}>;

export function NewsletterSignupForm({
  title,
  body,
  consentNote,
  actionLabel,
  titleId,
  block,
  previewOnly = false,
  language = fallbackProductLanguage,
  textLanguages,
  stringLanguages,
  canvasText,
}: NewsletterSignupFormProps) {
  const strings = productStringsFor(language).newsletterSignup;
  /** One product string, marked with its language when that is not the page language. */
  const productText = (key: keyof NewsletterSignupStrings) =>
    languageMarkedText(stringLanguages?.[key], strings[key]);
  const fieldId = useId();
  const statusId = useId();
  const [status, setStatus] = useState<Status>(
    previewOnly ? { state: "ready", siteKey: "" } : { state: "unknown" },
  );
  const [email, setEmail] = useState("");
  const startedAt = useRef(new Date().toISOString());
  const challenge = useRef<HTMLDivElement | null>(null);
  const widgetId = useRef<string | undefined>(undefined);
  const token = useRef("");

  // The status check runs later, at the first use, so `checkStatus` exists
  // by then.
  const firstUse = useFirstUse<HTMLDivElement>(!previewOnly, (signal) => {
    void checkStatus(signal);
  });

  // A change to "unavailable" removes the field, and focus may be in it. So
  // every such change goes through here. The focus is read first, except
  // after a send: the send disables the field and the button, so `submit`
  // reads the focus at the start of the send.
  const { note, readFocus } = useStatusNote(
    status.state === "unavailable",
    firstUse.ref,
  );
  const becomeUnavailable = useCallback(
    (focusAlreadyRead = false) => {
      if (!focusAlreadyRead) readFocus();
      setStatus({ state: "unavailable" });
    },
    [readFocus],
  );

  const checkStatus = useCallback(async (signal: AbortSignal) => {
    try {
      const response = await fetch("/api/newsletter/signup", {
        headers: { accept: "application/json" },
        signal,
      });
      const value = (await response.json()) as {
        available?: boolean;
        turnstileSiteKey?: string | null;
      };
      if (signal.aborted) return;
      if (value.available !== true || !value.turnstileSiteKey) {
        becomeUnavailable();
        return;
      }
      setStatus({ state: "ready", siteKey: value.turnstileSiteKey });
    } catch {
      if (!signal.aborted) becomeUnavailable();
    }
  }, [becomeUnavailable]);

  const siteKey = "siteKey" in status ? status.siteKey : "";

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
          action: newsletterSignupTurnstileAction,
          // Flexible sizing fills the widget's container instead of the
          // fixed 300px "normal" width, so it stays as wide as the field
          // and button row it sits under rather than narrower than it.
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
  }, [becomeUnavailable, previewOnly, siteKey]);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // A refused try must be tryable again. `error` keeps the site key, so the
    // form is still able to send.
    if (
      previewOnly ||
      (status.state !== "ready" && status.state !== "error")
    ) {
      return;
    }
    if (token.current === "") {
      setStatus({
        state: "error",
        siteKey,
        message: "finishCheck",
      });
      return;
    }
    // The send disables the field and the button, and a disabled control
    // loses focus. So the focus is read now, for a 503 answer below.
    readFocus();
    setStatus({ state: "sending", siteKey });
    try {
      const response = await fetch("/api/newsletter/signup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(
          newsletterSignupEnvelope({
            schemaVersion: newsletterSignupSchemaVersion,
            submissionId: crypto.randomUUID(),
            email,
            // The sentence on screen is sent as it stands. The server keeps
            // it only when this block on this page shows it in this
            // language, and records a fingerprint of those exact words as
            // the consent version.
            consentWording: consentNote,
            collectionSurface: window.location.href,
            turnstileToken: token.current,
            startedAt: startedAt.current,
            language,
            ...(block === undefined ? {} : { block }),
          }),
        ),
      });
      if (response.status === 202) {
        setStatus({ state: "done" });
        return;
      }
      window.turnstile?.reset(widgetId.current);
      token.current = "";
      if (response.status === 503) {
        becomeUnavailable(true);
        return;
      }
      setStatus({
        state: "error",
        siteKey,
        message:
          response.status === 429
            ? "tooManyTries"
            : "checkAddress",
      });
    } catch {
      window.turnstile?.reset(widgetId.current);
      token.current = "";
      setStatus({
        state: "error",
        siteKey,
        message: "serverUnreachable",
      });
    }
  }

  // Once the page has hydrated, the field takes input before the answer
  // comes, so a visitor can start. An address is sent only after the server
  // has said signup works.
  const hydrated = useHydrated();
  const busy = previewOnly || !hydrated || status.state === "sending";
  const cannotSend = busy || status.state === "unknown";

  const noteStringKey = noteKey(status);

  return (
    <div
      className="newsletter-signup"
      ref={firstUse.ref}
      onFocus={firstUse.onFocus}
      onInput={firstUse.onInput}
    >
      <h2 className="newsletter-signup-title" id={titleId} lang={textLanguages?.title}>
        {canvasText?.title ?? title}
      </h2>
      <p className="newsletter-signup-body" lang={textLanguages?.body}>{canvasText?.body ?? body}</p>

      {status.state === "done" || status.state === "unavailable" ? null : (
        <form className="newsletter-signup-form" onSubmit={submit} noValidate>
          <label className="newsletter-signup-label" htmlFor={fieldId}>
            {productText("emailLabel")}
          </label>
          <div className="newsletter-signup-row">
            <input
              className="newsletter-signup-input"
              id={fieldId}
              name="email"
              type="email"
              inputMode="email"
              autoComplete="email"
              required
              value={email}
              aria-describedby={statusId}
              onChange={(event) => setEmail(event.target.value)}
              disabled={busy}
            />
            <button
              className="newsletter-signup-button"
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
          </div>
          {previewOnly ? null : (
            <div className="newsletter-signup-check" ref={challenge} />
          )}
          <noscript>
            <p className="newsletter-signup-note">{productText("needsJavaScript")}</p>
          </noscript>
        </form>
      )}
      <p
        className="newsletter-signup-note"
        id={statusId}
        ref={note}
        role="status"
        tabIndex={-1}
        // Until something happens, the note is the owner's consent sentence.
        lang={noteStringKey === null ? textLanguages?.consentNote : stringLanguages?.[noteStringKey]}
      >
        {noteStringKey === null ? (canvasText?.consentNote ?? consentNote) : strings[noteStringKey]}
      </p>
    </div>
  );
}

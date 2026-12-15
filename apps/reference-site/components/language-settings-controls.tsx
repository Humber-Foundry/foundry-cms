"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";

import {
  translatedTextCount,
  type LanguageSettingsChange,
} from "@humber-foundry/site-definition";

import {
  revisionRefusalSentence,
  sendContentRevisionAttempt,
  type ContentRevisionAttempt,
} from "@/src/content-revision-client";

/** One site language as Settings lists it. */
export type LanguageRow = Readonly<{
  tag: string;
  name: string;
  isDefault: boolean;
  /** How many translated texts the site holds in this language. */
  translationCount: number;
  /** The word of this language's blog address: `/<lang>/<word>` (#302). */
  blogWord: string;
}>;

/** A language the owner can add, from the languages the product ships. */
export type OfferedLanguage = Readonly<{ tag: string; name: string }>;

/**
 * Settings' language controls (#376): add or remove a site language, choose
 * the default language, and turn language addresses on or off. With
 * language addresses on, the owner also chooses the blog address word of
 * each language (#302, ADR-0065).
 *
 * Every change is one request to the revisions route, saved as a new draft
 * revision (ADR-0004). It reaches the live site only when the owner publishes
 * the draft. After a change the page reloads, so every sentence on it is read
 * again from the draft.
 *
 * The address mode change moves every page, so it opens a confirm first. The
 * confirm lists this site's own addresses (`addressModeLines`), because there
 * are no redirects in v1 (spec #291 section 8).
 */
export function LanguageSettingsControls({
  languages,
  offered,
  defaultLock,
  addressMode,
  addressModeLines,
  workspaceId,
  schemaVersion,
  baseRevision,
  csrfToken,
}: {
  languages: ReadonlyArray<LanguageRow>;
  offered: ReadonlyArray<OfferedLanguage>;
  /** Why the default language cannot change, or `null` when it can. */
  defaultLock: string | null;
  addressMode: "single" | "prefixed";
  /** What each of this site's addresses shows after the address mode change. */
  addressModeLines: ReadonlyArray<string>;
  workspaceId: string;
  schemaVersion: string;
  baseRevision: number;
  csrfToken: string;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [mutationToken, setMutationToken] = useState(csrfToken);
  const [confirmingAddressMode, setConfirmingAddressMode] = useState(false);
  // The request whose result is not yet known, kept with its change. Only a
  // retry of the same change resends it; another change gets its own request.
  const pendingAttempt = useRef<{
    change: string;
    attempt: ContentRevisionAttempt;
  } | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const nextAddressMode = addressMode === "single" ? "prefixed" : "single";
  const addressModeLabel =
    nextAddressMode === "prefixed"
      ? "Turn on language addresses"
      : "Turn off language addresses";
  const toAdd = offered.filter(
    ({ tag }) => !languages.some((language) => language.tag === tag),
  );
  const currentDefault = languages.find(({ isDefault }) => isDefault);
  // A one-language site can choose any offered language as its one language,
  // before it adds another (spec #291 section 2.5). A site with more
  // languages chooses among its own.
  // The site's own language stays a choice even when it is not offered.
  const defaultChoices =
    languages.length === 1
      ? [
          ...languages,
          ...offered.filter(({ tag }) => tag !== languages[0]!.tag),
        ]
      : languages;

  useEffect(() => {
    const element = dialog.current;
    if (element === null) return;
    if (confirmingAddressMode && !element.open) element.showModal();
    if (!confirmingAddressMode && element.open) element.close();
  }, [confirmingAddressMode]);

  async function send(change: LanguageSettingsChange) {
    setBusy(true);
    setMessage(null);
    // A retry of the same change after an unknown result resends the same
    // key and body, so the draft never gets the change twice.
    const changeKey = JSON.stringify(change);
    const attempt: ContentRevisionAttempt =
      pendingAttempt.current?.change === changeKey
        ? pendingAttempt.current.attempt
        : {
            body: JSON.stringify({
              operation: "change_language_settings",
              workspaceId,
              schemaVersion,
              baseRevision,
              change,
            }),
            idempotencyKey: `language_settings:${crypto.randomUUID()}`,
          };
    pendingAttempt.current = { change: changeKey, attempt };
    try {
      const result = await sendContentRevisionAttempt({
        attempt,
        mutationToken,
      });
      setMutationToken(result.mutationToken);
      pendingAttempt.current = null;
      const body = result.body as Record<string, unknown> | null;
      if (result.response.status === 201) {
        window.location.reload();
        return;
      }
      const fields =
        typeof body?.fields === "object" && body.fields !== null
          ? (body.fields as Record<string, string>)
          : {};
      setMessage(
        result.response.status === 422 && fields.languages !== undefined
          ? fields.languages
          : revisionRefusalSentence(result.response.status, body),
      );
      setBusy(false);
      setConfirmingAddressMode(false);
    } catch {
      setMessage(
        "The result is not yet known. Trying again sends the exact same change, so nothing is duplicated.",
      );
      setBusy(false);
    }
  }

  function addLanguage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const language = new FormData(event.currentTarget).get("language");
    if (typeof language === "string") {
      void send({ kind: "add_language", language });
    }
  }

  function setDefaultLanguage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const language = new FormData(event.currentTarget).get("language");
    if (typeof language === "string" && language !== currentDefault?.tag) {
      void send({ kind: "set_default_language", language });
    }
  }

  function setBlogWord(language: string, event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const word = new FormData(event.currentTarget).get("word");
    if (typeof word === "string") {
      void send({ kind: "set_blog_word", language, word: word.trim() });
    }
  }

  function closeConfirm(event?: { preventDefault(): void }) {
    if (busy) {
      event?.preventDefault();
      return;
    }
    setConfirmingAddressMode(false);
  }

  return (
    <>
      <section aria-labelledby="site-languages">
        <h2 id="site-languages">Your languages</h2>
        <div className="inventory-table language-settings-table" role="table" aria-label="Site languages">
          {languages.map((language) => (
            <div className="inventory-row" role="row" key={language.tag}>
              <strong role="cell">{language.name}</strong>
              <span role="cell">
                {language.isDefault ? (
                  <span className="state-label">Default language</span>
                ) : language.translationCount === 0 ? (
                  "No translated texts yet"
                ) : (
                  translatedTextCount(language.translationCount)
                )}
              </span>
              <span role="cell" className="language-settings-actions">
                {language.isDefault ? null : (
                  <button
                    type="button"
                    className="copy-button"
                    disabled={busy}
                    onClick={() =>
                      void send({ kind: "remove_language", language: language.tag })
                    }
                  >
                    Remove {language.name}
                  </button>
                )}
              </span>
            </div>
          ))}
        </div>
        {toAdd.length === 0 ? (
          <p>
            Foundry offers {offered.map(({ name }) => name).join(" and ")}. The
            site has all of them.
          </p>
        ) : (
          <form className="language-settings-form" onSubmit={addLanguage}>
            <label>
              Add a language
              <select name="language" defaultValue={toAdd[0]!.tag}>
                {toAdd.map(({ tag, name }) => (
                  <option key={tag} value={tag}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            <button className="copy-button" type="submit" disabled={busy}>
              Add language
            </button>
          </form>
        )}
      </section>

      <section aria-labelledby="default-language">
        <h2 id="default-language">Default language</h2>
        <p>
          The default language holds the text you write first. Every other
          language is translated from it.
        </p>
        {languages.length === 1 ? (
          <p>
            The site has one language. A new default language changes the
            language of all its text. It does not translate the text.
          </p>
        ) : null}
        <form className="language-settings-form" onSubmit={setDefaultLanguage}>
          <label>
            Default language
            <select
              name="language"
              defaultValue={currentDefault?.tag}
              disabled={defaultLock !== null}
              aria-describedby={defaultLock === null ? undefined : "default-language-lock"}
            >
              {defaultChoices.map(({ tag, name }) => (
                <option key={tag} value={tag}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <button
            className="copy-button"
            type="submit"
            disabled={busy || defaultLock !== null}
          >
            Change default language
          </button>
        </form>
        {defaultLock === null ? null : (
          <p id="default-language-lock">{defaultLock}</p>
        )}
      </section>

      <section aria-labelledby="language-addresses">
        <h2 id="language-addresses">Addresses</h2>
        <button
          type="button"
          className="copy-button"
          disabled={busy}
          onClick={() => {
            setMessage(null);
            setConfirmingAddressMode(true);
          }}
        >
          {addressModeLabel}
        </button>
        {addressMode === "prefixed" ? (
          <>
            <h3>Blog address word</h3>
            <p>
              Each language has its own blog, at /language/word, such as
              /{languages[0]?.tag}/{languages[0]?.blogWord}. A new word
              changes the address of that language’s blog and its posts.
              Links to the old addresses stop working.
            </p>
            {languages.map((language) => (
              <form
                className="language-settings-form"
                key={language.tag}
                onSubmit={(event) => setBlogWord(language.tag, event)}
              >
                <label>
                  Blog address word in {language.name}
                  <input name="word" defaultValue={language.blogWord} />
                </label>
                <button className="copy-button" type="submit" disabled={busy}>
                  Save {language.name} blog address word
                </button>
              </form>
            ))}
          </>
        ) : null}
      </section>

      <p role="status" aria-live="polite">
        {message}
      </p>

      <dialog
        className="page-lifecycle-dialog language-settings-dialog"
        ref={dialog}
        aria-labelledby="address-mode-confirm-title"
        onCancel={closeConfirm}
        onClose={() => setConfirmingAddressMode(false)}
      >
        {confirmingAddressMode ? (
          <>
            <h2 id="address-mode-confirm-title">{addressModeLabel}?</h2>
            <p>
              Every page gets a new address. Old addresses are not sent on to
              the new ones, so links and bookmarks to them stop working:
            </p>
            <ul className="language-settings-moves">
              {addressModeLines.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
            <p>
              This is saved in your draft. Visitors see it only after you
              publish the draft.
            </p>
            <div className="revoke-confirm-actions">
              <button
                type="button"
                className="copy-button"
                disabled={busy}
                onClick={() => closeConfirm()}
              >
                Cancel
              </button>
              <button
                type="button"
                className="copy-button"
                disabled={busy}
                onClick={() =>
                  void send({ kind: "set_address_mode", addressMode: nextAddressMode })
                }
              >
                {busy ? "Working…" : addressModeLabel}
              </button>
            </div>
          </>
        ) : null}
      </dialog>
    </>
  );
}

"use client";

import { useEffect, useRef, useState } from "react";

import {
  sendContentRevisionAttempt,
  sendHumanMutationAttempt,
  type ContentRevisionAttempt,
} from "../src/content-revision-client";
import {
  blogMutationKey,
  blogOperationErrorCode,
  blogOperationErrorMessage,
  changeNotAcceptedMessage,
  changeNotConfirmedMessage,
  refusedSaveSentence,
  saveResultUnknownMessage,
} from "./blog-operations";

/**
 * The one way every Blog screen sends a change and says what came back.
 *
 * The posts list, the writing box and one post's own screen each send some of
 * the same commands (#230). Holding the busy flag, the sentence shown back,
 * the mutation token and the unfinished attempt in one place means the three
 * screens say the same words and retry the same way.
 *
 * Every accepted change reloads `returnTo`. Nothing here keeps a copy of what
 * the server holds: the screen is drawn again from the server's own answer, so
 * what the owner sees is the server's state and never this browser's memory.
 */
export function useBlogCommands({
  csrfToken,
  returnTo,
  unsavedText = false,
  newPost = false,
}: {
  csrfToken: string;
  /** The address to load once a change is accepted. */
  returnTo: string;
  /** The form holds text that is not saved, so leaving the page loses it. */
  unsavedText?: boolean;
  /** The form writes a post that was never saved. */
  newPost?: boolean;
}) {
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [mutationToken, setMutationToken] = useState(csrfToken);
  const [pendingAttempt, setPendingAttempt] =
    useState<ContentRevisionAttempt | null>(null);
  // An accepted save loads the page again. The text is saved then, so that
  // load gives no warning.
  const textSaved = useRef(false);

  // The browser warns before a reload, a closed tab or a link (every
  // dashboard link loads a new page) loses text that is not saved.
  useEffect(() => {
    if (!unsavedText) return;
    function warn(event: BeforeUnloadEvent) {
      if (textSaved.current) return;
      event.preventDefault();
    }
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsavedText]);

  /**
   * Sends one post edit to the content-revisions route.
   *
   * A request whose result never arrived is kept as `pendingAttempt` and sent
   * again unchanged, so a retry can never write the change twice. Only the
   * same change reuses it: a different change builds its own attempt, or the
   * first change would be written again under the second one's name.
   */
  async function sendRevisionCommand(body: unknown, operation: string) {
    const written = JSON.stringify(body);
    const { operation: command } = body as { operation?: unknown };
    const savesText =
      command === "create_blog_post" || command === "edit_blog_post";
    const attempt =
      pendingAttempt !== null && pendingAttempt.body === written
        ? pendingAttempt
        : { body: written, idempotencyKey: blogMutationKey(operation) };
    setPendingAttempt(attempt);
    setBusy(true);
    setMessage("");
    try {
      const result = await sendContentRevisionAttempt({
        attempt,
        mutationToken,
      });
      setMutationToken(result.mutationToken);
      if (!result.response.ok) {
        const sentence = savesText
          ? refusedSaveSentence(result.response.status, result.body, newPost)
          : changeNotAcceptedMessage;
        // A result that is not known keeps the attempt, so a retry sends
        // the same change under the same key.
        if (sentence === null) {
          setMessage(saveResultUnknownMessage);
          return;
        }
        setPendingAttempt(null);
        setMessage(sentence);
        return;
      }
      setPendingAttempt(null);
      if (savesText) textSaved.current = true;
      window.location.assign(returnTo);
    } catch {
      setMessage(saveResultUnknownMessage);
    } finally {
      setBusy(false);
    }
  }

  /** Sends the attempt that has not finished yet, exactly as it was built. */
  function retryPendingAttempt() {
    if (pendingAttempt === null) return;
    void sendRevisionCommand(
      JSON.parse(pendingAttempt.body),
      "retry-blog-post",
    );
  }

  /**
   * Sends one command to the blog-operations route (schedule, cancel
   * schedule, archive, restore, retry execution). On success this loads
   * `returnTo`, exactly like `sendRevisionCommand` does for the ordinary post
   * edits, so the reloaded server data always carries the exact current
   * schedule and archive state — there is no separate copy of it to go stale.
   */
  async function sendBlogOperation(body: unknown, operation: string) {
    setBusy(true);
    setMessage("");
    try {
      const result = await sendHumanMutationAttempt({
        url: "/api/foundry-cms/blog-operations",
        attempt: {
          body: JSON.stringify(body),
          idempotencyKey: blogMutationKey(operation),
        },
        mutationToken,
      });
      setMutationToken(result.mutationToken);
      if (!result.response.ok) {
        setMessage(
          blogOperationErrorMessage(blogOperationErrorCode(result.body)),
        );
        return;
      }
      window.location.assign(returnTo);
    } catch {
      setMessage(changeNotConfirmedMessage);
    } finally {
      setBusy(false);
    }
  }

  return {
    busy,
    /**
     * For a step that does not go through this hook — opening a preview, or
     * the approval a schedule needs first. Keep every control off while the
     * request is open, or a second press sends a second write under a new
     * key, and nothing collapses the two.
     */
    setBusy,
    message,
    setMessage,
    mutationToken,
    setMutationToken,
    pendingAttempt,
    sendRevisionCommand,
    sendBlogOperation,
    retryPendingAttempt,
  };
}

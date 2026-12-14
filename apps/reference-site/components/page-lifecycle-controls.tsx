"use client";

import { useEffect, useRef, useState } from "react";

import {
  sendContentRevisionAttempt,
  type ContentRevisionAttempt,
} from "@/src/content-revision-client";
import {
  editorPageHref,
  editorPagePublishedStateLabels,
  editorPagePublishedStateTones,
} from "@/src/editor-page-selection";
import { listOfLanguageNames } from "@/src/editor-language";
import {
  pageLanguageCountLine,
  type PageActionSummary,
} from "@/src/page-lifecycle-view";
import {
  DashboardActionMenu,
  type DashboardAction,
} from "./dashboard-action-menu";
import { DashboardList, DashboardListRow } from "./dashboard-list";
import { DashboardStateLabel } from "./dashboard-state-label";

/** Which dialog is open, and the page it is about. */
type OpenDialog = Readonly<{
  kind: "rename" | "duplicate" | "delete";
  page: PageActionSummary;
}>;

type FormState = Readonly<{
  title: string;
  slug: string;
  /** The languages the page is shown in ("This page in", #300). */
  languages: ReadonlyArray<string>;
}>;

/** The form before a dialog fills it in. It is never shown like this. */
const noPageChosen: FormState = { title: "", slug: "", languages: [] };

/**
 * Whether the page settings dialog shows "This page in: English, French".
 * Only a site with more than one language has it (spec #291 section 4.5).
 */
function hasLanguageChoice(page: PageActionSummary): boolean {
  return page.languages.length > 1;
}

/** The dialog's heading: "Page settings" once it holds the page's languages. */
function dialogTitle(current: OpenDialog): string {
  return current.kind === "rename" && hasLanguageChoice(current.page)
    ? "Page settings"
    : dialogShapes[current.kind].title;
}

/**
 * How one dialog is drawn: its heading, its submit button, and the boxes it
 * holds.
 *
 * `fields` is the one answer to "which boxes does this dialog draw". The
 * dialog reads it to decide whether to draw the page name and the web
 * address, and a refusal reads it to decide whether to show a sentence: a
 * refusal that names one of these boxes is shown beside that box, and a
 * refusal that names anything else reads as a sentence. The delete dialog
 * holds no box, so every refusal it gets reads as a sentence.
 */
const dialogShapes: Readonly<
  Record<
    OpenDialog["kind"],
    Readonly<{
      title: string;
      submitLabel: string;
      fields: ReadonlyArray<string>;
    }>
  >
> = {
  rename: {
    title: "Rename this page",
    submitLabel: "Save changes",
    fields: ["title", "slug", "languages"],
  },
  duplicate: {
    title: "Duplicate this page",
    submitLabel: "Duplicate page",
    fields: ["title", "slug"],
  },
  delete: {
    title: "Delete this page?",
    submitLabel: "Delete page",
    fields: [],
  },
};

/**
 * Every page of the draft, with the controls that rename, duplicate and
 * delete one.
 *
 * Pages are added by a connected agent through MCP `foundry.page.create`, not
 * from this screen. See ADR-0041.
 *
 * Each control sends one page operation to the revisions route, which runs the
 * application operation. Nothing here decides whether an operation is allowed:
 * it shows what the draft says, and it shows back whatever the application
 * refuses. A delete is confirmed in a dialog of this dashboard's own, never by
 * the browser's own confirmation box.
 */
export function PageLifecycleList({
  pages,
  workspaceId,
  schemaVersion,
  baseRevision,
  csrfToken,
  workspaceUrl,
}: {
  pages: ReadonlyArray<PageActionSummary>;
  workspaceId: string;
  schemaVersion: string;
  baseRevision: number;
  csrfToken: string;
  workspaceUrl: string;
}) {
  const [open, setOpen] = useState<OpenDialog | null>(null);
  const [form, setForm] = useState<FormState>(noPageChosen);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Readonly<Record<string, string>>>(
    {},
  );
  const [mutationToken, setMutationToken] = useState(csrfToken);
  const pendingAttempt = useRef<ContentRevisionAttempt | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const element = dialog.current;
    if (element === null) return;
    if (open !== null && !element.open) element.showModal();
    if (open === null && element.open) element.close();
  }, [open]);

  function start(next: OpenDialog) {
    pendingAttempt.current = null;
    setMessage(null);
    setFieldErrors({});
    setBusy(false);
    const languages = next.page.languages
      .filter(({ shown }) => shown)
      .map(({ tag }) => tag);
    setForm(
      next.kind === "duplicate"
        ? {
            title: next.page.duplicateTitle,
            slug: next.page.duplicateSlug,
            languages,
          }
        : { title: next.page.title, slug: next.page.slug, languages },
    );
    setOpen(next);
  }

  /**
   * Shut the dialog, unless a change is on its way.
   *
   * Escape and the backdrop both reach here through the dialog's own cancel
   * event. That event has to be stopped while busy, or the browser closes the
   * dialog while this component still believes it is open, and whatever the
   * server says next is never shown.
   */
  function close(event?: { preventDefault(): void }) {
    if (busy) {
      event?.preventDefault();
      return;
    }
    setOpen(null);
  }

  function bodyFor(current: OpenDialog): string {
    const common = { workspaceId, schemaVersion, baseRevision };
    if (current.kind === "delete") {
      return JSON.stringify({
        operation: "delete_page",
        ...common,
        pageId: current.page.id,
      });
    }
    return JSON.stringify({
      operation: current.kind === "rename" ? "rename_page" : "duplicate_page",
      ...common,
      pageId: current.page.id,
      title: form.title,
      slug: form.slug,
      ...(current.kind === "rename" && hasLanguageChoice(current.page)
        ? { languages: form.languages }
        : {}),
    });
  }

  async function submit(current: OpenDialog) {
    setBusy(true);
    setMessage(null);
    setFieldErrors({});
    // A retry after an unknown result resends the same key and the same body,
    // so it can never make a second page.
    const attempt: ContentRevisionAttempt = pendingAttempt.current ?? {
      body: bodyFor(current),
      idempotencyKey: `${current.kind}_page:${crypto.randomUUID()}`,
    };
    pendingAttempt.current = attempt;
    try {
      const result = await sendContentRevisionAttempt({
        attempt,
        mutationToken,
      });
      setMutationToken(result.mutationToken);
      const body = result.body as Record<string, unknown> | null;
      if (result.response.status === 201) {
        pendingAttempt.current = null;
        const createdPageId =
          typeof body?.pageId === "string" ? body.pageId : undefined;
        // A copy opens in the editor straight away. A rename or a delete
        // comes back to the list, which then shows what changed.
        window.location.assign(
          current.kind === "duplicate" && createdPageId !== undefined
            ? editorPageHref(workspaceUrl, createdPageId)
            : workspaceUrl,
        );
        return;
      }
      if (
        result.response.status === 422 &&
        typeof body?.fields === "object" &&
        body.fields !== null
      ) {
        pendingAttempt.current = null;
        const fields = body.fields as Record<string, string>;
        setFieldErrors(fields);
        // A refusal that names a box this dialog draws is shown beside that
        // box, and the dialog says nothing over the top of it. A refusal that
        // names anything else has no box to sit beside, so its own sentence —
        // which names what was wrong — is shown instead. An empty list names
        // nothing at all, so the dialog falls back to the general sentence.
        const boxesOnScreen = dialogShapes[current.kind].fields;
        const loose = Object.entries(fields).filter(
          ([key]) => !boxesOnScreen.includes(key),
        );
        setMessage(
          loose.length > 0
            ? loose.map(([, sentence]) => sentence).join(" ")
            : Object.keys(fields).length > 0
              ? null
              : refusalSentence(result.response.status, body),
        );
        setBusy(false);
        return;
      }
      pendingAttempt.current = null;
      setMessage(refusalSentence(result.response.status, body));
      setBusy(false);
    } catch {
      setMessage(
        "The result is not yet known. Trying again sends the exact same change, so nothing is duplicated.",
      );
      setBusy(false);
    }
  }

  const current = open;
  const showsNameAndAddress =
    current !== null && dialogShapes[current.kind].fields.length > 0;
  const slugChangeWarning =
    current !== null &&
    current.kind === "rename" &&
    current.page.isPublished &&
    form.slug !== current.page.slug;

  return (
    <>
      <DashboardList label="Your pages">
        {pages.map((page) => (
          <DashboardListRow
            key={page.id}
            href={editorPageHref(workspaceUrl, page.id)}
            title={page.title}
            note={<PageRowNote page={page} />}
            state={
              <DashboardStateLabel
                tone={editorPagePublishedStateTones[page.publishedState]}
              >
                {editorPagePublishedStateLabels[page.publishedState]}
              </DashboardStateLabel>
            }
            actions={
              <DashboardActionMenu
                label={`Actions for ${page.title}`}
                actions={rowActions(page, start)}
              />
            }
          />
        ))}
      </DashboardList>

      <dialog
        className="page-lifecycle-dialog"
        ref={dialog}
        aria-labelledby="page-lifecycle-title"
        onClose={close}
        onCancel={close}
      >
        {current === null ? null : (
          <form
            method="dialog"
            onSubmit={(event) => {
              event.preventDefault();
              void submit(current);
            }}
          >
            <h2 id="page-lifecycle-title">{dialogTitle(current)}</h2>
            {current.kind === "delete" ? (
              <DeleteExplanation page={current.page} />
            ) : null}
            {showsNameAndAddress ? (
              <>
                <p className="page-lifecycle-field">
                  <label htmlFor="page-lifecycle-name">Page name</label>
                  <input
                    id="page-lifecycle-name"
                    name="title"
                    type="text"
                    value={form.title}
                    autoComplete="off"
                    aria-invalid={fieldErrors.title !== undefined}
                    aria-describedby={
                      fieldErrors.title === undefined
                        ? undefined
                        : "page-lifecycle-name-error"
                    }
                    onChange={(event) =>
                      setForm((state) => ({
                        ...state,
                        title: event.target.value,
                      }))
                    }
                  />
                  {fieldErrors.title === undefined ? null : (
                    <span id="page-lifecycle-name-error" role="alert">
                      {fieldErrors.title}
                    </span>
                  )}
                </p>
                <p className="page-lifecycle-field">
                  <label htmlFor="page-lifecycle-address">Web address</label>
                  <input
                    id="page-lifecycle-address"
                    name="slug"
                    type="text"
                    value={form.slug}
                    autoComplete="off"
                    aria-invalid={fieldErrors.slug !== undefined}
                    aria-describedby={
                      fieldErrors.slug === undefined
                        ? "page-lifecycle-address-hint"
                        : "page-lifecycle-address-error"
                    }
                    onChange={(event) =>
                      setForm((state) => ({
                        ...state,
                        slug: event.target.value,
                      }))
                    }
                  />
                  <span id="page-lifecycle-address-hint">
                    Visitors reach this page at /{form.slug}
                  </span>
                  {fieldErrors.slug === undefined ? null : (
                    <span id="page-lifecycle-address-error" role="alert">
                      {fieldErrors.slug}
                    </span>
                  )}
                </p>
                {current.kind === "rename" && hasLanguageChoice(current.page) ? (
                  <PageLanguagesField
                    page={current.page}
                    chosen={form.languages}
                    error={fieldErrors.languages}
                    onChange={(languages) =>
                      setForm((state) => ({ ...state, languages }))
                    }
                  />
                ) : null}
              </>
            ) : null}
            {slugChangeWarning ? (
              <p className="page-lifecycle-warning" role="status">
                This page is on your site at {current.page.path}. When you
                publish this change, that old address stops working and
                visitors who saved it will not find the page.
              </p>
            ) : null}
            {message === null ? null : (
              <p className="page-lifecycle-message" role="alert">
                {message}
              </p>
            )}
            <div className="page-lifecycle-buttons">
              <button type="button" onClick={close} disabled={busy}>
                Cancel
              </button>
              <button
                type="submit"
                disabled={
                  busy ||
                  (current.kind === "delete" && !current.page.canDelete)
                }
              >
                {busy ? "Working…" : dialogShapes[current.kind].submitLabel}
              </button>
            </div>
          </form>
        )}
      </dialog>
    </>
  );
}

/**
 * The actions one page's menu holds.
 *
 * The home page's menu holds no Delete. Every site needs a home page, so a
 * delete could never succeed, and a control the owner cannot press is worse
 * than no control at all. Delete sits last and is drawn in the warning
 * colour, because it removes something.
 */
function rowActions(
  page: PageActionSummary,
  start: (next: OpenDialog) => void,
): ReadonlyArray<DashboardAction> {
  const actions: DashboardAction[] = [
    {
      id: "rename",
      label: hasLanguageChoice(page) ? "Page settings" : "Rename",
      onSelect: () => start({ kind: "rename", page }),
    },
    {
      id: "duplicate",
      label: "Duplicate",
      onSelect: () => start({ kind: "duplicate", page }),
    },
  ];
  if (!page.isHome) {
    actions.push({
      id: "delete",
      label: "Delete",
      tone: "destructive",
      onSelect: () => start({ kind: "delete", page }),
    });
  }
  return actions;
}

/** What a delete does, or what must change before it can happen. */
function DeleteExplanation({ page }: { page: PageActionSummary }) {
  // The home page has no Delete in its menu, so this dialog never opens for
  // it and needs no sentence about it.
  if (page.blockedBy.length > 0) {
    return (
      <>
        <p>
          {page.title} is still linked from {page.blockedBy.length === 1
            ? "one place"
            : `${page.blockedBy.length} places`}
          . Change {page.blockedBy.length === 1 ? "that link" : "those links"}{" "}
          first, then delete the page.
        </p>
        <ul className="page-lifecycle-blockers">
          {page.blockedBy.map((blocker) => (
            <li key={`${blocker.name}${blocker.href}`}>
              <a href={blocker.href}>{blocker.name}</a>
            </li>
          ))}
        </ul>
      </>
    );
  }
  return (
    <p>
      {page.title} at {page.path} will be taken out of this draft.{" "}
      {page.isPublished
        ? "It stays on your live site until you publish this change, and an earlier version can still be restored."
        : "It was never published, so nothing on your live site changes."}
    </p>
  );
}

/** One sentence for a refusal that names no single box. */
function refusalSentence(
  status: number,
  body: Record<string, unknown> | null,
): string {
  const reason = typeof body?.error === "string" ? body.error : "";
  if (status === 409 && reason === "revision_conflict") {
    return "This draft changed somewhere else — maybe in another tab. Reload this page before trying again.";
  }
  if (status === 409 && reason === "revision_stale") {
    return "This draft is behind your live site. Reload this page to start from the latest.";
  }
  if (status === 409) {
    return "That change was already sent with different details. Reload this page and try again.";
  }
  if (status === 403) {
    return "We could not check that request. Reload this page and try again.";
  }
  return "That did not work. Reload this page and try again.";
}

/**
 * The supporting lines of one page row: its address and, on a site with
 * more than one language, the languages it is shown in and one count line
 * for each other language, for example "French: 12 to write, 2 to check"
 * (spec #291 section 4.1). The page is listed once, whatever its languages.
 */
function PageRowNote({ page }: { page: PageActionSummary }) {
  if (page.languages.length < 2) return <>Address: {page.path}</>;
  const shownIn = page.languages.filter(({ shown }) => shown);
  return (
    <>
      Address: {page.path} · In{" "}
      {listOfLanguageNames(shownIn.map(({ tag }) => tag))}
      {page.languages
        .filter(({ tag }) => tag !== page.languages[0]!.tag)
        .map((language) => (
          <span
            key={language.tag}
            className="page-language-count"
            data-work={
              (language.missing ?? 0) + (language.outOfDate ?? 0) > 0 ? "true" : "false"
            }
          >
            {pageLanguageCountLine(language)}
          </span>
        ))}
    </>
  );
}

/**
 * "This page in: English, French" (spec #291 section 4.5). The page is shown
 * in each language that is ticked. The home page is shown in every language,
 * because each language needs a home page, so its boxes cannot change.
 */
function PageLanguagesField({
  page,
  chosen,
  error,
  onChange,
}: {
  page: PageActionSummary;
  chosen: ReadonlyArray<string>;
  error: string | undefined;
  onChange(languages: ReadonlyArray<string>): void;
}) {
  return (
    <fieldset
      className="page-lifecycle-field page-languages-field"
      aria-describedby={
        error === undefined
          ? page.isHome
            ? "page-languages-hint"
            : undefined
          : "page-languages-error"
      }
    >
      <legend>This page in</legend>
      <span className="page-languages-choices">
        {page.languages.map(({ tag, name }) => (
          <label key={tag}>
            <input
              type="checkbox"
              name="languages"
              value={tag}
              checked={chosen.includes(tag)}
              disabled={page.isHome}
              onChange={(event) =>
                onChange(
                  event.target.checked
                    ? page.languages
                        .map((language) => language.tag)
                        .filter((candidate) => candidate === tag || chosen.includes(candidate))
                    : chosen.filter((candidate) => candidate !== tag),
                )
              }
            />{" "}
            {name}
          </label>
        ))}
      </span>
      {page.isHome ? (
        <span id="page-languages-hint">
          The home page is shown in every language.
        </span>
      ) : null}
      {error === undefined ? null : (
        <span id="page-languages-error" role="alert">
          {error}
        </span>
      )}
    </fieldset>
  );
}

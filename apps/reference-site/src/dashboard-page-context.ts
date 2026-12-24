import "server-only";

import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { cache } from "react";

import {
  AccessDeniedError,
  type ContentActorId,
  type ContentRevision,
  type ContentWorkspaceId,
  ContentRevisionConfigurationError,
  isContentWorkspaceAccessError,
  createContentActorId,
  createContentWorkspaceId,
} from "@humber-foundry/application";
import type { SiteDefinition } from "@humber-foundry/site-definition";

import { AccessIdentityError } from "@/src/access-identity";
import { HumanAccessConfigurationError } from "@/src/human-access-configuration";
import { loadHumanAccessRequestContext } from "@/src/human-access-runtime";
import { createHumanMutationToken } from "@/src/human-mutation-runtime";
import {
  latestContentWorkspaceIdForActor,
  loadContentRevisionApplication,
  openDefaultContentWorkspace,
  openDefaultWorkspaceIdempotencyKey,
  requireExistingContentWorkspaceAccess,
} from "@/src/content-revision-runtime";
import { revisionPreviewGatewayUrl } from "@/src/content-revision-links";
import { installedSite } from "@/foundry/site-definition.server";
import { durableSchemaRecoveryEdits } from "@/src/content-schema-recovery";
import type { StaleRecoveryEdit } from "@/src/content-editor-recovery";
import { readStoredDraft } from "@/src/stored-draft-read";

/**
 * Every `/dash` route needs the same three things before it can render: who is
 * asking, what the published site says, and a token for mutations. Loading them
 * once per request keeps the route files short and stops each new destination
 * from repeating the access-error handling.
 */
export const loadDashboardAccess = cache(async () => {
  try {
    return await loadHumanAccessRequestContext(await headers());
  } catch (error) {
    if (
      error instanceof AccessIdentityError ||
      error instanceof AccessDeniedError ||
      error instanceof HumanAccessConfigurationError
    ) {
      notFound();
    }
    throw error;
  }
});

/**
 * The access context for a route that only signed-in members may open. Routes
 * call this when an invited-but-not-yet-active member has already been handled
 * by the dashboard layout.
 */
export const requireAuthorizedDashboardAccess = cache(async () => {
  const access = await loadDashboardAccess();
  if (access.state !== "authorized") {
    notFound();
  }
  return access;
});

export const loadPublishedDefinition = cache(
  async (): Promise<SiteDefinition> =>
    installedSite.application.queries.getPublishedSite(),
);

/**
 * The site as this person's own draft has it, or the published site when they
 * have not started a draft.
 *
 * A destination that only reads the site uses this. `loadDashboardWorkspace`
 * creates a workspace when there is none, which is right for an editing
 * destination and wrong for a screen that only looks at the site: opening it
 * must write nothing.
 */
export const loadEditedOrPublishedDefinition = cache(
  async (): Promise<SiteDefinition> => {
    const access = await requireAuthorizedDashboardAccess();
    const actorId = createContentActorId(access.membership.id);
    const latest = await latestContentWorkspaceIdForActor(actorId);
    if (latest === null) {
      return loadPublishedDefinition();
    }
    try {
      const application = await loadContentRevisionApplication(
        latest,
        actorId,
      );
      const published = await loadPublishedDefinition();
      // A draft under an older schema is read upgraded. A draft that cannot
      // be read shows the published site, as a draft that cannot be loaded
      // does below (#493).
      const current = await application.queries.getCurrent();
      const draft = readStoredDraft(
        current.definition,
        current.inputs.schemaVersion,
      );
      return draft.readable ? draft.definition : published;
    } catch (error) {
      // The draft cannot be read. The published site is still the truth about
      // what visitors see, so a read-only screen shows that rather than
      // failing.
      if (
        isContentWorkspaceAccessError(error) ||
        error instanceof ContentRevisionConfigurationError
      ) {
        return loadPublishedDefinition();
      }
      throw error;
    }
  },
);

export const loadMutationToken = cache(async (): Promise<string> => {
  const access = await requireAuthorizedDashboardAccess();
  return createHumanMutationToken(access.identity);
});

export type DashboardWorkspace = Readonly<{
  /** The workspace the owner is editing. It always exists. */
  workspaceId: ContentWorkspaceId;
  /**
   * The workspace's current revision. A workspace always has one. Its
   * definition is one a page can read: a draft under an older schema is
   * upgraded in memory, and a draft that cannot be read is replaced by the
   * published site. Its `inputs` are always the stored ones (#493).
   */
  contentRevision: ContentRevision;
  /**
   * Set when the stored draft cannot be read at all. `schemaRecovery` is then
   * empty, and the recovery screen gets no stored draft to read (#493).
   */
  storedDraftUnreadable?: true;
  previewUrl: string;
  contentStale: boolean;
  /**
   * Set when the draft was written against an older site schema. The owner has
   * to start a fresh workspace; these edits are what can be carried across.
   */
  schemaRecovery?: ReadonlyArray<StaleRecoveryEdit>;
  /** The `/dash` URL that keeps the current workspace selected. */
  activeWorkspaceUrl: string;
}>;

/**
 * Pick the workspace an editing route should open, and make sure it exists.
 *
 * A workspace id in `?workspace=` is only used when the person can still open
 * it. A stale or shared link therefore falls back to their own workspace
 * instead of a 404. When they have no workspace at all, this creates their
 * default one, so no destination has to ask a site owner to start a draft.
 */
async function resolveDashboardWorkspaceId(
  actorId: ContentActorId,
  requestedWorkspace?: string,
): Promise<ContentWorkspaceId> {
  // A malformed id is a bad link, not a failure worth reporting. Validating it
  // outside the access check keeps a real fault inside that check visible.
  let requested: ContentWorkspaceId | undefined;
  if (requestedWorkspace !== undefined) {
    try {
      requested = createContentWorkspaceId(requestedWorkspace);
    } catch {
      requested = undefined;
    }
  }

  if (requested !== undefined) {
    try {
      await requireExistingContentWorkspaceAccess(requested, actorId);
      return requested;
    } catch (error) {
      if (!isContentWorkspaceAccessError(error)) {
        throw error;
      }
    }
  }

  const latest = await latestContentWorkspaceIdForActor(actorId);
  if (latest !== null) {
    return latest;
  }
  return (
    await openDefaultContentWorkspace(
      actorId,
      openDefaultWorkspaceIdempotencyKey,
    )
  ).workspaceId;
}

/** The preserved draft a recovery screen offers to replace. */
export function preservedRevisionOf(workspace: DashboardWorkspace) {
  const { contentRevision } = workspace;
  return {
    workspaceId: contentRevision.workspaceId,
    revision: contentRevision.revision,
    schemaVersion: contentRevision.inputs.schemaVersion,
    // The stored draft. Recovery reads the pages of an old browser record
    // from it (#343). A draft that cannot be read gives none: only the
    // browser record's own edits can then be carried (#493).
    definition: workspace.storedDraftUnreadable
      ? undefined
      : contentRevision.definition,
  };
}

/**
 * Why a draft can no longer be saved, which decides what the recovery screen
 * promises. Only an older-schema draft carries edits out of the stored draft,
 * so the two cases must never be reported as one.
 */
export function recoveryReasonOf(
  workspace: DashboardWorkspace,
): "older-schema" | "site-updated" {
  return workspace.schemaRecovery === undefined
    ? "site-updated"
    : "older-schema";
}

/**
 * Resolve the workspace and its current revision for an editing route.
 *
 * `requestedWorkspace` comes from the `?workspace=` search parameter. The
 * returned workspace always exists and always holds a revision, so a
 * destination never has to render a "start a draft" step.
 */
export async function loadDashboardWorkspace(
  requestedWorkspace: string | undefined,
  routePath: string,
  // Required, though it is often absent: a destination that forgot it would
  // strand a person's preserved edits when the redirect below fires.
  staleRecovery: Readonly<{ id: string; sourceWorkspaceId: string }> | undefined,
): Promise<DashboardWorkspace> {
  const access = await requireAuthorizedDashboardAccess();
  const definition = await loadPublishedDefinition();
  const actorId = createContentActorId(access.membership.id);

  try {
    const workspaceId = await resolveDashboardWorkspaceId(
      actorId,
      requestedWorkspace,
    );
    const activeWorkspaceUrl = `${routePath}?workspace=${encodeURIComponent(
      workspaceId,
    )}`;

    // The URL asked for a workspace this person cannot open. Send them to the
    // one they did get, so the address bar and every sidebar link stop
    // carrying the dead id. A recovery in progress travels with them, or its
    // preserved edits would be stranded in the browser.
    if (
      requestedWorkspace !== undefined &&
      requestedWorkspace !== workspaceId
    ) {
      const destination = new URLSearchParams({ workspace: workspaceId });
      if (staleRecovery !== undefined) {
        destination.set("recovery", staleRecovery.id);
        destination.set("recoverFrom", staleRecovery.sourceWorkspaceId);
      }
      redirect(`${routePath}?${destination.toString()}`);
    }

    const contentApplication = await loadContentRevisionApplication(
      workspaceId,
      actorId,
    );
    const storedRevision = await contentApplication.queries.getCurrent();
    // The read of the stored draft for every editing page (#493). Nothing
    // is written: an older draft is upgraded in memory only.
    const draft = readStoredDraft(
      storedRevision.definition,
      storedRevision.inputs.schemaVersion,
    );
    const contentRevision: ContentRevision = {
      ...storedRevision,
      definition: draft.readable ? draft.definition : definition,
    };

    let schemaRecovery: ReadonlyArray<StaleRecoveryEdit> | undefined;
    if (!draft.readable) {
      // The existing older-schema recovery, with no stored edits: the
      // draft's own edits cannot be read (#493).
      schemaRecovery = [];
    } else if (
      storedRevision.inputs.schemaVersion !== definition.schemaVersion
    ) {
      const baseRevision = await contentApplication.queries.getRevision(0);
      if (baseRevision === null) {
        throw new ContentRevisionConfigurationError();
      }
      const base = readStoredDraft(
        baseRevision.definition,
        baseRevision.inputs.schemaVersion,
      );
      schemaRecovery = base.readable
        ? durableSchemaRecoveryEdits(base.definition, draft.definition)
        : [];
    }

    return {
      workspaceId,
      contentRevision,
      ...(draft.readable ? {} : { storedDraftUnreadable: true as const }),
      previewUrl: revisionPreviewGatewayUrl(
        contentRevision.workspaceId,
        contentRevision.revision,
      ),
      contentStale: !(await contentApplication.queries.isRevisionCurrent(
        contentRevision,
      )),
      schemaRecovery,
      activeWorkspaceUrl,
    };
  } catch (error) {
    // Either error here is an installation fault, not a person without a
    // draft: every path above either opens a workspace or creates one.
    if (
      isContentWorkspaceAccessError(error) ||
      error instanceof ContentRevisionConfigurationError
    ) {
      notFound();
    }
    throw error;
  }
}

/**
 * Read `?workspace=` and `?recovery=`/`?recoverFrom=` from a route's search
 * parameters. The recovery pair is only honoured when both are present and the
 * member can still open the workspace the edits came from.
 *
 * A pair that cannot be honoured is dropped rather than reported as a missing
 * page. Recovery edits are held in the person's own browser, so a stale or
 * shared link carries a pointer to edits this browser does not have; the
 * destination still has a workspace to open.
 */
export async function readWorkspaceSearchParams(
  searchParams: Promise<Record<string, string | string[] | undefined>>,
): Promise<
  Readonly<{
    workspace?: string;
    staleRecovery?: Readonly<{ id: string; sourceWorkspaceId: string }>;
  }>
> {
  const requested = await searchParams;
  const workspace =
    typeof requested.workspace === "string" ? requested.workspace : undefined;

  if (
    typeof requested.recovery !== "string" ||
    typeof requested.recoverFrom !== "string"
  ) {
    return { workspace };
  }

  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(
      requested.recovery,
    )
  ) {
    return { workspace };
  }

  // The source id is checked on its own, so a real fault inside the access
  // check below stays visible instead of looking like a bad link.
  let sourceWorkspaceId: ContentWorkspaceId;
  try {
    sourceWorkspaceId = createContentWorkspaceId(requested.recoverFrom);
  } catch {
    return { workspace };
  }

  const access = await requireAuthorizedDashboardAccess();
  const actorId = createContentActorId(access.membership.id);
  try {
    await requireExistingContentWorkspaceAccess(sourceWorkspaceId, actorId);
    return {
      workspace,
      staleRecovery: { id: requested.recovery, sourceWorkspaceId },
    };
  } catch (error) {
    if (isContentWorkspaceAccessError(error)) {
      return { workspace };
    }
    if (error instanceof ContentRevisionConfigurationError) {
      notFound();
    }
    throw error;
  }
}

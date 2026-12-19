import {
  AccessDeniedError,
  ContentApprovalInvalidError,
  ContentLanguageSettingsAuthorityError,
  ContentPublicationReleaseCheckFailedError,
  ContentPublicationValidationError,
  ContentRevisionConfigurationError,
  ContentWorkspaceAccessError,
  isContentWorkspaceAccessError,
  createContentActorId,
  createContentApprovalId,
  createContentPublicationId,
  createContentWorkspaceId,
  type ContentWorkspaceId,
} from "@humber-foundry/application";

import {
  AccessIdentityError,
  AccessIdentityUnavailableError,
} from "../../../../src/access-identity";
import {
  loadContentPublicationApplication,
  loadContentPublicationQueries,
  loadContentPublicationRestoreApplication,
} from "../../../../src/content-publication-runtime";
import {
  requireExistingContentWorkspaceAccess,
} from "../../../../src/content-revision-runtime";
import {
  contentWorkspaceIdForMutation,
} from "../../../../src/content-workspace-ids";
import {
  GitHubContentPublisherConfigurationError,
  ReleaseMarkerUnavailableError,
} from "../../../../src/github-content-publisher";
import { formatDashboardMoment } from "../../../../src/dashboard-time";
import { HumanAccessConfigurationError } from "../../../../src/human-access-configuration";
import {
  authorizeAuthenticatedHumanIdentity,
  loadHumanIdentityRequestContext,
} from "../../../../src/human-access-runtime";
import {
  executeIdempotentHumanMutation,
  HumanMutationExecutionNotStartedError,
  HumanMutationExecutionResumableError,
  HumanMutationIdempotencyError,
  verifyHumanMutation,
} from "../../../../src/human-mutation-runtime";
import {
  humanMutationResultHeader,
  recordedHumanMutationResult,
} from "../../../../src/human-mutation-protocol";
import { HumanRequestIntegrityError } from "../../../../src/human-request-integrity";
import { loadSiteTimeZone } from "../../../../src/site-time-zone";

type ApproveCommand = Readonly<{
  operation: "approve";
  workspaceId: string;
  revision: number;
  previewConfirmed: true;
}>;

type PublishCommand = Readonly<{
  operation: "publish";
  workspaceId: string;
  approvalId: string;
}>;

type RefreshCommand = Readonly<{
  operation: "refresh";
  workspaceId: string;
  publicationId: string;
}>;

type RetryDeploymentCommand = Readonly<{
  operation: "retry_deployment";
  workspaceId: string;
  publicationId: string;
}>;

type RestoreCommand = Readonly<{
  operation: "restore";
  sourcePublicationId: string;
}>;

function readCommand(
  value: unknown,
):
  | ApproveCommand
  | PublishCommand
  | RefreshCommand
  | RetryDeploymentCommand
  | RestoreCommand
  | null {
  if (
    typeof value !== "object" ||
    value === null ||
    !("operation" in value)
  ) {
    return null;
  }
  if (
    value.operation === "restore" &&
    "sourcePublicationId" in value &&
    typeof value.sourcePublicationId === "string"
  ) {
    return value as RestoreCommand;
  }
  if (
    !("workspaceId" in value) ||
    typeof value.workspaceId !== "string"
  ) {
    return null;
  }
  if (
    value.operation === "approve" &&
    "revision" in value &&
    Number.isSafeInteger(value.revision) &&
    (value.revision as number) >= 0 &&
    "previewConfirmed" in value &&
    value.previewConfirmed === true
  ) {
    return value as ApproveCommand;
  }
  if (
    value.operation === "publish" &&
    "approvalId" in value &&
    typeof value.approvalId === "string"
  ) {
    return value as PublishCommand;
  }
  if (
    (value.operation === "refresh" ||
      value.operation === "retry_deployment") &&
    "publicationId" in value &&
    typeof value.publicationId === "string"
  ) {
    return value as RefreshCommand | RetryDeploymentCommand;
  }
  return null;
}

function domainErrorResponse(error: unknown): Response | null {
  if (error instanceof ContentLanguageSettingsAuthorityError) {
    return Response.json(
      { error: error.code, message: error.message },
      { status: 403 },
    );
  }
  if (error instanceof ContentApprovalInvalidError) {
    return Response.json(
      { error: error.code },
      {
        status:
          error.code === "approval_not_found" ? 404 : 409,
      },
    );
  }
  if (error instanceof ContentPublicationValidationError) {
    // A repeated section id carries a sentence for the Owner that names the
    // id and its pages (ADR-0072).
    return Response.json(
      {
        error: error.code,
        ...(error.path === undefined ? {} : { path: error.path }),
        ...(error.sentence === undefined ? {} : { message: error.sentence }),
      },
      { status: 422 },
    );
  }
  if (isContentWorkspaceAccessError(error)) {
    return Response.json({ error: "workspace_access_denied" }, { status: 403 });
  }
  return null;
}

function recorded(response: Response) {
  const headers = new Headers(response.headers);
  headers.set(humanMutationResultHeader, recordedHumanMutationResult);
  return new Response(response.body, { status: response.status, headers });
}

async function authorized(request: Request) {
  const identity = await loadHumanIdentityRequestContext(request.headers);
  const access = await authorizeAuthenticatedHumanIdentity(identity);
  if (access.state !== "authorized") {
    throw new AccessDeniedError("membership_not_active");
  }
  return { identity, access };
}

export async function GET(request: Request) {
  try {
    const { access } = await authorized(request);
    const url = new URL(request.url);
    const workspaceParameter = url.searchParams.get("workspaceId");
    const publicationParameter = url.searchParams.get("publicationId");
    if (url.searchParams.get("view") === "history") {
      const queries = await loadContentPublicationQueries();
      const timeZone = await loadSiteTimeZone();
      // Each stored time keeps its value, and the server writes it as text
      // in the site's time zone beside it. The history view shows the text
      // and does not work the time out again (#390).
      const history = (await queries.listHistory()).map((entry) => ({
        ...entry,
        requestedAtText: formatDashboardMoment(
          entry.publication.requestedAt,
          timeZone,
        ),
        events: entry.events.map((event) => ({
          ...event,
          occurredAtText: formatDashboardMoment(event.occurredAt, timeZone),
        })),
      }));
      return Response.json(
        { history },
        { headers: { "cache-control": "no-store" } },
      );
    }
    if (workspaceParameter === null) {
      return Response.json({ error: "invalid_query" }, { status: 400 });
    }
    const workspaceId = createContentWorkspaceId(workspaceParameter);
    const actorId = createContentActorId(access.membership.id);
    await requireExistingContentWorkspaceAccess(workspaceId, actorId);
    const queries = await loadContentPublicationQueries();
    let publication;
    if (publicationParameter !== null) {
      publication = await queries.get(
        createContentPublicationId(publicationParameter),
      );
      if (
        publication !== null &&
        publication.workspaceId !== workspaceId
      ) {
        throw new ContentWorkspaceAccessError();
      }
    } else {
      publication = await queries.getLatest(workspaceId);
    }
    return Response.json(
      { publication },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    const domain = domainErrorResponse(error);
    if (domain !== null) {
      return domain;
    }
    if (error instanceof TypeError) {
      return Response.json({ error: "invalid_query" }, { status: 400 });
    }
    if (
      error instanceof AccessDeniedError ||
      error instanceof AccessIdentityError ||
      error instanceof HumanRequestIntegrityError
    ) {
      return Response.json({ error: "request_check_failed" }, { status: 403 });
    }
    if (
      error instanceof AccessIdentityUnavailableError ||
      error instanceof HumanAccessConfigurationError ||
      error instanceof ContentRevisionConfigurationError ||
      error instanceof GitHubContentPublisherConfigurationError
    ) {
      return Response.json(
        { error: "request_check_unavailable" },
        { status: 503 },
      );
    }
    throw error;
  }
}

export async function POST(request: Request) {
  try {
    const identity = await loadHumanIdentityRequestContext(request.headers);
    await verifyHumanMutation(request, identity.identity);
    const command = readCommand(await request.json().catch(() => null));
    if (command === null) {
      return Response.json({ error: "invalid_command" }, { status: 400 });
    }
    let workspaceId: ContentWorkspaceId | undefined;
    try {
      if (command.operation === "restore") {
        createContentPublicationId(command.sourcePublicationId);
      } else {
        workspaceId = createContentWorkspaceId(command.workspaceId);
      }
      if (command.operation === "publish") {
        createContentApprovalId(command.approvalId);
      } else if (
        command.operation === "refresh" ||
        command.operation === "retry_deployment"
      ) {
        createContentPublicationId(command.publicationId);
      }
    } catch {
      return Response.json({ error: "invalid_command" }, { status: 400 });
    }
    const response = await executeIdempotentHumanMutation({
      request,
      identity: identity.identity,
      command,
      execute: async () => {
        let access;
        let application;
        try {
          access = await authorizeAuthenticatedHumanIdentity(identity);
          if (access.state !== "authorized") {
            return Response.json(
              { error: "not_authorized" },
              { status: 403 },
            );
          }
          const actorId = createContentActorId(access.membership.id);
          // A restore or an approval that changes the site languages needs
          // the Owner (#376). The application asks for it only then.
          const { application: humanAccess, identity: actor } = access;
          const authorizeLanguageSettings = () =>
            humanAccess.queries.requireCapability({
              actor,
              capability: "site.languages.manage",
            });
          if (command.operation === "restore") {
            application = await loadContentPublicationRestoreApplication(
              createContentPublicationId(command.sourcePublicationId),
              actorId,
              { authorizeLanguageSettings },
            );
          } else {
            await requireExistingContentWorkspaceAccess(
              workspaceId!,
              actorId,
            );
            application = await loadContentPublicationApplication(
              workspaceId!,
              actorId,
              undefined,
              undefined,
              { authorizeLanguageSettings },
            );
          }
        } catch (error) {
          const domain = domainErrorResponse(error);
          if (domain !== null) {
            return domain;
          }
          throw new HumanMutationExecutionNotStartedError(error);
        }
        try {
          if (command.operation === "restore") {
            const idempotencyKey =
              request.headers.get("idempotency-key") ?? "";
            const actorId = createContentActorId(access.membership.id);
            const draft = await application.commands.restore({
              sourcePublicationId: createContentPublicationId(
                command.sourcePublicationId,
              ),
              actorId,
              workspaceId: await contentWorkspaceIdForMutation(
                actorId,
                idempotencyKey,
              ),
              idempotencyKey,
            });
            return Response.json({ draft }, { status: 201 });
          }
          if (command.operation === "approve") {
            const approval = await application.commands.approve({
              workspaceId: workspaceId!,
              revision: command.revision,
              approvedBy: access.membership.id,
              previewConfirmed: command.previewConfirmed,
            });
            return Response.json({ approval }, { status: 201 });
          }
          if (
            command.operation === "refresh" ||
            command.operation === "retry_deployment"
          ) {
            const existing = await application.queries.get(
              createContentPublicationId(command.publicationId),
            );
            if (
              existing === null ||
              existing.workspaceId !== workspaceId
            ) {
              throw new ContentWorkspaceAccessError();
            }
            const publication =
              command.operation === "refresh"
                ? await application.commands.refresh(existing.id)
                : await application.commands.retryDeployment(
                    existing.id,
                    access.membership.id,
                  );
            return Response.json({ publication });
          }
          const publication = await application.commands.publish({
            workspaceId: workspaceId!,
            approvalId: createContentApprovalId(command.approvalId),
            requestedBy: access.membership.id,
            idempotencyKey: request.headers.get("idempotency-key") ?? "",
          });
          return Response.json({ publication }, { status: 202 });
        } catch (error) {
          // The check before the claim found that the live site's build has
          // no release marker, so the new publish was refused. It claimed no
          // publication row and made no commit (#386). The same answer after
          // the claim, and every other operation, keep the resumable path.
          if (
            command.operation === "publish" &&
            error instanceof ContentPublicationReleaseCheckFailedError &&
            error.cause instanceof ReleaseMarkerUnavailableError
          ) {
            return Response.json(
              { error: "release_marker_unavailable" },
              { status: 409 },
            );
          }
          const domain = domainErrorResponse(error);
          if (domain !== null) {
            return domain;
          }
          throw new HumanMutationExecutionResumableError(error);
        }
      },
    });
    return recorded(response);
  } catch (error) {
    const domain = domainErrorResponse(error);
    if (domain !== null) {
      return domain;
    }
    if (
      error instanceof AccessDeniedError ||
      error instanceof AccessIdentityError ||
      error instanceof HumanRequestIntegrityError
    ) {
      return Response.json({ error: "request_check_failed" }, { status: 403 });
    }
    if (
      error instanceof AccessIdentityUnavailableError ||
      error instanceof HumanAccessConfigurationError ||
      error instanceof ContentRevisionConfigurationError ||
      error instanceof GitHubContentPublisherConfigurationError
    ) {
      return Response.json(
        { error: "request_check_unavailable" },
        { status: 503 },
      );
    }
    if (error instanceof HumanMutationIdempotencyError) {
      return Response.json(
        {
          error:
            error.code === "invalid_key"
              ? "invalid_idempotency_key"
              : error.code === "key_conflict"
                ? "idempotency_key_conflict"
                : "request_in_progress",
        },
        { status: error.code === "invalid_key" ? 400 : 409 },
      );
    }
    throw error;
  }
}

import {
  createContentWorkspaceId,
  type ContentActorId,
  type ContentWorkspaceId,
} from "@humber-foundry/application";

import { installedSiteDefinition } from "../foundry/site-definition";

/**
 * Draft workspace ids. They depend only on the installed site and a seed, so
 * the Next routes and the custom Worker's MCP runtime derive the same id.
 * This module has no `server-only` guard, because the Worker loads it (#387).
 */

export async function contentWorkspaceIdForActor(
  actorId: ContentActorId,
): Promise<ContentWorkspaceId> {
  return contentWorkspaceIdFromSeed(actorId);
}

export async function contentWorkspaceIdForMutation(
  actorId: ContentActorId,
  idempotencyKey: string,
): Promise<ContentWorkspaceId> {
  return contentWorkspaceIdFromSeed(`${actorId}:${idempotencyKey}`);
}

async function contentWorkspaceIdFromSeed(
  seed: string,
): Promise<ContentWorkspaceId> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(
      `${installedSiteDefinition.site.id}:${seed}`,
    ),
  );
  const suffix = [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 24);
  return createContentWorkspaceId(`workspace_${suffix}`);
}

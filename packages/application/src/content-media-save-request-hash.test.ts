import { describe, expect, it } from "vitest";

import {
  createContentActorId,
  createContentRevisionApplication,
  createContentWorkspaceId,
  createInMemoryContentRevisionStore,
} from "./content-revisions";
import { referenceSiteDefinition } from "@humber-foundry/site-definition";

// The editor's photo save stores a replay receipt that holds the hash of the
// request. An Owner whose answer was lost sends the same request again with
// the same idempotency key. If the hash of that request changed between
// releases, the retry would meet the stored receipt of the old release and be
// refused as a reused key, or be written a second time. So the hash the store
// receives for a fixed request is pinned here to the value that main
// 895e9f13 gives (#446). If this test fails, stored receipts no longer match.

/** The request hash main 895e9f13 gives the request below. */
const mainRequestHash =
  "32b189ab7499a399cf16d55ecb8199dbcc4a30de2d2c9736ff9c310c0c167d91";

describe("the editor's photo save request hash (#446)", () => {
  it("is the value main gives, at the store's replay and at its persist", async () => {
    const workspaceId = createContentWorkspaceId("workspace_home");
    const actorId = createContentActorId("membership-editor");
    const inner = createInMemoryContentRevisionStore();
    const replayHashes: string[] = [];
    const persistHashes: string[] = [];
    const store: typeof inner = {
      ...inner,
      async replay(idempotencyKey, requestHash) {
        if (idempotencyKey === "save-media-hash-pin-0001") {
          replayHashes.push(requestHash);
        }
        return inner.replay(idempotencyKey, requestHash);
      },
      async persist(command) {
        if (command.idempotencyKey === "save-media-hash-pin-0001") {
          persistHashes.push(command.requestHash);
        }
        return inner.persist(command);
      },
    };
    const application = createContentRevisionApplication({
      siteDefinition: referenceSiteDefinition,
      store,
      workspaceId,
      actorId,
      rendererVersion: "renderer-commit-a",
      productionBase: "published:site_foundry_reference@1.1.0",
    });
    await application.commands.create({
      actorId,
      workspaceId,
      idempotencyKey: "create-workspace-hash-pin-0001",
    });

    await application.commands.saveMediaOccurrence({
      actorId,
      workspaceId,
      schemaVersion: "1.8.0",
      baseRevision: 0,
      occurrence: {
        occurrenceId: "occurrence_home_hero",
        revision: 1,
        asset: {
          assetId: "asset_hero",
          width: 1600,
          height: 900,
          contentType: "image/png",
        },
        crop: null,
      },
      idempotencyKey: "save-media-hash-pin-0001",
    } as never);

    expect(replayHashes).toStrictEqual([mainRequestHash]);
    expect(persistHashes).toStrictEqual([mainRequestHash]);
  });
});

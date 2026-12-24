import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createContentActorId,
  createMediaAssetId,
} from "@humber-foundry/application";

import {
  oldShapePhotoDraft,
  type OldShapePhotoDraftName,
} from "./test-support/old-shape-photo-drafts";

// In development the photo delete check reads the local in-memory drafts,
// not D1. It must follow the same rule as D1: a draft that cannot be read
// counts as using every photo, so the photo is never deleted (#493).

vi.mock("server-only", () => ({}));
vi.mock("./human-access-environment", () => ({
  loadHumanAccessEnvironment: async () => ({}),
}));

const actorId = createContentActorId("membership-owner");
const workspaceId = "workspace_owner";

const localRuntime = globalThis as typeof globalThis & {
  __foundryContentRevisionStores?: Map<string, unknown>;
};

/** The local stores hold one draft: the given stored draft. */
function storeDraft(name: OldShapePhotoDraftName, photoAssetId?: string) {
  const draft = oldShapePhotoDraft(name, photoAssetId);
  const revision = {
    workspaceId,
    revision: 0,
    definition: draft.definition,
    inputs: {
      contentHash: "stored-content-hash",
      schemaVersion: draft.schemaVersion,
      rendererVersion: "renderer-test-commit",
      productionBase: "published:site_foundry_reference@1.1.0",
    },
    createdAt: "2026-12-19T00:00:00.000Z",
    createdBy: actorId,
  };
  localRuntime.__foundryContentRevisionStores = new Map([
    [
      workspaceId,
      {
        async requireAccess() {},
        async getCurrent() {
          return revision;
        },
      },
    ],
  ]);
}

let earlierStores: Map<string, unknown> | undefined;
let photoNumber = 0;

beforeEach(() => {
  vi.stubEnv("NODE_ENV", "development");
  earlierStores = localRuntime.__foundryContentRevisionStores;
});

afterEach(() => {
  vi.unstubAllEnvs();
  localRuntime.__foundryContentRevisionStores = earlierStores;
});

/** A new photo in the local library. The library is shared by every test. */
async function uploadPhoto() {
  const { loadMediaAssetApplication } = await import("./media-asset-runtime");
  photoNumber += 1;
  const photo = createMediaAssetId(`asset_old_shape_photo_${photoNumber}`);
  const media = await loadMediaAssetApplication(actorId);
  await media.commands.upload({
    actorId,
    assetId: photo,
    fileName: "photo.png",
    contentType: "image/png",
    byteLength: 4,
    width: 100,
    height: 100,
    source: new Uint8Array([1, 2, 3, photoNumber]),
    idempotencyKey: `upload-old-shape-photo-${photoNumber}`,
  });
  return { media, photo };
}

async function deletePhoto(
  media: Awaited<ReturnType<typeof uploadPhoto>>["media"],
  photo: ReturnType<typeof createMediaAssetId>,
) {
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const refusal = await media.commands
      .delete({ actorId, assetId: photo, idempotencyKey: `delete-${photo}` })
      .then(
        () => null,
        (error: unknown) => error,
      );
    return { refusal, logged: logged.mock.calls };
  } finally {
    logged.mockRestore();
  }
}

describe("the development photo delete check with a stored draft that is not the current shape (#493)", () => {
  it("refuses to delete a photo an older-version draft uses, read through the projection", async () => {
    const { media, photo } = await uploadPhoto();
    storeDraft("older", photo);

    const { refusal, logged } = await deletePhoto(media, photo);

    // The photo first, so a run on older code still shows whether it stayed.
    expect(await media.queries.getAsset(photo)).not.toBeNull();
    expect(refusal).toMatchObject({
      message: "media_asset_referenced",
      usages: [{ kind: "draft" }],
    });
    expect(logged).toEqual([]);
  });

  it.each([
    ["wrong shape", true, "stored_draft_shape_unreadable"],
    ["wrong shape", false, "stored_draft_shape_unreadable"],
    ["refused", true, "stored_draft_upgrade_refused"],
    ["refused", false, "stored_draft_upgrade_refused"],
  ] as const)(
    "refuses the delete for a %s draft (photo in the draft: %s), keeps the photo, and logs the reason code only",
    async (name, inDraft, reason) => {
      const { media, photo } = await uploadPhoto();
      storeDraft(name, inDraft ? photo : undefined);

      const { refusal, logged } = await deletePhoto(media, photo);

      // The photo first, so a run on older code still shows whether it
      // stayed.
      expect(await media.queries.getAsset(photo)).not.toBeNull();
      expect(refusal).toMatchObject({
        message: "media_asset_referenced",
        usages: [{ kind: "unreadable_draft", owner: "you" }],
      });
      expect(logged).toEqual([["stored_draft_unreadable", { reason }]]);
    },
  );

  it("refuses the delete for a current-version draft with no blog, keeps the photo, and logs a photo-list failure (Codex round 2)", async () => {
    const { media, photo } = await uploadPhoto();
    storeDraft("no blog", photo);

    const { refusal, logged } = await deletePhoto(media, photo);

    // The photo first, so a run on older code still shows whether it stayed.
    expect(await media.queries.getAsset(photo)).not.toBeNull();
    expect(refusal).toMatchObject({
      message: "media_asset_referenced",
      usages: [{ kind: "unreadable_draft", owner: "you" }],
    });
    expect(logged).toEqual([
      ["stored_draft_unreadable", { reason: "stored_draft_photo_list_failed" }],
    ]);
  });

  it("deletes a photo that a right-shape draft does not use (kept)", async () => {
    const { media, photo } = await uploadPhoto();
    storeDraft("right shape");

    const { refusal } = await deletePhoto(media, photo);

    expect(refusal).toBeNull();
    expect(await media.queries.getAsset(photo)).toBeNull();
  });
});

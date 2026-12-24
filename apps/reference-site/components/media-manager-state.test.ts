import { describe, expect, it } from "vitest";

import {
  mediaAssetSelection,
  mediaAssetSelectionForCatalog,
  mediaDeleteFailureMessage,
  upsertMediaAsset,
} from "./media-manager-state";

describe("media library state", () => {
  it("distinguishes an active deletion lease from a referenced asset", () => {
    expect(
      mediaDeleteFailureMessage(
        { error: "media_mutation_in_progress" },
        "30",
      ),
    ).toBe("Another media change is still finishing. Retry in 30 seconds.");
    expect(
      mediaDeleteFailureMessage({ error: "media_asset_referenced" }, null),
    ).toBe(
      "This photo could not be deleted. Your site still uses it. Open the page that shows it, change the photo there, then try again.",
    );
  });

  describe("a delete refused because a draft cannot be read (#493)", () => {
    const ownLine =
      "This photo could not be deleted. Your draft was written for an older version of your site, so Foundry cannot check whether it uses this photo. Open Pages and start a fresh draft, then try again.";
    const anotherMembersLine =
      "This photo could not be deleted. Another member's draft was written for an older version of your site, so Foundry cannot check whether it uses this photo. Ask them to start a fresh draft, then try again.";

    it("tells the Owner to start a fresh draft when the draft is their own", () => {
      expect(
        mediaDeleteFailureMessage(
          {
            error: "media_asset_referenced",
            usages: ["your_unreadable_draft"],
          },
          null,
        ),
      ).toBe(ownLine);
    });

    it("tells the Owner to ask the member when the draft is another member's", () => {
      expect(
        mediaDeleteFailureMessage(
          {
            error: "media_asset_referenced",
            usages: ["another_members_unreadable_draft"],
          },
          null,
        ),
      ).toBe(anotherMembersLine);
    });

    it("shows the line for the Owner's own draft when both drafts cannot be read", () => {
      expect(
        mediaDeleteFailureMessage(
          {
            error: "media_asset_referenced",
            usages: [
              "another_members_unreadable_draft",
              "published_site",
              "your_unreadable_draft",
            ],
          },
          null,
        ),
      ).toBe(ownLine);
    });
  });

  it("clears asset-scoped retry state when the selected asset changes", () => {
    expect(mediaAssetSelection("asset_replacement")).toEqual({
      assetId: "asset_replacement",
      deleteAttempt: null,
    });
  });

  it("keeps an interrupted delete retry when catalog refresh hides its asset", () => {
    const deleteAttempt = {
      idempotencyKey: "finish-delete",
      body: { operation: "delete", assetId: "asset_deleted" },
    };
    expect(
      mediaAssetSelectionForCatalog("asset_deleted", [
        { assetId: "asset_remaining" },
      ], deleteAttempt),
    ).toEqual({ assetId: "asset_deleted", deleteAttempt });
  });

  it("upserts an ambiguously replayed upload instead of duplicating it", () => {
    const replayed = { assetId: "asset_uploaded", fileName: "uploaded.png" };

    expect(
      upsertMediaAsset(
        [
          { assetId: "asset_existing", fileName: "existing.png" },
          { assetId: "asset_uploaded", fileName: "stale-name.png" },
        ],
        replayed,
      ),
    ).toEqual([
      { assetId: "asset_existing", fileName: "existing.png" },
      replayed,
    ]);
  });
});

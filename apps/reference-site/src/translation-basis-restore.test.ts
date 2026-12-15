import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createContentActorId,
  createContentWorkspaceId,
  sha256CanonicalJson,
} from "@humber-foundry/application";
import {
  findTranslation,
  homePage,
  setTranslationEntry,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import { installedSiteDefinition } from "../foundry/site-definition";
import { createRestoredContentRevisionApplicationForEnvironment } from "./content-revision-environment-runtime";
import { useMigratedTestDatabase } from "./test-support/migrated-test-database";

vi.mock("server-only", () => ({}));

/**
 * #391: a publication restore brings back an older published definition as
 * a new draft. A stored `basis` the field would refuse is taken out, and the
 * translation text is kept. A definition where every basis is accepted is
 * restored with the same canonical JSON and the same content hash, so no
 * approval resets. A page's SEO title allows at most 300 characters.
 */
describe("a publication restore and the stored basis (#391)", () => {
  const actorId = createContentActorId("membership-owner");
  const productionBase = "b".repeat(40);
  const seoTitle = `${homePage(installedSiteDefinition).id}.seo.title`;
  const french = "Titre de la page d’accueil";

  const { database } = useMigratedTestDatabase(
    [
      "0001_human_access.sql",
      "0005_content_revisions.sql",
      "0007_content_publication.sql",
      "0008_media_assets.sql",
      "0009_content_publication_history_evidence.sql",
      "0010_content_publication_restore_identity.sql",
      "0011_blog_post_transition_audit.sql",
      "0012_content_approval_revision_hash.sql",
      "0013_blog_post_verified_state.sql",
      "0014_blog_post_artifact_fingerprints.sql",
      "0015_blog_post_render_artifacts.sql",
      "0017_mcp_readonly_connections.sql",
      "0018_mcp_draft_scopes.sql",
      "0019_mcp_preview_artifacts.sql",
      "0020_mcp_mutation_receipts.sql",
      "0022_blog_post_scheduling_archive.sql",
      "0024_mcp_publication_scopes.sql",
      "0034_blog_post_schedule_proposal_declines.sql",
      "0040_content_workspace_media_references.sql",
    ],
    { compatibilityDate: "2026-07-26" },
  );

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  /** The published definition, as restore reads it, with this basis. */
  function publishedWithBasis(basis: string): SiteDefinition {
    const twoLanguages: SiteDefinition = {
      ...installedSiteDefinition,
      site: {
        ...installedSiteDefinition.site,
        languages: { default: "en", available: ["en", "fr"], addressMode: "single" },
      },
    };
    return JSON.parse(
      JSON.stringify(
        setTranslationEntry(twoLanguages, "fr", seoTitle, { value: french, basis }),
      ),
    ) as SiteDefinition;
  }

  async function restore(published: SiteDefinition, workspace: string) {
    vi.stubEnv("FOUNDRY_RELEASE_COMMIT_SHA", "");
    const workspaceId = createContentWorkspaceId(workspace);
    const revisions = createRestoredContentRevisionApplicationForEnvironment(
      { FOUNDRY_DB: database, FOUNDRY_PRODUCTION_BASE: productionBase },
      workspaceId,
      actorId,
      published,
    );
    const revision = await revisions.commands.create({
      actorId,
      workspaceId,
      idempotencyKey: `restore-${workspace}`,
    });
    return revision.definition;
  }

  it("takes out a basis the field refuses and keeps the translation text", async () => {
    const restored = await restore(
      publishedWithBasis("a".repeat(301)),
      "workspace_restore_refused_basis",
    );

    expect(findTranslation(restored, "fr", seoTitle)).toEqual({ value: french });
  });

  it("keeps the content hash of a definition where every basis is accepted", async () => {
    const published = publishedWithBasis(installedSiteDefinition.site.name);

    const restored = await restore(published, "workspace_restore_accepted_basis");

    expect(await sha256CanonicalJson(restored)).toBe(
      await sha256CanonicalJson(published),
    );
  });
});

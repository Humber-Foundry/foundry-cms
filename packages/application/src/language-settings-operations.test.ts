import { describe, expect, it } from "vitest";

import { referenceSiteDefinition } from "@humber-foundry/site-definition";

import {
  ContentLanguageSettingsError,
  createContentActorId,
  createContentRevisionApplication,
  createContentWorkspaceId,
  createInMemoryContentRevisionStore,
} from "./content-revisions";

/**
 * Issue #376: Settings changes the site languages as a new draft revision,
 * through the same save path as every other site change (ADR-0004).
 */

const actorId = createContentActorId("membership-owner");
const workspaceId = createContentWorkspaceId("workspace_languages");

const commandInputs = {
  actorId,
  workspaceId,
  schemaVersion: "1.8.0",
} as const;

async function openDraft() {
  const application = createContentRevisionApplication({
    siteDefinition: referenceSiteDefinition,
    store: createInMemoryContentRevisionStore({}),
    workspaceId,
    actorId,
    rendererVersion: "renderer-commit-a",
    productionBase: "published:site_foundry_reference@1.1.0",
  });
  await application.commands.create({
    actorId,
    workspaceId,
    idempotencyKey: "open-the-draft-0000001",
  });
  return application;
}

describe("changeLanguageSettings", () => {
  it("saves an added language as the next draft revision", async () => {
    const application = await openDraft();

    const result = await application.commands.changeLanguageSettings({
      ...commandInputs,
      baseRevision: 0,
      idempotencyKey: "add-french-0000000001",
      change: { kind: "add_language", language: "fr" },
    });

    expect(result.replayed).toBe(false);
    expect(result.revision.revision).toBe(1);
    expect(result.revision.definition.site.languages.available).toEqual([
      "en",
      "fr",
    ]);
    // The draft holds the change. The published site is not touched.
    expect(
      (await application.queries.getCurrent()).definition.site.languages
        .available,
    ).toEqual(["en", "fr"]);
  });

  it("makes no second revision when the same request is sent twice", async () => {
    const application = await openDraft();
    const command = {
      ...commandInputs,
      baseRevision: 0,
      idempotencyKey: "add-french-0000000001",
      change: { kind: "add_language", language: "fr" },
    } as const;

    const first = await application.commands.changeLanguageSettings(command);
    const second = await application.commands.changeLanguageSettings(command);

    expect(second.replayed).toBe(true);
    expect(second.revision.revision).toBe(first.revision.revision);
  });

  it("answers a refusal with its code and the sentence the owner reads", async () => {
    const application = await openDraft();

    const error = await application.commands
      .changeLanguageSettings({
        ...commandInputs,
        baseRevision: 0,
        idempotencyKey: "remove-english-000000001",
        change: { kind: "remove_language", language: "en" },
      })
      .then(
        () => null,
        (caught: unknown) => caught,
      );

    expect(error).toBeInstanceOf(ContentLanguageSettingsError);
    expect((error as ContentLanguageSettingsError).code).toBe(
      "language_is_default",
    );
    expect((error as ContentLanguageSettingsError).fields).toEqual({
      languages: "English is the default language, so it cannot be removed.",
    });
    expect((await application.queries.getCurrent()).revision).toBe(0);
  });
});

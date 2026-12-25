import { describe, expect, it } from "vitest";

import * as siteDefinition from "./index";
import {
  contentMergeConflicts,
  foundationPageComponentRegistry,
  listEditableSiteFields,
  mergeContent,
  mergeContentStep,
  referenceSiteDefinition,
  updateEditableSiteField,
  withSiteHiddenLanguages,
  type ContentMergeDrafts,
  type SiteDefinition,
} from "./index";

/**
 * The content merge walk takes plain drafts and a registry (ADR-0076). The
 * editor's own tests and the old/new comparison in the reference site
 * cover the merge rules. These tests show that the walk runs in the
 * package, with the foundation registry, and with no editor state.
 */

const registry = foundationPageComponentRegistry;
const title = "section_hero.title";
const eyebrow = "section_hero.eyebrow";

function withText(
  definition: SiteDefinition,
  path: string,
  value: string,
): SiteDefinition {
  const next = updateEditableSiteField(definition, { path, value }, registry);
  expect(next, `${path} takes "${value}"`).not.toBeNull();
  return next!;
}

function text(definition: SiteDefinition, path: string): string | undefined {
  return listEditableSiteFields(definition, registry).find(
    (field) => field.path === path,
  )?.value;
}

function drafts(
  working: SiteDefinition,
  incoming: SiteDefinition,
  sent?: SiteDefinition,
): ContentMergeDrafts {
  return {
    base: referenceSiteDefinition,
    ...(sent === undefined ? {} : { sent }),
    working,
    incoming,
    registry,
  };
}

describe("the content merge walk", () => {
  it("keeps the Owner's text and the other tab's text when they changed different fields", () => {
    const merged = mergeContent(
      drafts(
        withText(referenceSiteDefinition, title, "Owner title"),
        withText(referenceSiteDefinition, eyebrow, "Other eyebrow"),
      ),
    );

    expect(merged.conflicts.hasConflict).toBe(false);
    expect(merged.leftOut).toEqual([]);
    expect(text(merged.definition, title)).toBe("Owner title");
    expect(text(merged.definition, eyebrow)).toBe("Other eyebrow");
  });

  it("names a field both tabs changed in different ways as a conflict", () => {
    const conflicts = contentMergeConflicts(
      drafts(
        withText(referenceSiteDefinition, title, "Owner title"),
        withText(referenceSiteDefinition, title, "Other title"),
      ),
    );

    expect(conflicts).toEqual({
      pages: [],
      fields: [title],
      translations: [],
      hasConflict: true,
    });
  });

  it("does not count the sent draft's value as a change made elsewhere", () => {
    const sent = withText(referenceSiteDefinition, title, "Sent title");
    const working = withText(sent, title, "Typed during the save");

    expect(contentMergeConflicts(drafts(working, sent, sent)).hasConflict).toBe(
      false,
    );
  });

  it("drops an Undo step that conflicts, and merges one that does not", () => {
    const incoming = withText(referenceSiteDefinition, title, "Other title");

    expect(
      mergeContentStep(
        drafts(withText(referenceSiteDefinition, title, "Old step"), incoming),
      ),
    ).toBeNull();
    const step = mergeContentStep(
      drafts(withText(referenceSiteDefinition, eyebrow, "Old step"), incoming),
    );
    expect(step).not.toBeNull();
    expect(text(step!, eyebrow)).toBe("Old step");
    expect(text(step!, title)).toBe("Other title");
  });

  it("keeps only the site's languages in a section's hidden languages", () => {
    const section = { id: "section_hero", type: "hero" };
    // Another tab took Spanish off the site (#376). A value that is not a
    // language tag is not kept either.
    expect(
      withSiteHiddenLanguages({ ...section, hiddenIn: ["fr", "es", 7] }, ["en", "fr"]),
    ).toEqual({ ...section, hiddenIn: ["fr"] });
    expect(withSiteHiddenLanguages({ ...section, hiddenIn: ["es"] }, ["en", "fr"])).toEqual(
      section,
    );
    expect(withSiteHiddenLanguages({ ...section, hiddenIn: [] }, ["en", "fr"])).toEqual(section);
    const shown = { ...section };
    expect(withSiteHiddenLanguages(shown, ["en"])).toBe(shown);
  });

  it("does not make the package's canonical JSON text public", () => {
    expect("canonicalJson" in siteDefinition).toBe(false);
  });
});

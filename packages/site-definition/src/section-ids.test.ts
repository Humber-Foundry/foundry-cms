import { describe, expect, it } from "vitest";

import {
  addPageToDefinition,
  homePage,
  installedSiteDefinitionError,
  isRepeatedSectionIdSentence,
  isBaseSiteDefinition,
  mintedPageId,
  referenceSiteDefinition,
  RepeatedSectionIdError,
  requireUniqueSectionIds,
  repeatedSectionIdSentence,
  type SiteDefinition,
} from "./index";

const aboutId = mintedPageId("a".repeat(20));
const workId = mintedPageId("b".repeat(20));
const teamId = mintedPageId("c".repeat(20));

/** The reference site with three more pages, each from a starting layout. */
const withPages = [
  { pageId: aboutId, title: "About us", slug: "about-us" },
  { pageId: workId, title: "Our work", slug: "our-work" },
  { pageId: teamId, title: "Our team", slug: "our-team" },
].reduce(
  (definition, page) =>
    addPageToDefinition(definition, { ...page, startingLayout: "introduction" }),
  referenceSiteDefinition,
);

/**
 * The same site with the id `shared` given to the first section of each page
 * named, once per time it is named. A page named twice gets `shared` on its
 * first two sections.
 */
function sharing(
  definition: SiteDefinition,
  ...pageIds: ReadonlyArray<string>
): SiteDefinition {
  return {
    ...definition,
    pages: definition.pages.map((page) => {
      const times = pageIds.filter((id) => id === page.id).length;
      return {
        ...page,
        sections: page.sections.map((section, index) =>
          index < times ? { ...section, id: "shared" } : section,
        ),
      };
    }),
  };
}

const home = homePage(referenceSiteDefinition).id;

describe("a section id used more than once on a site (#434)", () => {
  it("accepts a site where every section id is used once", () => {
    expect(() => requireUniqueSectionIds(withPages)).not.toThrow();
    expect(repeatedSectionIdSentence(withPages)).toBeNull();
    expect(isBaseSiteDefinition(withPages)).toBe(true);
  });

  it("names the id and both pages when two pages hold it", () => {
    expect(repeatedSectionIdSentence(sharing(withPages, aboutId, workId))).toBe(
      'Section id shared is on page "About us" (/about-us) and page "Our work" (/our-work). Remove one of these sections, then save again.',
    );
  });

  it("names every page when three or more pages hold it", () => {
    expect(
      repeatedSectionIdSentence(sharing(withPages, aboutId, workId, teamId)),
    ).toBe(
      'Section id shared is on page "About us" (/about-us), page "Our work" (/our-work) and page "Our team" (/our-team). Remove all but one of these sections, then save again.',
    );
  });

  it("says twice when one page holds it twice", () => {
    expect(repeatedSectionIdSentence(sharing(withPages, aboutId, aboutId))).toBe(
      'Section id shared is on page "About us" (/about-us) twice. Remove one of these sections, then save again.',
    );
  });

  it("counts the copies on each page when one page holds it more than once", () => {
    expect(
      repeatedSectionIdSentence(sharing(withPages, aboutId, aboutId, workId)),
    ).toBe(
      'Section id shared is on page "About us" (/about-us) twice and page "Our work" (/our-work). Remove all but one of these sections, then save again.',
    );
  });

  it("gives the address alone for a page whose name is blank", () => {
    const blankName = {
      ...withPages,
      pages: withPages.pages.map((page) =>
        page.id === aboutId ? { ...page, title: "" } : page,
      ),
    };
    expect(repeatedSectionIdSentence(sharing(blankName, aboutId, workId))).toBe(
      'Section id shared is on page /about-us and page "Our work" (/our-work). Remove one of these sections, then save again.',
    );
  });

  it("calls the home page the home page", () => {
    expect(repeatedSectionIdSentence(sharing(withPages, home, aboutId))).toBe(
      'Section id shared is on the home page and page "About us" (/about-us). Remove one of these sections, then save again.',
    );
  });

  it("adds each page id and asks for a fix before deploy, for the installed site definition", () => {
    expect(
      repeatedSectionIdSentence(sharing(withPages, home, aboutId), {
        installed: true,
      }),
    ).toBe(
      `Section id shared is on the home page (/, ${home}) and page "About us" (/about-us, ${aboutId}). Remove one of these sections. Fix the installed site definition before you deploy.`,
    );
  });

  it("is refused by the site definition check, with an error that carries the sentence", () => {
    const repeated = sharing(withPages, aboutId, workId);
    expect(isBaseSiteDefinition(repeated)).toBe(false);
    let thrown: unknown;
    try {
      requireUniqueSectionIds(repeated);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(RepeatedSectionIdError);
    expect((thrown as RepeatedSectionIdError).sectionId).toBe("shared");
    expect((thrown as RepeatedSectionIdError).sentence).toBe(
      repeatedSectionIdSentence(repeated),
    );
  });

  it("names the id, the pages and their ids in the error a module load throws for the installed site definition", () => {
    expect(
      installedSiteDefinitionError(sharing(withPages, aboutId, workId)).message,
    ).toBe(
      `installed_site_definition_invalid: Section id shared is on page "About us" (/about-us, ${aboutId}) and page "Our work" (/our-work, ${workId}). Remove one of these sections. Fix the installed site definition before you deploy.`,
    );
    expect(installedSiteDefinitionError({ pages: "not a list" }).message).toBe(
      "installed_site_definition_invalid",
    );
  });

  it("gives the address and the page id for a page whose name is blank, in the installed site definition", () => {
    const blankName = {
      ...withPages,
      pages: withPages.pages.map((page) =>
        page.id === aboutId ? { ...page, title: " " } : page,
      ),
    };
    expect(
      repeatedSectionIdSentence(sharing(blankName, aboutId, workId), {
        installed: true,
      }),
    ).toBe(
      `Section id shared is on page /about-us (${aboutId}) and page "Our work" (/our-work, ${workId}). Remove one of these sections. Fix the installed site definition before you deploy.`,
    );
  });

  it("recognises its own sentence and no other text", () => {
    expect(
      isRepeatedSectionIdSentence(
        repeatedSectionIdSentence(sharing(withPages, aboutId, workId))!,
      ),
    ).toBe(true);
    expect(
      isRepeatedSectionIdSentence("Review the highlighted fields."),
    ).toBe(false);
  });
});

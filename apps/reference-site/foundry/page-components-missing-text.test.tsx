import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  homePage,
  referenceSiteDefinition,
  type PageComponentField,
  type PageSection,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import { SiteSection } from "@/components/site-renderer";
import { publicLanguageContext, publicLanguagePage } from "@/src/public-language";
import { installedPageComponentRegistry } from "./page-components";
import { installedSiteDefinition } from "./site-definition";

/**
 * One text of a registered section, as the canvas names it: the path inside
 * `props`, with a list item by its position, such as `cards.1.title`.
 */
type SectionText = Readonly<{ path: string; value: string; imageAlt: boolean }>;

/**
 * Every text and textarea prop of a section that the owner edits, each set
 * to its own value, so the test can find each one in the markup. A prop the
 * owner cannot edit, such as a form id, has no translation. An image
 * description is drawn as the image's `alt`, not as text on the page.
 */
function withOwnTexts(
  fields: Readonly<Record<string, PageComponentField>>,
  props: Record<string, unknown>,
  prefix: string,
  texts: SectionText[],
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...props };
  for (const [key, field] of Object.entries(fields)) {
    const path = `${prefix}${key}`;
    if (field.editable === false) continue;
    if (field.control === "text" || field.control === "textarea") {
      const value = `Text ${texts.length + 1} of the section`;
      const imageAlt = Object.entries(fields).some(
        ([other, candidate]) =>
          candidate.control === "image" &&
          key === other.replace(/Src$/u, "Alt"),
      );
      texts.push({ path, value, imageAlt });
      next[key] = value;
    } else if (field.control === "array") {
      next[key] = (props[key] as ReadonlyArray<Record<string, unknown>>).map(
        (item, index) =>
          withOwnTexts(field.fields, item, `${path}.${index}.`, texts),
      );
    } else if (field.control === "object") {
      next[key] = withOwnTexts(
        field.fields,
        props[key] as Record<string, unknown>,
        `${path}.`,
        texts,
      );
    }
  }
  return next;
}

/** The editor's two text renderers, each drawing a text it can find. */
const inlineText = (path: string, value: string): ReactNode => (
  <span data-inline-text={path}>{value}</span>
);
const missingTranslationText = (path: string, value: string): ReactNode => (
  <span data-missing-translation-text={path}>{value}</span>
);

/**
 * A section of this type with each of its texts set to its own value, and
 * the list of those texts. The id is `idPrefix` and the type in snake case.
 */
function sectionWithOwnTexts(
  type: string,
  idPrefix = "section_",
): Readonly<{
  section: PageSection;
  texts: ReadonlyArray<SectionText>;
}> {
  const registration = installedPageComponentRegistry.components[type]!;
  const section = installedPageComponentRegistry.createDefault(
    type,
    `${idPrefix}${type.replace(/[A-Z]/gu, (letter) => `_${letter.toLowerCase()}`)}`,
  ) as PageSection & Readonly<{ props: Record<string, unknown> }>;
  const texts: SectionText[] = [];
  const props = withOwnTexts(registration.fields, section.props, "", texts);
  return { section: { ...section, props } as PageSection, texts };
}

const registeredTypes = Object.keys(
  installedPageComponentRegistry.components,
).filter(
  (type) =>
    installedPageComponentRegistry.createDefault(type, "section_probe").type ===
    "registered",
);

describe("the canvas text of every registered section (#341)", () => {
  it("finds the registered sections in the registry", () => {
    expect(registeredTypes).toEqual(
      expect.arrayContaining([
        "contactForm",
        "imageCopyStory",
        "photoBand",
        "connectorCards",
        "invitationNewsletter",
        "newsletterSignup",
        "attentionStory",
      ]),
    );
  });

  it.each(registeredTypes)(
    "%s draws each of its texts through a renderer that can mark it",
    (type) => {
      const { section, texts } = sectionWithOwnTexts(type);
      expect(texts.length, "the texts of the section").toBeGreaterThan(0);
      const html = renderToStaticMarkup(
        <SiteSection
          section={section}
          definition={referenceSiteDefinition}
          inlineText={inlineText}
          missingTranslationText={missingTranslationText}
          editingSurface
        />,
      );
      for (const { path, value, imageAlt } of texts) {
        if (imageAlt) {
          expect(html, path).toContain(`alt="${value}"`);
          continue;
        }
        expect(
          html.includes(`<span data-inline-text="${path}">${value}</span>`) ||
            html.includes(`<span data-missing-translation-text="${path}">${value}</span>`),
          `${type}: ${path} drawn through a renderer that can mark it`,
        ).toBe(true);
      }
    },
  );

  it("draws no new element around a text on the public site", () => {
    const section = installedPageComponentRegistry.createDefault(
      "imageCopyStory",
      "section_story_probe",
    );
    const html = renderToStaticMarkup(
      <SiteSection section={section} definition={referenceSiteDefinition} />,
    );
    expect(html).toContain('<p class="handwritten-label">A shared practice</p>');
    expect(html).not.toContain("data-missing-translation-text");
  });
});

/** The id prefix of the French fixture's sections. */
const frenchIdPrefix = "section_m341_";

/**
 * The installed site in English and French, with one section of each
 * registered type, each text set to its own value, after the hero. No
 * registered text has French. The ids differ from the sections the
 * installed home page already holds.
 */
function twoLanguageSiteWithEveryRegisteredSection(): SiteDefinition {
  const home = homePage(installedSiteDefinition);
  const added = registeredTypes.map(
    (type) => sectionWithOwnTexts(type, frenchIdPrefix).section,
  );
  return {
    ...installedSiteDefinition,
    site: {
      ...installedSiteDefinition.site,
      languages: { default: "en", available: ["en", "fr"], addressMode: "prefixed" },
    },
    pages: installedSiteDefinition.pages.map((candidate) =>
      candidate.id === home.id
        ? {
            ...candidate,
            sections: [candidate.sections[0]!, ...added, ...candidate.sections.slice(1)],
          }
        : candidate,
    ),
  };
}

/**
 * The public markup of every registered section, compared with the markup
 * that main drew before #341. The snapshots were made on main's renderers,
 * so a new element around any public text fails here. The editor renderers
 * are absent, as on the public site.
 */
describe("the public markup of every registered section (#341)", () => {
  it.each(registeredTypes)("%s draws the same markup as before", (type) => {
    const { section } = sectionWithOwnTexts(type);
    expect(
      renderToStaticMarkup(
        <SiteSection section={section} definition={referenceSiteDefinition} />,
      ),
    ).toMatchSnapshot();
  });

  it.each(registeredTypes)(
    "%s draws the same markup as before on a French page with no French text",
    (type) => {
      const site = twoLanguageSiteWithEveryRegisteredSection();
      const found = publicLanguagePage(site, "fr", "", installedPageComponentRegistry)!;
      const { section } = sectionWithOwnTexts(type, frenchIdPrefix);
      const drawn = found.page.sections.find(({ id }) => id === section.id)!;
      expect(
        renderToStaticMarkup(
          <SiteSection
            section={drawn}
            definition={found.definition}
            currentPage={found.page}
            language="fr"
            publicLanguage={publicLanguageContext(
              site,
              "fr",
              found.page.id,
              installedPageComponentRegistry,
            )}
          />,
        ),
      ).toMatchSnapshot();
    },
  );
});

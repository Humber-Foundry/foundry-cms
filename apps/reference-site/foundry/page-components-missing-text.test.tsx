import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  referenceSiteDefinition,
  type PageComponentField,
  type PageSection,
} from "@humber-foundry/site-definition";

import { SiteSection } from "@/components/site-renderer";
import { installedPageComponentRegistry } from "./page-components";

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
      const registration = installedPageComponentRegistry.components[type]!;
      const section = installedPageComponentRegistry.createDefault(
        type,
        `section_${type.replace(/[A-Z]/gu, (letter) => `_${letter.toLowerCase()}`)}`,
      ) as PageSection & Readonly<{ props: Record<string, unknown> }>;
      const texts: SectionText[] = [];
      const props = withOwnTexts(registration.fields, section.props, "", texts);
      expect(texts.length, "the texts of the section").toBeGreaterThan(0);
      const html = renderToStaticMarkup(
        <SiteSection
          section={{ ...section, props } as PageSection}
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

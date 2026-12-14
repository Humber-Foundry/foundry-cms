import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { referenceSiteDefinition, setTranslation } from "@humber-foundry/site-definition";

import {
  siteNameFrench,
  twoLanguageSite,
  untranslatedTwoLanguageSite,
} from "@/src/test-support/two-language-site";

import { LanguageChooser } from "./language-chooser";

const siteId = referenceSiteDefinition.site.id;
const { name, description } = referenceSiteDefinition.site;

describe("the language chooser at /", () => {
  it("links each language to its home page, with the site name and description in that language", () => {
    const site = setTranslation(
      twoLanguageSite(),
      "fr",
      `${siteId}.description`,
      "Un site de référence.",
    );
    const html = renderToStaticMarkup(<LanguageChooser definition={site} />);
    expect(html).toContain(
      `<li lang="en"><a href="/en/" hrefLang="en"><span class="lh-language-choice-name">${name}</span></a><p class="lh-language-choice-line">${description}</p></li>`,
    );
    expect(html).toContain(
      `<li lang="fr"><a href="/fr/" hrefLang="fr"><span class="lh-language-choice-name">${siteNameFrench}</span></a><p class="lh-language-choice-line">Un site de référence.</p></li>`,
    );
  });

  it("marks a description with no translation with the default language", () => {
    const html = renderToStaticMarkup(<LanguageChooser definition={twoLanguageSite()} />);
    expect(html).toContain(
      `<p class="lh-language-choice-line" lang="en">${description}</p>`,
    );
  });

  it("marks a site name with no translation with the default language", () => {
    const html = renderToStaticMarkup(
      <LanguageChooser definition={untranslatedTwoLanguageSite()} />,
    );
    expect(html).toContain(
      `<li lang="fr"><a href="/fr/" hrefLang="fr"><span class="lh-language-choice-name" lang="en">${name}</span></a>`,
    );
  });

  it("shows the name only when a language's description is empty", () => {
    const site = setTranslation(twoLanguageSite(), "fr", `${siteId}.description`, "");
    const html = renderToStaticMarkup(<LanguageChooser definition={site} />);
    const french = html.slice(html.indexOf('<li lang="fr">'));
    expect(french).toBe(
      `<li lang="fr"><a href="/fr/" hrefLang="fr"><span class="lh-language-choice-name">${siteNameFrench}</span></a></li></ul></main></div>`,
    );
  });

  it("has one heading that asks for a language in every site language", () => {
    const html = renderToStaticMarkup(<LanguageChooser definition={twoLanguageSite()} />);
    expect(html).toContain('<main id="main-content" class="lh-language-chooser">');
    expect(html).toContain(
      '<h1><span lang="en">Choose a language</span> · <span lang="fr">Choisissez une langue</span></h1>',
    );
  });
});

describe("the chooser heading", () => {
  it("marks each part with the language its text is in, and shows a text once", () => {
    // The catalogue has no `de`, so a German page gets the English heading.
    const base = twoLanguageSite();
    const site = {
      ...base,
      site: {
        ...base.site,
        languages: { ...base.site.languages, available: ["en", "fr", "de"] },
      },
    };
    const html = renderToStaticMarkup(<LanguageChooser definition={site} />);
    const heading = html.slice(html.indexOf("<h1>"), html.indexOf("</h1>") + 5);
    expect(heading).toBe(
      '<h1><span lang="en">Choose a language</span> · <span lang="fr">Choisissez une langue</span></h1>',
    );
    expect(heading).not.toContain('lang="de"');
  });
});

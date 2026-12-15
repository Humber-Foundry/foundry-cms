import {
  siteDesignAttributes,
  type SiteDefinition,
} from "@humber-foundry/site-definition";
import { Fragment } from "react";

import { productStringLanguage, productStringsFor } from "@/src/product-strings";
import {
  languageChooser,
  type LanguageAddresses,
} from "@/src/public-language";

/** One part of the chooser heading: a text and the language it is in. */
type HeadingPart = Readonly<{ text: string; lang: string }>;

/**
 * The parts of the chooser heading: the heading in each site language, with
 * the language its text is in. A language that the product does not
 * ship, and that the installation does not override, gets the English text,
 * so its part says `en`. A text is shown once.
 */
function headingParts(languages: readonly string[]): ReadonlyArray<HeadingPart> {
  const parts: HeadingPart[] = [];
  for (const language of languages) {
    const text = productStringsFor(language).languageChooser.title;
    if (parts.some((part) => part.text === text)) continue;
    parts.push({ text, lang: productStringLanguage(language, "languageChooser", "title") });
  }
  return parts;
}

/**
 * The page at `/` of a `prefixed` site: a language chooser drawn by the
 * product (spec #291 decision 3, ADR-0061).
 *
 * For each site language it shows the site name, and the site description
 * when it is not empty, in that language, linked to the language's home
 * page. A missing translation shows the default-language text, marked
 * with that language. The page does not send a visitor to a language by the
 * browser's language.
 *
 * The page is in the default language (`<html lang>`), so each item names
 * its own language, and the heading asks in every language.
 */
export function LanguageChooser({
  definition,
  addresses,
}: Readonly<{
  definition: SiteDefinition;
  /** Where each language link goes. The revision preview gives its own (#301). */
  addresses?: LanguageAddresses;
}>) {
  const choices = languageChooser(definition, addresses);
  return (
    <div className="site-canvas" {...siteDesignAttributes(definition.design)}>
      <main id="main-content" className="lh-language-chooser">
        <h1>
          {headingParts(choices.map(({ language }) => language)).map(
            ({ text, lang }, index) => (
              <Fragment key={text}>
                {index === 0 ? null : " · "}
                <span lang={lang}>{text}</span>
              </Fragment>
            ),
          )}
        </h1>
        <ul>
          {choices.map((choice) => (
            <li key={choice.language} lang={choice.language}>
              <a href={choice.href} hrefLang={choice.language}>
                <span
                  className="lh-language-choice-name"
                  lang={choice.nameLanguage === choice.language ? undefined : choice.nameLanguage}
                >
                  {choice.name}
                </span>
              </a>
              {choice.description === null ? null : (
                <p
                  className="lh-language-choice-line"
                  lang={
                    choice.descriptionLanguage === choice.language
                      ? undefined
                      : choice.descriptionLanguage
                  }
                >
                  {choice.description}
                </p>
              )}
            </li>
          ))}
        </ul>
      </main>
    </div>
  );
}

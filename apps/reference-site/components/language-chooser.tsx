import {
  siteDesignAttributes,
  type SiteDefinition,
} from "@humber-foundry/site-definition";
import { Fragment } from "react";

import { productStringsFor } from "@/src/product-strings";
import { languageChooser } from "@/src/public-language";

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
export function LanguageChooser({ definition }: Readonly<{ definition: SiteDefinition }>) {
  const choices = languageChooser(definition);
  return (
    <div className="site-canvas" {...siteDesignAttributes(definition.design)}>
      <main id="main-content" className="lh-language-chooser">
        <h1>
          {choices.map(({ language }, index) => (
            <Fragment key={language}>
              {index === 0 ? null : " · "}
              <span lang={language}>{productStringsFor(language).languageChooser.title}</span>
            </Fragment>
          ))}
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

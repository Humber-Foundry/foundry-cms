"use client";

import { languageName } from "@humber-foundry/site-definition";

/**
 * The `EN | FR` switch (spec #291 section 4.1). The page editor shows it in
 * its top bar, and the post composer above the post. It shows nothing on a
 * site with one language.
 */
export function LanguageSwitch({
  languages,
  current,
  onSwitch,
  verb = "Edit",
}: {
  /** The site languages, in the site's order. */
  languages: ReadonlyArray<string>;
  /** The language shown now. */
  current: string;
  onSwitch(tag: string): void;
  /** The word before the language name in each button's title. */
  verb?: "Edit" | "Show";
}) {
  if (languages.length < 2) return null;
  return (
    <div
      className="mode-toggle language-switch"
      role="group"
      aria-label="Language"
    >
      {languages.map((tag) => (
        <button
          key={tag}
          type="button"
          aria-pressed={tag === current}
          aria-label={languageName(tag)}
          title={`${verb} in ${languageName(tag)}`}
          onClick={() => onSwitch(tag)}
        >
          {tag.toUpperCase()}
        </button>
      ))}
    </div>
  );
}

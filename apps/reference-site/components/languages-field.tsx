"use client";

/**
 * "This page in: English, French" and "This post in: English, French" (spec
 * #291 sections 4.5 and 5.5). The page or post is shown in each language that
 * is ticked. A locked box cannot change: the home page is shown in every
 * language, and a post is always shown in the default language.
 *
 * The caller turns the ticked list into the stored `languages`.
 */
export function LanguagesField({
  legend,
  idPrefix,
  className,
  languages,
  chosen,
  isLocked,
  hint,
  error,
  onChange,
}: {
  /** The name of the field, such as "This page in". */
  legend: string;
  /** The start of the hint and error ids, such as `page-languages`. */
  idPrefix: string;
  className: string;
  /** The site languages, in the site's order. */
  languages: ReadonlyArray<Readonly<{ tag: string; name: string }>>;
  /** The ticked languages. */
  chosen: ReadonlyArray<string>;
  isLocked(tag: string): boolean;
  /** A sentence under the boxes, or `undefined`. */
  hint: string | undefined;
  error: string | undefined;
  onChange(languages: ReadonlyArray<string>): void;
}) {
  const hintId = `${idPrefix}-hint`;
  const errorId = `${idPrefix}-error`;
  return (
    <fieldset
      className={`${className} languages-field`}
      aria-describedby={
        error === undefined ? (hint === undefined ? undefined : hintId) : errorId
      }
    >
      <legend>{legend}</legend>
      <span className="languages-field-choices">
        {languages.map(({ tag, name }) => (
          <label key={tag}>
            <input
              type="checkbox"
              name="languages"
              value={tag}
              checked={chosen.includes(tag)}
              disabled={isLocked(tag)}
              onChange={(event) =>
                onChange(
                  event.target.checked
                    ? languages
                        .map((language) => language.tag)
                        .filter((candidate) => candidate === tag || chosen.includes(candidate))
                    : chosen.filter((candidate) => candidate !== tag),
                )
              }
            />{" "}
            {name}
          </label>
        ))}
      </span>
      {hint === undefined ? null : <span id={hintId}>{hint}</span>}
      {error === undefined ? null : (
        <span id={errorId} role="alert">
          {error}
        </span>
      )}
    </fieldset>
  );
}

"use client";

import { languageName } from "@humber-foundry/site-definition";

import { listOfLanguageNames } from "../src/editor-language";

import { BlogPostDate } from "./blog-post-date";
import {
  emptyBlogPostDateParts,
  monthNames,
  type BlogPostDatePart,
  type BlogPostDateParts,
  type BlogPostDateReading,
} from "./blog-post-date-fields";

/**
 * The date shown on the post, as Day, Month and Year (ADR-0077). The day may
 * stay empty for a month-only date. A native date input cannot hold a month
 * with no day, and the native month input does not work in every browser.
 * Each field's id is `<id>-day`, `<id>-month` or `<id>-year`.
 */
export function BlogPostDateField({
  id,
  parts,
  onChange,
  refusal,
}: {
  id: string;
  parts: BlogPostDateParts;
  onChange(next: BlogPostDateParts): void;
  /** Why the form refuses the date, and the field that is wrong. */
  refusal?: Readonly<{ reason: string; part: BlogPostDatePart }>;
}) {
  const hintId = `${id}-hint`;
  const refusalId = `${id}-refusal`;
  const describedBy =
    refusal === undefined ? hintId : `${hintId} ${refusalId}`;
  const empty = parts.day === "" && parts.month === "" && parts.year === "";
  const write = (part: BlogPostDatePart, value: string) =>
    onChange({ ...parts, [part]: value });
  const common = (part: BlogPostDatePart) => ({
    id: `${id}-${part}`,
    value: parts[part],
    "aria-invalid": refusal?.part === part,
    "aria-describedby": describedBy,
  });
  const numberField = (part: "day" | "year", label: string, size: number) => (
    <label>
      <span>{label}</span>
      <input
        {...common(part)}
        inputMode="numeric"
        maxLength={size}
        onChange={(event) => write(part, event.target.value)}
      />
    </label>
  );
  return (
    <fieldset className="composer-date">
      <legend>Date shown on the post</legend>
      <small className="composer-hint" id={hintId}>
        Leave the day empty if you know only the month and year.
      </small>
      <div className="composer-date-row">
        {numberField("day", "Day", 2)}
        <label>
          <span>Month</span>
          <select
            {...common("month")}
            onChange={(event) => write("month", event.target.value)}
          >
            <option value="">—</option>
            {monthNames.map((name, index) => (
              <option key={name} value={String(index + 1)}>
                {name}
              </option>
            ))}
          </select>
        </label>
        {numberField("year", "Year", 4)}
      </div>
      {refusal === undefined ? null : (
        <small className="composer-error" id={refusalId}>
          {refusal.reason}
        </small>
      )}
      {empty ? null : (
        <button
          type="button"
          className="dash-button dash-button-plain composer-date-remove"
          onClick={() => {
            onChange(emptyBlogPostDateParts);
            document.getElementById(`${id}-day`)?.focus();
          }}
        >
          Remove the date
        </button>
      )}
    </fieldset>
  );
}

/**
 * The date in another language: shared by every language, so it is shown,
 * in the words a visitor reads, and changed in the default language only.
 */
export function SharedBlogPostDateNote({
  reading,
  language,
  languages,
  defaultLanguage,
}: {
  /** The date the form holds. A refused date has no date to quote. */
  reading: BlogPostDateReading;
  language: string;
  languages: ReadonlyArray<string>;
  defaultLanguage: string;
}) {
  // The first sentence says what a visitor sees; the rest says where to
  // change it.
  const date = "date" in reading ? reading.date : null;
  const shown =
    date === undefined ? (
      "This post has no date. "
    ) : date === null ? null : (
      <>
        Shown as “
        <span lang={language}>
          <BlogPostDate publishedOn={date} language={language} />
        </span>
        ”.{" "}
      </>
    );
  return (
    <p className="composer-hint">
      {shown}The date is shared by {listOfLanguageNames(languages)}.{" "}
      {date === undefined ? "Set" : "Change"} it in{" "}
      {languageName(defaultLanguage)}.
    </p>
  );
}

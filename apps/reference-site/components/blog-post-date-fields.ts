import { isBlogPostDate } from "@humber-foundry/site-definition";

/**
 * The post date as the Owner types it: Day, Month and Year (ADR-0077). The
 * month is its number, "1" for January, or empty.
 */
export type BlogPostDateParts = Readonly<{
  day: string;
  month: string;
  year: string;
}>;

export type BlogPostDatePart = keyof BlogPostDateParts;

/** What the typed parts give: a date, no date, or a refusal at one part. */
export type BlogPostDateReading =
  | Readonly<{ date: string | undefined }>
  | Readonly<{ refusal: string; part: BlogPostDatePart }>;

export const emptyBlogPostDateParts: BlogPostDateParts = {
  day: "",
  month: "",
  year: "",
};

const monthFormat = new Intl.DateTimeFormat("en", {
  month: "long",
  timeZone: "UTC",
});

/** The names in the Month list, January first. The dashboard is English. */
export const monthNames: ReadonlyArray<string> = Array.from(
  { length: 12 },
  (_, index) => monthFormat.format(Date.UTC(2000, index, 1)),
);

export const partialDateRefusal =
  "Give the month and the year, or leave all three fields empty.";
export const dateYearRefusal =
  "Write the year with four digits, for example 2026.";
export const dateDayRefusal = "Write the day as a number from 1 to 31.";

/** The parts of a stored date, for example "2025-11" as November 2025. */
export function blogPostDateParts(
  publishedOn: string | undefined,
): BlogPostDateParts {
  if (publishedOn === undefined) return emptyBlogPostDateParts;
  const [year, month, day] = publishedOn.split("-");
  return {
    day: day === undefined ? "" : String(Number(day)),
    month: String(Number(month)),
    year,
  };
}

/**
 * Reads the typed parts by the stored date rule (`isBlogPostDate`). A day
 * that does not exist names the month, as in "February 2025 has no day 29."
 */
export function readBlogPostDateParts({
  day,
  month,
  year,
}: BlogPostDateParts): BlogPostDateReading {
  const typedDay = day.trim();
  const typedYear = year.trim();
  if (typedDay === "" && month === "" && typedYear === "") {
    return { date: undefined };
  }
  if (month === "" || typedYear === "") {
    return {
      refusal: partialDateRefusal,
      part: month === "" ? "month" : "year",
    };
  }
  if (!/^[1-9][0-9]{3}$/u.test(typedYear)) {
    return { refusal: dateYearRefusal, part: "year" };
  }
  const yearMonth = `${typedYear}-${month.padStart(2, "0")}`;
  if (typedDay === "") return { date: yearMonth };
  if (!/^(0?[1-9]|[12][0-9]|3[01])$/u.test(typedDay)) {
    return { refusal: dateDayRefusal, part: "day" };
  }
  const date = `${yearMonth}-${typedDay.padStart(2, "0")}`;
  if (!isBlogPostDate(date)) {
    const monthName = monthNames[Number(month) - 1];
    return {
      refusal: `${monthName} ${typedYear} has no day ${Number(typedDay)}.`,
      part: "day",
    };
  }
  return { date };
}

/**
 * Today's date in `timeZone`, as "2026-12-31". A new post starts with it.
 */
export function todayInTimeZone(now: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const part = (type: string) =>
    parts.find((candidate) => candidate.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

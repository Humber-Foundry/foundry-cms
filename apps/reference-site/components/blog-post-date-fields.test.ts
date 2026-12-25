import { describe, expect, it } from "vitest";

import {
  blogPostDateParts,
  dateDayRefusal,
  dateYearRefusal,
  partialDateRefusal,
  readBlogPostDateParts,
  todayInTimeZone,
} from "@/components/blog-post-date-fields";

/** Issue #271, ADR-0077: the Day, Month and Year fields of the post date. */
describe("the post date fields (#271)", () => {
  it("gives no date when all three fields are empty", () => {
    expect(readBlogPostDateParts({ day: "", month: "", year: "" })).toEqual({
      date: undefined,
    });
  });

  it("gives a month-only date when the day is empty", () => {
    expect(readBlogPostDateParts({ day: "", month: "11", year: "2025" })).toEqual({
      date: "2025-11",
    });
  });

  it("gives a full date, with the typed spaces left out", () => {
    expect(readBlogPostDateParts({ day: " 1 ", month: "3", year: "2026 " })).toEqual({
      date: "2026-03-01",
    });
  });

  it("accepts 29 February in a leap year", () => {
    expect(readBlogPostDateParts({ day: "29", month: "2", year: "2024" })).toEqual({
      date: "2024-02-29",
    });
  });

  it.each([
    ["a day only", { day: "4", month: "", year: "" }, partialDateRefusal, "month"],
    ["a month only", { day: "", month: "4", year: "" }, partialDateRefusal, "year"],
    ["a year only", { day: "", month: "", year: "2026" }, partialDateRefusal, "month"],
    ["a day and a year", { day: "4", month: "", year: "2026" }, partialDateRefusal, "month"],
    ["31 February 2026", { day: "31", month: "2", year: "2026" }, "February 2026 has no day 31.", "day"],
    ["29 February 2025", { day: "29", month: "2", year: "2025" }, "February 2025 has no day 29.", "day"],
    ["the year 0999", { day: "", month: "4", year: "0999" }, dateYearRefusal, "year"],
    ["the year 20x6", { day: "", month: "4", year: "20x6" }, dateYearRefusal, "year"],
    ["the day 0", { day: "0", month: "4", year: "2026" }, dateDayRefusal, "day"],
    ["the day 32", { day: "32", month: "4", year: "2026" }, dateDayRefusal, "day"],
  ])("refuses %s, and says why at one field", (_name, parts, refusal, part) => {
    expect(readBlogPostDateParts(parts)).toEqual({ refusal, part });
  });

  it("opens a stored date in its fields, with no zero before the day", () => {
    expect(blogPostDateParts("2026-03-01")).toEqual({
      day: "1",
      month: "3",
      year: "2026",
    });
    expect(blogPostDateParts("2025-11")).toEqual({
      day: "",
      month: "11",
      year: "2025",
    });
    expect(blogPostDateParts(undefined)).toEqual({ day: "", month: "", year: "" });
  });

  it("finds today in the site time zone", () => {
    // Far from midnight in Vancouver, so the test does not depend on the
    // zone's current offset rule (UTC-7 or UTC-8).
    const now = new Date("2027-01-01T03:00:00.000Z");
    expect(todayInTimeZone(now, "America/Vancouver")).toBe("2026-12-31");
    expect(todayInTimeZone(now, "UTC")).toBe("2027-01-01");
  });
});

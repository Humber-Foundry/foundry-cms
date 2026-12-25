import { blogPostDateStart, fullBlogPostDate } from "@humber-foundry/site-definition";

/**
 * The date shown on a post, in the words of `language`, for example
 * "December 24, 2026" in English, or "December 2026" for a month-only date
 * (ADR-0077). Nothing when the post has no date.
 */
export function BlogPostDate({
  publishedOn,
  language,
}: {
  publishedOn: string | undefined;
  language: string;
}) {
  if (publishedOn === undefined) return null;
  const words = new Intl.DateTimeFormat(language, {
    timeZone: "UTC",
    year: "numeric",
    month: "long",
    ...(fullBlogPostDate(publishedOn) === undefined ? {} : { day: "numeric" }),
  }).format(blogPostDateStart(publishedOn));
  // French writes the first day of a month as "1er mars", and Intl does not.
  const firstDayInFrench =
    /^fr(-|$)/u.test(language) && fullBlogPostDate(publishedOn)?.endsWith("-01") === true;
  return (
    <time className="blog-post-date" dateTime={publishedOn}>
      {firstDayInFrench ? words.replace(/^1(\s)/u, "1er$1") : words}
    </time>
  );
}

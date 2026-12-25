import type { BlogPost } from "./index";

/**
 * The date shown on a blog post (ADR-0077): `YYYY-MM-DD` for a full date, or
 * `YYYY-MM` for a month and year only. The schema checks this shape, and
 * `isBlogPostDate` also checks that the day exists. The year does not start
 * with 0, so 0000 and a mistake such as 0021 for 2021 are refused.
 */
export const blogPostDatePattern =
  "^[1-9][0-9]{3}-(0[1-9]|1[0-2])(-(0[1-9]|[12][0-9]|3[01]))?$";

const blogPostDateShape = new RegExp(blogPostDatePattern, "u");

/**
 * The post date when it names a day, `YYYY-MM-DD`. Nothing for a month-only
 * date, `YYYY-MM`, and for no date.
 */
export function fullBlogPostDate(value: string | undefined): string | undefined {
  return value?.length === 10 ? value : undefined;
}

/**
 * The first moment of a post date in UTC. A month-only date counts as the
 * first day of its month. A stored date has no time and no time zone, so UTC
 * keeps 1 March as 1 March wherever the site is built.
 */
export function blogPostDateStart(value: string): Date {
  return new Date(`${fullBlogPostDate(value) ?? `${value}-01`}T00:00:00Z`);
}

/** Whether `value` has the shape of a post date and names a day that exists. */
export function isBlogPostDate(value: string): boolean {
  if (!blogPostDateShape.test(value)) return false;
  // 31 February is not a date, or moves on to March: either way it does not
  // read back as the same day.
  const start = blogPostDateStart(value);
  return !Number.isNaN(start.getTime()) && start.toISOString().startsWith(value);
}

/**
 * The posts with the newest date first. A month-only date counts as the
 * first day of its month. Posts with the same date, and posts with no date,
 * keep their stored order, and the posts with no date come last. So a site
 * where no post has a date keeps its stored order.
 */
export function newestBlogPostsFirst<Post extends Pick<BlogPost, "publishedOn">>(
  posts: ReadonlyArray<Post>,
): ReadonlyArray<Post> {
  const time = ({ publishedOn }: Post) =>
    publishedOn === undefined ? -Infinity : blogPostDateStart(publishedOn).getTime();
  // `Array.prototype.sort` is stable, so equal dates keep their stored order.
  // Two posts with no date give NaN, which `|| 0` makes equal.
  return [...posts].sort((left, right) => time(right) - time(left) || 0);
}

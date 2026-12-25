# ADR-0077: A blog post stores the date it shows, as a full date or a month

- **Status:** Accepted
- **Date:** 2026-12-25
- **Issue:** [#271](https://github.com/Humber-Foundry/foundry-cms/issues/271)
- **Related:** [ADR-0022](ADR-0022-navigation-links-to-pages.md),
  [ADR-0036](ADR-0036-mcp-blog-post-tools.md),
  [ADR-0056](ADR-0056-schema-1-8-0-stores-languages-and-translations.md),
  [ADR-0058](ADR-0058-publication-dates-feed-the-static-sitemap.md)

## Context

A blog post had no date. The public blog list and the post page showed
none, and the list kept the stored order. Visitors judge a news post by its
date, and search engines read one. An Owner who moves old posts into the
site needs to keep their dates, and for some old posts knows only the month
and the year.

## Decision

1. **One optional field.** A post has an optional `publishedOn`: a full
   date `YYYY-MM-DD`, or `YYYY-MM` for a month and year only. The year has
   four digits and does not start with 0. It is one date for every
   language, so it is not translatable. The schema checks the shape, and
   the definition check refuses a day that does not exist, such as
   31 February.
2. **No schema version step.** The field is optional, so every stored post
   stays valid as it is. This is a compatible widening, as in ADR-0022. The
   schema version stays 1.8.0, with no upgrade and no projection step.
3. **The public site shows it.** The blog list and the post page show the
   date in a `<time datetime>` element, in the words of the page language.
   A stored date has no time and no time zone, so it is formatted in UTC.
   A month-only date shows no day. In French, the first day of a month is
   written "1er", as in "1er mars 2026". The home page's "Latest posts"
   cards use the same list, so they show the date too.
4. **The head.** A post with a full date writes `article:published_time`.
   A month-only date writes none, because that tag needs a full date.
5. **Newest first.** The public blog lists the newest date first. A
   month-only date counts as the first day of its month. Posts with the same
   date keep their stored order. Posts with no date come after all dated
   posts, in stored order. So a site where no post has a date looks as it
   did before.
6. **The sitemap date is another date.** The sitemap's `lastmod` stays the
   date of the last change (ADR-0058). `publishedOn` is the date the post
   shows to visitors.
7. **MCP.** `foundry.blog.create` and `foundry.blog.update` take
   `publishedOn`. An update sends the whole post (ADR-0036), so a date left
   out is removed: an agent that sends the whole post has read its date
   before. To keep the date, the agent sends the current date again in an
   update. When a post has no date after a create or an update, the answer
   says so. A write in another language keeps the date, and is refused when
   it changes it.
8. **The date is saved in the draft, and the post screen has a date
   field.** The date is part of the draft, so the Owner approves it with the
   rest of the post. A date written when a post goes live would change the
   content after the Owner approved it. The field has Day, Month and Year,
   and the day may stay empty. A new post starts with today's date in the
   site time zone, and "today" is the day the new-post screen opens. A post
   with no date is listed after every dated post, so a forgotten date would
   put a new post at the bottom of the list.
   The Owner can change the date or remove it. A post with no date opens
   with empty fields, and opening it changes nothing. The date is shared by
   every language and is changed in the default language. An impossible or
   half-filled date is refused at the field, and the typed values stay. The
   request reader checks the date by the same rule as the definition check.

   A known result: the date does not move to the day the post goes live. A
   post made on 25 December and published on 28 December, or scheduled for
   a later day, shows 25 December and is listed by that date, unless the
   Owner changed it. Issue #588 is about offering the go-live day there.

## Consequences

- No date is set for posts that already exist. An Owner or an agent adds
  the original date of an imported post.
- A release before this change refuses a blog post that holds
  `publishedOn`, because its schema allows no extra key. So once a post
  holds a date, the code cannot go back past this release by a rebuild: the
  build stops, and the live site stays as it is. A Cloudflare version
  rollback still serves the public files of that version, but its dashboard
  cannot read the newer content until the site moves forward again.

## Alternatives considered

- **A schema version step with an upgrade.** It adds nothing: no stored
  post changes, and an older release refuses the new field either way.
- **A date written when the post goes live.** It would change the content
  after the Owner approved it.
- **`<input type="month">` for a month-only date.** It falls back to a plain
  text box in some desktop browsers.
- **One `<input type="date">`.** It cannot hold a month with no day, so the
  field has three parts: Day, Month and Year.

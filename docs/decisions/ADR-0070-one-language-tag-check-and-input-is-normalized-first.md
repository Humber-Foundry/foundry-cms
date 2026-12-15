# ADR-0070: One check of the stored form of a language tag, and public input is normalized before it

- **Status:** Accepted
- **Date:** 2026-12-15
- **Issue:** [#424](https://github.com/Humber-Foundry/foundry-cms/issues/424)
- **Spec:** [#291](https://github.com/Humber-Foundry/foundry-cms/issues/291)
- **Amends:** [ADR-0056](ADR-0056-schema-1-8-0-stores-languages-and-translations.md)
  section 4 (language tags)
- **Related:** [ADR-0068](ADR-0068-page-views-carry-the-language-of-the-published-address.md)

## Context

ADR-0056 section 4 defines the form of a stored language tag: a language of
two or three lowercase letters, an optional script (`Latn`) and an optional
region (`CA` or `419`). The Site Definition schema holds that rule.

Three more checks of a language tag were written after it, each with its own
rule:

- #303 checked the page language of a form and of a newsletter signup. It
  took any case and longer parts, such as `FR`, `english` or `de-DE-1996`, and
  stored the value as it was sent.
- #305 checked the language label of a page view. It took a lowercase region,
  such as `fr-ca`.
- The MCP tools and the MCP draft refusal sentence each built their own
  expression from the schema rule.

The checks did not agree, and each new one could drift further.

## Decision

**`@humber-foundry/site-definition` holds the one rule. `isLanguageTag` is the
one check of the stored form. `normalizeLanguageTag` is the one step for
public input, and it runs before the check.**

1. `languageTagPattern` is the rule. The schema's `$defs.languageTag` uses it,
   so the generated validators do not change.
2. `isLanguageTag` checks a stored tag, and input after it is normalized.
   Every call site uses it: the form and newsletter services, the analytics
   language dimension, the MCP tool handlers and the MCP draft refusal
   sentence.
3. `normalizeLanguageTag` changes only the case of a part: the language part
   in lower case, a four-letter script part in title case, a two-letter region
   part in upper case. A three-digit region and every other character stay
   as they are. It changes only the ASCII letters `A` to `Z` and `a` to `z`:
   a non-ASCII letter whose case mapping is an ASCII letter, such as U+212A
   KELVIN SIGN, stays as it is, so the check refuses it. It refuses nothing,
   and running it twice gives the same result. A value that is still not in the stored form after it is refused by
   `isLanguageTag`. It is never changed into some other tag.
4. The public form service and the newsletter signup service normalize their
   language input, check it, and store the normalized tag. So a stored row
   holds the stored form. Their public routes already take only a site
   language, so a visitor sees no change.
5. The analytics language label is stored data, not input, so it gets the
   check and no normalize step. The collector takes the label from the
   published addresses of the site, never from the visitor's request
   (ADR-0068).
6. MCP input is not normalized. Each tool's published input schema states
   the stored form, and its precompiled validator refuses any other form
   before the handler runs. Normalizing in the handler would change nothing
   unless the published schemas changed too.

The installation locale (`FOUNDRY_SITE_LOCALE`) that `foundry://site` reports
is not a site language and is not stored. Its check in `mcp-read.ts` stays as
it is: it takes any valid BCP 47 locale, such as `en-GB-oxendict`.

## Consequences

- A direct call of the form or newsletter service with `FR` stores `fr`.
  Before, it stored `FR`. A form retry that sends `FR` hashes as `fr`.
- A direct call of the form or newsletter service with a tag that is not in
  the stored form after normalizing, such as `english` or `de-DE-1996`, is
  refused. Before, it was stored.
- The analytics language dimension refuses `fr-ca`, `zh-hant-tw`,
  `de-DE-1996` and `fr-a1`. The collector never writes them.
- `apps/reference-site/src/language-tag-call-sites.test.ts` runs one table of
  values through every call site, including the public form and newsletter
  routes end to end. It lists each change above with its reason.

## Alternatives considered

- **Lower-case the whole tag for input** — rejected. `fr-CA` would become
  `fr-ca`, which is not in the stored form, so a valid tag would be refused.
- **Normalize MCP input too** — rejected. The published MCP input schemas
  would have to change, and an agent already gets a clear refusal.

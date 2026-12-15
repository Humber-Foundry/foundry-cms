# ADR-0063: Settings change the language settings in the draft, and an address mode change has no redirects

- **Status:** Accepted
- **Amended:** 2026-12-14 by
  [ADR-0064](ADR-0064-each-language-has-its-own-blog-at-its-blog-word.md)
  (the language settings hold the blog words, and blog addresses move with
  the address mode)
- **Date:** 2026-12-14
- **Issue:** [#376](https://github.com/Humber-Foundry/foundry-cms/issues/376)
- **Spec:** [#291](https://github.com/Humber-Foundry/foundry-cms/issues/291)
  (section 2.5, section 3, section 8, decisions 11 and 15)
- **Related:** [ADR-0004](ADR-0004-draft-preview-publish-pipeline.md),
  [ADR-0033](ADR-0033-page-lifecycle-operations.md),
  [ADR-0052](ADR-0052-multi-language-sites-share-one-layout-and-translate-text.md),
  [ADR-0056](ADR-0056-schema-1-8-0-stores-languages-and-translations.md),
  [ADR-0061](ADR-0061-prefixed-language-pages-and-the-language-chooser.md)

## Context

Schema 1.8.0 stores the language settings of a site in `site.languages`:
the default language, the site languages and the address mode. Before
#376, no route, MCP tool or dashboard control changed them. So an owner could
not turn on a second language.

The spec says the owner changes the default language in Settings before
adding a language (section 2.5). It does not say:

- how a change reaches the live site;
- what happens to the translations of a language the owner removes;
- what a visitor gets at an old address after the address mode changes.

## Decision

### 1. A language change is a draft change

Settings has a Languages tab, at `/dash/settings/languages`. It is
Owner-only, like every Settings tab. It reads the owner's draft, not the
published site.

Each change is one operation, `change_language_settings`, on the revisions
route. The application command `changeLanguageSettings` saves it as the next
draft revision, through the same path as a page operation (ADR-0033). It has
the same idempotency key, base revision and replay rules. The change reaches
the live site only when the owner publishes the draft (ADR-0004). The review
summary names it under "Site settings".

The permission matrix has one new line for this: the capability
`site.languages.manage`, "Change the site languages and the address mode".
Only the Owner has it. The command checks it itself, through the
`authorizeLanguageSettings` check that the caller gives the application. The
revisions route gives a check that asks the human access application for
`site.languages.manage`. A caller that gives no check, such as an MCP
connection, is refused. So an Editor with access to the draft cannot change
the languages through any path.

The language settings are also guarded at restore and at publish, not only
in the Settings command. A restore of an older publication, and an approval
to publish a revision, are refused when their language settings differ from
the live site's and the person does not have `site.languages.manage`. The
live settings are those of the installed site definition, which each draft
starts from. Approval is the step every publish goes through: MCP and
scheduled publishing use an approval a person already made. Without the
Owner check, such a restore or approval is refused.

`changeSiteLanguages` in `packages/site-definition/src/language-settings.ts`
holds the rules. There are four changes:

- **Add a language.** The language must be one the product ships strings for
  (`en` and `fr`, decision 11). The revisions route checks this list. A page
  whose web address is the language tag, in any language, is refused,
  because the tag is a reserved first path segment once the site has two
  languages (ADR-0056 section 4). Turning on language addresses has the same
  check. The home page is shown in the new language too.
- **Remove a language.** The default language cannot be removed. A language
  with no translations is removed, and it is taken out of each
  `page.languages`, `post.languages` and `section.hiddenIn` list. A list that
  then names every site language is dropped, because absent is the only way
  to say "every language" (ADR-0056 section 5).
  A translation map for the removed language that holds no translation is
  taken out first. A map that holds a translation is never taken out.
- **Choose the default language.** Only while the site has no translations
  (decision 15). A one-language site can choose any offered language as its
  one language, before it adds another (spec section 2.5). Its text then
  counts as text in that language, and each language list that named the old
  language names the new one. A site with more languages chooses among its
  own. An empty translation map for the new default language is taken out,
  because the default language holds its text in the fields.
- **Choose the address mode.** `single` or `prefixed`.

### 2. A language with translations is not removed

The spec and the ADRs do not say what happens to the translations of a
removed language. The validator refuses a translation in a language that is
not a site language, so they cannot stay. Deleting them without a word would
lose the owner's work. So the removal is refused, with a sentence that says
how many translated texts the language has and what to do.

A page or a post shown only in that language is refused too, because its
language list would be empty.

A section shown in that language and hidden in every other language is
refused too, because it is shown only in that language. Showing it in the
other languages could publish text that no one wrote for them. The sentence
names each such section as the editor names it, beside its page, for
example: "On “Home”, “Services” and “Team” are shown only in French. Show
them in English or delete them first, then remove French." A section hidden
in every language, that one too, stays hidden.

This rule is enforced on the language-settings change only, because the
general validator also runs when stored content is read. A rule there could
stop an existing site from loading. A section hidden in every site language
stays valid: on a one-language site it is how a section is stored but not
shown.

Issue #378, "Settings: remove a language together with its translated texts",
is the follow-up that decides another behaviour.

### 3. An address mode change has no redirects in v1

Redirects are out of scope for v1 (spec #291 section 8). So when the address
mode changes, the old page addresses show "page not found":

- `single` to `prefixed`: `/` shows the language chooser, and each
  `/<slug>` moves to `/<default language>/<slug>`.
- `prefixed` to `single`: `/` shows the home page again, each
  `/<default language>/<slug>` moves to `/<slug>`, and the pages of every
  other language have no address of their own.
- Blog addresses move too (ADR-0064): `/blog` and `/blog/<slug>` move to
  `/<default language>/<blog word>`, and back. Before #302 they did not
  change.

Before the change, Settings shows a confirm that lists this site's own
addresses, each with what it shows after the change, using
`addressModeChanges`. The confirm says that the change is saved in the
draft and that visitors see it only after the owner publishes. The review
summary says the old page addresses stop working.

Issue #377, "Redirect old addresses after an address-mode change", is the
follow-up for redirects.

## Consequences

- An owner can turn on French without a code change. The editor offers the
  French view as soon as the draft has French (#299).
- On a `single` site a second language has no public address. Its text is
  reached in the editor and through MCP until the owner turns on language
  addresses.
- A site that does not use these controls keeps its stored definition, so it
  renders the same bytes.
- Removing a language from a `prefixed` site also removes its addresses. The
  removal is refused while the language has translations, so this only
  removes addresses that showed default-language text.

## Alternatives considered

- **Write the language settings straight to the published site.** Rejected.
  Every other site change is a draft change that the owner approves and
  publishes (ADR-0004).
- **Delete the translations of a removed language.** Not chosen for now. It
  needs a confirm that says what is lost. #378 decides it.
- **Show the address mode read-only until redirects exist.** Rejected by the
  product owner on 2026-12-14. The owner must turn on language addresses to
  show a second language at all, and a confirm that names each address that
  stops working is honest.

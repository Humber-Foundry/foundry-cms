# ADR-0060: Product strings are a catalogue in `en` and `fr`, and an installation overrides single strings in `foundry/`

- **Status:** Accepted
- **Date:** 2026-12-13
- **Issue:** [#295](https://github.com/Humber-Foundry/foundry-cms/issues/295)
- **Spec:** [#291](https://github.com/Humber-Foundry/foundry-cms/issues/291)
  (section 5.8, decision 11)
- **Related:** [ADR-0052](ADR-0052-multi-language-sites-share-one-layout-and-translate-text.md),
  [ADR-0053](ADR-0053-language-routes-have-their-own-root-layout.md),
  [ADR-0051](ADR-0051-public-visitors-are-served-static-files.md)

## Context

The public site shows text that no owner wrote: the skip link, the header
navigation name, the "Latest posts" heading, the not-found page, the labels
and status notes of the contact form and the newsletter signup form, the
newsletter confirmation and unsubscribe pages, and the confirmation email.
This text was fixed English in each component.

Spec #291 decision 11: the product ships these strings in `en` and `fr`, and
an installation can override a single string. Section 5.8 says where they
are. It does not say how the strings are stored, how an installation names
one, or which strings a language gets when the product does not ship it.

## Decision

### 1. One catalogue, in groups

`apps/reference-site/src/product-strings.ts` holds every product string, in
`en` and in `fr`. The strings are in groups, one for each part of the public
site that shows them (`siteShell`, `contactForm`,
`newsletterConfirmationEmail`, and so on). A type makes `fr` hold every key
that `en` holds. A string can hold a placeholder such as `{siteName}`.

The owner's own words (a section title, a button label, the consent
sentence) are content. They are not product strings. They become
translations through ADR-0052. This includes the button label of the contact
form. Spec #291 section 5.7 lists "the default button text" with the
catalogue strings, but its next point says the owner-editable button label
is a registered prop that becomes a translation. The label has a default
value in the component registry, and the owner can change it, so it is
content.

### 2. An installation overrides a string in `foundry/product-strings.ts`

`foundry/product-strings.ts` exports `productStringOverrides`, keyed by
language, then group, then key. An installation names only the strings it
changes. The reference site overrides none. The file is under `foundry/`, so
a foundation sync adds it to an installation that does not have it, and
keeps the installation's copy after that.

### 3. Which strings a language gets

`productStringsFor(language)`:

1. takes the product strings of the full tag (`fr`), else of its base
   language (`fr` for `fr-CA`), else `en`;
2. applies the overrides for the base language, then the overrides for the
   full tag. So an override for `fr-CA` wins over one for `fr`.

A site language the product does not ship (for example `de`) gets the `en`
strings until the installation overrides them.

### 4. Which language each surface uses

- A public page uses the language of its address, the same value as
  `<html lang>` (ADR-0053). Until #296, that is the default language except
  on a `prefixed` language home page.
- The not-found page cannot read the address, so it uses the default
  language. It reads the language synchronously from the installed
  definition, which the published site is built from. An async read would
  add a row to the page data of every page that holds the not-found
  boundary, and the HTML of a one-language site would change. The
  dashboard's not-found page uses `en` (decision 10).
- The newsletter pages and the confirmation email use the default language.
  `src/newsletter-language.ts` holds that rule in one place. #303 changes it
  to the signup language.

### 5. A form gets no `language` prop for `en`

The contact form and the signup form are client components. Next.js writes
the props of a client component into the page data of the static HTML. A
form with no `language` prop uses `en`, and the renderer leaves the prop out
for `en`. So the HTML of an English page holds no new value for each form.

### 6. The French words

The `fr` strings use the Canadian French words `blogue`, `courriel` and
`infolettre`, and no space before `?`. An installation in France overrides
the strings it wants to change.

### 7. The expiry time in the confirmation email

The time is in UTC, written for the shipped language whose strings the
message uses (`shippedLanguageFor`):

- `en` keeps the `toUTCString()` form, "Mon, 02 Mar 2026 10:00:00 GMT", so
  the English email does not change.
- `fr` uses the French date, "2 mars 2026 à 10 h 00", with "1er" for the
  first day of a month. The `fr` string adds "(UTC)" after it.

## Consequences

- A one-language English site renders the same static HTML as before. The
  only byte change is the name of the shared client chunk, because Next.js
  names it by a hash of its content, and the forms' code is in it.
- The catalogue is in the browser bundle of a page with a form, because the
  forms resolve their strings in the browser.
- A new fixed string on the public site goes into the catalogue in both
  languages. The tests render each string in `fr`, so a missing one fails.
- Not moved yet: the blog index heading and its empty-blog text (#302), and
  the default page title and description in `components/root-document.tsx`.

## Alternatives considered

- **A string catalogue in a package** — rejected for now. Only the reference
  site's public components use the strings. A package would add a release
  step and gain nothing yet.
- **An override file per language, or a JSON file** — rejected. One typed
  TypeScript file lets the type check refuse a key that does not exist.
- **Pass the resolved strings to each form as a prop** — rejected. Every
  string would go into the page data of every page with a form, and the HTML
  of a one-language site would change.
- **Fall back to the default language for a language the product does not
  ship** — rejected. The default language may itself be one the product does
  not ship. `en` always exists.

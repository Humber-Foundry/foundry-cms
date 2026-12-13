# ADR-0054: The design projection covers the site languages and where each page and section is shown

- **Status:** Accepted
- **Date:** 2026-12-12
- **Issue:** [#292](https://github.com/Humber-Foundry/foundry-cms/issues/292)
- **Spec:** [#291](https://github.com/Humber-Foundry/foundry-cms/issues/291)
- **Amends:** [ADR-0023](ADR-0023-approval-fingerprint-and-review-summary-cover-every-page.md)
- **Related:** [ADR-0004](ADR-0004-draft-preview-publish-pipeline.md),
  [ADR-0052](ADR-0052-multi-language-sites-share-one-layout-and-translate-text.md),
  [ADR-0053](ADR-0053-language-routes-have-their-own-root-layout.md)

## Context

An approval is bound to the exact content the person saw (ADR-0004). The
approval fingerprint has a content hash, an artifact hash and a design hash.
The design hash comes from `designProjection` in
`packages/application/src/content-publication.ts`. Today it holds the
definition version, the design tokens, the site id, the navigation links,
and for each page its id, slug, title and sections.

ADR-0023 says that a change to this projection needs its own decision record,
because every change costs one approval reset.

A multi-language site (ADR-0052) adds things a visitor sees that are not
text:

- the site languages, the default language and the address mode;
- the languages each page is shown in (`page.languages`);
- the web address of each page in each language;
- the languages each section is hidden in (`section.hiddenIn`).

A change to any of these changes which pages and sections a visitor sees, or
at which address. The translated text itself is content. The content hash and
the artifact hash already cover it, because the translations are stored on
their owners inside the Site Definition (ADR-0052 section 3).

## Decision

**From schema 1.8.0, the design projection also holds `site.languages`, and
for each page its languages, its slug in each site language, and the
`hiddenIn` list of each section.**

The shape, built by issue #293:

```jsonc
{
  "definitionVersion": "1.8.0",
  "design": { /* unchanged */ },
  "siteId": "site_…",
  "languages": { "default": "en", "available": ["en", "fr"], "addressMode": "prefixed" },
  "navigation": [ /* unchanged */ ],
  "pages": [{
    "pageId": "page_…",
    "slug": "about",
    "slugs": { "en": "about", "fr": "a-propos" },   // effective slug in each site language
    "languages": ["en", "fr"],                         // every site language when absent
    "title": "About us",
    "sections": [{ "id": "section_…", "type": "hero", "variant": "…", "hiddenIn": ["fr"] }]
  }]
}
```

Rules:

- The projection has one shape for every site. A one-language site holds
  `languages` with one language, and each page holds one slug in `slugs`.
  ADR-0023 rejected two shapes for one safety property. The same reason holds
  here.
- `languages` and `hiddenIn` are written out in full, even when the stored
  value is absent. So "absent" and "every language" give one hash.
- `slugs` holds the effective slug: the translated web address when one
  exists, else the default slug. A missing slug translation is not a change.
- The projection does not hold translated text. The content hash and the
  artifact hash cover it already. A second copy would add no guard.

### The one-time approval reset

This change gives every site a new design hash once. Every approval that is
open at the upgrade is refused with `approval_stale`, and the person approves
again after a fresh preview. Schema 1.8.0 already resets approvals once
(spec #291, decision 12). Both changes ship in the same release (#293), so a
site pays the reset once, not twice.

## Consequences

- An approval cannot survive a change to the languages of the site, a page
  shown or hidden in a language, a section hidden in a language, or a
  translated web address.
- A site with one language gets a new design hash once, at the 1.8.0 upgrade,
  with no visible change.
- `scripts/assert-exact-production-content.mjs` must record the 1.7.0 hash as
  compatible, as it did for 1.6.0 (spec #291, section 7).
- A later change to this projection needs its own decision record again.

## Alternatives considered

- **Leave the projection alone, because a language change also changes the
  content hash** — rejected. ADR-0023 rejected the same argument: the design
  hash names what the approver looked at, and a guard that holds only by
  accident in another field is not a guard.
- **Add the language fields only when a site has more than one language** —
  rejected. It gives two shapes for one safety property (ADR-0023).
- **Put the translated text in the projection** — rejected. The content hash
  and the artifact hash cover it already.
- **Ship this change apart from schema 1.8.0** — rejected. It would reset
  every open approval a second time.

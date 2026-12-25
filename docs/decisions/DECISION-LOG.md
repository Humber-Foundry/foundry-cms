# Decision Log

> The index of every ADR in this project. One row per decision. The ADR files
> live alongside this file in `docs/decisions/`.

| ADR | Title | Status | Date |
|-----|-------|--------|------|
| [ADR-0001](ADR-0001-default-form-handling-adapter.md) | Default Cloudflare form-handling adapter | Accepted, amended 2026-12-13 | 2026-07-25 |
| [ADR-0002](ADR-0002-default-newsletter-delivery-adapter.md) | Default newsletter-delivery adapter | Accepted | 2026-07-26 |
| [ADR-0003](ADR-0003-unified-privacy-first-analytics.md) | Unified privacy-first analytics architecture | Accepted, amended 2026-12-12 | 2026-07-26 |
| [ADR-0004](ADR-0004-draft-preview-publish-pipeline.md) | Draft, preview and publish pipeline | Accepted, amended 2026-12-12 | 2026-07-26 |
| [ADR-0005](ADR-0005-human-authentication-authorization-boundary.md) | Human authentication and authorization boundary | Accepted, amended 2026-09-18 | 2026-07-26 |
| [ADR-0006](ADR-0006-bulk-campaign-execution-boundary.md) | Bulk campaign execution boundary | Accepted, amended 2026-12-15 | 2026-07-30 |
| [ADR-0007](ADR-0007-mcp-publication-scope-derivation-boundary.md) | MCP publication scope derivation and enforcement boundary | Accepted | 2026-07-30 |
| [ADR-0008](ADR-0008-seo-metadata-shared-field-set.md) | One SEO and sharing field set, with a derived canonical URL | Accepted | 2026-08-15 |
| [ADR-0009](ADR-0009-design-presets-and-token-vocabulary.md) | Preset looks are derived, and the token contract owns the palette | Accepted, amended | 2026-08-15 |
| [ADR-0010](ADR-0010-messages-inbox-and-owner-notification-demotion.md) | Messages is an inbox, and the owner notification is demoted | Accepted, amended 2026-12-14 | 2026-08-15 |
| [ADR-0011](ADR-0011-media-thumbnail-variant.md) | Browser-made media thumbnail variant | Accepted | 2026-08-15 |
| [ADR-0012](ADR-0012-page-image-field-media-reference.md) | Page-component image fields reference gallery photos | Accepted, amended 2026-12-12 | 2026-08-16 |
| [ADR-0013](ADR-0013-blog-post-images.md) | Blog post images — main image, thumbnail and inline images | Accepted, amended 2026-12-12 | 2026-08-16 |
| [ADR-0014](ADR-0014-campaign-images.md) | Campaign images — header, share and inline images, made absolute and served | Accepted | 2026-08-16 |
| [ADR-0015](ADR-0015-foundation-framework-sync-seam.md) | The framework/installation-owned seam and three-way foundation sync | Accepted, amended 2026-11-07 | 2026-08-17 |
| [ADR-0016](ADR-0016-site-definition-page-collection.md) | A page collection replaces the single home page | Accepted, amended 2026-12-19 | 2026-09-18 |
| [ADR-0017](ADR-0017-page-scoped-editable-field-paths.md) | A field path carries its page id, and the home page keeps its old paths | Accepted | 2026-09-18 |
| [ADR-0018](ADR-0018-public-page-routes.md) | One route serves every page below the home page | Accepted, amended 2026-12-12 | 2026-09-18 |
| [ADR-0019](ADR-0019-mcp-dynamic-client-registration.md) | Dynamic client registration, and consent is the only grant | Accepted | 2026-09-18 |
| [ADR-0020](ADR-0020-dashboard-help-tip-toggletip.md) | The dashboard help control is a keyboard- and touch-reachable toggletip, not a hover tooltip | Accepted | 2026-09-18 |
| [ADR-0021](ADR-0021-connection-status-shared-component.md) | One shared component reports whether email and publishing are connected | Accepted, amended | 2026-09-18 |
| [ADR-0022](ADR-0022-navigation-links-to-pages.md) | A link can target a page, by its id, and this widens `SiteHref` without a schema step | Accepted | 2026-09-18 |
| [ADR-0023](ADR-0023-approval-fingerprint-and-review-summary-cover-every-page.md) | The approval fingerprint and the review summary cover every page | Accepted, amended 2026-12-12 | 2026-09-18 |
| [ADR-0024](ADR-0024-editor-page-selection.md) | The address names the page being edited, and one module answers which page it is | Accepted | 2026-09-18 |
| [ADR-0025](ADR-0025-preview-review-decision-record.md) | A person's decision about a preview is its own record | Accepted | 2026-09-18 |
| [ADR-0026](ADR-0026-analytics-and-media-occurrences-per-page.md) | A view and a media occurrence belong to the page that has them | Accepted, amended 2026-09-21 | 2026-09-19 |
| [ADR-0027](ADR-0027-settings-users-first-and-role-change.md) | Settings reads Users first, and a role change is a D1-only application command | Accepted | 2026-09-19 |
| [ADR-0028](ADR-0028-connect-agent-screen-and-consent-restyle.md) | One connect-agent screen, one scope-phrase source of truth, and a readable consent failure page | Accepted | 2026-09-18 |
| [ADR-0029](ADR-0029-page-scoped-revision-preview.md) | The revision preview gets one route per page, and the preview's own page-href builder keeps a link inside it | Accepted | 2026-09-20 |
| [ADR-0030](ADR-0030-campaign-channel-configuration-is-a-value.md) | The campaign channel configuration is a value, and there is no default compliance footer | Accepted | 2026-09-19 |
| [ADR-0031](ADR-0031-newsletter-signup-pending-request.md) | A newsletter signup is a pending request, not a subscriber | Accepted, amended 2026-12-14 | 2026-09-19 |
| [ADR-0032](ADR-0032-page-composition-slot-per-page.md) | Every page has its own section slot, and the editor writes only to the page it has open | Accepted | 2026-09-19 |
| [ADR-0033](ADR-0033-page-lifecycle-operations.md) | A page is created, renamed, duplicated and deleted by one set of application operations, and its name and web address are ordinary editable fields | Accepted | 2026-09-20 |
| [ADR-0034](ADR-0034-mcp-addresses-every-page.md) | MCP reads and writes every page, and a content field path is checked against the draft rather than against the installed site | Accepted | 2026-09-20 |
| [ADR-0035](ADR-0035-mcp-page-restructure-and-draft-scoped-variants.md) | An agent changes a page's sections through one operation list, and every section style is checked against the draft | Accepted | 2026-09-20 |
| [ADR-0036](ADR-0036-mcp-blog-post-tools.md) | An agent writes and files blog posts through the blog's own commands, and a person still decides what the public site shows | Accepted | 2026-09-20 |
| [ADR-0037](ADR-0037-mcp-photo-tools.md) | An agent adds a photo by sending its bytes, and places it through the media library's own commands | Accepted | 2026-09-20 |
| [ADR-0038](ADR-0038-blog-schedule-request-visibility-and-decline.md) | The dashboard shows an app's schedule request, and a person's decline is its own immutable record | Accepted | 2026-09-20 |
| [ADR-0039](ADR-0039-mcp-campaign-lifecycle-tools.md) | An agent reads where a newsletter stands and can ask for a send time, and only a person ever sends one | Accepted | 2026-09-20 |
| [ADR-0040](ADR-0040-page-components-paint-only-from-design-tokens.md) | A page component paints only from design tokens, and two tests fail when one does not | Accepted | 2026-09-21 |
| [ADR-0041](ADR-0041-page-creation-belongs-to-an-agent.md) | Adding a page is an agent's job, and the dashboard only lists, renames, copies and deletes pages | Accepted | 2026-09-22 |
| [ADR-0043](ADR-0043-photos-is-a-library-and-placement-belongs-to-the-editor.md) | Photos is a library, and a photo is placed where it is seen | Accepted | 2026-09-21 |
| [ADR-0044](ADR-0044-contact-form-component-and-form-to-inbox-contract.md) | The contact form is a foundation page component, and a page block names the declared form it sends to | Accepted | 2026-09-21 |
| [ADR-0046](ADR-0046-email-preview-draws-the-sent-bytes-and-a-review-precedes-a-send.md) | The email preview draws the bytes that will be sent, and a review is read before a send | Accepted, amended 2026-12-15 | 2026-09-22 |
| [ADR-0047](ADR-0047-web-traffic-counted-in-the-worker.md) | Web traffic is counted in the Worker request path, with no beacon and no cookie | Replaced by ADR-0055 | 2026-09-21 |
| [ADR-0048](ADR-0048-sender-details-are-a-stored-site-setting.md) | The sender details are a stored site setting an Owner edits in Settings, with the environment variables as the per-value fallback | Accepted | 2026-09-22 |
| [ADR-0049](ADR-0049-dashboard-documents-carry-a-content-security-policy.md) | Every dashboard document carries a Content Security Policy that admits the site's own origin only | Accepted | 2026-09-22 |
| [ADR-0050](ADR-0050-whole-path-checks-sign-in-through-a-per-run-access-team.md) | Whole-path browser checks run against the built Worker and sign in through an Access team that exists for one run | Accepted | 2026-11-07 |
| [ADR-0051](ADR-0051-public-visitors-are-served-static-files.md) | Public visitors are served static files; the Worker serves only the dashboard, preview, forms, MCP, the beacon and cron | Accepted, amended 2026-12-12, 2026-12-13 and 2026-12-14 | 2026-12-12 |
| [ADR-0052](ADR-0052-multi-language-sites-share-one-layout-and-translate-text.md) | A multi-language site shares one layout, and only its text is translated | Accepted | 2026-12-12 |
| [ADR-0053](ADR-0053-language-routes-have-their-own-root-layout.md) | Each top-level route has its own root layout, so the address language sets `<html lang>` | Accepted, amended 2026-12-13 and 2026-12-14 | 2026-12-12 |
| [ADR-0054](ADR-0054-design-projection-covers-site-languages.md) | The design projection covers the site languages and where each page and section is shown | Accepted | 2026-12-12 |
| [ADR-0055](ADR-0055-page-views-counted-by-a-same-origin-beacon.md) | Page views are counted by a same-origin beacon that writes the same point as before, with no cookie and no identifier | Accepted, amended 2026-12-15 | 2026-12-12 |
| [ADR-0056](ADR-0056-schema-1-8-0-stores-languages-and-translations.md) | Schema 1.8.0 stores the languages and the translations, with no new serialization version | Accepted, amended 2026-12-14, 2026-12-15 and 2026-12-24 | 2026-12-12 |
| [ADR-0057](ADR-0057-responsive-photo-copies-are-made-at-build-time.md) | Responsive photo copies are made at build time by the static copy step | Accepted | 2026-12-12 |
| [ADR-0058](ADR-0058-publication-dates-feed-the-static-sitemap.md) | Publication dates feed the static sitemap | Accepted, amended 2026-12-13 | 2026-12-13 |
| [ADR-0059](ADR-0059-registered-text-gets-field-paths-from-the-component-registry.md) | The text of a registered section gets its field paths from the installation's component registry | Accepted, amended 2026-12-14 | 2026-12-13 |
| [ADR-0060](ADR-0060-product-strings-are-a-catalogue-an-installation-can-override.md) | Product strings are a catalogue in `en` and `fr`, and an installation overrides single strings in `foundry/` | Accepted | 2026-12-13 |
| [ADR-0061](ADR-0061-prefixed-language-pages-and-the-language-chooser.md) | A `prefixed` site serves each page at `/<lang>/<slug>` from its language view, and `/` is a language chooser | Accepted, amended 2026-12-13 and 2026-12-14 | 2026-12-13 |
| [ADR-0062](ADR-0062-language-pages-have-their-own-head-and-sitemap-entries.md) | Each language page has its own head and its own sitemap entry, and a meta tag never shows default-language text | Accepted, amended 2026-12-14 | 2026-12-13 |
| [ADR-0063](ADR-0063-settings-change-the-language-settings-in-the-draft.md) | Settings change the language settings in the draft, and an address mode change has no redirects | Accepted, amended 2026-12-14 | 2026-12-14 |
| [ADR-0064](ADR-0064-the-preview-marks-the-page-language-on-the-drawn-site.md) | The exact preview serves each language at `<lang>/<slug>`, and the page language sits on the element around the drawn site | Accepted, amended 2026-12-14 | 2026-12-14 |
| [ADR-0065](ADR-0065-each-language-has-its-own-blog-at-its-blog-word.md) | Each language of a `prefixed` site has its own blog at `/<lang>/<blog word>`, and `site.languages.blogWords` is added in place at 1.8.0 | Accepted | 2026-12-14 |
| [ADR-0066](ADR-0066-the-server-writes-each-dashboard-time-once-in-the-site-time-zone.md) | The server writes each dashboard time once, in the site time zone, and a client component shows that text | Accepted | 2026-12-14 |
| [ADR-0067](ADR-0067-store-errors-are-recognised-by-a-brand-not-instanceof.md) | An error that a development store throws is recognised by a brand guard, not by `instanceof` | Accepted | 2026-12-14 |
| [ADR-0068](ADR-0068-page-views-carry-the-language-of-the-published-address.md) | A page view carries the language of its published address, and a page shows its split by language only when no cell is between 1 and 4 | Accepted | 2026-12-15 |
| [ADR-0069](ADR-0069-a-translation-basis-the-field-refuses-is-taken-out.md) | A stored translation basis the field refuses is taken out on load, upgrade, restore and recovery, and `basis` is optional in place at 1.8.0 | Accepted | 2026-12-15 |
| [ADR-0070](ADR-0070-one-language-tag-check-and-input-is-normalized-first.md) | One check of the stored form of a language tag, and public input is normalized before it | Accepted | 2026-12-15 |
| [ADR-0071](ADR-0071-one-campaign-revision-gives-one-email-per-complete-language.md) | One campaign revision gives one email per complete language, and one Brevo request carries every language | Accepted | 2026-12-15 |
| [ADR-0072](ADR-0072-a-section-id-is-unique-across-the-whole-site.md) | A section id is unique across the whole site | Accepted | 2026-12-15 |
| [ADR-0073](ADR-0073-an-older-format-approval-is-refused-as-stale.md) | An older-format (canonical-json.v1) approval is refused as stale, and the Owner approves again | Accepted | 2026-12-15 |
| [ADR-0074](ADR-0074-the-field-check-runs-the-save-final-check.md) | The field check runs the save's own final check, and a batch is judged once | Accepted | 2026-12-24 |
| [ADR-0075](ADR-0075-a-section-brought-back-is-judged-against-the-stored-revisions.md) | A section brought back after a saved deletion is judged against the stored revisions | Accepted | 2026-12-24 |
| [ADR-0076](ADR-0076-one-merge-walk-merges-another-tabs-save.md) | One merge walk merges another tab's save, and the first step gives today's results | Accepted | 2026-12-24 |
| [ADR-0077](ADR-0077-a-blog-post-stores-the-date-it-shows.md) | A blog post stores the date it shows, as a full date or a month | Accepted | 2026-12-25 |

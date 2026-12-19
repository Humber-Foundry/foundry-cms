# ADR-0071: One campaign revision gives one email per complete language

- **Status:** Accepted
- **Date:** 2026-12-15
- **Issue:** [#304](https://github.com/Humber-Foundry/foundry-cms/issues/304)
- **Amended:** 2026-12-18 by issue
  [#440](https://github.com/Humber-Foundry/foundry-cms/issues/440) (a
  blocked bulk send can be sent again)
- **Spec:** [#291](https://github.com/Humber-Foundry/foundry-cms/issues/291)
- **Amends:** [ADR-0006](ADR-0006-bulk-campaign-execution-boundary.md)
  (the bulk request and the send artifact) and
  [ADR-0046](ADR-0046-email-preview-draws-the-sent-bytes-and-a-review-precedes-a-send.md)
  (the preview and the send review)
- **Related:** [ADR-0002](ADR-0002-default-newsletter-delivery-adapter.md)
  (test delivery),
  [ADR-0052](ADR-0052-multi-language-sites-share-one-layout-and-translate-text.md),
  [ADR-0060](ADR-0060-product-strings-are-a-catalogue-an-installation-can-override.md),
  [ADR-0065](ADR-0065-each-language-has-its-own-blog-at-its-blog-word.md)

## Context

A site can have more than one language. A subscriber who signed up on a
French page has French as their stored language (#303). Before #304, a
campaign had one text, and every subscriber got the same email.

ADR-0006 and ADR-0046 rest on one rule: one campaign revision gives one
email artifact. The Owner tests that artifact, reads it in the preview,
approves its fingerprint, and the bulk send sends exactly it. #304 keeps
every part of that rule except the count: one revision now gives one
email per complete language.

## Decision

**One campaign revision gives one artifact per complete language. One test
and one bulk send each go out in one Brevo request that carries every
language. A person gets the email in their stored language when that
language is complete, and the default-language email in every other case.
There is never a mixed email.**

### 1. A revision holds its text per language

A revision keeps its default-language text where it always was. It adds,
in `revision_json` (so no migration):

- `languages`: the default language and the languages the revision is
  written for, copied from the published Site Definition. A campaign
  derived from a post takes only the languages the post is shown in.
- `translations`: for each other language, each translated field as
  `{value, basis}`, the same shape as a post (ADR-0052). The translatable
  fields are the subject, the preview text, the header image description,
  the call-to-action label and the email body. A derived campaign also has
  a call-to-action address per language, built with `blogPostPath`
  (ADR-0065), never by hand. Its default-language call to action uses the
  same rule: the label is the catalogue's "Read more" in the default
  language, and the address is `blogPostPath` in the default language. On a
  one-language `en` site both are the same as before #304. Each derived
  language goes through the same check as the default text, so a
  translated body's pictures are made absolute and a translated subject
  has the same length limit.
- `emailStrings`: the fixed footer words of each language, such as
  "Unsubscribe", from the product string catalogue (ADR-0060).

The header image address, the share image and the call-to-action address of
a standalone campaign are the same in every language. A language edit that
changes one is refused (`campaign_shared_field_changed`). A new campaign is
written in the default language first (`campaign_language_not_default`).
An edit in a language the revision is not written for is refused
(`campaign_language_unknown`).

A revision saved before #304 has none of these fields. It reads as one
language, `en`, with the English footer word, and renders the same bytes
and fingerprints as before.

### 2. A language is complete or it has no email

A language is complete when every field that holds text in the default
language is translated. A complete language gets its own email. A language
with missing translations gets no email of its own; its readers get the
default-language email. The postal address in the footer is one text in
every language. It is the one allowed mix, because an address does not
translate. Every other fixed footer word is in the email's language.

### 3. The fingerprint covers every language

The default email keeps its version-1 fingerprint inputs. A campaign with
one language keeps `foundry.campaign-send.v1` and its fingerprint does not
change. A campaign with more than one complete language uses
`foundry.campaign-send.v2`, which adds each other language's tag, subject,
preview text and HTML and text hashes. The Owner's approval is bound to that
one fingerprint, so it covers every language's email.

The `<html lang>` of each email is its language. On a site with one
language whose default is not `en`, this changes the bytes once: the email
now says `lang="fr"` (for example) and the footer word is French. A test
confirmed before #304 then no longer matches, and the first approval after
the upgrade is refused once with `bulk_test_stale`. The Owner sends a new
test.

### 4. One request builder for a test and a bulk send

`brevoCampaignMessageBody` builds the one `POST /v3/smtp/email` body for a
test and for a bulk send alike. The default email is in the global
`subject`, `htmlContent` and `textContent`. Brevo documents that a version
may set its own `htmlContent` or `textContent` only when the global
parameters hold one of them, so both are always global. A version in
another language sets its own `subject`, `htmlContent` and `textContent`.
A version carries nothing else.

- **A test** sends one version per language, each to every test recipient.
  The test's message id is the sorted message ids joined by `,`. A test in
  one language keeps its one id. The test is reconciled only when each
  message matches exactly one language by subject and body, and webhook
  evidence covers every message and recipient pair.
- **A bulk send** sends one version per recipient, as ADR-0006 says, now
  in that recipient's language. A recipient whose language has no email in
  the artifact is refused before any request
  (`provider_campaign_fingerprint_mismatch`).

A test that comes from the same builder as the bulk send is the check. The
Owner's confirmed test in each language shows what Brevo does with this
request shape before any approval. A test asserts that both paths call the
builder.

If Brevo refuses the request, the whole send fails and nothing is sent. A
send is never split by language.

### 5. A test holds at most 5 emails

A test counts messages: recipients × languages. One test holds at most 5
(`maximumCampaignTestMessages`), so one test can go to at most
`floor(5 / languages)` people. Above that, the whole test is refused with
`test_recipient_language_limit` before anything is reserved or sent. The
daily test budget is unchanged and counts messages. A campaign in one
language behaves as before. The dashboard stops the Owner before the
request, with the same words:

> A test email goes out in every language. This campaign has 2 languages,
> so one test can go to at most 2 people. Choose fewer test recipients.

### 6. The send artifact holds each language's email and the total count

The bulk send artifact committed to Git is version
`foundry.campaign-bulk-send-artifact.v3`. It adds `defaultLanguage` and
`languages`: for each other complete language, its tag, subject, HTML, text
and both fingerprints. It holds the total `recipientCount` only, never a
count per language and never a recipient. Version 2 is still read.

### 7. A recipient's language is kept on the snapshot recipient only

Each recipient in the audience snapshot gets `language`: the language of
the email they get, resolved from their stored language at send time. The
stored preferred language itself is not copied. The language is written to
no other table, no log line, no Git artifact, and no field of the provider
request. The request groups recipients by the email they get, but it names
no language next to a person, and it sets no Brevo contact attribute, tag or
list. Tests check each of these.

The snapshot language follows the snapshot's own rules. Snapshot retention
is open in [#438](https://github.com/Humber-Foundry/foundry-cms/issues/438).

### 8. The Owner sees each language

- The preview has the shared language switch. It draws each complete
  language's exact bytes, with the same two changes ADR-0046 allows.
- The send review shows the exact count of people for each language that
  has an email, when there are two or more. A language nobody gets says
  0 people, so the review always says which email each person gets. It
  also shows one short line naming the languages with missing translations, for
  example "German has missing translations, so its readers get the English
  email."
- `foundry.campaign.status` gives the exact count per language of a send
  that has run, from its audience snapshot, over authorized MCP. Before a
  send it gives no count, as before #304. `foundry.campaign.create`, `edit`
  and `get` take an optional `language`. `get` returns that language's view, the revision's
  languages, and the fields still to translate.

These counts are for the Owner, who holds the data. They stay in D1 and are
never written to the Git artifact.

### 9. A campaign link to a site page is stored as a full address

An email opens outside the site, so a link that starts with `/` cannot
open. When a campaign is saved, the call-to-action address and each link in
the email body that starts with `/` is made absolute against the site's
canonical origin with `absoluteSiteUrl`, the helper that makes a gallery
picture absolute. It applies to the default text and to each language, so a
French reader's "Lire la suite" opens the French post. An `https`, `mailto`
or `#` link is kept as written, so its bytes do not change. If the site has
no canonical origin, a save with such a link is refused
(`campaign_link_needs_site_address`), because a bare path is never written
into an email. The dashboard always has the site's address. The MCP runtime
has none, so over MCP a link must be a full `https` address.

The rule runs when a revision is saved, not when a stored revision is
rendered. A stored revision keeps its bytes and its fingerprint. A revision
saved before #304 can still hold a link that starts with `/`. Every save
makes those links absolute, in the default text and in each language. This
includes a save in a language other than the default, so the shared
call-to-action address is compared as a full address and is not refused as
a shared change.

A send-time guard (`campaign_link_cannot_open`) refuses a stored revision
that still holds such a link. One check, `campaignRevisionHasLinkThatCannotOpen`,
covers the call to action and the body, in every language. It runs at each
step where the Owner is present: the test send, the approval, scheduling and
send now. On a refusal nothing is stored, reserved or sent, and the Owner
reads:

> This campaign has a link that cannot open in an email. Open the campaign
> and save it, then send again.

The bulk send runs the same check as its last step before anything is
published to Git or sent to the provider, for a campaign scheduled before
this change. On a refusal it ends the send operation as `blocked`, the
existing state for a send stopped before any provider request. The
dashboard shows a `blocked` send as a failed send. It is never a silent
skip. Its `detail` holds its own reason, `bulk_send_link_cannot_open`, and
the send status shows this text in the dashboard and in
`foundry.campaign.status` (as `send.reason`). The state report maps the code
to the text in one place, `campaignBulkStateReport`. `send.reason` holds only
such text, never a raw code, and is null for any other stopped send:

> This campaign has a link that cannot open in an email. Open the campaign
> and save it, then send again.

It is the same text as above. A blocked send that never reached the
provider can be replaced by a new one (#440, ADR-0006 "A blocked send that
never reached the provider can be replaced"). So after a save, a new test
and a new approval, the campaign is sent again.

Until #440, the text said that the campaign could not be sent again: a
campaign could have only one send operation, in any state, and a blocked
one stayed bound to the old revision. #440 removed that dead end, also for
an operation blocked by an edit (`campaign_revision_changed`) or by the
approving Owner's lost access (`owner_authority_revoked`).

The check never stops a reconcile. A test or a bulk send whose provider
attempt has opened is reconciled with the provider first. The check refuses
only a new provider request, and that request then sends nothing. A bulk
attempt that opened before this change, and that the provider answers
`not_sent` for, ends as `blocked` with this reason and a confirmed absence
(#440). The Owner reads:

> The email provider confirmed that this campaign was not sent. This
> campaign has a link that cannot open in an email. Open the campaign and
> save it, then send again.

The guard changes no stored data and no fingerprint. Saving the campaign
writes a new revision, and the Owner sends a new test and approves again,
as after any edit.

## Consequences

- A subscriber who signed up in French gets French when the campaign is
  complete in French. They gave consent in French, so this is the expected
  use and needs no new consent. A language that is no longer a site
  language gets the default email.
- Nothing new about a person goes to Brevo.
- The campaign fingerprint of a campaign in more than one language changes
  when any language's text changes, so a test and an approval cover every
  language.
- Erasure now removes a subscriber's stored language as it removes the
  email. This closes a gap from before #304. Migration 0043 clears the
  language of rows erased before.

## Remaining risks

- **Brevo documents no size limit for one request.** It documents 1000
  versions per request, 99 recipients per version and 2000 recipients per
  request. A large email in several languages could exceed a limit that is
  not written down. The Owner's test goes through the same builder, and a
  refused request sends nothing.
- The batch guide does not list `textContent` as a field a version can set,
  but the API reference does. The Owner's test in each language checks
  what Brevo does.

## Alternatives considered

- **One request per language.** Rejected. It makes more than one thing to
  reconcile for one send, which ADR-0006 rules out, and a failure part way
  would send some languages and not others.
- **A Brevo contact attribute or list per language.** Rejected. It would
  send a new fact about each person to Brevo.
- **A mixed email, with the default text where a translation is missing.**
  Rejected. A reader would get an email in two languages.
- **Per-language counts in the Git artifact.** Rejected. The Git history is
  kept for ever and the counts are not needed to prove what was sent.

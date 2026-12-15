# ADR-0031: A newsletter signup is a pending request, not a subscriber

- **Status:** Accepted, amended 2026-12-14
- **Date:** 2026-09-19

> **Amended 2026-12-12 by issue #285.** The Worker entry
> (`apps/reference-site/custom-worker.ts`) answers `GET` and `POST` on
> `/api/newsletter/signup`, `/newsletter/confirm` and
> `/newsletter/unsubscribe` before OpenNext. These routes therefore do not
> load Next.js. On a new Worker instance, a route through Next.js used
> 109–179 ms of CPU. The Workers Free plan allows 10 ms (spec #280, section
> 3.3). The rules in this record do not change. The route code is in
> `src/newsletter-signup-endpoint.ts`, `src/newsletter-confirm-page.ts` and
> `src/newsletter-unsubscribe-page.ts`. The Next.js route files run the same
> code under `next dev`. Every other method, and every other spelling of
> these paths, still goes to OpenNext. The `GET` signup status moved too,
> because it is the same path. Issue #284 changes when a page asks for that
> status (see the next amendment).

> **Amended 2026-12-13 by issue #284.** The `GET` signup status route stays.
> The signup status is a live check, because only the Worker can read the
> runtime secrets that `readNewsletterSignupReadiness` checks. The build
> cannot read them. The signup form
> (`apps/reference-site/components/newsletter-signup-form.tsx`) asks for its
> status only when a visitor starts to use it: the first focus or input in the
> form, or the visitor scrolls (wheel, touch, pointer or key) and the form is
> then in view. A page load alone asks nothing. A form that is already in view
> when the page loads does not count as use. A scroll that the browser makes
> with no visitor input (to a `#fragment` in the address, or back to the old
> position on a reload) does not count. The form asks at most one time per
> page view. So a page view with no form use causes no signup status request
> to the Worker. Until the answer comes, the address field takes input after
> the page hydrates, and the button waits. When the answer says signup is
> `not_configured`, or the request fails, the form says that signup is not
> available and takes no address. The form keeps one status note from its
> first render and changes only its text, so a screen reader announces the
> change. If focus was in the removed field, focus moves to that note. If the
> visitor presses or focuses something outside the form before the answer
> comes, focus stays where the visitor put it. The rule "No confirmation
> message means no address taken" does not change.

> **Amended 2026-12-14 by issue #303.** A signup has a language (spec #291
> section 5.7). The rules in this record do not change.
>
> - The signup form sends the language of its page and its block (the
>   section id). The route finds the page and its language from the page
>   address the form reports. It takes the consent sentence only when a
>   newsletter block on that page shows it in that language, and, when the
>   form names its block, only when that block shows it
>   (`src/newsletter-consent-wordings.ts`). The sentence language is that
>   block's own: another block with the same words never changes it.
> - A form from before #303 sends no language and no block. Its signup
>   language is not known (null): a confirmation keeps the person's
>   preferred language, and the confirmation message uses it, else the
>   default language. If two blocks on its page show its sentence in
>   different languages, the route cannot tell which one the person saw. It
>   refuses the signup with `signup_rejected` and logs the fixed code
>   `sentence_language_ambiguous`, with no sentence and no address in it.
> - The fingerprint rule does not change: it is a fingerprint of the trimmed
>   sentence alone. So every fingerprint stored before #303 stays the same, and
>   a translated sentence has its own fingerprint because its words differ.
> - The pending request keeps the exact sentence, the language the sentence is
>   written in, and the signup language. Its fingerprint is made from that same
>   sentence in the same step. A page with no translation of its sentence shows
>   the default-language sentence, so the sentence language can differ from
>   the signup language. The confirmation copies the sentence and its language
>   into the consent evidence (`disclosureWording`, `disclosureLanguage`). A
>   request written before #303 has neither, and its evidence is written as
>   before.
> - A confirmed signup sets the subscriber's preferred language to the signup
>   language: for a new subscriber, and for an active, unsubscribed or bounced
>   one who confirms again. An unconfirmed request changes nothing, and so
>   does a confirmed signup with no signup language.
> - The confirmation message and the confirmation page use the signup
>   language. The link carries it as `lang`, outside the signed token. It
>   chooses only the words of the page, never the result, and a language the
>   site does not have falls back to the default language.
> - Migration `0041_form_and_newsletter_languages.sql` adds nullable columns
>   only. No existing row changes.
> - A form backup leaves out the page language of a message when it is not
>   known. A backup in which no page language is known has the old shape, so
>   the release before #303 can still restore it. A backup with a page
>   language needs a release with 0041.
> - A page language with no translation of a consent sentence asks for
>   consent in the default language. The translation warning on the Publish
>   panel and the review screen says so. It never stops a publish.

## Context

Before #167 there was no public newsletter signup. The subscriber ledger
(`packages/application/src/subscriber-ledger.ts`) held subscribers, their state
and their consent evidence, and every path into it was authenticated: an Owner
recording consent by hand, or a provider callback reporting a suppression. The
only public newsletter surface was the unsubscribe page.

Signup has to be open to the public, and that changes the risk. Anybody can
type anybody else's address into a public form. Canadian and European consent
law both treat "somebody typed this address" as no evidence of consent at all.
So a public form needs a second step: the person who owns the address has to
show that they meant it.

We had to decide where a person who has typed an address but not yet confirmed
lives.

Two options were considered.

**A pending subscriber state.** Add `pending` to `SubscriberState` and let the
subscriber row exist from the moment the form is filled in.

**A separate pending request.** Keep the subscriber ledger as the record of
confirmed subscribers only, and hold unconfirmed signups in their own table.

## Decision

A signup is a **pending request** in `newsletter_signup_requests`. It is not a
subscriber. A subscriber row is written only when the person opens the signed
confirmation link.

The reasons:

- **`SubscriberState` already means something.** Its values are ordered by how
  restrictive they are, and `moreRestrictiveState` uses that order to decide
  what a suppression overwrites. A `pending` value has no honest place in that
  order: it is not a degree of suppression, it is the absence of a subscriber.
- **Bulk sending is proved by construction.** `createCampaignBulkAudience`
  reads the subscriber ledger. A pending request is not in that ledger, so it
  cannot become a recipient by mistake. No new filter has to be remembered in a
  future change, and no future reader of the ledger can get it wrong.
- **An unconfirmed address can be forgotten cheaply.** The pending table holds
  the address only while a confirmation could still arrive. Confirming,
  superseding or expiring a request clears the address in the same SQL
  statement, and a CHECK constraint refuses any settled row that still holds
  one. A subscriber row could not be emptied so freely, because the ledger is
  an append-only record of consent.
- **The counts an agent sees stay honest.** `eligibleSubscriberCount` counts
  active subscribers. With pending requests outside the ledger, that number
  never includes somebody who has not agreed.

Four further rules follow from the same reasoning.

**The link, not the message, is the consent.** `GET /newsletter/confirm` shows
a button and does nothing. `POST` does the work. A mail scanner that opens
every link in a message cannot subscribe anybody.

**The confirmation token is the unsubscribe token's twin.** It is signed with
the same `FOUNDRY_NEWSLETTER_DELIVERY_SECRET`, under its own context string
(`foundry.newsletter-confirm.v1`), so a token minted for one purpose is refused
for the other. It carries the request id and the address's identity key, never
the address.

**The public answer never depends on the address.** A new address, an address
already subscribed, and an address that can never be added again all get the
same `202` and the same body. Without this rule the form is an address
checker.

**No confirmation message means no address taken.** The confirmation message is
transactional, and it carries the same legal footer a campaign carries, because
the law that asks for a footer on a campaign asks for the same footer here.
When the sender identity or a compliance setting is missing,
`readNewsletterSignupReadiness` reports `not_configured`, the form says signup
is not available, and the route refuses before it reads the address from the
body. This is the same typed readiness shape #163 and #183 use, and it names
settings only — never a value.

## Consequences

- A new migration, `0029_newsletter_signup.sql`, adds
  `newsletter_signup_requests` and `newsletter_confirmation_jobs`. A partial
  unique index allows one pending request per address, so two live confirmation
  links can never both create a subscriber.
- The confirmation message is sent by a durable job with a lease and a bounded
  retry, drained by the existing cron, the same shape the public form
  notification job uses. A lease that runs out is treated as a failure rather
  than retried, so nobody is sent a second message they did not ask for.
- `NewsletterConfirmationSender` is a narrow port. The Brevo transactional
  adapter behind it is replaceable, as ADR-0002 requires, and Foundry stays
  authoritative for consent and suppression.
- An erased address is never re-added. Erasure is a standing instruction not to
  hold the address, and a form submission is not evidence that the erased
  person asked to come back. An unsubscribed or bounced address can come back,
  but only through a fresh confirmation by whoever holds it.
- Signup needs JavaScript, because Turnstile is checked on the server and fails
  closed. The confirmation page needs none. The form says so in a `<noscript>`
  block instead of failing silently.
- Owners still see the subscriber list through the existing Owner-only
  `listIdentities` and `exportLedger` queries, each of which writes a sensitive
  access audit record. A dashboard screen for that list is not in this change.

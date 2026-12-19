# ADR-0006: Bulk campaign execution boundary

- **Status:** Accepted
- **Date:** 2026-07-30
- **Amended by:** [ADR-0071](ADR-0071-one-campaign-revision-gives-one-email-per-complete-language.md)
  (one email per complete language, 2026-12-15)
- **Amended:** 2026-12-18 by issue
  [#440](https://github.com/Humber-Foundry/foundry-cms/issues/440) (a
  blocked send that never reached the provider can be replaced) and issue
  [#478](https://github.com/Humber-Foundry/foundry-cms/issues/478) (a claim
  names the row version the caller read)
- **Amends:** [ADR-0002](ADR-0002-default-newsletter-delivery-adapter.md) for
  bulk delivery only. Test delivery, ownership boundary, event ingestion and
  export remain exactly as ADR-0002 states them.

## Context

[ADR-0002](ADR-0002-default-newsletter-delivery-adapter.md) chose Brevo and
fixed the test-delivery contract precisely, but described bulk delivery in terms
of a **Brevo campaign** and a **provider draft fingerprint**: "Before scheduling
a bulk campaign, the adapter verifies that the approved Foundry artifact matches
the Brevo draft fingerprint," and Brevo is "operationally authoritative for …
actual queueing, sending, cancellation, and completion after a Brevo campaign is
created."

Brevo's email-campaign resource addresses **its own contact lists**. Using it
would make every eligible subscriber a synchronized Brevo contact and would make
a provider-side list the effective audience, which contradicts three commitments
Foundry has already made:

- `CONTEXT.md` — an **audience definition** "contains no frozen addresses" and an
  **audience snapshot** is "resolved for one execution … identified and counted
  in the CMS."
- ADR-0002's own ownership boundary — Foundry is authoritative for the "audience
  definition" and for "logical send operations, idempotency keys, provider
  mappings."
- ADR-0002's portability requirement — the default "must not make provider state
  or provider-only consent records a prerequisite for changing providers later."

[The lifecycle model](../domain/blog-newsletter-publishing-lifecycle.md) already
allows for this: "The adapter **may** create or update a provider draft while
preparing a bulk send, but it does not make that draft authoritative."

Issue #52 had to resolve this before it could execute a bulk send at all.

## Decision

### Bulk delivery uses the transactional batch endpoint, not a Brevo campaign

One logical send operation is one `POST /v3/smtp/email` request carrying
`messageVersions`, with **exactly one version per recipient** and no outer `to`.
Brevo rejects an outer `to` alongside `messageVersions`, and a shared `to` would
place every subscriber's address in the delivered header of every message. This
is the same inline-content, explicit-recipient shape ADR-0002 already requires
of a test delivery, applied to the resolved audience snapshot.

Consequences accepted:

- No Brevo contact list, provider draft or provider-side audience exists, so no
  subscriber identity leaves Foundry except as a recipient of their own message.
- **`PROVIDER_DRIFT` has no draft to compare.** The equivalent gate is a
  configuration-drift gate: before writing, the adapter recomputes the sender
  and provider-configuration fingerprints from live configuration and refuses a
  request whose artifact disagrees (`provider_campaign_fingerprint_mismatch`).
  Content drift is already impossible, because the artifact's content
  fingerprints are bound to the authorization.
- **One send operation is capped at Brevo's documented 1000-version maximum.**
  An audience above it is refused before any Git commit or provider write
  (`bulk_audience_capacity_exceeded`). Batching one logical send across several
  provider requests would create more than one thing to reconcile, so it is
  deliberately not attempted in v1.
- **Provider-side cancellation has nothing to cancel.** A schedule can only be
  cancelled while it is still `active`, and a provider request is only made after
  a schedule is `claimed`, so `cancellation_uncertain` cannot arise. Attempting
  to cancel a claimed schedule is refused with
  `bulk_schedule_not_cancellable`, which is this model's
  `TOO_LATE_TO_CANCEL`.

### One execution lease, held by whoever can present its token

A live lease can only be claimed by a caller that presents its token. Reading
the operation row is never enough, because a second executor could read the
same live token and reach the provider alongside the holder — the one outcome a
lease exists to prevent. The scheduler presents the lease its claim gave it; an
Owner's retry mints a fresh one and therefore has to wait for an expired lease.

An attempt that ends before any provider request hands its lease back, so a
refused preparation does not make the Owner wait out an expiry for nothing.

A claim also names the row version the caller read. Every write to a send
operation advances its row version by exactly one: migration 0044 refuses
any update that does not, and the in-memory store gives the same version to
the same writes. The claim takes nothing when the version has changed since
that read. Without this, an executor could read the operation, wait, and
claim it after another executor had sent it and recorded an uncertain
answer, or had recorded the provider's report that the attempt went out.
Neither write left a live lease, and the second one left the state and the
attempt number as they were. The executor would then make a second provider
request for the same send (issue
[#478](https://github.com/Humber-Foundry/foundry-cms/issues/478)). The
provider request needs the token that only a claim gives, so no request
follows a claim made from an old read. A caller whose claim takes nothing
reports the operation as it is now, and does not try to claim it again in the
same call.

An attempt the provider showed went out is never sent again, and no absence
is recorded for it. Both writes refuse an operation that holds the provider's
verification.

One gap remains. A provider report that the attempt went out can arrive
between the write that opens an attempt and the provider request itself. That
request still goes out. Only the provider's idempotency key could stop it,
and whether Brevo honours that key is not known
([#476](https://github.com/Humber-Foundry/foundry-cms/issues/476)).

### Only an attempted message is evidence a recipient was reached

A send becomes `sent` on authenticated webhook coverage of every recipient, but
only events that prove the provider actually attempted the message count.
A bounce, complaint or unsubscribe still proves the message was sent. `blocked`,
`invalid` and `provider_error` prove the opposite, so a campaign the provider
refused for every recipient is never reported as sent.

### Recording an event applies its suppression

`ingestVerifiedEvent` applies the negative subscriber state a delivery event
implies, and only on the first record of that event, so a webhook retry cannot
append the same suppression twice. Callers cannot forget to suppress, and
`applyProviderSuppression` is a required dependency rather than an optional one
that would silently drop every unsubscribe if omitted.

An authenticated webhook and a polled report describe the same fact under
different identities, because polling cannot present a pre-send proof. Each
channel therefore records its own evidence and its own suppression. The
subscriber's negative state is the same either way, and a negative state is
never reversed.

### An empty tagged report is the absence proof, after a lag allowance

The lifecycle's retry rule permits sending again only when "the adapter proves no
queue/send exists." Brevo records a `request` event on acceptance, so a readable
tag-filtered report containing no event at all for an operation is that proof —
but only once reporting lag has had time to clear. The adapter therefore
receives the instant the provider attempt was opened and reports absence only
after a documented lag allowance has passed; before that the outcome stays
uncertain and no second send happens.

Without this, an uncertain send would be permanently uncertain: the adapter could
only ever answer "verified" or "ambiguous", so a request that genuinely never
reached Brevo could never be retried.

The report is read page by page to its end. Exact recipient-set agreement is only
meaningful over a complete report, and one recipient produces several events, so
a truncated read is reported as incomplete rather than allowed to conclude.

### A failed send is retried by its Owner, never automatically

The lifecycle says a failed send must "retain operation, audience snapshot, Git
commit and retry/reconcile actions" and shows the retry as an Owner action. So
`retry_bulk_send` re-runs one existing operation on the Owner's explicit
instruction, reusing its identity, snapshot and committed artifact and
reconciling before it will send again. Routine scheduler reconciliation
deliberately does not pick up a definitely failed send: a definite provider
rejection needs a human to look at it, exactly as a missed schedule does.

### A completed send keeps being polled inside a reporting window

A send that reached `sent` is never sent again, but its report is still read for a
bounded window so an unsubscribe, complaint or bounce whose webhook was lost
still reaches the suppression ledger. This is the backstop ADR-0002 asks for:
"Polling is also a reconciliation backstop." Nothing about a completed send's
state changes; only compliance facts are ingested.

### Reconciliation verifies reach, not content

Reconciliation reads the tag-filtered event report, and requires exact sender
agreement, exact recipient-set agreement, and one distinct provider message
identifier per recipient — which is what one message version per recipient must
produce. It does **not** re-fetch each recipient's stored message and compare
bytes.

Per-recipient content re-fetch would cost two provider requests per recipient,
so a large send would exhaust the runtime's subrequest budget part-way through
and strand itself — and it would prove nothing new: the authorization
fingerprint binds the content, and the test delivery for that same fingerprint
already proved the rendered bytes at the provider. Reconciliation's question is
the one the lifecycle retry rule asks: "retry only when the adapter proves no
queue/send exists."

A send still becomes `sent` only on authenticated webhook evidence covering
every recipient in the snapshot, exactly as before. Polling remains what
ADR-0002 calls it: something that "only enriches or contradicts the durable
webhook evidence."

### The correlation key is derived, and persisted before the first write

A bulk operation's provider correlation key is a pure function of the operation
identity (`brevo-bulk-<operationId>`), so the sending adapter, the webhook and
report polling agree without consulting stored state. It is written durably in
the same statement that opens the provider attempt, before the provider request
is made, so a delivery event that arrives while that request is still in flight
already correlates to its operation instead of failing as unmatched.

### An audience snapshot is immutable from the first attempt, not from resolution

The snapshot and the Git-committed artifact become immutable when a provider
attempt opens. Until then, a negative subscriber state observed after the
previous resolution removes that recipient and the operation re-resolves,
commits a replacement artifact and proceeds.

Freezing at resolution instead would let a single unsubscribe between resolution
and dispatch strand the campaign permanently: the snapshot could not be
replaced, a second send operation is forbidden by the one-operation-per-campaign
constraint while the first one can still run, and the authorization is bound to
that campaign. The lifecycle's
acceptance test 19 asks for the opposite outcome — "the address is excluded and
the negative state is preserved."

The superseded artifact commit is never rewritten; a replacement is a new commit,
so Git history stays append-only.

### A blocked send that never reached the provider can be replaced

Amended by #440. Migration 0023 allowed one send operation per campaign, in
any state, for ever. A send that ended `blocked` stayed bound to its old
revision, so after a save the campaign could never be sent again.

A send operation is now **replaceable** when it is `blocked` and either:

- it has no `provider_send_proof`, so no provider request was ever made; or
- `provider_absence_confirmed_at` is set. Only a `not_sent` answer from
  reconciliation sets it, as the move to `blocked` that ends that attempt.
  It never changes after that.

Every other operation holds the campaign's one send. Migration 0044 makes
`campaign_bulk_send_one_logical_operation` a partial unique index on that
rule, and the schedule guard `campaign_bulk_schedules_prevent_competing_send`
counts only such operations. So a new send now, or a new schedule, may
replace a replaceable operation. A send that reached, or may have reached,
the provider is never replaced.

- A replaceable operation runs again only while no other operation of its
  campaign can run. If a newer operation exists, the index refuses the move
  back to `preparing`.
- A `blocked` operation with a confirmed absence never returns to
  `preparing`. Its tag is never sent to the provider again.
- An `ambiguous` attempt that the provider answers `not_sent` for, and that
  a save, the approving Owner's lost access or the link check of ADR-0071
  then stops, ends as `blocked` with that reason and the confirmed absence.
  Before #440, it stayed `ambiguous`, and every sweep read the provider
  again and sent nothing. When nothing stops it, the same operation is sent
  again, as the section on the absence proof above says.

**The old tag is read once more before a replacement sends.** Before the
first provider request of a new operation, the provider's report is read for
the tag of every replaced operation of the campaign that has a confirmed
absence. A replaced operation with no provider proof is not read. If every
report still shows nothing, the request is made. If a report holds any event,
or cannot be read completely, no request is made. The new operation ends as
`failed` with `bulk_send_earlier_attempt_not_ruled_out`, and its proof stays
empty. `failed` holds the campaign's one send, so no further operation can be
made, and the scheduler never retries it. Only the Owner's retry reads the
old tag again. It sends only when every old tag still shows nothing. The
report lag allowance counts from when the old operation ended `blocked`, so
a replacement sent soon after that time ends `failed` and needs a later
retry.

**The old tags are read through any chain of replacements.** The rule is
that the check of earlier tags is never skipped. The `failed` operation
itself made no provider request, so it has no tag of its own. If a save or a
lost Owner stops its retry while it is being prepared, it ends `blocked` with
no proof, and a new operation may replace it. That replacement runs the same
check. The check reads every operation of the campaign with a confirmed
absence, not only the one it replaces, and an absence is never removed. So
each replacement in a chain reads every earlier tag again before its first
provider request. An operation reads the earlier tags only before its own
first request. A retry of an operation that already holds a proof does not
read them again. That is safe: only one operation of a campaign is LIVE, so
no new absence can appear while it runs, and it read every earlier tag
before its first request.

**When the old tag shows that the earlier attempt went out.** A `verified`
answer for an old tag means that the provider now shows that an attempt went
out after Foundry recorded that it did not. Foundry then sends nothing for
the new operation, and records the reported facts against the old operation
through the same polled-fact path as any reconciliation, so an unsubscribe,
bounce or complaint still reaches the suppression ledger. The old operation
is left as it is: its state, proof and confirmed absence do not change, and
no new state is added. The reason is that every outcome other than "send
nothing" could send the email to the same people twice. The Owner reads
that an earlier attempt may have gone out, and checks it in the provider's
account.

**The idempotency key gives no known protection.** The adapter sends the
operation ID as `"Idempotency-Key"` in the JSON body's `headers` field of
`POST /v3/smtp/email` (`brevo-campaign-message-request.ts`), not as an HTTP
request header. Brevo's documentation, read on 2026-12-18:

- [Send a transactional email](https://developers.brevo.com/reference/sendtransacemail)
  gives one example for the `headers` body field:
  `{"sender.ip":"1.2.3.4", "X-Mailin-custom":"some_custom_value", "IdempotencyKey":"abc-123"}`.
  It describes the field as "Custom email headers (non-standard headers) to
  include in the email." It also says: "Header names must use
  Title-Case-Format (words separated by hyphens with the first letter of
  each word capitalized). Headers not in this format are automatically
  converted." It does not say what a key in that field does.
- [Send a transactional email (guide)](https://developers.brevo.com/docs/send-a-transactional-email)
  does not mention idempotency.
- `https://developers.brevo.com/docs/idempotency` does not exist (404).

The key name Foundry sends ("Idempotency-Key") differs from the documented
example ("IdempotencyKey"). Whether Brevo honours either name, and for how
long, is not known. So a send of the same operation again has no known
provider-side protection either. The absence proof, and for a replacement
the extra read of the old tag, are the only guards.
[#476](https://github.com/Humber-Foundry/foundry-cms/issues/476) follows this
up. #440 does not change the key name, because the same builder serves test
delivery (ADR-0002).

The Owner reads one sentence for each reason. The state report
(`campaignBulkStateReport`) maps each code to its text, and adds
`canSendAgain` when a replaceable operation was made under an approval that is
no longer the current one. The send step then shows that text as one line and
offers the test, the approval and the send again.

### Bulk authority stays bound to the Owner who confirmed the test

An authorization records that **one** named Owner reviewed the delivered test.
Activating, cancelling or sending against it requires that same Owner. Another
Owner may authorize the campaign themselves, which is one confirmed test review
away, and an Owner who is removed or demoted has their authorization invalidated
by a durable guard.

This is narrower than the permission matrix's role-level "Activate/cancel
campaign schedule | Owner | Yes". The narrower rule is chosen because it cannot
produce an unsafe send, only a recoverable re-authorization, and because the
value of a bulk-send authorization is precisely that a specific human saw the
message that will go out.

### Every refusal names its own next action

The three ways test evidence can fail to support an authorization are separate
reason codes, because their next actions differ: `bulk_test_required` (run a
test), `bulk_test_not_reviewed` (confirm the delivered test), `bulk_test_stale`
(retest the current revision). A non-Owner attempt reports
`bulk_owner_required` rather than only that it was refused. Durable guard
rejections are translated to the same stable reason codes rather than surfacing
as unexplained failures.

## Consequences

- Bulk delivery needs no Brevo contact synchronization, so a provider change
  moves only the adapter.
- v1 sends one campaign to at most 1000 recipients. A larger audience is a
  visible refusal, not a partial send.
- Reconciliation costs one paged report read rather than two requests per
  recipient. The page budget bounds it, so a completed send whose engagement
  events outgrow that budget stops being polled for the rest of its reporting
  window; its authenticated webhooks remain the primary path, and the outcome
  fails safe by never resending and never claiming reach it has not seen.
- ADR-0002's Brevo-campaign language no longer describes the implementation for
  bulk delivery. Reopen this decision if Foundry later needs provider-side
  scheduling, provider-side cancellation, or audiences beyond one request.

## Alternatives considered

- **Brevo email campaigns with synchronized contact lists** — rejected because it
  makes a provider-side list the effective audience and makes provider state a
  prerequisite for changing providers, both of which ADR-0002 forbids.
- **Batching one logical send across several provider requests** — rejected for
  v1 because a partially accepted batch creates more than one uncertain outcome
  per send operation, which is exactly what the stable-send-identity rule exists
  to prevent.
- **Keeping per-recipient content re-verification** — rejected because it cannot
  complete within the runtime's subrequest budget for a realistic audience and
  proves nothing the authorization fingerprint and the test delivery have not
  already proven.
- **Freezing the audience snapshot at resolution** — rejected because one
  unsubscribe during dispatch would permanently strand the campaign.
- **Letting any Owner act on another Owner's authorization** — rejected because
  the authorization's whole value is that a named human reviewed the exact
  message being sent.

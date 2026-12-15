# ADR-0010: Messages is an inbox, and the owner notification is demoted

- **Status:** Accepted
- **Date:** 2026-08-15

## Context

The Messages destination showed three things: the notification emails to the
owner that failed to send, the submissions the spam check held back, and queue
statistics about those notification emails. It never showed the messages
people sent. The page therefore read as if the owner were sending something,
and the list of what arrived was missing.

Three facts about the existing design shaped this decision.

`public_form_submissions` already stores every accepted submission with its
fields, its receipt and the instant it arrived. No query listed them. Every
read of a submission's content went through `viewSubmission`, one receipt at a
time, and wrote a `submission_viewed` row into
`public_form_operation_audit_events`.

Nothing recorded whether a human had opened a submission. The
`submission_viewed` audit rows are append-only facts about one membership's
act of reading. They are not a per-submission state, and querying them to
build one would make an audit trail into application state.

The notification email is a separate machine from the submission. A submission
is committed first; the notification job is retried, can fail permanently, and
can be replayed. That separation is the reason a failed notification never
loses a message, and it is worth keeping.

## Decision

### Messages leads with received submissions

`/dash/forms` opens on an inbox: accepted submissions, newest first, each row
naming the sender, the time, the form and a preview. Opening a row shows the
whole submission and offers a reply link when the visitor gave an address.

The inbox is a keyset page of 25 ordered by `(accepted_at, submission_id)`
descending, with the cursor carried as the receipt of the last row shown. A
receipt is already public in the dashboard URL, so paging exposes no new
identifier.

### A form declares what its fields mean in a list

`PublicFormFieldDefinition` gains an optional `inboxRole` of `sender`,
`replyAddress` or `preview`. An installation owns its form definitions, so an
installation decides which field names the person, which one holds the address
to reply to, and which one is worth previewing. When a form declares no
preview field, the first declared field that is not the sender or the reply
address is used, which keeps the choice deterministic instead of guessing from
the stored payload.

Field content that reaches a list is therefore bounded by the installation's
own declaration: one name of at most 120 characters, one address, and one
preview line of at most 160 characters, each collapsed to a single line.

### A preview in the inbox is not an audited read

Showing a bounded preview to a holder of `forms.review` is deliberate: the
inbox is useless without it, and the same person may open the message in one
click anyway. Reading the whole submission stays audited and still writes
`submission_viewed`. Listing an inbox page does not write an audit row per
message, because a page view is not a decision to read one message and one row
per listed message per page load would bury the real reads.

The list of submissions held as spam keeps no field content at all. Judging a
held submission means opening it, which is an audited read, so the held list
carries only the form, the receipt and the arrival time.

### A reply link is built only from an address that cannot carry more

`isPublicFormReplyAddress` allows only the characters an ordinary address
needs. A `mailto:` link is read by the visitor's mail client, so a value
containing a comma, an angle bracket or `?subject=` could add a recipient or
compose a whole message. A rejected value is still stored and still shown in
full when a human opens the message; it simply never becomes a link. Both the
application layer and the components that build the link apply the rule, so a
component cannot be handed an unchecked address by a future caller.

### Read state is site-wide and belongs to the site

`public_form_submission_reads` holds one row per submission with the instant it
was first opened and the membership that opened it. Opening a submission
inserts that row with `INSERT OR IGNORE`, in the same batch as the
`submission_viewed` audit row, so the first reader is never replaced.

Read state is shared, not per person: when either the Owner or an Editor opens
a message it is read for everyone. One site has a handful of members who share
one inbox, and per-person state would show the same message as unread to a
second person who has no work left to do on it.

### The reference installation collects an address to reply to

A reply link needs an address, and the reference `contact` form collected only
a name and a message. It gains an optional `email` field, declared in the new
installation-owned `foundry/public-forms.ts` alongside the field roles, so the
product's own acceptance site can exercise the reply path.

The product owns that file's contract, the way it owns the Site Definition:
`InstalledPublicFormDefinition` and `isInstalledPublicFormList` live in
`@humber-foundry/application`, and `foundry/public-forms.ts` throws
`installed_public_forms_invalid` when its value fails the guard. Without the
guard a misspelled `inboxRole` or a repeated field id would fail silently —
every message would list as "Someone" with no preview and no reply link, and
nothing would say why.

The field is optional and additive, so its `schemaVersion` stays `1.0.0`. A
submission carries the schema version it was built against, and
`createPublicFormApplication` rejects a submission whose version differs from
the definition, so bumping the version would reject every live form still
posting `1.0.0` in order to add a field nobody is required to fill in.

This repository publishes no form markup: nothing here renders a `<form>` that
posts to `/api/forms/<formId>/submissions`. The reply path is therefore proven
by tests and by an installation that renders its own contact form, not by a
page in this repository. Anyone adding public form markup here should include
the optional email input so the reference site exercises it too.

### One reporting time zone for the dashboard

A message's arrival time is shown in the same zone analytics already reports
in. `src/dashboard-time.ts` owns that constant and analytics imports it, so
one instant is never labelled with two different days on two destinations.
The analytics module keeps exporting `defaultReportingTimeZone`, so nothing
that reads it had to change.

Amended by [ADR-0066](ADR-0066-the-server-writes-each-dashboard-time-once-in-the-site-time-zone.md)
(2026-12-14): the zone is no longer a fixed value in `src/dashboard-time.ts`.
It is the site time zone, `FOUNDRY_SITE_TIME_ZONE`, which the schedules use.
The server writes each time once, and a client component shows that text.

### Owner-notification detail moves to Settings

Messages keeps one line for the Owner: whether the alerts are arriving, and
the fact that every message is saved here even when an alert fails.

That line only says the alerts are working when the CMS has checked both
things the health record separates: that no alert has stopped, and that the
sender reports it can send. An empty queue with a sender that cannot send
still means nothing arrives, so a line that read only the failure count would
tell the Owner something the code never checked.

`src/owner-alert-status.ts` owns those sentences, and Settings reads the
sender state from it too. Every sentence there is bounded by what was
measured. The store counted the alerts that stopped for good, and the adapter
reported on itself. Nothing measured how fast an alert travels or whether the
provider is reachable, so no sentence says so: `unavailable` reads as "alerts
cannot be sent", not as "the provider is down". Settings says "no alert has
stopped" rather than "every alert arrived", because an alert still in the
queue has not arrived and the queue counts sit beside that sentence.

An Editor sees no alert line, because an Editor can neither open the Settings
section nor send an alert again. Overview stops naming alerts at all; it lists only
unread messages and messages held as spam. The queue counts and the
"send the alert again" control move to a Settings section named "Email alerts
about new messages", which is already Owner-only. The delivery machinery,
including retries, the permanent-failure state and replay, is unchanged.

## Consequences

The inbox needs a migration (`0026_public_form_inbox.sql`) before it can be
read, and the index it adds is what keeps the newest-first page from scanning
every submission.

Read state is not part of the audited backup, so a submission restored into a
recovery target arrives unread. The read row is removed with its submission by
`ON DELETE CASCADE` when a recovery target is wiped.

A form that declares no `inboxRole` on any field lists as "Someone" with no
reply link, and previews whichever field it declared first. That is the
deterministic fallback above rather than a guess, but an installation adding a
form should set the roles at the same time.

The reply rule rejects some valid but rare addresses, such as an
internationalized one. That address is still readable in full on the message's
own page.

Opening a message held as spam marks it read, so a message that was opened
before it was accepted arrives in the inbox already read. That is truthful: a
human did open it and decide. Accepting one straight from the spam list does
not open it, so that message arrives unread.

The stored failure code is still shown beside the sentence that explains an
alert. The sentence leads and the code follows in small type, because the code
is a stable, non-secret value that support needs to name the exact failure.

The sender state this installation reports is a configuration check, not a
call to the email provider: the dashboard adapter answers `healthy` when the
form-email binding and addresses are set and `unavailable` when they are not.
That is why the Owner-facing words say only whether alerts can be sent. An
installation whose adapter really probes its provider gets a stronger fact
through the same sentence without a change here.

# Foundry CMS domain language

This glossary names the concepts shared by the visual editor, MCP, scheduler,
Git publisher and delivery-provider adapter. Implementation contracts and state
machines live in the linked domain documents.

## Publishing

**Content item** — A stable editorial identity whose revisions may change over
time. A content item is not itself a draft file or a published version.

**Page** — One page of a site, holding its own title, SEO block, media and
sections. A page has a stable id that never changes, so a link or a stored
field path still finds it after a rename. A page is not a blog post: a post
lives in the blog collection and is listed at `/blog`. See ADR-0016.

**Slug** — The part of a page's public address that names the page. A page is
served at `/<slug>`. A slug is lowercase words joined by single hyphens, or the
root slug, which is an empty string and belongs to the home page. A slug may
not be one of the reserved words that already name a route: `__foundry`, `api`,
`blog`, `dash`, `newsletter`. A slug may be changed; the page id may not. See
ADR-0016.

**Home page** — The page with the root slug, an empty string, so it is served
at `/`. Every site has exactly one, and it cannot be deleted. Code that needs
the page itself reads it with `homePage`. See ADR-0016.

**Field path** — The name of one editable field, such as
`section_contact.body`. A published rich-text file, a stored draft edit and the
MCP `content.patch` field list are all named after it. A field of a page below
the home page starts with that page's id. A home page field has no prefix, so an installation that upgrades
publishes the same files it published before. See ADR-0017. The text of an
installation-registered section is at `<sectionId>.props.<key>`, and the text
of one list item at `<sectionId>.props.<key>.<itemId>.<field>` (ADR-0059).

**Page field list** — The list of fields in the page editor's side panel, such
as the page's name, the texts of its sections, the navigation labels and the
SEO fields. Some of these fields, such as the navigation and the footer, belong
to the whole site. It shows while no section is selected. The Owner reads it as
"page settings", for example on the button "back to page settings". It is a
different thing from the "Page settings" dialog, which opens from a page's menu
on the Pages list on a site with more than one language.

**Item id** — The stable id of one item in a list inside a section, such as
one service, one metric or one card of an installation-registered section. It
never changes when the list is reordered, so a translation stays with its
item. A new item gets the first free `<sectionId>_item_<n>`. An item that the
Owner makes in the visual editor's side panel ("Add item" or "Duplicate")
gets `<sectionId>_item_r` and 16 random lowercase hex characters instead.
That id is never used again (ADR-0056 section 2). Schema 1.8.0 gives every stored
registered item one (ADR-0056).

**Reserved slug** — A word a page may not take as its web address, because a
fixed route or a static file already serves it, such as `blog`, `dash`,
`index` or `404`. A site language tag may not be one either. There is one
list (ADR-0056).

**Revision** — An immutable version of one content item. Editing always creates
a new revision; it never changes a revision that was previewed, approved,
published, tested or sent.

**Draft workspace** — One person's private copy of the site, held in D1, where
every content and design change is made before publication. It has a stable
id, an owner, and a numbered revision that advances with each accepted save.
Revision 0 is a copy of the published site, so a workspace at revision 0 holds
no changes yet. Every authorized person gets one on their first dashboard
visit; they never have to start it. Owner-facing copy should call it **your
draft**; "workspace" names the stored record and the API operations. The page
editor still says "workspace" to the owner in several places, which is a gap
to close rather than the pattern to copy.

**Save attempt** — One save request from the page editor: its body and its
idempotency key. A retry sends the same key and the same body, so a server
that already stored it answers from its receipt and nothing is saved twice.

**Browser recovery record** — The copy of unsaved work that the page editor
keeps in the browser (IndexedDB), so a closed or crashed tab loses nothing. It
holds the pending edits on one revision. While a save attempt has no answer,
it holds that attempt, the edits the attempt sends, and the **newer edits**:
the edits made after the attempt started, on top of the draft it sends. After
a reload the attempt is sent again first, and the newer edits go in a later
save. In code it is the content editor outbox.

**Merge walk** — The one merge of another tab's save into the page
editor's draft, and into each Undo and Redo step (ADR-0076). It compares
the Owner's draft or step and the draft the other tab saved with the
**base**, part by part. In code it is `mergeContent`, and
`mergeContentStep` for one Undo or Redo step.

**Part** — One thing the merge walk compares on its own: the structure of
one page, found by page id; one default-language field, found by its path;
one translation, found by its language and path; one value of a registered
section that is not text (a photo, link or choice), found by its path; the
order of one list in a registered section; or the presence of one item in
that list, found by the item's id (#547).

**Base** — What the merge walk compares the two sides with: the stored
draft and, while a save runs, also the draft that save sent. A part is
changed by the Owner when the Owner's value differs from the stored draft
or from the sent draft.

**Rendered artifact** — The immutable output produced from one revision by one
schema and renderer version for a specific channel.

**Fingerprint** — A deterministic digest that identifies every input relevant
to an approval or execution. Equal fingerprints mean equal approved inputs, not
merely similar visible copy.

**Approval** — A human authorization bound to one exact fingerprint. Approval
is evidence for a later operation; it is not an actor, schedule or execution.

**Schedule proposal** — A non-binding suggested time and time zone. It grants no
authority to execute.

**Active schedule** — Durable execution intent authorized by a human for one
exact approval and resolved instant.

**Execution** — One logical attempt to publish or send approved material. It has
a stable identity across retries so an uncertain response cannot create a
duplicate publication or bulk delivery.

**Publication** — Serialization of approved site content to Git followed by a
verified deployment. A Git commit alone is not proof that content is live.

**Live revision** — The revision verified as serving at the public site. A
content item may have a live revision while a different draft revision is being
edited.

**Unpublish** — A new publication that removes a content item from the public
site without deleting its history or editable content.

**Archive** — A reversible editorial withdrawal that cancels pending work and
preserves the item, its revisions and its history. Archive is not deletion.

**Restore** — Creation of active, unpublished work from an archived item or a
selected published revision. It does not silently republish an old revision;
published-version restore creates a new draft on the current production base.

**Release marker** — The Git commit id that a build embeds as
`FOUNDRY_RELEASE_COMMIT_SHA`, taken from `WORKERS_CI_COMMIT_SHA` or
`FOUNDRY_RELEASE_COMMIT_SHA` at build time. A build with neither embeds an
empty value. `/.well-known/foundry-release.json` reports the release marker.

**Release commit** — The commit that holds the site's published content, which
every new revision records in its production base. It is the release marker
when the build has a valid one. Otherwise it is the installation's
`FOUNDRY_PRODUCTION_BASE` setting. With neither, editing, publication and blog
operations refuse to start (#386). A publication also needs the release marker
itself: a build with no release marker is never reported live, so Foundry
refuses to publish from it until the first normal build is done.

## Design

**Design token** — One design decision the owner may change, such as the
heading font or the accent colour. A token offers a fixed list of options.
Content stores an option's stable value and never a colour, font stack or
length.

**Design option** — One registered value of one token, with the plain label
and description the owner reads, and the exact colour, font stack or relative
size the editor draws as a sample.

**Preset look** — A named, complete set of token values. Choosing one writes
every value into the draft. A preset is never stored: which preset a design
matches is derived by comparing the design with each preset, so a preset name
can never disagree with the site.

**Section id** — The id of one section, such as `section_contact` or
`page_1a2b…_hero`. Field paths, translations and anchor links find a section
by it. It is used once on the whole site, never twice on one page or on two
pages. A section the product makes gets an id that starts with its page id.
An Owner cannot rename it. See ADR-0072.

**Section style** — Which registered arrangement one band of the page uses,
such as a stacked list or three cards. It belongs to that section, not to the
whole site.

**Default renderer** — The renderer the product supplies for a foundation
component, so an installation that does not register the component still
gets it. The installation's own registration wins. Only the Recent posts
section has one. See ADR-0078.

**Editing surface** — A place inside the dashboard where a page component is
drawn: the page editor's canvas, its browse mode, and the Design preview. A
component receives `editingSurface: true` there and must send nothing and
reach no third party. Every dashboard document carries a Content Security
Policy that refuses a script or frame from another host (ADR-0049).

**Design preview** — The picture of the draft site on the Design screen. It
renders the working draft directly at desktop width, scaled to fit, and is
not a frame (ADR-0009). It is an editing surface.

**Exact preview** — The saved revision served as a real page at
`/__foundry/preview/...`, opened from the toolbar's Preview button. It is
outside the dashboard, so it renders the site as a visitor sees it, including
the newsletter challenge. On a site with `prefixed` addresses each language
has its own preview address, `…/<revision>/<lang>/<slug>`, and the language
switch stays inside the preview (ADR-0064).

## Media

**Media asset** — A stable, site-scoped identity and metadata record for one
immutable source image stored in the client's private R2 bucket.

**Thumbnail variant** — A small derived copy of one media asset, stored beside
its source object and bound to that source's hash. It is presentation data for
the dashboard gallery and picker; it never replaces the source and is never
published. An asset may have none, and a request for one it does not have is
answered as missing; the source is never served in its place.

**Responsive copy** — A smaller WebP copy of a published photo, made by the
static copy step at build time at one of a few set widths, or at the photo's
own width. Its address,
`/media/copies/<assetId>-<hash>-<width>-<copy hash>.webp`, holds the first 16
characters of the source's SHA-256 hash and the first 8 characters of the
copy's own SHA-256 hash, so a copy never changes and browsers may keep it for a
year. Only a photo on the published site gets copies. A photo the build
cannot read has none, and its pages show the original. Unlike a thumbnail
variant, a responsive copy is public and is not stored in R2. See ADR-0057.

**Media occurrence** — One stable, draft-workspace-scoped placement of a media
asset in editable content. Replacing an occurrence changes that placement
without changing other occurrences or another workspace that uses the same
occurrence identity.

**Image field reference** — A page-component image field that holds a gallery
photo, stored as that photo's public media path `/api/media/<assetId>`. The
page editor's "Change photo" action sets it through the shared picker. A photo
the published site references this way is public, exactly as a placed
occurrence's photo is, and the same reference resolves through the
authenticated media route while a draft is edited or previewed. A static
bundled path or an external address in the same field is not a reference and is
drawn unchanged.

**Media occurrence revision** — An immutable snapshot of one occurrence's
asset reference and optional normalized crop. A crop is presentation data; it
never rewrites the media asset's source object. A selected occurrence revision
is bound into an immutable content revision before it appears in an exact
preview; only the Git-published Site Definition is public.

**Published photo set** — The gallery photos that some site language shows:
the union of the photos in each language view. The static copy step copies
only these, and the public media route serves only these (ADR-0056).

**Referenced photo set** — Every gallery photo the stored Site Definition
still refers to, shown or hidden, published or not, in any language. A photo
in this set cannot be deleted. It is wider than the published photo set
(ADR-0056).

## SEO and sharing

**SEO metadata** — The owner-filled block that decides how one piece of content
looks in a search result and in a link preview: title, description, keywords and
share image. Site pages, blog posts and newsletter campaigns carry the same
field set. Every field may be left blank; blank asks for the fallback.

**Fallback** — The value the renderer uses when an SEO field is blank. A blank
description becomes the post excerpt, then the site description. A blank title
becomes the content's own heading followed by the site name, except on the home
page, whose heading is the site name itself, so it uses the site name alone. A
blank share image becomes the home page's share image, then the home hero. A
fallback is computed at render time and never written back into the content.

**Listing** — A public route that shows other content rather than content an
owner writes, such as the blog index. A listing has no SEO metadata of its own.
Its title is its own heading with the site name after it — the same
heading-then-site-name shape every page below the home page uses — and it
borrows the site description and share image. Its link preview is still right,
and no owner is asked to fill a field for a page they did not write.

**Share image** — The picture shown when a page, post or campaign is shared as a
link. It is an address and an alt text. A page or post may use a path on the
site; a campaign must use an absolute address, because an email is read outside
the site.

**Canonical origin** — The public address a site serves from, held in the Site
Definition. Every canonical and share URL is derived from it plus the route
path. It is not `FOUNDRY_CANONICAL_ORIGIN`, which is the dashboard's
request-integrity origin. An empty canonical origin means the installation has
not set one, and the renderer then emits no address rather than a wrong one.

## Languages

**Site language** — A language the site serves, as a BCP 47 tag such as `en`,
`fr` or `fr-CA`. ADR-0052 decides how a site with more than one language
stores its text.

**Stored form** (of a language tag) — The form in which the Site Definition
and every stored row hold a language tag: a language of two or three
lowercase letters, an optional script in title case (`Hant`) and an optional
region in upper case or three digits (`CA`, `419`). `isLanguageTag` checks it.
Public input is put in this form with `normalizeLanguageTag` before the check
(ADR-0056, ADR-0070).

**Default language** — The site language whose text is stored in the existing
fields.

**Translation** — The text of one field in one site language that is not the
default language. It is stored on the thing that owns the field, with a copy
of the default-language text it was written against (ADR-0052).

**Translatable field** — An editable field that holds human-readable text,
such as a page name, a section title or an SEO description. A link, a photo
address or a design token is shared by every language and is not
translatable.

**Missing translation** — A translatable field with default-language text and
no translation in a site language where it is shown.

**Out-of-date translation** — A translation whose stored copy of the
default-language text differs from the current default-language text. A
translation with no stored copy is out of date too: it was not checked
against any default-language text (ADR-0069).

**Language view** — The Site Definition as one language sees it: the
translations put into the fields, and the content hidden in that language
taken out. It is built when the site is read and never stored.

**Editor language view** — The Site Definition as the page editor shows it
in one language: the translations put into the fields, with nothing taken
out, and the list of its missing translations. Hidden content stays, because
the owner still edits the layout every language shares. It is built in the
browser and never stored (#299).

**Language settings** — The default language, the site languages, the
address mode and the blog words of a site, held together. The owner changes
them on Settings' Languages tab, as a draft change (ADR-0063, ADR-0065).

**Blog word** — The word of one language's blog address on a site with
`prefixed` addresses: its blog is at `/<lang>/<blog word>` and its posts
below it. A language with no word of its own uses `blog`. Two languages may
share a word. A `single` site always uses `/blog` (ADR-0065). Settings calls
it the "Blog address word".

**Address mode** — How the addresses of a site name a language. `single` is
today's addresses, with no language in them. `prefixed` puts the language
first: `/<lang>/` and `/<lang>/<slug>`. The language of the address sets
`<html lang>` (ADR-0053).

**Language chooser** — The page at `/` of a site with `prefixed` addresses.
It lists each site language with the site name and the site description in
that language, linked to that language's home page (ADR-0061).

**Language switch** — The links in the header of a page with a language in its
address. Each opens the same page in another site language, or that
language's home page when the page is not shown there (ADR-0061).

**Product string** — Fixed text of the public site that no owner wrote, such
as the skip link, a form label or the not-found page. The product ships each
one in `en` and `fr`. An installation can override a single string in
`foundry/product-strings.ts` (ADR-0060). The owner's own words are content,
not product strings.

## Blog

**Post** — A stable blog-content identity with zero or more immutable post
revisions and at most one live revision.

**Post revision** — An immutable snapshot of a post's schema-valid fields,
references and deterministic Markdown representation.

**Main image** — The large picture a post leads with, above its title, chosen
through the shared media picker and stored as its public media path
`/api/media/<assetId>` with an alt text. A post may have none. See ADR-0013.

**Thumbnail** — The picture a post shows on its card in a post list and in its
link preview. It is the post's own share image, and it falls back to the main
image when no share image is set, so it is never a separate field from the SEO
share image. A post with neither shows a text-only card.

**Inline image** — A picture placed in the flow of the post body, chosen through
the shared media picker and held as a rich-text `image` block whose `src` is a
media reference. It renders in the body on the public post and in the exact
preview, and serializes to the CommonMark image `![alt](src)`.

**Recent posts section** — A page section that shows the newest public posts
of the site, newest first, with a heading and a link to the blog list. The
Owner chooses how many it shows, from 1 to 6. A home page with this section
draws no automatic "Latest posts" list. It has a default renderer. See
ADR-0078.

## Newsletter

**Campaign** — A stable email-campaign identity with immutable campaign
revisions and at most one completed bulk send in v1.

**Campaign revision** — An immutable snapshot of every send-affecting campaign
input, including content, sender, audience definition and compliance material.
It holds its default-language text and a translation of each translatable
field for each other language it is written for. See ADR-0071.

**Complete campaign language** — A language in which every field that holds
text in the default language is translated. A complete language has its own
email. A language with missing translations has none, and its readers get the
default-language email. An email never mixes languages, except that the
postal address is one text in every language. See ADR-0071.

**Header image** — The picture at the top of the email, chosen through the
shared media picker. A campaign may have none. Every campaign image is stored as
an absolute `https://` address, because an email is read outside the site; a
gallery photo's `/api/media/<assetId>` reference is made absolute against the
site's canonical origin when it is stored. See ADR-0014.

**Share image** — The campaign's thumbnail, used where the campaign is previewed
or shared, chosen through the shared media picker. It is not drawn in the sent
email, and it defaults to the header image where a preview surface needs one.

**Inline campaign image** — A picture placed in the flow of the email body, held
as a rich-text `image` block and chosen through the shared media picker. It is
made absolute and drawn in the sent email and the preview.

**Campaign-referenced asset** — A gallery asset a campaign names through its
header image, share image or an inline body image in any language. The public media route serves
it, because a campaign image is meant to be seen by every recipient. See
ADR-0014.

**Campaign link** — The call-to-action address or a link in the email body.
A link to a page on the site is stored as a full address, because a link that
starts with `/` cannot open in an email. A save makes such a link absolute
against the site's canonical origin. A stored revision that still holds one is
refused at the test send, the approval, scheduling and send now
(`campaign_link_cannot_open`) until the campaign is saved again. A bulk send
that meets one ends `blocked` (`bulk_send_link_cannot_open`) and cannot be
sent again. See ADR-0071.

**Derived campaign** — A campaign initially copied from one post revision. The
source relationship records provenance only; later post edits never mutate the
campaign.

**Audience definition** — The versioned rules that identify eligible
subscribers. It contains no frozen addresses.

**Audience snapshot** — The consent- and suppression-filtered recipient set
resolved for one execution. It is identified and counted in the CMS; ordinary
agent access never reveals its addresses. Each recipient holds the language of
the email they get, and that is the only place the language is stored. See
ADR-0071.

**Delivery readiness** — Whether this installation holds every delivery secret
that email delivery needs, and the names of the secrets it still lacks. It
reports setting names only, never a setting value, a provider token or a
personal email address. Connected means the secrets are installed; it does not
mean a test was delivered. While delivery is not connected, a campaign can
still be written, saved and cancelled, and every send and test operation is
refused.

**Sender readiness** — Whether this installation holds every campaign identity
and compliance setting the compliance footer is built from (which sender the
email comes from, the legal name, the postal address, the contact address, the
unsubscribe address and the footer's version mark), and the names of the
settings it still lacks. It reports setting names only, never a setting value.
It is separate from delivery readiness because the consequence is different:
without the delivery secrets a campaign can still be written but not sent;
without these it cannot be written at all, because Foundry never invents a
legal name or a postal address. See ADR-0030.

**Publishing readiness** — Whether this installation holds every setting site
publishing needs (the GitHub App identity, the repository it writes to, the
public origin, the Cloudflare deployment, and the publication signing
secret), and the names of the settings it still lacks. It reports setting
names only, never a setting value, a token or a key. Connected means the
settings are installed; it does not mean GitHub or Cloudflare were reached —
this check makes no network call. See ADR-0021.

**Test delivery** — A real provider test-send operation for one exact campaign
fingerprint and explicit test recipients. It sends every complete language's
email to every test recipient, in one request, and holds at most 5 emails. An
on-screen preview is not a test delivery.

**Email preview** — The rendered email HTML drawn in the dashboard inside a
sandboxed frame, at the width the person chooses. It is the exact artifact the
delivery provider is sent, not a second drawing of the same content, so the
Content ID beside it fingerprints what the frame shows. The frame runs nothing
and loads nothing from off the site. See ADR-0046.

**Send review** — What a person reads before an email goes to the whole list:
the recipient count and the exact count for each language, the languages with
missing translations, the subject, the sending name and address, the reply
address, the footer holding the postal address, and the unsubscribe address.
Every value is read from the one campaign revision that would be sent. The
approve, send and schedule controls stay shut until the person confirms they
read it, and that confirmation clears whenever the email changes. It is not an
approval: a bulk-send authorization is still the Owner's separate act on one
exact fingerprint. See ADR-0046.

**Bulk-send authorization** — An Owner's approval of the exact campaign
fingerprint and successful test delivery. It is the only approval that can
support an active campaign schedule or immediate bulk send.

**Send operation** — One logical bulk delivery, identified independently of
provider requests and retried without changing identity.

**Stable send key** — The deterministic digest that names one send operation's
logical delivery. It survives every retry, so an uncertain provider response can
never become a second delivery.

**Send artifact** — The provider-neutral record of exactly what one send
operation dispatched: content, sender reference, compliance version,
audience-definition version, approval fingerprint and non-identifying audience
counts. It is committed to Git before the first provider call and contains no
subscriber address.

**Provider send proof** — An installation-keyed digest of one send operation's
exact binding, written durably before the provider request and carried in it.
A delivery event is authenticated evidence only when it presents this proof.

**Execution lease** — A bounded, single-holder claim on one operation's
execution. An expired lease may be reclaimed for the same operation; it never
authorizes a second one.

**Suppression** — A durable negative subscriber state that blocks delivery.
Routine synchronization never reverses it.

**Pending signup request** — Somebody who has typed an address into the public
signup form but has not yet confirmed it. A pending request is not a subscriber
and is never a recipient. It holds the address only until it is confirmed,
superseded or expired, and then clears it.

**Double opt-in** — The rule that an address joins the list only when the
person who holds it opens a signed link sent to that address. It is what turns
a pending signup request into a subscriber.

**Confirmation link** — The signed, expiring address in the confirmation
message. It carries the request id and the identity key, never the address, and
a token signed for one purpose is refused for the other.

**Confirmation job** — The durable record that a confirmation message is owed
to one pending request. It is leased while it is being sent and gives up rather
than risk a second message.

**Consent wording** — The exact sentence a person was shown when they agreed. A
site owner writes it on each signup block, and can translate it into each site
language. The version recorded against a consent record is a fingerprint of
those words, so it changes when they do. Each translated sentence has its own
fingerprint. A consent record keeps the sentence, its language and its
fingerprint together. The language is that of the block the person used:
its page language when the block has a translation, else the default
language.

**Signup language** — The language of the page a person signed up on. The
confirmation message and the confirmation page use it, and a confirmed signup
gives it to the subscriber as their **preferred language**. A form built before
#303 sends no language, so its signup language is not known: a confirmation
then keeps the preferred language, and the message uses it. A subscriber with
no preferred language gets the default language.

**Collection surface** — The page a person was on when they agreed. It is kept
only when it is a page on this site.

## Messages

**Submission** — One thing a visitor sent through a form on the site: the
field values, the instant it arrived, and its receipt. A submission is
immutable. The only change it ever takes is erasure of what it says.

**Receipt** — The identifier that names one submission to a human. It appears
in the dashboard address for that submission and in the owner notification.

**Inbox** — The list of accepted submissions, newest first. It shows a bounded
summary of each one, never the whole submission.

**Inbox role** — What one form field means in that summary: `sender` for the
person's name, `replyAddress` for the address to reply to, `preview` for the
line worth showing. A form may declare each role once. When a form names no
preview field, the summary previews the first field that is neither the sender
nor the reply address, so the choice stays the same whatever a visitor sent.
Every other field appears only when a human opens the submission.

**Reply address** — The address a visitor gave in the field the form marks as
`replyAddress`. It becomes a reply link only when it holds nothing but an
ordinary address; otherwise it is still stored and still read in full on the
submission's own page.

**Read state** — Whether any human has opened a submission. It belongs to the
site, not to one person: an Owner or an Editor opening a message makes it read
for everyone. The first reader is recorded and never replaced.

**Spam hold** — The state of a submission the spam check kept out of the
inbox. The submission is stored in full and its owner notification waits.
Accepting it moves it to the inbox and releases that notification. Messages
shows these under "Spam and messages to check", because an owner reads that
heading faster than the state name.

**Owner notification** — The email that tells the Owner a submission arrived.
Storing the submission and sending this email are separate operations, so a
notification that never arrives never loses a submission.

## Analytics

**Analytics fact** — One aggregate measurement of a product object over one
time bucket, from one source. It describes a page, form, campaign or the site
itself. No fact describes a person, a session or a request.

**Metric key** — The stable product name of a measurement, such as
`form.submissions_accepted`. Provider and platform field names are kept as
source metadata, so a query names only the metric key.

**Quality** — What kind of number this is: `exact` when the CMS transaction
recorded it, through `estimated`, `best_effort` and `provider_reported`, to
`unreliable` for a signal such as a reported open. Every reading carries its
quality.

**Availability** — Whether a measurement exists. A measurement that is missing
has state `unavailable` and a reason. A source outage therefore produces
`source_unavailable` measurements, and the dashboard names that reason.

**Comparability signature** — Everything that must match before two numbers
mean the same thing: metric, source, source name, provider metric and
definition version. Values that do not share one signature are shown side by
side, each with its own label.

**Complete through** — The instant a source has fully reported. A bucket that
extends past it is marked in progress.

**Source state** — One source's status, last attempt, last success,
completeness and retry time. Its error code is a stable, non-secret value. No
provider message or credential is stored in it.

**Small-cell suppression** — Breakdown rows below five are reported as
"fewer than 5". A business object's own total is still reported exactly. A
page's split by language is shown whole or not at all: it is shown only when
every language, and the views with no language, are 0 or 5 and over. See
ADR-0068.

**Compaction** — Rolling closed hourly facts into one daily fact after 90 days.
Where the source already wrote that day's fact, compaction removes the hours
and keeps the source's own total. A day whose hours span a definition change,
or that mixes measured and unavailable hours, is left alone and the skip is
logged.

**Retention floor** — The instant, 25 months back, before which aggregate facts
and their revision audit rows are deleted on each scheduled run.

**Page-view beacon** — The small inline script on each public page, and the
same-origin route it sends to, `/api/analytics/page-view`. One page load sends
one beacon, and the Worker writes one anonymous page view. The beacon carries
only the page path and the referring host. It sets no cookie. The Worker adds
the language of the published address from its own address table. See
ADR-0055 and ADR-0068.

**Poll band** — How far back a provider run asks for changed campaigns: 72
hours on every run, 30 days once a day, 97 days once a week. The widest band
covers 97 days, which puts a campaign's final reconciliation at or after day
90.

## Actors

**Owner** — A human who may authorize bulk sending and perform all Editor
publishing operations.

**Editor** — A human who may prepare campaigns and approve and publish site or
blog content, but may not authorize bulk sending or access subscriber
identities.

**MCP agent** — A site-scoped non-human author that may prepare drafts, request
tests and propose schedules, and may request publication or blog scheduling for
a revision a human already approved. It may not approve its own work, supply
its own approval evidence, publish or schedule anything a human has not
approved, or send bulk email.

**Registered client** — The software an MCP agent runs in, recorded by name,
client identifier and exact return addresses. A client registers itself, or an
operator pins it in an allowlist. A registered client is not an MCP agent and
holds no permission: it is only allowed to ask.

**Consent screen** — The page, behind human sign-in, where a site Owner reads
what a registered client is asking for and approves or reduces it. Approving
creates the MCP agent. It is the only place a permission is granted.

**Integration** — A narrowly scoped non-human adapter or callback identity. It
reports external facts or performs requested provider operations; it does not
originate human authorization.

**System scheduler** — A non-human executor that may claim due work only when a
still-valid human approval and active schedule already exist.

## Installation and provisioning

**Installation** — One deployed Foundry CMS site in accounts the client owns.
Its `installationId` names the logical site for the site's whole life and never
changes, including across reprovisioning.

**Deployment** — One account-bound set of Cloudflare resources for an
installation. Its `deploymentId` changes only when a separate set is
intentionally created, such as a cutover from temporary hosting. Every provider
resource name is derived from the deployment, so two installations, or two
deployments of one installation, can never collide on a name.

**Resource stem** — The deterministic `<slug>-<suffix>` prefix every derived
provider resource name uses, where the suffix is hashed from the deployment ID.

**Configuration fingerprint** — A deterministic digest of one resource's
declared, non-secret configuration. It states what the operator intends and what
the provider was observed to be; it never carries a credential.

**Account-scope fingerprint** — A one-way digest binding an operation to one
provider account. A fresh operator recomputes it; the raw account ID is never
committed.

**Provisioning step** — One unit of provisioning work with `inspect`, `plan`,
`apply` and `verify` behaviour. A step is `verified` only after the client
account was read back and its health check passed; `applying` is never evidence
that a write landed.

**Resource classification** — The result of inspecting the client account for
one resource: `absent`, `exact`, `repairable_drift`, `incompatible_drift`,
`ambiguous` or `foreign`. A matching name alone is never `exact`.

**Create intent** — A durable pre-create record naming the provider, exact
resource name, account scope, desired fingerprint and one-use nonce. It is
committed before any create the provider cannot make idempotent, so an ambiguous
response can be resolved later against evidence rather than correlation.

**Provisioning journal** — The installation's durable step, resource and
credential-slot state. Before D1 exists it is the signed receipt chain on the
client repository's provisioning-state branch.

**Provisioning receipt** — One append-only, hash-linked, client-signed entry in
that chain. A resumed operation verifies the whole chain from its root; a broken
link, deleted entry or unexpected signer blocks the chain.

**Credential slot** — The durable record that one credential exists, who owns
it, its least authority, how it is rotated and whether its health check passed.
The value is never part of the record.

**Framework source** — The foundation's code an installation receives from a
release: everything under `app/`, `components/`, `src/`, `migrations/`,
`public/` and `foundry/`, plus the named root config files, `tsconfig.json`
among them. It is the `isTemplatePath` set. The release owns it; the scaffold
copies it once and sync updates it.

**Installation-owned work** — The files an installation owns and sync never
touches: everything under `foundry/`, any `public/` file the release does not
ship (client media), and any other file the release does not list, except the
derived files. `foundry/` is seeded once by the scaffold and owned by the
installation thereafter.

**Derived file** — A file the sync writes from the target release but does not
copy from its framework source: the installation's `package.json` build
configuration and the release pins. The sync writes a derived file only when
its bytes change, and its report names each write. See ADR-0015.

**Release pin** — The record of the foundation release an installation runs:
`.foundry-foundation-release.json`, and the `foundationRelease` field of
`.foundry/installation.json` when that file exists. The sync moves both to the
target release.

**Framework manifest** — The list in a release descriptor of every framework
path with its sha256. It lets sync tell a local change apart from a foundation
change. See ADR-0015.

**Foundation sync** — The command that updates an installation's framework
source to a newer target release, comparing each framework path three ways —
the installation's current file, the pinned old release and the target — and
preserving installation-owned work. A conflict fails closed unless the operator
accepts it; migrations are additive-only. See ADR-0015.

**Stale lock** — An installation lockfile entry for a foundation package that
the vendored tarball does not match. The entry names the target release's
version and a `file:` path to the vendored tarball. That tarball holds the
target's bytes. The entry's `integrity` is different from the target's. A
plain `npm install` leaves the entry stale. The foundation sync refuses it with
`foundation_sync_lock_stale` and names the `npm install` command that fixes
it. See ADR-0015.

## Owner-facing words

The dashboard is written for a site owner, not a developer. Where this
glossary's own term would read as jargon on screen, the dashboard shows a
plain word instead, or explains the term with the shared help control
(`components/help-tip.tsx`) rather than showing it bare. This section names
that mapping so new dashboard copy stays consistent.

**Draft** — The dashboard's word for what this glossary calls a content
item's unpublished revision. The internal `workspaceId` and revision number
never appear as ordinary page copy; the dashboard says "unpublished changes"
or "your draft" instead.

**Email** — The dashboard's word for what this glossary calls a **campaign**.
Newsletter says "Emails", "New email" and "Open" on the screens a site owner
reads, because an owner writes and sends an email, not a campaign. Code
identifiers (`Campaign`, `campaignId`, `campaign-list.tsx`) keep "campaign";
only the words a person reads changed.

**User** — The dashboard's word for what this glossary's Actors section and
the code call a **member** (a human's membership in the site — its `role`
and `status`). "Member" reads as jargon and does not say what the person can
do, so Settings and every screen a person reads say "user": the section is
"Users", the button is "Invite user", the table column is "User". Code
identifiers (`HumanMembership`, `membershipId`, `member-access-controls.tsx`)
keep "member" or "membership"; only the words a person reads changed.

**Owner / Editor** — The two roles a user can hold, shown capitalized
wherever a role appears (`Owner`, `Editor`), never as the internal lowercase
value.

**Active / Suspended / Revoked** — The three states a user's access can be
in, shown capitalized (`Active`, `Suspended`, `Revoked`), matching the
capitalized action buttons that change them (Activate, Suspend, Revoke).

**Missing text / needs French** — The dashboard's words for a **missing
translation**. The page editor marks each one "needs French" (the language's
name), counts them as "texts need French", and goes to the next one with
"Next missing text". "Same in French" stores a translation equal to the
default-language text. Code says "missing translation".

**Text to check / English changed — check this** — The dashboard's words for
an **out-of-date translation**. The page editor marks each one "English
changed — check this", where "English" is the default language's name. It
counts them as "to check", and goes to the next one with "Next text to check".
"Still correct" stores the current default-language text as the translation's
`basis`. The page list says "French: 12 to write, 2 to check": "to write" is
the count of missing texts and "to check" the count of out-of-date ones. A
translation with no stored `basis` is marked "Not checked yet — check this",
and its check shows "Not checked yet" in place of the old text (ADR-0069).
Code says "out of date" (`outOfDate`). Before a publish, the Publish panel and the
Draft review screen say "French: 2 pages need updating": the count of pages
with a text to write or to check (ADR-0064).

**Revision** — Kept as a word, because support and an agent both refer to an
exact revision number. The dashboard never shows a bare number; a help tip
explains what it identifies wherever one appears.

**Content ID** — The dashboard's word for a fingerprint shown on screen
(what this glossary calls a **Fingerprint**). The exact digest stays visible
next to it, with a help tip, because it is what proves an approved draft was
not changed before it went out.

**Commit / Build / Approval** — The publish-pipeline identifiers (a Git
commit, a Cloudflare deployment, an approval fingerprint) kept in "Published
history" for support and developers, with one help tip on the section
explaining what each is for.

**App / Connected app** — The dashboard's word for what this glossary calls
an **MCP agent**, used in draft review, Overview and every other place that
names who made a draft: "an app", "the app that made this draft", or the
app's own name. When the connection record names no client, the dashboard
says "A connected app".

Settings' "Connected agents" section and the "Connect an AI agent" screen
are the one exception: there the owner's own word for the thing they
connect is "agent" or "AI agent", so that section's heading, button and
empty-state copy say "agent" instead. Everywhere else, including this
exception, the words MCP, connection id and actor id never appear as page
copy.

**Draft review** — The dashboard's word for the screen where a person
answers a draft an app prepared (`/dash/review/<previewId>`). It carries two
answers, Approve and Ask for changes. The preview id never appears as page
copy.

**Receipt** — The dashboard's word for a form submission's identifier. Kept
as a word, with a help tip, because it is what a visitor or support quotes
to find one exact message again.

**Definition version / Schema version** — Kept as words, inside the "Site
details" disclosure in Settings only. They never appear on an ordinary
editing page.

## Linked domain documents

- [Blog and newsletter publishing lifecycle](docs/domain/blog-newsletter-publishing-lifecycle.md)
- [Preset looks and the design token vocabulary](docs/decisions/ADR-0009-design-presets-and-token-vocabulary.md)
- [A page component paints only from design tokens](docs/decisions/ADR-0040-page-components-paint-only-from-design-tokens.md)
- [The page component design token contract](docs/architecture/page-component-design-token-contract.md)
- [Draft, preview and publish pipeline](docs/decisions/ADR-0004-draft-preview-publish-pipeline.md)
- [One SEO and sharing field set](docs/decisions/ADR-0008-seo-metadata-shared-field-set.md)
- [Messages is an inbox](docs/decisions/ADR-0010-messages-inbox-and-owner-notification-demotion.md)
- [Page-component image fields reference gallery photos](docs/decisions/ADR-0012-page-image-field-media-reference.md)
- [Campaign images — header, share and inline images](docs/decisions/ADR-0014-campaign-images.md)
- [The email preview draws the bytes that will be sent, and a review is read before a send](docs/decisions/ADR-0046-email-preview-draws-the-sent-bytes-and-a-review-precedes-a-send.md)
- [Default newsletter-delivery adapter](docs/decisions/ADR-0002-default-newsletter-delivery-adapter.md)
- [A newsletter signup is a pending request, not a subscriber](docs/decisions/ADR-0031-newsletter-signup-pending-request.md)
- [Bulk campaign execution boundary](docs/decisions/ADR-0006-bulk-campaign-execution-boundary.md)
- [The framework/installation-owned seam and three-way foundation sync](docs/decisions/ADR-0015-foundation-framework-sync-seam.md)
- [A page collection replaces the single home page](docs/decisions/ADR-0016-site-definition-page-collection.md)
- [A field path carries its page id](docs/decisions/ADR-0017-page-scoped-editable-field-paths.md)
- [Guided per-client provisioning and operator CLI](docs/architecture/guided-client-provisioning.md)
- [Privacy-first aggregate analytics](docs/architecture/privacy-first-aggregate-analytics.md)

# Exact revision approval and publication

Issue #38 implements the publication transaction accepted in
[ADR-0004](../decisions/ADR-0004-draft-preview-publish-pipeline.md).
Published history, uncertainty recovery, and restore-as-new-draft behavior are
documented in
[Publication reconciliation and restore](publication-reconciliation-and-restore.md).

## Authority boundary

Only the protected human dashboard creates approvals. Human publication
requests pass Cloudflare Access identity verification, resolve to an active
Owner or Editor membership, pass the human mutation check, and carry a stable
idempotency key. An Owner-granted MCP connection may request publication with
`publication.publish` or schedule an approved blog revision with
`publication.schedule`. Both paths require the same exact current human
approval, revision fingerprint, production base, serializer, publisher and
verification pipeline.

The dashboard enables approval only after the human opens the canonical
preview for the current saved revision. The approval fingerprint binds:

- the complete Site Definition content hash;
- the filtered public Site Definition hash used by the release marker;
- a structural design projection;
- schema and renderer versions;
- the exact production Git base and published-content hash;
- the deterministic serialized artifact set;
- the `site` publication channel and serialization version; and
- a non-secret channel-configuration hash covering the GitHub App
  installation, repository, production ref, public origin, deployment signal,
  Cloudflare account, and build trigger.

Any later revision, production-base, or channel-configuration change makes
that evidence unusable before Git is contacted, except for the narrow legacy
watch-filter transition described below. Private-key and API-token values are
deliberately excluded. For secrets configured in the Workers build trigger,
Cloudflare's non-secret creation timestamp remains in the channel fingerprint
as a rotation version, so rotating one intentionally requires a fresh preview
and approval without exposing its value. D1 inserts the approval only while the
workspace still points to that revision, and publication requires the command
workspace to equal the approval workspace.

## Deterministic Git publication

Published site content is one atomic artifact set: canonical key-sorted JSON
with one trailing newline at
`foundry/published-site.json`, plus deterministic Markdown for every rich-text
field under `content/rich-text/`. The v3 artifact
fingerprint hashes a canonical manifest of every sorted path, UTF-8 byte length,
and SHA-256 digest. GitHub's `createCommitOnBranch` mutation receives the
approved head as `expectedHeadOid`, every artifact addition, every obsolete
managed-Markdown deletion, and the signed message. Creation of the one-parent
commit and advancement of the configured production branch are therefore one
optimistic compare-and-swap. A moved ref is blocked and is never silently
rebased.

Site Definition 1.3 makes blog posts part of that same artifact set rather than
introducing a parallel publishing path. Each post has a site-scoped stable ID,
an immutable UUID identity, an incrementing post revision, active
collection state, target visibility, slug, title, excerpt, SEO metadata, and
canonical rich-text body. Its body is serialized to
`content/rich-text/<post-id>/body.md`; all other post fields remain in the
canonical Site Definition JSON. Creating or editing a post therefore creates
an ordinary immutable content-workspace revision. The exact post preview uses
that saved revision, and approval, Git compare-and-swap, Cloudflare deployment,
and two-read live-marker verification use the existing publication
transaction described here.

Each post revision also has its own deterministic, site-scoped UUIDv8
content identity and `foundry.post-artifact.v1` fingerprint. The custom UUIDv8
payload is the leading 128 bits of a SHA-256 digest over length-delimited site
ID, post ID, logical revision, and canonical content hash. The fingerprint
length-delimits and
hashes the post ID, post-revision ID, canonical post-content hash, schema
version, renderer version, serialization version, and the exact rendered-route
model bytes hash (or route-absence artifact for unpublish). The canonical model
is also consumed by the React renderer and covers every variable route input:
design attributes, site chrome, metadata, post copy, rich text, and definition
version; the renderer version binds the static markup and renderer code. D1
persists the immutable post snapshot in `blog_post_revisions` and persists the
rendered evidence for every post in every site revision in
`blog_post_render_artifacts`. This keeps a post's stable revision identity while
recording a successor artifact whenever shared design or site chrome changes.
The site approval stores the ordered post-artifact evidence inside its own
fingerprint. Preview, approval, Git publication, and verified-live
reconciliation therefore identify both the complete site artifact and every
exact post rendering within it.

Post identity is site-global, while draft concurrency remains workspace-local.
D1 stores one `blog_posts` verified-publication aggregate per site/post plus
immutable UUID-keyed `blog_post_revisions`. Revision IDs bind the site, stable
post ID, logical revision number, and canonical content hash, so two workspaces
may independently create different successors from the same verified revision
without colliding or changing production state. Each workspace still advances
through the content-revision compare-and-swap and receipt transaction. The
site-global aggregate advances only when an exact publication is verified live
or when a verified-absent post is claimed for recovery. Publication base
checks and approval invalidation make a branch stale after another workspace
changes production.

Unpublishing is a guarded successor publication, not deletion of history. The
command is accepted only when the aggregate has a verified live revision and
no global publication operation is active. It
creates a new immutable post revision whose target visibility is
`unpublished`, retaining the stable identity and editable content in D1 and
the workspace history. Public artifact serialization omits non-public records
from both canonical JSON and managed Markdown, so the approved successor
removes the route and public payload. The aggregate live pointer is changed
only by a callback after the exact publication reaches `verified-live`; a
failed callback is retried when the durable verified publication is refreshed.
Reconciliation uses set-based JSON queries so its query count stays bounded as
the collection grows. Both present state and absence tombstones advance by
durable publication sequence, so a delayed older publication cannot resurrect
a route removed by a newer verified release.
Only after verified removal may the latest immutable snapshot be hydrated into
a fresh management workspace. A post made absent by a verified historical
restore is recovered as a new unpublished management revision, so it cannot
reappear merely by approving the restored workspace. Recovery is claimed only
while the aggregate still points at the last verified revision; once that
successor exists, its later draft edits remain isolated to its workspace.
Republishing creates another attributed successor revision and runs through
the same preview, approval, commit, deployment, and verification path.
Never-published drafts and in-flight withdrawals are not hydrated across
workspaces.

Accepted and rejected blog commands are recorded in an append-only D1
transition audit with the authenticated actor, workspace, post target, request
identity, command type, stable reason, and non-secret before/after state.
Accepted audit insertion is in the same D1 batch as its immutable revision and
idempotency receipt.

Schema reader upgrades are staged separately from published-content migration.
A code release may add an in-memory projection for an older stored Site
Definition, but it keeps the tracked published bytes unchanged. The canonical
JSON and managed Markdown advance to the new schema only through a later
signature-verified Foundry publication. This prevents an ordinary code merge
from being mistaken for an authorized content publication. The release marker
and build authorization gate hash the same shared versioned projection, so an
unchanged legacy artifact remains deployable while its reader is upgraded.
Completed and in-flight approvals retain their recorded serialization contract
across that rollout. A retained canonical-JSON v1 operation is restored or
reconciled with its original single-file byte hash and v1 HMAC payload. A v1
approval can no longer publish or retry: it is refused as `approval_stale`
(ADR-0073). A retained v2 operation keeps its original
`packages/site-definition/src/published-site.json` path, Markdown manifest, and
v2 HMAC payload. New approvals use the v3 JSON-plus-Markdown manifest at the
installation-owned path. Once a legacy release is restored as a current draft,
its next human-approved publication advances through v3 rather than rewriting
the historical evidence.
The required Cloudflare watch-filter expansions are the only compatible
channel transitions. For a retained v1 approval, the live adapter can compute
the old fingerprint by removing the exact `content/rich-text/*` and `foundry/*`
includes. For a retained v2 approval, it removes only the exact `foundry/*`
include. Both projections retain every other repository, destination, trigger,
branch, exclusion, environment, and secret-rotation field. A cryptographic
match permits a retained v2 operation; any other channel difference still
vetoes it. The approval check no longer asks for the v1 projection
(ADR-0073). New approvals always require the complete live v3 filter
configuration.

The client-owned GitHub App token is repository-limited and requests only
contents write, checks read, and statuses read. The commit has no custom author
or committer fields. Attribution uses the non-secret `Foundry-*` trailers
defined by ADR-0004.

## Durable status and live verification

D1 stores immutable approvals, separate invalidation records, publication
operations, and append-only status events. A partial unique index permits only
one active production publication across workspaces. Claim and initial audit
are one transaction. The workspace-scoped idempotency key is bound to a
canonical command identity covering the workspace, revision, approval,
fingerprint, and requesting human. Each successful state mutation writes a
fresh token, and its audit insert is conditional on that exact token, so a
losing compare-and-swap cannot append a fictional event even when timestamps
collide. Once a commit SHA is recorded, it may be repeated but never replaced.
The short commit lease atomically requires the approval to remain
uninvalidated and the approved revision to remain current; D1 fences new
revision inserts in that workspace until the Git result releases that lease,
while other workspaces remain editable. The five-minute lease covers the
complete bounded GitHub request sequence. Its holder renews the matching token
immediately before the bounded atomic commit-and-ref mutation. Every renewal
rechecks that the exact approval remains
uninvalidated, its revision remains current, and its approved production-base
marker is still live. Marker drift durably invalidates the approval before the
ref can advance. A stale holder cannot advance the ref or persist its result.
An expired lease is reconciled by publish ID
before it can
become failed; a recovered exact commit is durably recorded and releases the
lease before deployment polling. The stable publication key and commit
trailers support replay and ambiguous-result reconciliation without creating
another content commit. Successful ambiguous atomic mutations are reachable
from the production branch and are discovered by exact signed-message, parent,
one-commit, managed-diff, complete-tree, and artifact-byte checks. Historical operations that
retained a candidate SHA are reconciled directly instead of searching a
bounded history page. A not-found observation remains uncertain until the same
15-minute deadline. Refresh transitions compare the prior durable status and
update timestamp, while exact reconciled commit evidence cannot be erased by a
delayed not-found result. Reload recovery prioritizes any active
publication over newer terminal contenders. A later publish request first
reconciles that global active operation, so a crashed Worker does not require
someone to revisit the originating workspace before the slot can be released.
An unresolved Git outcome is reconciled read-only before an incompatible or
unavailable channel is made terminal; an exact landed commit is recorded first,
but the channel failure still vetoes every subsequent external mutation.
If either production-base check observes drift, the approval receives a
durable `production_changed` invalidation before the request is rejected.
Recovery runs before validating a later request's production base, allowing a
commit that advanced the ref just before a Worker crash to be discovered. The
retained candidate evidence is also preserved while channel-configuration
reads are unavailable, so a later recovery can reconcile the exact commit
instead of losing the only durable link to a possibly completed side effect.
If Git cannot resolve an ambiguous no-SHA result for 15 minutes, the operation
becomes terminal with explicit `git_reconciliation_timeout` evidence. An
explicit retry first reconciles again; only while the branch still equals the
approved head may it repeat the same atomic mutation. A prior success makes
that compare-and-swap fail without creating a second commit, after which
reconciliation retains the original operation.

The status vocabulary is:

`requested → committed → building → deployed → verified-live`

`blocked`, `failed`, and `unknown` preserve terminal or uncertain outcomes.
A definite GitHub rejection before an ambiguous commit or ref result becomes
`failed`; only a transport outcome that may have created the commit or moved
the ref becomes `unknown`. Terminal publications never re-enter the active
state machine through ordinary status refresh.
A successful configured Cloudflare check reports only `deployed`. Foundry
reports `verified-live` only after two uncached reads of
`/.well-known/foundry-release.json` both exactly match the expected commit,
published-content hash, and schema version. Marker reads never follow redirects,
so a different origin cannot satisfy production authorization or live
verification. If the deployment signal remains
requested, unknown, or building for 15 minutes—or a deployed release never
serves the exact marker in that window—the operation becomes `failed` with its
commit evidence preserved so it cannot hold the global publication slot
forever. A transport or non-success response while probing the marker is
retryable unavailability, not evidence that the approval's production base
mismatches; it is retried until the same bounded release-marker deadline, then
becomes `failed`. Each GitHub and marker request also has a 30-second transport
timeout.
An Editor or Owner can explicitly retry a failed operation. When a commit is
already recorded and remains the production head, Foundry first claims the
retry durably, then asks the Cloudflare Workers Builds API to build that exact
branch and commit hash; this deployment retry does not create or move a Git
commit. When an ambiguous atomic Git response has no recorded SHA, the same
action performs the safe reconcile-or-compare-and-swap repair described above.
Immediately before either external request, Foundry revalidates the exact
approval and production head under the claimed retry. An observed mismatch
durably invalidates approval and releases the claim without dispatch. The
returned build UUID is stored with the
publication and polled through the Builds API, so an earlier failed GitHub
check cannot be mistaken for the new attempt. The stable publication and
protected human-mutation receipt prevent a repeated request from dispatching a
second build. If a Worker disappears while dispatching, the durable attempt
becomes uncertain after one minute and terminal after the same bounded
15-minute recovery window rather than holding the global publication slot
indefinitely. A timed-out ambiguous manual build request is never sent again:
an explicit retry only checks the exact live marker and commit-bound deployment
signals. Evidence can resume polling the original build, while absence remains
an explicit failed/uncertain record rather than authority for a duplicate POST.
The non-null manual `deploymentRequestedAt` timestamp is the durable dispatch
fence; status detail, channel failures and later provider observations cannot
erase it. Git commit-repair attempts do not set that deployment field.
Any later edit invalidates that retry authority; the newer revision must be
previewed and approved instead. A retained candidate from an ambiguous mutation
can be retried through the same explicit action. Foundry verifies its publish
trailer, sole expected parent, complete candidate artifact tree, and absence of
unrelated changes before attempting the non-force ref compare-and-swap again.
Unchanged artifacts may be omitted from Git's diff, while obsolete managed
Markdown must be absent from the candidate tree. When a lost atomic mutation
response leaves no candidate SHA, branch-history reconciliation applies the
same signed-message, parent, one-commit, managed-diff, complete-tree, and
artifact-byte checks to every matching trailer; a later code commit that copies
the public publication ID is not accepted. HTTP timeout, early-data,
rate-limit, client-closed, and server-error responses from writes remain
ambiguous rather than releasing
authority for a duplicate commit, ref update, or build dispatch.
The commit carries a v2 HMAC publication signature over its parent, complete
artifact-manifest hash, content hash, and attribution message. The signing secret is shared
only by the CMS publisher and Workers Builds, so an ordinary pull request
cannot forge the Foundry trailers and enter the exact content deployment path.
The only accepted trigger deploy command is `npm run deploy`. Before building,
that shipped command rejects staged, unstaged, or non-ignored untracked source,
then runs `scripts/deploy-exact-production.mjs`. The controller repeats that
clean-source check immediately before upload so a generator or concurrent
mutation during the build cannot enter the deployed bundle. It requires the
local checkout, `WORKERS_CI_COMMIT_SHA`, and `origin`'s protected production
ref to agree at that boundary. OpenNext uploads a non-serving, commit-tagged
Worker version first. The controller then routes Wrangler's
activation API calls through a loopback gate and rechecks the same fence on the
actual Cloudflare `POST /deployments` request before forwarding it. It requires
exactly one bounded activation payload naming only the uploaded version at 100
percent, checks the fence after receiving that payload, and verifies the fence
again after success. The upload, baseline provision, and gate forward
token-bearing production requests only to the fixed Cloudflare API origin; an
ambient base-URL variable cannot redirect them. Request-body reads, the
Wrangler activation process, and shutdown draining have hard deadlines; after
Wrangler exits or exceeds its deadline, the controller closes request
acceptance, gives the child a bounded termination grace period, escalates to a
forced kill when necessary, reaps it, and aborts overdue
upstream work, and drains every in-flight handler before classifying the
result. Before promotion it records and freezes the currently serving
deployment and traffic allocation. If an
activation response is lost, the
controller polls deployment history for up to 30 seconds before deciding
whether the promotion succeeded. Delayed history visibility is not treated as
proof that another deployment superseded the attempt. If the protected ref
moves after Cloudflare accepts the promotion, including an activation
recovered from a lost response, the controller restores the prior allocation
only when deployment history proves its stale deployment has been superseded.
Because Cloudflare does not expose a conditional deployment write, the
controller reconciles a lost or ambiguous rollback response, including
timeouts, rate limits, and server failures, before any retry. It also waits for
the compensating deployment to become visible and restores any newer deployment
that raced its rollback. Once the controller has recorded the one
permitted activation and the final production-head fence passes, a later
non-zero Wrangler exit cannot turn that observed activation into an ambiguous
failure. Every direct Cloudflare request and reconciliation loop uses its
remaining bounded timeout. A build compares its complete JSON-and-Markdown
artifact set with the live release marker: content may
advance only through one direct, signature-verified Foundry publication
commit. This quarantines a content commit whose earlier deployment failed so a
later code build cannot publish it without the exact retry. The activation
proxy accepts only the fingerprinted Cloudflare account and Worker script
path. Together these deployment-time fences prevent an older or unapproved
revision from becoming the public site after an external merge. The build
result is also rejected if Cloudflare reports a different commit hash.
The dashboard backs active polling off from 2.5 to 30 seconds, continues after
transient refresh failures, and keeps an active publication visible while the
editor starts a new draft. GitHub installation tokens are reused in memory
until shortly before expiry. Editor inputs are locked while an approval request
is in flight so its response cannot be attached to a changed local draft.

Publication GET requests only read the durable state and remain side-effect
free, including during GitHub credential rotation. Cloudflare/GitHub
reconciliation is a protected, idempotent POST mutation
with the same Origin and CSRF boundary as approval and publish.

## Runtime configuration

Set these non-secret values for each installation:

- `FOUNDRY_GITHUB_APP_ID`
- `FOUNDRY_GITHUB_INSTALLATION_ID`
- `FOUNDRY_GITHUB_OWNER`
- `FOUNDRY_GITHUB_REPOSITORY`
- `FOUNDRY_PRODUCTION_BRANCH` (defaults to `main`)
- `FOUNDRY_PUBLIC_ORIGIN` (the canonical HTTPS public-site origin)
- `FOUNDRY_DEPLOYMENT_CHECK_NAME` (defaults to `Cloudflare`)
- `FOUNDRY_CLOUDFLARE_ACCOUNT_ID`
- `FOUNDRY_CLOUDFLARE_SCRIPT_TAG` (the immutable Workers Builds
  `external_script_id`)
- `FOUNDRY_CLOUDFLARE_SCRIPT_NAME` (the Worker name used by Wrangler and the
  Workers Versions/Deployments API)
- `FOUNDRY_CLOUDFLARE_BUILD_TRIGGER_ID`
- `FOUNDRY_PRODUCTION_BASE` (a bootstrap fallback Git object ID)

Store `FOUNDRY_GITHUB_PRIVATE_KEY`, `FOUNDRY_CLOUDFLARE_API_TOKEN`, the
standard build-time `CLOUDFLARE_API_TOKEN`, and the 32-byte-or-longer
`FOUNDRY_PUBLICATION_SIGNING_SECRET` only as Worker/Build secrets. The signing
secret must be identical in the publisher Worker and Workers Builds. The
Foundry-prefixed Cloudflare token needs the narrow account-scoped Workers CI
Edit permission (called Workers CI Write in Cloudflare's newer permission
vocabulary) used to trigger and inspect an exact manual build. The standard
Wrangler token must also read and write the configured Worker's deployments.
Never put these secrets, the GitHub App JWT, an installation token, or the
one-time baseline provisioning token in D1, logs, build output, or client
bundles.

Approval and every active refresh read the live Workers build trigger and its
environment-variable metadata. The channel fingerprint covers repository
identity, branch/path filters, build and deploy commands, root directory,
caching, and sorted non-secret environment values across every paginated
environment-variable response. Secret values remain hidden; their validated
Cloudflare creation timestamps act as rotation versions. Missing pages,
duplicates, malformed secret metadata, or an unreadable trigger fail closed.
The trigger must also identify the
configured GitHub owner/repository and its documented exclude-first branch and
path filters must permit the production branch,
`foundry/published-site.json`, and managed
`content/rich-text/` paths; otherwise Foundry refuses
to approve a channel that cannot observe the publication commit. Production
branch names are validated once against the supported Git ref-name subset and
the same validator protects publisher URLs, build-side ref checks, and baseline
ruleset acquisition, preventing URL normalization from selecting another ref.

An explicit deployment retry claims one durable dispatch token. At the provider
boundary, immediately before contacting Cloudflare, Foundry renews that exact
claim, revalidates the approval and channel, probes the exact live marker,
rechecks the production head, and renews the claim again. An exact live marker,
a lost claim, or any changed approval, channel, or head vetoes the build request.

Cloudflare requires `wrangler deploy` for a Worker's first upload; its Versions
API cannot create that initial deployment. During installation, before enabling
CMS publication, an operator sets
`FOUNDRY_BASELINE_PROVISION_COMMIT_SHA` to the exact protected production head
and supplies a short-lived `FOUNDRY_BASELINE_PROVISION_GITHUB_TOKEN` with
administration permission to manage repository rulesets. The operator then
runs `npm run provision:deployment-baseline` once. The command creates and
reads back a temporary active repository ruleset targeting only the exact
production ref with the `update` restriction,
`update_allows_fetch_and_merge: false`, and no bypass actors; checks the local,
build, and remote commits; deploys only the configured account and Worker
name; checks the protected head again; and requires the exact authorized
commit in the live release marker before deleting the temporary ruleset and
verifying its absence. A normal first run refuses a pre-existing deployment. A
specific Cloudflare `script_not_found` response is the expected empty state
before that first upload; authorization failures and other lookup errors still
fail closed. The command repeats the clean-source and exact-head fence after
OpenNext builds and again inside the controller immediately before the initial
deployment, so generated output cannot hide a tracked source mutation. A
rerun discovers, validates, and reuses the exact retained ruleset rather than
creating a second lock. If that retained-lock rerun finds the initial
deployment already present, it reconciles the exact production head,
authorized content, and live release marker, then removes the lock without
redeploying. A lost deletion response is resolved by reading the ruleset: a
verified `404` completes release, while an unreadable result is reported as an
unverified unlock state. On a provisioning failure before release, the
retained ruleset must not be manually removed until the deployment and marker
are reconciled. Remove both one-time values afterward. Normal `npm run deploy`
requires that verified serving baseline and never falls back to an unguarded
first upload.

Workers Builds must expose `WORKERS_CI_COMMIT_SHA` during the build. Next
embeds it as `FOUNDRY_RELEASE_COMMIT_SHA` in the release marker. A build without
a valid Git object ID returns a fail-closed `503` marker and can never be
reported live. The embedded commit is also the renderer and production base
for newly opened workspaces; the configured fallback is used only before the
first build supplies that value.

Production branch protection must grant the installation-scoped publisher App
only the documented non-force publication bypass. Human code changes continue
through the normal pull-request rules.

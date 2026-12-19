# ADR-0073: An older-format approval is refused as stale

- **Status:** Accepted
- **Date:** 2026-12-15
- **Issue:** [#447](https://github.com/Humber-Foundry/foundry-cms/issues/447)
- **Spec:** [#291](https://github.com/Humber-Foundry/foundry-cms/issues/291)
- **Reverses:** commit 2c40ff44 ("retry bound legacy revisions after
  rollout"), and the sentence in
  [ADR-0056](ADR-0056-schema-1-8-0-stores-languages-and-translations.md)
  section 7 that a legacy approval keeps its own rule
- **Related:** [ADR-0023](ADR-0023-approval-fingerprint-and-review-summary-cover-every-page.md),
  [ADR-0054](ADR-0054-design-projection-covers-site-languages.md),
  [ADR-0072](ADR-0072-a-section-id-is-unique-across-the-whole-site.md)

## Context

A publication approval records the serialization version it was made under.
The oldest version is `foundry.site-definition.canonical-json.v1`. Only code
from 2026-07-27, before the v2 rollout, could make an approval in this
format. Since then, `createContentApprovalFingerprint` makes only the newer
formats.

Commit 2c40ff44 let a retained v1 approval publish or retry after the
rollout. It checked the v1 approval with its own rule: the canonical JSON
hash, the single-file artifact hash, and the schema, renderer and production
base of the revision itself. That rule skips checks that every newer format
runs before it publishes:

- a field path given twice;
- the full site definition check, which includes the section id rule of
  ADR-0072;
- whether the current renderer and production base can still render the
  revision;
- the `approval_stale` refusal for an approval made under an older schema
  (ADR-0056 section 7);
- the full fingerprint recompute: design projection, blog post
  fingerprints, rich-text artifacts and publication dates.

So a v1 approval could publish a revision that a current approval refuses.
After a schema upgrade, it could commit a draft that the current format
answers with `approval_stale`.

A v1 fingerprint does not bind a design hash, blog post fingerprints or rich
text. So a v1 approval cannot run every check the current format runs.

## Decision

**The publication check refuses every v1 approval with `approval_stale`,
before it reads the draft. The Owner previews and approves again.**

1. `requireApproval` refuses a v1 approval at the same place as an approval
   made under an older schema. The v1 rule is removed. Every approval that
   passes this point runs the same checks.
2. The answer is the existing `approval_stale`. The Owner sees no new
   wording.
3. No stored approval, publication, audit row or schema changes. A v1
   approval row stays as it is, and it can no longer publish.
4. Two operations do not use the approval check, and they stay as they
   are:
   - Restore of a published v1 version reads the stored approval for its
     artifact path.
   - Refresh reconciles an ambiguous v1 commit, so a commit that was made
     before the rollout is still found.
5. An explicit retry of a v1 publication is refused with `approval_stale`.
   It makes no commit and holds no lease, so a fresh approval of the same
   revision can publish.

## Consequences

- There are no releases yet, so no installation is known to hold a v1
  approval.
- Before this decision, the older-schema refusal of ADR-0056 section 7 did
  not apply to v1 approvals. Every v1 approval names schema 1.1.0 or older,
  so an old-schema v1 approval could still publish. That is the fault this
  decision removes. Now one rule refuses it, before the draft is read.
- The GitHub publisher still computes a v1 channel configuration hash and
  v1 commit artifacts. Reconciliation and restore still use the v1 artifact
  path. The approval check (`requireApproval`) no longer asks for the v1
  channel hash.
- Correction (#458): an earlier version of this record said only that the
  approval check no longer asks for the v1 channel hash. That is true, but
  it is not the only caller. Refresh (`refreshPublication`) reads the
  stored approval directly and does not run the approval check. For a v1
  approval it still asks for the v1 channel hash. Refresh reconciles an
  ambiguous v1 publication whatever the hash says. After that, the hash
  decides whether refresh goes on to the deployment checks or records a
  channel failure. So the v1 channel hash code stays.

## Alternatives considered

- **Run every current check on a v1 approval.** Rejected. A v1 fingerprint
  cannot be recomputed with the current fingerprint, so one check would
  still be missing. It also keeps two rules where one is enough.

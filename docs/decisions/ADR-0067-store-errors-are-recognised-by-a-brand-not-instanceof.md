# ADR-0067: An error that a development store throws is recognised by a brand guard, not by `instanceof`

- **Status:** Accepted
- **Date:** 2026-12-14
- **Issue:** [#409](https://github.com/Humber-Foundry/foundry-cms/issues/409)

## Context

In development, five runtimes keep their in-memory stores on `globalThis`:
`campaign-runtime.ts`, `blog-post-operations-runtime.ts`,
`content-publication-runtime.ts`, `content-revision-runtime.ts` and
`media-asset-runtime.ts`. A dashboard page and a route then read the same
store.

Next builds the page graph and the route-handler graph as separate module
copies. Each copy has its own copy of `@humber-foundry/application`, so each
has its own error classes. The graph that runs first makes the store, and the
store throws that graph's error classes. A route in the other graph checks
`error instanceof CampaignScheduleProposalError` against its own class. The
check is false, the route throws the error again, and the answer is 500, not
the 4xx the route means to give.

The services that wrap a store are made per request in the route's own copy.
So a service check in `packages/application`, for example in the MCP tools,
fails in the same way when the store under it came from the page's copy.

Production uses the D1 stores. Each route makes them per request in its own
copy, and nothing is kept on `globalThis`.

## Decision

### 1. One brand per class, made from a stable name

`packages/application/src/error-brand.ts` has one function,
`brandErrorClass(Class, "StableName")`. It puts the key
`Symbol.for("@humber-foundry/application/error/<StableName>")` on the class
prototype and returns a type guard. `Symbol.for` gives the same symbol in
every module copy, so the guard is true for an error of that class from any
copy.

- The stable name is a literal string, not `Class.name`. A minified build can
  rename a class.
- Each stable name belongs to one class.
- The key is on the prototype, so a subclass carries its parent's brand. The
  guard matches a subclass, the same as `instanceof` does.
- The guard is false for `null`, `undefined`, a primitive and an unbranded
  object.
- The brand identifies the class across module copies. It is not an
  authenticity check: an object that copies the symbol key passes the guard.

### 2. One exported guard per class, next to the class

Each branded class has an exported guard, for example
`isCampaignScheduleProposalError`, right after the class definition. The
guard narrows the type, so the code reads the same fields (`code`,
`currentRevision`, `fields`, `details`, `usages`) as before.

### 3. The branded classes

These are the error classes that the development stores on `globalThis`
throw, found by following the calls from each in-memory store factory:

| Runtime | Classes |
| --- | --- |
| `campaign-runtime.ts` | `CampaignValidationError`, `CampaignIdempotencyError` (test delivery store), `SubscriberAlreadyExistsError`, `ErasedSubscriberError` (subscriber ledger), `CampaignScheduleProposalError`, `CampaignBulkDeliveryError` |
| `blog-post-operations-runtime.ts` | `BlogPostOperationError` |
| `content-publication-runtime.ts` | `ContentPublicationIdempotencyError` |
| `content-revision-runtime.ts` | `ContentRevisionConflictError`, `ContentRevisionIdempotencyError`, `ContentRevisionValidationError`, `ContentWorkspaceAccessError` |
| `media-asset-runtime.ts` | `MediaAssetReferencedError`, `MediaOccurrenceConflictError`, `MediaSiteAccessError`, `MediaValidationError` |

`CampaignNotFoundError`, `CampaignConflictError` and `AccessDeniedError` are
not branded. No shared store throws them. Only the per-request services
throw them, in the route's own copy.

### 4. No `instanceof` on a branded class

Every check of a branded class, in `apps/reference-site` and in
`packages/application`, uses its guard. A source test
(`packages/application/src/error-brand.test.ts`) fails when a non-test file
checks a branded class with `instanceof`, when two classes share a stable
name, or when the branded classes differ from the list above. The
`instanceof` scan uses the TypeScript checker, so it also finds a check
through an aliased import, a renamed re-export or a namespace import.

A class that a development store starts to throw later is added to the list,
branded, and checked by its guard.

## Alternatives considered

- **`Symbol.hasInstance` on each class.** It would make every `instanceof`
  check correct without a change. It was not chosen: it changes what
  `instanceof` means without a sign at the check, and a reader cannot see
  which checks work across copies.
- **Keep the development stores per module copy.** Each graph would then
  have its own store, and an email written through a route would be missing
  from the page that lists it. This is the fault the `globalThis` stores
  fixed.
- **Copy the class definitions into each runtime.** Two definitions of one
  class can drift apart.
- **Compare `error.name`.** A name is a plain string that any error can set,
  and `name` is not a stable contract.

## Consequences

- In development, a known store error gives its 4xx answer again, for
  example 404 `schedule_request_not_found` when a person declines an unknown
  schedule request.
- A new check of a branded class must use the guard. The source test enforces
  this.
- The brand adds one non-enumerable property to each branded prototype. It
  changes nothing that is serialized.

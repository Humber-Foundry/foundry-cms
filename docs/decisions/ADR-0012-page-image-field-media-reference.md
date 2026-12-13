# ADR-0012: Page-component image fields reference gallery photos

- **Status:** Accepted
- **Date:** 2026-08-16
- **Amended:** 2026-12-12 by [ADR-0057](ADR-0057-responsive-photo-copies-are-made-at-build-time.md)
  (a published photo also gets responsive copies)

## Context

When editing a page, an image on the canvas was edited through a raw address
field. Selecting a photo section showed the image's file path as text to type.
The owner does not know what that path means and cannot pick one of their own
photos with it.

Issue [#109](https://github.com/Humber-Foundry/foundry-cms/issues/109) built the
shared "Choose or upload a photo" picker and the gallery it reads. That work
deliberately left the page editor for a follow-up and gave the picker no durable
full-resolution address: the picker hands its caller a photo's `assetId` and a
short-lived thumbnail, and expects the caller to place the photo by its id.

[Issue #110](https://github.com/Humber-Foundry/foundry-cms/issues/110) is that
follow-up: clicking a photo in the page editor must offer **Change photo**, open
the shared picker, and swap the image in place through the normal draft, preview
and publish flow.

Before this decision the product had two separate ways a photo reached the home
page:

1. **Media occurrences** (`definition.home.media`) — a fixed pair of placements,
   `occurrence_home_hero` and `occurrence_home_detail`, set only in the Photos
   manager. They render through the authenticated media route in a draft or
   exact preview. Published pages use static photo files (issue #287). The public
   media route continues to serve campaign images and legacy links under
   ADR-0014.
2. **Page-component image fields** (`imageSrc` on `imageCopyStory`, `photoBand`,
   the attention story) — a plain URL string pointing at a bundled file, drawn
   as `<img src>` with no gallery connection.

A page-component image field could not show a gallery photo, because nothing
served an arbitrary library asset for it and the preview capability covered only
occurrence assets. Making every page image an occurrence was rejected: the
occurrence id set is a closed enum fixed in the JSON schema, the application and
the renderers, and occurrences carry crop and revision machinery a simple image
field does not need.

## Decision

**A page-component image field stores a gallery media reference as
`/api/media/<assetId>`. Drafts and exact previews resolve that reference
through the authenticated media route. At build time, published pages resolve
it to `/media/<assetId>.<ext>` and serve the photo as a static file.**

### Storing the reference

- The page editor's image field is no longer a raw address input. It shows one
  **Change photo** action, which opens the shared `MediaPicker` from #109, above
  a preview of the current photo. The preview draws a bundled image directly and
  a photo just chosen from its short-lived picker thumbnail. A gallery photo
  carried over from an earlier session shows a clear "a gallery photo is set"
  note instead, because the editor holds no media capability to fetch that
  photo, and the field must not reintroduce the address it replaced. The photo
  itself is confirmed in the exact preview and on the published page.
- Choosing a gallery photo, or uploading and choosing a new one, stores
  `/api/media/<assetId>` in the field. This value already passes the existing
  safe-image validation, which accepts a site-absolute path. Publishing does
  not change the stored Site Definition or draft reference.
- The swap is an ordinary page-composition edit. It advances the draft revision,
  previews and publishes with every other change. There is no separate media
  mutation path for a page image.

### Serving the reference

- A media asset referenced by a **published page** — through a media occurrence
  or a page-component image field — is copied from private R2 into the static
  output as `/media/<assetId>.<ext>`, with its original image content type.
  The static copy step obtains the extension from the asset content type and
  fails the build when a published photo cannot be read. It copies no draft-only
  photos. This keeps the public photo beside the static page and avoids a Worker
  request for each image.
- The same step also writes the photo's responsive copies,
  `/media/copies/<assetId>-<hash>-<width>-<copy hash>.webp`, and the published page offers
  them in a `<picture>` with the photo's real width and height. See
  [ADR-0057](ADR-0057-responsive-photo-copies-are-made-at-build-time.md).
- `/api/media/[assetId]` remains for campaign images and legacy links as
  specified by ADR-0014. It is not the URL emitted for a published page photo.
- While editing or previewing a draft, the stored reference resolves to the
  authenticated route `/api/foundry-cms/media?assetId=…&accessToken=…`. The
  renderer switches on the delivery mode already threaded through
  `SiteRenderer` for occurrences. The preview's media-access capability, and the
  dashboard's media-access grant, now cover every asset the draft references —
  occurrences and image fields alike — so an authenticated preview can fetch
  each one at full resolution.
- A static bundled path or an external `https://` URL is drawn unchanged. Only a
  value matching `/api/media/<assetId>` is treated as a gallery reference.

### What is unchanged

- The occurrence system, its two placements, its crop machinery and its schema
  are untouched. This decision adds a second, lighter way to place a photo; it
  does not replace the first.
- The thumbnail variant, the library capability and the per-asset access
  capability from ADR-0011 are unchanged. The static build reads only the
  published page's referenced source photos; draft-only photos remain private.
- The authenticated route still refuses any asset the caller's capability does
  not name. The campaign and legacy public route remains governed by ADR-0014.

## Consequences

- The owner picks a page photo the same way everywhere: one shared picker,
  reached by clicking the image. No address is typed.
- Only source photos referenced by published pages enter the static output;
  draft-only photos are not copied. Their URLs are deterministic paths carrying
  the original content type's extension.
- The set of photos copied is computed from the published Site Definition,
  including media occurrences and page image fields.
- The editor canvas draws page images with published delivery, as it already
  does for occurrences, so a just-chosen draft photo shows in the canvas only
  once published. The picker's own preview shows the chosen photo immediately,
  and the authenticated preview shows it in the exact draft. This matches the
  existing occurrence behavior on the canvas and is not made worse here.
- The image field's own preview cannot draw a gallery photo carried over from an
  earlier session, because the editor is not issued a media capability. The field
  states plainly that a photo is set rather than falling back to its address, and
  the exact preview and published page show the photo. A standing library
  capability for the editor would let the field draw every stored photo; it is a
  later change, because it widens what the page load mints.

## Alternatives rejected

- **Make every page image a media occurrence.** Rejected: the occurrence id set
  is a closed enum fixed across the JSON schema, the application and the
  renderers, and occurrences carry crop and revision machinery a plain image
  field does not need. Widening that enum for every image slot is a large,
  cross-cutting schema change to solve a placement problem the image field
  already models.
- **Give the picker a durable full-resolution address.** Rejected in ADR-0011
  and still rejected: a per-asset capability names the exact assets it covers
  and is issued for the photos already on the page, so a durable address for an
  unplaced photo would either be refused or force the capability to name the
  whole library. The caller places the photo by its `assetId`, and the placement
  is what makes it serveable.
- **A separate save path for a page image swap.** Rejected: issue #110 requires
  the change to ride the normal draft, preview and publish flow. Storing the
  reference in the field makes the swap an ordinary content edit.

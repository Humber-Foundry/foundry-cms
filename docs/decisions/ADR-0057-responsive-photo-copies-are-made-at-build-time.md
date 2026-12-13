# ADR-0057: Responsive photo copies are made at build time by the static copy step

- **Status:** Accepted
- **Date:** 2026-12-12
- **Issue:** [#275](https://github.com/Humber-Foundry/foundry-cms/issues/275)
- **Spec:** [#280](https://github.com/Humber-Foundry/foundry-cms/issues/280)
- **Amends:** [ADR-0012](ADR-0012-page-image-field-media-reference.md),
  [ADR-0013](ADR-0013-blog-post-images.md),
  [ADR-0051](ADR-0051-public-visitors-are-served-static-files.md)
- **Related:** [ADR-0011](ADR-0011-media-thumbnail-variant.md)

## Context

Before this decision, a public page showed the original of each photo. A phone
downloaded the same full-size file as a desktop. Issue #275 asks for smaller
copies in a modern format, offered to the browser with `srcset`, `sizes` and
`<picture>`.

Since issue #287, the static copy step reads each published photo from R2 at
build time and writes it as a static file, `/media/<assetId>.<ext>` (ADR-0012,
ADR-0013). A visitor never runs the Worker to get a photo. Spec #280 says the
responsive copies must be written by the same step, as static files.

A copy can be made in three places:

1. **In the Worker, when the photo is uploaded.** The Worker has no image
   codec (ADR-0011). A WebAssembly codec must decode the whole photo. That
   takes far more than the 10 ms of CPU a request gets on Workers Free.
2. **By Cloudflare Images.** It is a paid product. ADR-0011 rejected it for the
   same reason.
3. **At build time, by the static copy step.** The build runs on Node.js in
   Workers Builds, which can run an image library.

The free-tier limits that apply (spec #280, Cloudflare documentation read on
2026-12-12):

| Limit | Workers Free |
|---|---|
| Workers Builds build minutes | 3,000 a month |
| Build timeout | 20 minutes |
| Build machine | 2 vCPU, 8 GB memory, 20 GB disk |
| Build cache | 10 GB a project, kept 7 days after its last read |
| Static files per Worker version | 20,000 |
| Size of one static file | 25 MiB |
| Static file requests | free, not counted toward 100,000 requests a day |

## Decision

**The static copy step makes the responsive copies at build time with the
`sharp` image library. It writes them as static files beside the original. A
public page offers them in a `<picture>`.**

### 1. Which copies

- The widths are 480, 960, 1440 and 1920 pixels
  (`responsiveCopyWidths` in `scripts/copy-static-public-pages.mjs`).
- A photo gets a copy at each of those widths that is smaller than its own
  width. A photo that is 1920 pixels wide or less also gets one copy at its own
  width. So a 300-pixel photo gets one copy, at 300 pixels.
- Every copy is WebP, quality 80. WebP is shown by every current browser.
- The copy is turned the way the camera recorded (the EXIF orientation), as
  the browser turns the original. The photo's width and height are the turned
  size.
- Only a photo in the published set (`siteDefinitionMediaAssetIds`) gets
  copies. So a copy is public only when its source is public.

### 2. Where the copies are

- A copy is the static file
  `/media/copies/<assetId>-<hash>-<width>-<copy hash>.webp`.
  - `<hash>` is the first 16 characters of the SHA-256 hash of the source
    bytes, as read from R2. A new source gives new addresses.
  - `<copy hash>` is the first 8 characters of the SHA-256 hash of the copy's
    own bytes. A new quality or a new `sharp` version can give other bytes
    from the same source, and then it also gives a new address.
- `public/_headers` sends every file below `/media/copies/` with
  `Cache-Control: public,max-age=31536000,immutable`. A copy cannot change,
  because its address holds the hash of its own bytes.
- The original keeps its address and Cloudflare's default
  `public, max-age=0, must-revalidate`. Its address holds no hash.
- The copies are not stored in R2. They count toward the 20,000 static files:
  a photo uses at most five files (the original and four copies).
- The step records every copy in `.open-next/foundry-static-photo-paths.json`,
  as for the originals. The next copy step removes a copy that is no longer
  published.
- A copy is also kept in the build cache, at
  `.next/cache/foundry-photo-copies/<full hash>-<width>-q80-sharp<version>.webp`.
  The name holds the quality and the `sharp` version, so a change to either
  makes new copies. Workers Builds
  keeps `.next/cache` between builds when build caching is on. The next build
  reuses the copy and does not make it again.

### 3. How a page offers the copies

- `components/site-photo.tsx` (`SitePhoto`) draws every public photo. For a
  gallery photo with published delivery it draws:

  ```html
  <picture style="display:contents">
    <source srcSet="/api/media/<assetId>" sizes="…"/>
    <img src="/api/media/<assetId>" alt="…" loading="lazy" decoding="async"/>
  </picture>
  ```

  `display: contents` gives the picture no box, so the page CSS styles the
  `<img>` as before.
- The static copy step rewrites this markup in the HTML and in the embedded
  RSC payload (the same two places #287 rewrites):
  - A `<source>` whose `srcSet` is only a gallery reference gets the list of
    copies, with their widths, and `type="image/webp"`.
  - An `<img>` whose `src` is a gallery reference gets the photo's real
    `width` and `height`. With `height: auto` in the CSS, the browser keeps
    the photo's space before it loads, so the page does not move.
  - The `src` of the `<img>` becomes the original, as before.
- Each renderer gives `sizes`, from its own layout. A photo loads lazily,
  except a photo that can be in the first screen:
  - every photo in the first section of a page;
  - when the first section has no photo, the photos of the first section
    that has one;
  - when no section has a photo, the first card photo in the home page's
    post list;
  - on the blog page, the first card that has a photo;
  - a blog post's main image, or, when the post has none, the first photo in
    its text.

  `photoLoadingFor` in `components/site-renderer.tsx` applies the rule for
  page sections and the home page's post list. `sectionDrawsPhoto` in
  `foundry/page-components.tsx` says which sections draw a photo: a hero or
  services section with its media occurrence, a call to action whose body
  holds an image, and a registered section with an `image` field. The editor
  canvas draws one section at a time, so it does not know a section's place.
  This rule does not apply there.
- A draft preview and the editor's private route draw a plain `<img>`, as
  before.

### 4. When there is no copy

- If `sharp` cannot make a copy of a photo, the step prints a warning and
  makes no copy. The `<source>` then lists the original, and the page shows
  the original, as before this decision. If `sharp` can still read the
  photo's size, the `<img>` gets its width and height, so the page does not
  move. If it cannot, the `<img>` has none.
- A build without the static copy step (ADR-0051, section 4) serves the
  `<picture>` with the original in both places. The page still works.
- The copy list names only files the same step wrote. But a listed copy can
  still be missing at run time. For example, a page stays open in a tab, a
  new deploy removes the copy, and then a lazy photo asks for it. The
  browser does not try the `<img src>` by itself when the chosen `<source>`
  fails. So each public page carries a small inline script,
  `src/photo-fallback.ts`, before its first photo. When a photo in a
  `<picture>` fails, the script points the picture's `<source>` at the
  original. It does this once per photo, so a missing original cannot start
  a loop. A public page has no Content Security Policy (ADR-0049), and the
  page-view beacon is an inline script in the same way (ADR-0055).

## Cost

No Cloudflare product is added, and no Worker request is added: a copy is a
static file. R2 reads do not change, because the step already reads each
published photo once a build (#287).

The cost is build time. Measured on 2026-12-12 with `sharp` 0.35.2 on an Apple
M4, with a noise image (the worst case for an encoder). To act like the
2 vCPU build machine, the measurement limited `sharp` to two threads
(`sharp.concurrency(2)`). The product code does not set the thread count:
`sharp` uses the CPUs the machine has.

| Source | Time to make all copies |
|---|---|
| 12 megapixels (4032 × 3024 JPEG, 6.7 MB) | 0.58 s |
| 2 megapixels (1600 × 1200 JPEG, 1.0 MB) | 0.23 s |

A Workers Builds vCPU is slower than an M4 core. With a margin of three times,
a 12-megapixel photo takes about 1.8 s. Then:

- 100 new 12-megapixel photos add about 3 minutes to one build.
- With the build cache on, a later build makes copies only for new photos.
  Without it, every build makes them all again.
- A site that publishes 100 large photos and rebuilds 300 times a month with
  no build cache uses about 900 extra build minutes, inside the 3,000 free
  minutes. With the build cache, it uses about 3.

So the design works within Workers Free. The limit to watch is the 20-minute
build timeout: about 500 new 12-megapixel photos in one build, plus the rest
of the build, would reach it
(see Consequences).

## Consequences

- A phone downloads a copy near its screen width. In the measurement above,
  the 960-pixel copy was 106 KB and the 12-megapixel original was 6.7 MB.
- The build depends on `sharp`, a native module. npm installs a prebuilt copy
  for the build machine. The foundation package `@humber-foundry/reference-site`
  lists it as a dependency (`apps/reference-site/package.json`). An
  installation does not list it itself: npm installs it with the foundation
  package, at the top of `node_modules` or inside that package. So
  `loadImageLibrary` looks in both places, and `npm run release:verify` checks
  that a new installation can load it and make a WebP copy.
- Each build that adds many new photos is slower. The first build of a site
  with more than about 500 large photos could reach the 20-minute timeout.
  Making the copies over several builds is a later change.
- The step never removes a copy from the build cache. Workers Builds removes
  an entry that no build has read for 7 days. On a developer's machine,
  `.next/cache` grows until someone deletes it.
- The original stays at its address, for share images (`og:image`) and for a
  browser that cannot show WebP.
- The thumbnail variant (ADR-0011) does not change. It is still made by the
  browser, kept private, and never published.

## Alternatives rejected

- **A WebAssembly codec in the Worker at upload.** Rejected: it needs far more
  than the 10 ms of CPU on Workers Free, and it adds a large Worker
  dependency.
- **Cloudflare Images.** Rejected: it is a paid product.
- **Copies made by the browser at upload, like the thumbnail variant.**
  Rejected: photos uploaded before the change would have no copies, a browser
  that cannot encode WebP (for example Safari's canvas) would give none, and
  the server could not check that a copy shows its source (ADR-0011).
- **A plain `<img srcset>` with WebP candidates and no `<picture>`.** Rejected:
  a browser that cannot show WebP would get no image. In a `<picture>`, that
  browser skips the WebP source and loads the original.
- **Let the copy step add the `<picture>` around a plain `<img>`.** Rejected:
  React compares the page with the embedded RSC payload. Changing the element
  tree in both would be fragile. The renderer draws the `<picture>`; the step
  only fills in values.

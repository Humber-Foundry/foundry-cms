import { createHash, createHmac } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, stat, unlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import { mediaAssetIdFromPublishedPath } from "@humber-foundry/site-definition/media-references";

import {
  homePageSlug,
  languageBlogWord,
  languagePagePath,
  languagePages,
  languagePostPath,
  languagePosts,
  publicHtmlFiles,
  publishedSiteLanguages,
  readPublishedDefinition,
  verifyPrerenderedPublicPages,
} from "./verify-prerendered-public-pages.mjs";

/**
 * The static copy step. See ADR-0051.
 *
 * It runs after `opennextjs-cloudflare build`. It copies the HTML that Next.js
 * prerendered for each published page and public post into the Worker's
 * static assets, at the path a visitor asks for. Cloudflare's default HTML
 * handling (`auto-trailing-slash`) then serves `/about` from `about.html`
 * without running the Worker. It also writes the site's not-found page as
 * `404.html`, which the Worker sends for a path with no file.
 */

const appRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const builtPages = ".next/server/app";
const staticAssets = ".open-next/assets";
const builtNotFoundPage = "_not-found.html";
export const staticNotFoundPage = "404.html";
/**
 * The list of published photo ids, prerendered by the route
 * `/__foundry/published-photos.json` (ADR-0056). The copy step reads it here
 * and never copies it into the static assets.
 */
export const builtPublishedPhotoList = "__foundry/published-photos.json.body";
const photoManifest = ".open-next/foundry-static-photo-paths.json";
const publishedDatesFile = "foundry/published-dates.json";
const searchAssets = ["sitemap.xml", "robots.txt"];
const maximumPhotoBytes = 25 * 1024 * 1024;
export const maximumStaticFiles = 20_000;
const assetIdPattern = /^asset_[a-z0-9_]+$/u;
const generatedPhotoPathPattern =
  /^media\/(?:asset_[a-z0-9_]+\.(?:jpg|png|webp|avif)|copies\/asset_[a-z0-9_]+-[0-9a-f]{16}-[1-9][0-9]*-[0-9a-f]{8}\.webp)$/u;

/**
 * The widths of the responsive copies of a published photo (ADR-0057). A
 * photo gets a copy at each width below its own width, and one more at its
 * own width when that is not wider than the largest width here.
 */
export const responsiveCopyWidths = Object.freeze([480, 960, 1440, 1920]);
const responsiveCopyDirectory = "media/copies";
const responsiveCopyCache = ".next/cache/foundry-photo-copies";
const responsiveCopyQuality = 80;

function assetIdFromPath(path) {
  const id = mediaAssetIdFromPublishedPath(path);
  return id !== null && assetIdPattern.test(id) ? id : null;
}
const extensionByContentType = new Map([
  ["image/jpeg", "jpg"],
  ["image/png", "png"],
  ["image/webp", "webp"],
  ["image/avif", "avif"],
]);

function photoExtension(bytes) {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpg";
  if (bytes.length >= 8 && Buffer.from(bytes.subarray(0, 8)).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "png";
  if (bytes.length >= 12 && Buffer.from(bytes.subarray(0, 4)).toString() === "RIFF" && Buffer.from(bytes.subarray(8, 12)).toString() === "WEBP") return "webp";
  if (bytes.length >= 16 && Buffer.from(bytes.subarray(4, 8)).toString() === "ftyp") {
    const boxSize = Buffer.from(bytes).readUInt32BE(0);
    if (boxSize >= 16 && boxSize <= bytes.length && boxSize % 4 === 0) {
      for (let offset = 8; offset + 4 <= boxSize; offset += 4) {
        if (Buffer.from(bytes.subarray(offset, offset + 4)).toString() === "avif") return "avif";
      }
    }
  }
  throw new Error("Published photo has an unsupported or invalid image format");
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function hmac(key, value) {
  return createHmac("sha256", key).update(value).digest();
}

async function configuredMediaBucket(root) {
  const configText = await readFile(join(root, "wrangler.jsonc"), "utf8");
  const parsed = ts.parseConfigFileTextToJson("wrangler.jsonc", configText);
  if (parsed.error) throw new Error("Cannot read the media R2 bucket from wrangler.jsonc");
  const bucket = parsed.config?.r2_buckets?.find((entry) => entry.binding === "FOUNDRY_MEDIA")?.bucket_name;
  if (typeof bucket !== "string" || bucket === "") throw new Error("FOUNDRY_MEDIA R2 bucket is missing from wrangler.jsonc");
  return bucket;
}

async function readRemotePhoto(assetId, { root, siteId, environment }) {
  const accountId = environment.CLOUDFLARE_ACCOUNT_ID?.trim();
  const accessKeyId = environment.FOUNDRY_R2_ACCESS_KEY_ID?.trim();
  const secretAccessKey = environment.FOUNDRY_R2_SECRET_ACCESS_KEY?.trim();
  if (!accountId || !accessKeyId || !secretAccessKey) {
    throw new Error("Published photos require R2 read-only credential: CLOUDFLARE_ACCOUNT_ID, FOUNDRY_R2_ACCESS_KEY_ID and FOUNDRY_R2_SECRET_ACCESS_KEY");
  }
  const bucket = await configuredMediaBucket(root);
  const objectKey = `media/${siteId}/${assetId}/source`;
  const pathname = `/${encodeURIComponent(bucket)}/${objectKey}`;
  const host = `${accountId}.r2.cloudflarestorage.com`;
  const now = new Date();
  const amzDate = now.toISOString().replace(/[-:]/gu, "").replace(/\.\d{3}Z$/u, "Z");
  const date = amzDate.slice(0, 8);
  const payloadHash = sha256("");
  const signedHeaders = "host;x-amz-content-sha256;x-amz-date";
  const canonicalHeaders = `host:${host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n`;
  const canonicalRequest = `GET\n${pathname}\n\n${canonicalHeaders}\n${signedHeaders}\n${payloadHash}`;
  const scope = `${date}/auto/s3/aws4_request`;
  const toSign = `AWS4-HMAC-SHA256\n${amzDate}\n${scope}\n${sha256(canonicalRequest)}`;
  const signingKey = hmac(hmac(hmac(hmac(`AWS4${secretAccessKey}`, date), "auto"), "s3"), "aws4_request");
  const signature = createHmac("sha256", signingKey).update(toSign).digest("hex");
  const response = await fetch(`https://${host}${pathname}`, {
    headers: {
      "x-amz-content-sha256": payloadHash,
      "x-amz-date": amzDate,
      authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    },
  });
  if (!response.ok) throw new Error(`Cannot read published photo ${assetId} from R2 (HTTP ${response.status})`);
  const length = Number(response.headers.get("content-length"));
  if (length > maximumPhotoBytes) throw new Error(`Published photo ${assetId} exceeds the 25 MiB static asset limit`);
  return {
    bytes: new Uint8Array(await response.arrayBuffer()),
    contentType: response.headers.get("content-type"),
  };
}

async function existingAssetPaths(directory, prefix = "") {
  const paths = new Set();
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      for (const child of await existingAssetPaths(join(directory, entry.name), path)) paths.add(child);
    } else if (entry.isFile()) {
      paths.add(path);
    }
  }
  return paths;
}

async function previousPhotoPaths(root) {
  let contents;
  try {
    contents = await readFile(join(root, photoManifest), "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return new Set();
    throw error;
  }
  let paths;
  try {
    paths = JSON.parse(contents);
  } catch {
    throw new Error("Invalid previous static photo manifest");
  }
  if (!Array.isArray(paths) || !paths.every((path) => typeof path === "string" && generatedPhotoPathPattern.test(path))) {
    throw new Error("Invalid previous static photo manifest");
  }
  return new Set(paths);
}

function staticPhotoPath(id, extension) {
  return `/media/${id}.${extension}`;
}

/**
 * The widths to copy a photo to. See `responsiveCopyWidths`.
 */
function copyWidthsFor(sourceWidth) {
  const widths = responsiveCopyWidths.filter((width) => width < sourceWidth);
  if (sourceWidth <= responsiveCopyWidths.at(-1)) widths.push(sourceWidth);
  return widths;
}

let imageLibrary;

/**
 * The `sharp` image library. In an installation, npm may install it inside
 * the foundation package rather than at the top of `node_modules`, so the
 * step looks there too.
 */
export async function loadImageLibrary() {
  imageLibrary ??= (async () => {
    try {
      return (await import("sharp")).default;
    } catch (error) {
      if (error?.code !== "ERR_MODULE_NOT_FOUND") throw error;
    }
    try {
      const foundation = createRequire(import.meta.url).resolve("@humber-foundry/reference-site/package.json");
      return (await import(pathToFileURL(createRequire(foundation).resolve("sharp")).href)).default;
    } catch (cause) {
      throw new Error("Responsive photo copies need the sharp image library. Run npm install.", { cause });
    }
  })();
  return imageLibrary;
}

/**
 * Makes the responsive copies of one published photo, as WebP files.
 *
 * A copy is named by the SHA-256 hashes of the source bytes and of its own
 * bytes, so a new source or a new encoding gives new addresses. A copy
 * already in the build cache under the same source hash, width, quality and
 * sharp version is reused. Returns the photo's displayed width and height and
 * its copies. When a copy cannot be made, the photo has no copies but keeps
 * its size, so its space on the page is still kept. Returns null when the
 * image library cannot read even the size. In both cases the pages use the
 * original alone.
 */
async function makeResponsiveCopies(id, bytes, { root }) {
  const fullHash = sha256(bytes);
  const sharp = await loadImageLibrary();
  let size;
  try {
    const metadata = await sharp(bytes).metadata();
    size = metadata.autoOrient ?? { width: metadata.width, height: metadata.height };
    if (!Number.isInteger(size.width) || !Number.isInteger(size.height) || size.width < 1 || size.height < 1) {
      throw new Error("no image size");
    }
  } catch {
    console.warn(`Published photo ${id}: cannot read the image, so its pages use the original only.`);
    return null;
  }
  const cache = join(root, responsiveCopyCache);
  const copies = [];
  for (const width of copyWidthsFor(size.width)) {
    // The name holds every setting that changes the bytes, so a new quality
    // or a new sharp version never reuses an old copy.
    const cached = join(cache, `${fullHash}-${width}-q${responsiveCopyQuality}-sharp${sharp.versions.sharp}.webp`);
    let copy;
    try {
      copy = await readFile(cached);
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
      try {
        copy = await sharp(bytes)
          .autoOrient()
          .resize({ width })
          .webp({ quality: responsiveCopyQuality })
          .toBuffer();
      } catch {
        console.warn(`Published photo ${id}: cannot make its copies, so its pages use the original only.`);
        return { width: size.width, height: size.height, copies: [] };
      }
      await mkdir(cache, { recursive: true });
      await writeFile(cached, copy);
    }
    // The address holds the source hash and the hash of the copy's own bytes.
    // A copy is cached for a year as immutable, so a copy with other bytes
    // (from a new quality or a new sharp version) must get a new address.
    const copyHash = sha256(copy).slice(0, 8);
    copies.push({
      width,
      bytes: copy,
      path: `${responsiveCopyDirectory}/${id}-${fullHash.slice(0, 16)}-${width}-${copyHash}.webp`,
    });
  }
  return { width: size.width, height: size.height, copies };
}

function rewriteGalleryAddress(address, photos, canonicalOrigin) {
  let path = address;
  let origin = "";
  if (address.startsWith("https://")) {
    try {
      const url = new URL(address);
      const canonical = new URL(canonicalOrigin);
      if (url.origin !== canonical.origin || url.search || url.hash) return address;
      path = url.pathname;
      origin = url.origin;
    } catch {
      return address;
    }
  }
  const id = assetIdFromPath(path);
  return id && photos.has(id) ? `${origin}${staticPhotoPath(id, photos.get(id).extension)}` : address;
}

function rewriteSrcSet(value, photos, canonicalOrigin) {
  return value.split(",").map((candidate) =>
    candidate.replace(/^(\s*)(\S+)/u, (_, space, address) =>
      `${space}${rewriteGalleryAddress(address, photos, canonicalOrigin)}`,
    ),
  ).join(",");
}

/** The published photo a site-absolute gallery address names, if any. */
function galleryPhoto(address, photos) {
  const id = typeof address === "string" ? assetIdFromPath(address) : null;
  return id === null ? null : photos.get(id) ?? null;
}

/**
 * The `srcset` of a picture `<source>` whose only candidate is a gallery
 * reference, listing that photo's responsive copies. Null when the photo has
 * no copies: then the source keeps the original, like the `<img>`.
 */
function responsiveSrcSet(srcSet, photos) {
  const photo = galleryPhoto(srcSet, photos);
  if (photo === null || photo.copies.length === 0) return null;
  return photo.copies.map((copy) => `/${copy.path} ${copy.width}w`).join(", ");
}

/**
 * Gives a picture source its copies and a photo its real width and height,
 * as props of one element in the embedded RSC payload. See
 * `rewriteHtmlResponsiveAttributes` for the same change in the HTML.
 */
function rewriteResponsiveProps(tagName, props, photos) {
  if (tagName === "source") {
    const srcSet = responsiveSrcSet(props.srcSet, photos);
    return srcSet === null ? props : { ...props, srcSet, type: "image/webp" };
  }
  const photo = galleryPhoto(props.src, photos);
  if (photo === null || photo.size === null) return props;
  return { ...props, width: photo.size.width, height: photo.size.height };
}

function rewriteHtmlResponsiveAttributes(tag, tagName, attributes, photos) {
  if (tagName === "source") {
    const srcSet = responsiveSrcSet(attributes.get("srcset"), photos);
    if (srcSet === null) return tag;
    const withCopies = tag.replace(/(\s)(srcset)=(['"])(.*?)\3/iu, (_, space, name, quote) => `${space}${name}=${quote}${srcSet}${quote}`);
    return attributes.has("type") ? withCopies : withCopies.replace(/\s*(\/?)>$/u, ' type="image/webp"$1>');
  }
  const photo = galleryPhoto(attributes.get("src"), photos);
  if (photo === null || photo.size === null) return tag;
  return tag
    .replace(/\s(?:width|height)=(['"]).*?\1/giu, "")
    .replace(/\s*(\/?)>$/u, ` width="${photo.size.width}" height="${photo.size.height}"$1>`);
}

function rewriteHtmlImageAttributes(html, photos, canonicalOrigin) {
  return html.replace(/<(img|source|meta|link)\b[^>]*>/giu, (originalTag, tagName) => {
    const kind = tagName.toLowerCase();
    const tag = kind === "img" || kind === "source"
      ? rewriteHtmlResponsiveAttributes(originalTag, kind, htmlAttributes(originalTag), photos)
      : originalTag;
    const attributes = htmlAttributes(tag);
    const imageMeta = kind === "meta" && /^(?:og:image(?::url)?|twitter:image(?::src)?)$/u.test(attributes.get("property") ?? attributes.get("name") ?? "");
    const imageLink = kind === "link" && attributes.get("as") === "image";
    return tag.replace(/(\s)([a-zA-Z][\w:-]*)=(['"])(.*?)\3/gu, (original, space, name, quote, value) => {
      const key = name.toLowerCase();
      const address = ((kind === "img" || kind === "source") && key === "src") || (imageMeta && key === "content") || (imageLink && key === "href");
      const srcSet = ((kind === "img" || kind === "source") && key === "srcset") || (imageLink && key === "imagesrcset");
      if (!address && !srcSet) return original;
      const rewritten = srcSet ? rewriteSrcSet(value, photos, canonicalOrigin) : rewriteGalleryAddress(value, photos, canonicalOrigin);
      return `${space}${name}=${quote}${rewritten}${quote}`;
    });
  });
}

function htmlAttributes(tag) {
  const attributes = new Map();
  for (const match of tag.matchAll(/\s([a-zA-Z][\w:-]*)=(['"])(.*?)\2/gu)) {
    attributes.set(match[1].toLowerCase(), match[3]);
  }
  return attributes;
}

/** The index just past the JSON object or array that starts at `start`. */
function jsonValueEnd(text, start) {
  let depth = 0;
  let inString = false;
  for (let index = start; index < text.length; index++) {
    const character = text[index];
    if (inString) {
      if (character === "\\") index++;
      else if (character === '"') inString = false;
    } else if (character === '"') {
      inString = true;
    } else if (character === "{" || character === "[") {
      depth++;
    } else if (character === "}" || character === "]") {
      depth--;
      if (depth === 0) return index + 1;
    }
  }
  throw new Error("Cannot parse embedded RSC element while copying published photos");
}

const flightResponsiveElement = /\["\$","(img|source)",(?:null|"(?:\\.|[^"\\])*"),\{/gu;

function rewriteFlightResponsiveElements(row, photos) {
  let result = "";
  let cursor = 0;
  for (const match of row.matchAll(flightResponsiveElement)) {
    const start = match.index + match[0].length - 1;
    if (start < cursor) continue;
    const end = jsonValueEnd(row, start);
    const props = JSON.parse(row.slice(start, end));
    const rewritten = rewriteResponsiveProps(match[1], props, photos);
    result += row.slice(cursor, start) + (rewritten === props ? row.slice(start, end) : JSON.stringify(rewritten));
    cursor = end;
  }
  return result + row.slice(cursor);
}

function rewriteFlightImageValues(row, photos, canonicalOrigin) {
  return rewriteFlightResponsiveElements(row, photos).replace(/"(src|imageSrc|content|srcSet)"(\s*:\s*)("(?:\\.|[^"\\])*")/gu, (original, key, colon, encoded) => {
    let value;
    try { value = JSON.parse(encoded); } catch { return original; }
    const rewritten = key === "srcSet" ? rewriteSrcSet(value, photos, canonicalOrigin) : rewriteGalleryAddress(value, photos, canonicalOrigin);
    return rewritten === value ? original : `"${key}"${colon}${JSON.stringify(rewritten)}`;
  });
}

const lengthFramedFlightTags = new Set("TAOobUSsLlGgMmV");
const inlineFlightScript = /<script([^>]*)>self\.__next_f\.push\((\[[\s\S]*?\])\)<\/script>/gu;

function rewriteFlightStream(stream, photos, canonicalOrigin) {
  const chunks = [];
  let cursor = 0;
  while (cursor < stream.length) {
    const start = cursor;
    while (cursor < stream.length && /[0-9a-f]/u.test(String.fromCharCode(stream[cursor]))) cursor++;
    // React also emits hint rows such as `:HL[...]` with an implicit id.
    if (stream[cursor] !== 58) throw new Error("Cannot parse embedded RSC row while copying published photos");
    cursor++;
    const tag = String.fromCharCode(stream[cursor]);
    if (lengthFramedFlightTags.has(tag)) {
      cursor++;
      const lengthStart = cursor;
      while (cursor < stream.length && /[0-9a-f]/u.test(String.fromCharCode(stream[cursor]))) cursor++;
      if (cursor === lengthStart || stream[cursor] !== 44) throw new Error("Cannot parse embedded RSC length while copying published photos");
      const length = Number.parseInt(stream.toString("ascii", lengthStart, cursor), 16);
      const prefix = stream.subarray(start, lengthStart);
      cursor++;
      if (cursor + length > stream.length) throw new Error("Truncated embedded RSC payload while copying published photos");
      const payload = stream.subarray(cursor, cursor + length);
      cursor += length;
      const rewritten = tag === "T" ? Buffer.from(rewriteGalleryAddress(payload.toString("utf8"), photos, canonicalOrigin)) : payload;
      chunks.push(prefix, Buffer.from(`${rewritten.length.toString(16)},`), rewritten);
    } else {
      const end = stream.indexOf(10, cursor);
      if (end < 0) throw new Error("Truncated embedded RSC row while copying published photos");
      chunks.push(Buffer.from(rewriteFlightImageValues(stream.toString("utf8", start, end + 1), photos, canonicalOrigin)));
      cursor = end + 1;
    }
  }
  return Buffer.concat(chunks);
}

function rewriteEmbeddedFlight(html, photos, canonicalOrigin) {
  const matches = [...html.matchAll(inlineFlightScript)];
  const payloads = [];
  for (const match of matches) {
    let instruction;
    try { instruction = JSON.parse(match[2]); } catch { throw new Error("Cannot parse embedded RSC script while copying published photos"); }
    if (instruction[0] !== 1 && instruction[0] !== 3) continue;
    const bytes = instruction[0] === 1 ? Buffer.from(instruction[1], "utf8") : Buffer.from(instruction[1], "base64");
    payloads.push({ match, bytes });
  }
  if (payloads.length === 0) return rewriteHtmlImageAttributes(html, photos, canonicalOrigin);
  const rewritten = rewriteFlightStream(Buffer.concat(payloads.map((entry) => entry.bytes)), photos, canonicalOrigin);
  for (let index = payloads.length - 1; index >= 0; index--) {
    const entry = payloads[index];
    const precedingBytes = payloads.slice(0, index).reduce((sum, item) => sum + item.bytes.length, 0);
    const end = index === payloads.length - 1 ? rewritten.length : Math.min(precedingBytes + entry.bytes.length, rewritten.length);
    const chunk = rewritten.subarray(Math.min(precedingBytes, rewritten.length), end);
    const script = `<script${entry.match[1]}>self.__next_f.push(${JSON.stringify([3, chunk.toString("base64")])})</script>`;
    const start = entry.match.index;
    html = html.slice(0, start) + script + html.slice(start + entry.match[0].length);
  }
  return rewriteHtmlImageAttributes(html, photos, canonicalOrigin);
}

/**
 * Slugs whose static file Cloudflare cannot serve at the slug's own path.
 *
 * - A page at `/index`: with `index.html` present for the home page,
 *   Cloudflare redirects `/index` to `/` (307).
 * - A page at `/404`: its file would be the site's not-found page, and
 *   Cloudflare serves `/404` from `404.html` with status 200.
 * - A post at `/blog/index`: Cloudflare redirects it to `/blog/` (307). On a
 *   `prefixed` site the same is true of a post whose web address in a
 *   language is `index`, at `/<lang>/<blog word>/index` (#302).
 *
 * The schema allows these slugs today, so the build stops with a clear reason.
 */
function staticPathConflicts(definition, languages) {
  const conflicts = [];
  for (const page of definition.pages ?? []) {
    if (page.slug === "index") {
      conflicts.push(
        'The page "index" cannot be a static file: Cloudflare redirects /index to / (the home page). Give the page another web address.',
      );
    }
    if (page.slug === "404") {
      conflicts.push(
        'The page "404" cannot be a static file: 404.html is the site\'s not-found page. Give the page another web address.',
      );
    }
  }
  if (languages.addressMode === "prefixed") {
    for (const language of languages.available) {
      const blog = `/${language}/${languageBlogWord(languages, language)}`;
      for (const { slug } of languagePosts(definition, languages, language)) {
        if (slug === "index") {
          conflicts.push(
            `The post "index" cannot be a static file: Cloudflare redirects ${blog}/index to ${blog}/. Give the post another web address in ${language}.`,
          );
        }
      }
    }
    return conflicts;
  }
  for (const post of definition.blog?.posts ?? []) {
    if (post.targetVisibility === "public" && post.slug === "index") {
      conflicts.push(
        'The post "index" cannot be a static file: Cloudflare redirects /blog/index to /blog/. Give the post another web address.',
      );
    }
  }
  return conflicts;
}

async function assertBuiltFile(root, path) {
  try {
    const html = await stat(join(root, builtPages, path));
    if (html.isFile() && html.size > 0) return;
  } catch {
    // Reported below.
  }
  throw new Error(`Missing prerendered public HTML: ${path}`);
}

/**
 * Reads the published photo ids from the prerendered route. The route builds
 * them from every language view of the published site (ADR-0056). A missing
 * or broken list stops the build: an empty list would remove every photo.
 */
async function readPublishedPhotoIds(root) {
  const path = join(builtPages, builtPublishedPhotoList);
  let text;
  try {
    text = await readFile(join(root, path), "utf8");
  } catch {
    throw new Error(
      `Missing prerendered published photo list: ${path}. The build cannot know which photos to publish. Check that the route /__foundry/published-photos.json built.`,
    );
  }
  let ids;
  try {
    ids = JSON.parse(text);
  } catch {
    throw new Error(`The prerendered published photo list ${path} is not valid JSON.`);
  }
  if (!Array.isArray(ids)) {
    throw new Error(`The prerendered published photo list ${path} is not a list of photo ids.`);
  }
  for (const id of ids) {
    if (typeof id !== "string" || !assetIdPattern.test(id)) {
      throw new Error(`The prerendered published photo list ${path} has an invalid asset id: ${String(id)}`);
    }
  }
  return [...new Set(ids)].sort();
}

async function copyToAssets(root, source, target) {
  const destination = join(root, staticAssets, target);
  await mkdir(dirname(destination), { recursive: true });
  await copyFile(join(root, builtPages, source), destination);
}

function escapeXml(value) {
  return value.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;")
    .replace(/"/gu, "&quot;").replace(/'/gu, "&apos;");
}

async function readPublishedDates(root) {
  let bytes;
  try {
    bytes = await readFile(join(root, publishedDatesFile), "utf8");
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
    console.warn("Published dates file is missing; sitemap entries will omit lastmod.");
    return null;
  }
  const dates = JSON.parse(bytes);
  const validDate = (value) => typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}$/u.test(value) &&
    Number.isFinite(Date.parse(`${value}T00:00:00.000Z`)) &&
    new Date(`${value}T00:00:00.000Z`).toISOString().slice(0, 10) === value;
  const validMap = (value, idPattern) => value !== null &&
    typeof value === "object" && !Array.isArray(value) &&
    Object.entries(value).every(([id, date]) => idPattern.test(id) && validDate(date));
  if (dates?.version !== 1 || !dates.pages || !dates.posts ||
      !validMap(dates.pages, /^[a-z][a-z0-9_]*$/u) ||
      !validMap(dates.posts, /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u)) {
    throw new Error("Invalid published dates file");
  }
  return dates;
}

/**
 * The address of each public post in each language that shows it, with the
 * addresses of the same post in its other languages, then `x-default`: the
 * language chooser at `/`. These are the `hreflang` links of the post's head
 * (#302, ADR-0065). A post hidden in a language has no entry and no
 * alternate in it.
 */
function languagePostEntries(definition, languages, dates) {
  const alternatesById = new Map();
  for (const language of languages.available) {
    for (const { id, slug } of languagePosts(definition, languages, language)) {
      if (!alternatesById.has(id)) alternatesById.set(id, []);
      alternatesById.get(id).push({ language, path: languagePostPath(languages, language, slug) });
    }
  }
  return languages.available.flatMap((language) =>
    languagePosts(definition, languages, language).map(({ id, slug }) => ({
      path: languagePostPath(languages, language, slug),
      date: dates?.posts[id],
      alternates: [...alternatesById.get(id), { language: "x-default", path: "/" }],
    })),
  );
}

/**
 * The address of each page in each language that shows it, with the
 * addresses of the same page in its other languages, then `x-default`: the
 * language chooser at `/` (spec #291 section 5.4, ADR-0062). The chooser
 * comes first, with the alternates of the home page. A page hidden in a
 * language has no entry and no alternate in it.
 */
function languagePageEntries(definition, languages, dates) {
  const alternatesById = new Map();
  for (const language of languages.available) {
    for (const { id, slug } of languagePages(definition, languages, language)) {
      if (!alternatesById.has(id)) alternatesById.set(id, []);
      alternatesById.get(id).push({ language, path: languagePagePath(language, slug) });
    }
  }
  const alternates = (id) => [...alternatesById.get(id), { language: "x-default", path: "/" }];
  const home = (definition.pages ?? []).find((page) => page.slug === homePageSlug);
  return [
    ...(home === undefined ? [] : [{ path: "/", date: dates?.pages[home.id], alternates: alternates(home.id) }]),
    ...languages.available.flatMap((language) =>
      languagePages(definition, languages, language).map(({ id, slug }) => ({
        path: languagePagePath(language, slug),
        date: dates?.pages[id],
        alternates: alternates(id),
      })),
    ),
  ];
}

function searchAssetContents(definition, languages, dates) {
  const origin = (definition.site.canonicalOrigin ?? "").replace(/\/+$/u, "");
  const prefixed = languages.addressMode === "prefixed";
  const pageEntries = prefixed
    ? languagePageEntries(definition, languages, dates)
    : (definition.pages ?? []).map((page) => ({
        path: page.slug === "" ? "/" : `/${page.slug}`,
        date: dates?.pages[page.id],
        alternates: [],
      }));
  // A prefixed site lists each post at its address in each language (#302).
  // A single site lists it at `/blog/<slug>`.
  const postEntries = prefixed
    ? languagePostEntries(definition, languages, dates)
    : (definition.blog?.posts ?? [])
        .filter((post) => post.targetVisibility === "public")
        .map((post) => ({ path: `/blog/${post.slug}`, date: dates?.posts[post.id], alternates: [] }));
  const entries = [...pageEntries, ...postEntries];
  const address = (path) => escapeXml(`${origin}${path}`);
  const urls = origin === "" ? [] : entries.map(({ path, date, alternates }) =>
    `<url><loc>${address(path)}</loc>${date ? `<lastmod>${date}</lastmod>` : ""}${alternates
      .map(({ language, path: alternate }) =>
        `<xhtml:link rel="alternate" hreflang="${escapeXml(language)}" href="${address(alternate)}"/>`)
      .join("")}</url>`,
  );
  // A single-language site keeps the sitemap it had before languages.
  const namespaces = prefixed
    ? 'xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml"'
    : 'xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"';
  return {
    "sitemap.xml": `<?xml version="1.0" encoding="UTF-8"?>\n<urlset ${namespaces}>${urls.join("")}</urlset>\n`,
    "robots.txt": `User-agent: *\nDisallow: /dash\nDisallow: /api\nDisallow: /__foundry\nSitemap: ${origin}/sitemap.xml\n`,
  };
}

/**
 * Copies every published page and post, then the not-found page, into the
 * static assets. A `prefixed` site also gets one home page per language at
 * `/<lang>/` (ADR-0053). `languages` defaults to the language settings of
 * the published site. Returns the asset paths it wrote.
 *
 * It checks every file before it writes any, so a failed build leaves no
 * partial public site.
 */
export async function copyStaticPublicPages(root, options = {}) {
  const { readPhoto, environment = process.env, staticFileLimit = maximumStaticFiles } = options;
  const definition = await readPublishedDefinition(root);
  const settings = options.addressMode
    ? options
    : options.languages ?? publishedSiteLanguages(definition);
  const conflicts = staticPathConflicts(definition, settings);
  if (conflicts.length > 0) {
    throw new Error(conflicts.join("\n"));
  }
  await verifyPrerenderedPublicPages(root, settings);
  await assertBuiltFile(root, builtNotFoundPage);
  const dates = await readPublishedDates(root);
  const searchFiles = searchAssetContents(definition, settings, dates);

  const ids = await readPublishedPhotoIds(root);
  const staging = ids.length > 0 ? await mkdtemp(join(tmpdir(), "foundry-published-photos-")) : null;
  try {
    const htmlFiles = publicHtmlFiles(definition, settings);
    const photos = new Map();
    for (const id of ids) {
      const source = await (readPhoto ?? ((photoId) => readRemotePhoto(photoId, { root, siteId: definition.site.id, environment })))(id);
      const bytes = source instanceof Uint8Array ? source : source.bytes;
      if (bytes.length > maximumPhotoBytes) throw new Error(`Published photo ${id} exceeds the 25 MiB static asset limit`);
      let extension;
      try { extension = photoExtension(bytes); } catch { throw new Error(`Published photo ${id} has an unsupported or invalid image format`); }
      if (!(source instanceof Uint8Array) && extensionByContentType.get(source.contentType) !== extension) {
        throw new Error(`Published photo ${id} has mismatched R2 content type`);
      }
      await writeFile(join(staging, id), bytes);
      const responsive = await makeResponsiveCopies(id, bytes, { root });
      const copies = responsive?.copies ?? [];
      // Staged at the same relative path as in the static assets.
      if (copies.length > 0) await mkdir(join(staging, responsiveCopyDirectory), { recursive: true });
      for (const copy of copies) await writeFile(join(staging, copy.path), copy.bytes);
      photos.set(id, {
        extension,
        // The displayed size, or null when the build cannot read the photo.
        size: responsive === null ? null : { width: responsive.width, height: responsive.height },
        copies: copies.map(({ width, path }) => ({ width, path })),
      });
    }
    const assetRoot = join(root, staticAssets);
    const allPaths = await existingAssetPaths(assetRoot);
    const publishedPhotoPaths = new Set(
      [...photos].flatMap(([id, photo]) => [
        `media/${id}.${photo.extension}`,
        ...photo.copies.map((copy) => copy.path),
      ]),
    );
    // A repeat copy may reuse an existing output directory. Remove only files
    // recorded by the previous copy, leaving installation media untouched.
    const stalePhotoPaths = [...await previousPhotoPaths(root)].filter(
      (path) => allPaths.has(path) && !publishedPhotoPaths.has(path),
    );
    for (const path of stalePhotoPaths) allPaths.delete(path);
    for (const { target } of htmlFiles) allPaths.add(target);
    allPaths.add(staticNotFoundPage);
    for (const path of searchAssets) allPaths.add(path);
    for (const path of publishedPhotoPaths) allPaths.add(path);
    if (allPaths.size > staticFileLimit) throw new Error(`Static asset count exceeds the ${staticFileLimit.toLocaleString("en-US")} files per Worker version limit`);

    if (staging) {
      for (const { source, target } of htmlFiles) {
        const html = await readFile(join(root, builtPages, source), "utf8");
        const destination = join(staging, "pages", target);
        await mkdir(dirname(destination), { recursive: true });
        await writeFile(destination, rewriteEmbeddedFlight(html, photos, definition.site.canonicalOrigin));
      }
      const notFoundHtml = await readFile(join(root, builtPages, builtNotFoundPage), "utf8");
      await writeFile(join(staging, "pages", staticNotFoundPage), rewriteEmbeddedFlight(notFoundHtml, photos, definition.site.canonicalOrigin));
    }

    for (const path of stalePhotoPaths) await unlink(join(assetRoot, path));

    const written = [];
    for (const { source, target } of htmlFiles) {
      if (!staging) {
        await copyToAssets(root, source, target);
      } else {
        const destination = join(assetRoot, target);
        await mkdir(dirname(destination), { recursive: true });
        await copyFile(join(staging, "pages", target), destination);
      }
      written.push(target);
    }
    if (!staging) {
      await copyToAssets(root, builtNotFoundPage, staticNotFoundPage);
    } else {
      await copyFile(join(staging, "pages", staticNotFoundPage), join(assetRoot, staticNotFoundPage));
    }
    written.push(staticNotFoundPage);
    for (const path of searchAssets) {
      await writeFile(join(assetRoot, path), searchFiles[path]);
      written.push(path);
    }
    for (const [id, photo] of photos) {
      const path = `media/${id}.${photo.extension}`;
      await mkdir(join(assetRoot, "media"), { recursive: true });
      await copyFile(join(staging, id), join(assetRoot, path));
      written.push(path);
      if (photo.copies.length > 0) await mkdir(join(assetRoot, responsiveCopyDirectory), { recursive: true });
      for (const copy of photo.copies) {
        await copyFile(join(staging, copy.path), join(assetRoot, copy.path));
        written.push(copy.path);
      }
    }
    await writeFile(join(root, photoManifest), JSON.stringify([...publishedPhotoPaths]));
    return written;
  } finally {
    if (staging) await rm(staging, { recursive: true, force: true });
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const written = await copyStaticPublicPages(appRoot);
  console.log(`Copied ${written.length} static public HTML files.`);
}

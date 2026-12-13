import { createHash, createHmac } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, stat, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import {
  mediaAssetIdFromPublishedPath,
  siteDefinitionMediaAssetIds,
} from "@humber-foundry/site-definition/media-references";

import {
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
const photoManifest = ".open-next/foundry-static-photo-paths.json";
const maximumPhotoBytes = 25 * 1024 * 1024;
export const maximumStaticFiles = 20_000;
const assetIdPattern = /^asset_[a-z0-9_]+$/u;
const generatedPhotoPathPattern = /^media\/asset_[a-z0-9_]+\.(?:jpg|png|webp|avif)$/u;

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
  return id && photos.has(id) ? `${origin}${staticPhotoPath(id, photos.get(id))}` : address;
}

function rewriteSrcSet(value, photos, canonicalOrigin) {
  return value.split(",").map((candidate) =>
    candidate.replace(/^(\s*)(\S+)/u, (_, space, address) =>
      `${space}${rewriteGalleryAddress(address, photos, canonicalOrigin)}`,
    ),
  ).join(",");
}

function rewriteHtmlImageAttributes(html, photos, canonicalOrigin) {
  return html.replace(/<(img|source|meta|link)\b[^>]*>/giu, (tag, tagName) => {
    const attributes = new Map();
    for (const match of tag.matchAll(/\s([a-zA-Z][\w:-]*)=(['"])(.*?)\2/gu)) {
      attributes.set(match[1].toLowerCase(), match[3]);
    }
    const kind = tagName.toLowerCase();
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

function rewriteFlightImageValues(row, photos, canonicalOrigin) {
  return row.replace(/"(src|imageSrc|content|srcSet)"(\s*:\s*)("(?:\\.|[^"\\])*")/gu, (original, key, colon, encoded) => {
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
 * - A post at `/blog/index`: Cloudflare redirects it to `/blog/` (307).
 *
 * The schema allows these slugs today, so the build stops with a clear reason.
 */
function staticPathConflicts(definition) {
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

async function copyToAssets(root, source, target) {
  const destination = join(root, staticAssets, target);
  await mkdir(dirname(destination), { recursive: true });
  await copyFile(join(root, builtPages, source), destination);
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
  const conflicts = staticPathConflicts(definition);
  if (conflicts.length > 0) {
    throw new Error(conflicts.join("\n"));
  }
  await verifyPrerenderedPublicPages(root, settings);
  await assertBuiltFile(root, builtNotFoundPage);

  const definitionForCollector = definition.pages
    ? definition
    : { ...definition, pages: definition.home ? [definition.home] : [] };
  const ids = [...siteDefinitionMediaAssetIds(definitionForCollector)].sort();
  for (const id of ids) {
    if (!assetIdPattern.test(id)) throw new Error(`Published photo has an invalid asset ID: ${id}`);
  }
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
      photos.set(id, extension);
    }
    const assetRoot = join(root, staticAssets);
    const allPaths = await existingAssetPaths(assetRoot);
    const publishedPhotoPaths = new Set(
      [...photos].map(([id, extension]) => `media/${id}.${extension}`),
    );
    // A repeat copy may reuse an existing output directory. Remove only files
    // recorded by the previous copy, leaving installation media untouched.
    const stalePhotoPaths = [...await previousPhotoPaths(root)].filter(
      (path) => allPaths.has(path) && !publishedPhotoPaths.has(path),
    );
    for (const path of stalePhotoPaths) allPaths.delete(path);
    for (const { target } of htmlFiles) allPaths.add(target);
    allPaths.add(staticNotFoundPage);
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
    for (const [id, extension] of photos) {
      const path = `media/${id}.${extension}`;
      await mkdir(join(assetRoot, "media"), { recursive: true });
      await copyFile(join(staging, id), join(assetRoot, path));
      written.push(path);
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

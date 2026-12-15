/**
 * Live acceptance for changing a photo while editing a page (issue #110).
 *
 * It runs the real dashboard, uploads a real photo through the real media
 * route, adds an image section to the page, and uses the "Change photo" action
 * to swap in the uploaded photo through the shared picker. It then checks that
 * the section stores the photo's media reference and that the exact draft
 * preview serves that photo through the authenticated media route. The
 * component test stubs `fetch`; this one does not, so it is the evidence that
 * the swap works end to end and rides the normal draft and preview flow.
 */
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { resolve } from "node:path";

import { chromium } from "playwright";

const repositoryRoot = resolve(import.meta.dirname, "..");

async function availablePort() {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.unref();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        server.close();
        reject(new Error("page_photo_port_unavailable"));
        return;
      }
      const { port } = address;
      server.close((error) => {
        if (error) reject(error);
        else resolvePort(port);
      });
    });
  });
}

async function waitForDashboard(origin, child, logs) {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(
        `page_photo_server_exited:${child.exitCode}\n${logs.join("")}`,
      );
    }
    try {
      const response = await fetch(`${origin}/dash`, { redirect: "manual" });
      if (response.status === 200) return;
    } catch {
      // Next has not bound the port yet.
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 250));
  }
  throw new Error(`page_photo_server_timeout\n${logs.join("")}`);
}

function stopServer(child) {
  if (child.exitCode !== null || child.pid === undefined) return;
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    child.kill("SIGTERM");
  }
}

/** A real PNG drawn in the page. */
async function drawPhoto(page, name, width, height) {
  return page.evaluate(
    async ([fileName, photoWidth, photoHeight]) => {
      const canvas = document.createElement("canvas");
      canvas.width = photoWidth;
      canvas.height = photoHeight;
      const context = canvas.getContext("2d");
      for (let column = 0; column < photoWidth; column += 24) {
        context.fillStyle = column % 48 === 0 ? "#2f6f4f" : "#f0e7dd";
        context.fillRect(column, 0, 24, photoHeight);
      }
      const blob = await new Promise((resolveBlob) => {
        canvas.toBlob(resolveBlob, "image/png");
      });
      const buffer = new Uint8Array(await blob.arrayBuffer());
      window.__foundryPhoto = { name: fileName, bytes: [...buffer] };
      return buffer.byteLength;
    },
    [name, width, height],
  );
}

async function main() {
  const port = await availablePort();
  const origin = `http://127.0.0.1:${port}`;
  const logs = [];
  const server = spawn(
    "npm",
    [
      "run",
      "dev",
      "--workspace",
      "@humber-foundry/reference-site",
      "--",
      "--hostname",
      "127.0.0.1",
      "--port",
      String(port),
    ],
    {
      cwd: repositoryRoot,
      detached: true,
      env: {
        ...process.env,
        // Start with no saved Turbopack dev cache (#404).
        FOUNDRY_BROWSER_TEST_DEV_CACHE: "off",
        FOUNDRY_PRIVATE_PREVIEW_ORIGIN: origin,
        NEXT_TELEMETRY_DISABLED: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const capture = (chunk) => {
    logs.push(String(chunk));
    while (logs.join("").length > 20_000) logs.shift();
  };
  server.stdout.on("data", capture);
  server.stderr.on("data", capture);

  let browser;
  try {
    await waitForDashboard(origin, server, logs);
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({
      viewport: { width: 1180, height: 900 },
    });
    const page = await context.newPage();

    // Start a workspace and land on the page editor.
    await page.goto(`${origin}/dash`);
    // The dashboard creates the draft workspace on the server, so Overview's
    // site card opens the page editor on the home page (#228).
    await page.getByRole("link", { name: "Edit site" }).click();
    await page.waitForURL(
      /\/dash\/pages\?workspace=workspace_[a-f0-9]{24}&page=/u,
    );
    const workspace = new URL(page.url()).searchParams.get("workspace");

    // Upload a real photo so the gallery has one to choose.
    await page.goto(`${origin}/dash/media?workspace=${workspace}`);
    await page.getByRole("heading", { name: "Photos", exact: true }).waitFor();
    await drawPhoto(page, "meadow.png", 1400, 1000);
    const uploaded = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === "/api/foundry-cms/media" &&
        response.status() === 201,
    );
    await page.setInputFiles(
      '.media-dropzone input[type="file"]',
      await page.evaluate(() => window.__foundryPhoto).then((photo) => ({
        name: photo.name,
        mimeType: "image/png",
        buffer: Buffer.from(photo.bytes),
      })),
    );
    const asset = await (await uploaded).json();
    if (typeof asset.assetId !== "string") {
      throw new Error("page_photo_upload_missing_asset");
    }

    // Return to the page editor and enter edit mode. Pages opens on the list
    // of every page, so open the home page from it first.
    await page.goto(`${origin}/dash/pages?workspace=${workspace}`);
    await page.locator(".dash-row-link").first().click();
    await page.waitForURL(/\/dash\/pages\?workspace=workspace_[a-f0-9]{24}&page=/u);

    // Record the full-width image section's photo in every saved revision.
    // Adding the section and choosing the photo are two ordinary page edits,
    // so each autosaves through the content-revision route on its own debounce.
    // Watching every save — rather than capturing one — lets the check wait for
    // the save that carries the chosen photo instead of racing the earlier
    // add-section save, which still holds the section's default image.
    const photoBandSaves = [];
    page.on("response", (response) => {
      if (
        response.request().method() !== "POST" ||
        new URL(response.url()).pathname !== "/api/foundry-cms/revisions" ||
        response.status() !== 201
      ) {
        return;
      }
      void response
        .json()
        .then((body) => {
          const section = (body.definition?.pages?.[0]?.sections ?? []).find(
            (candidate) => candidate.component === "photoBand",
          );
          if (section !== undefined) {
            photoBandSaves.push(section.props?.imageSrc ?? "(none)");
          }
        })
        .catch(() => undefined);
    });

    await page.getByRole("button", { name: "Edit" }).click();

    // Add a full-width image section. Adding it selects it, so its image shows
    // the in-canvas "Change photo" control at once.
    await page.locator("summary[aria-label='Add section']").click();
    await page.getByRole("button", { name: "Full-width image" }).click();

    // The photo is changed on the image itself, on the canvas — not through a
    // side-panel field, and never through a raw address to type.
    if ((await page.locator(".change-photo-field").count()) > 0) {
      throw new Error("page_photo_field_still_in_side_panel");
    }
    const canvas = page.frameLocator(".editor-canvas iframe");
    const canvasImage = canvas.locator(".canvas-image-field");
    await canvasImage.first().waitFor({ state: "visible" });
    // A page component's own visitor-facing fields are content, not an editor
    // control, so the contact form block's fields are left out of this count.
    const rawAddressInputs =
      "input[type=text]:not(.contact-form-input), input[type=url]:not(.contact-form-input)";
    if ((await canvas.locator(rawAddressInputs).count()) > 0) {
      throw new Error("page_photo_field_is_a_raw_address_input");
    }
    const changePhoto = canvas.getByRole("button", { name: "Change photo" });
    await changePhoto.first().waitFor({ state: "visible" });

    // Let the add-section autosave land before touching the photo. The
    // dashboard now creates the draft workspace while it renders, so this is
    // the first request this run makes to the revision route, and a
    // development server compiles that route before it answers. Waiting here
    // keeps that one-off compile out of the swap being measured below.
    for (let attempt = 0; photoBandSaves.length === 0 && attempt < 300; attempt += 1) {
      await page.waitForTimeout(100);
    }
    if (photoBandSaves.length === 0) {
      throw new Error("page_photo_add_section_never_saved");
    }

    // Open the shared picker — it opens in the editor's own document, a
    // full-screen dialog, not a box trapped inside the canvas — and choose the
    // uploaded photo.
    await changePhoto.first().click();
    const dialog = page.locator("dialog.media-picker");
    await dialog.waitFor({ state: "visible" });
    await dialog
      .locator(".media-gallery-tile", { hasText: "meadow.png" })
      .click();
    await page.getByRole("button", { name: "Use this photo" }).click();

    // The chosen photo shows on the canvas image at once, from the picker's own
    // thumbnail, so the owner sees the swap on the page immediately.
    await canvas
      .locator(".canvas-image-photo[src*='variant=thumbnail']")
      .first()
      .waitFor({ state: "visible" });

    // The swap is an ordinary page edit, so it saves through the normal
    // content-revision route — no separate media path. Wait for the save that
    // carries the chosen photo to land, which proves the swap persisted.
    const reference = `/api/media/${asset.assetId}`;
    const deadline = Date.now() + 30_000;
    while (!photoBandSaves.includes(reference)) {
      if (Date.now() > deadline) {
        throw new Error(
          `page_photo_reference_not_stored:${JSON.stringify(photoBandSaves)}`,
        );
      }
      await new Promise((settle) => setTimeout(settle, 200));
    }

    // Let the editor settle so the preview opens the saved swap, not an edit
    // still in flight: with nothing unsaved the button reads "Preview", not
    // "Preview last save".
    const previewButton = page.getByRole("button", { name: "Preview ↗" });
    await previewButton.waitFor({ state: "visible" });

    // Open the exact draft preview and confirm it serves the chosen photo
    // through the authenticated media route.
    // The photo band loads its photo lazily (ADR-0057), so the preview asks
    // for the photo only when the band is scrolled into view.
    const previewMedia = context.waitForEvent("page").then(async (preview) => {
      const responseReceived = preview.waitForResponse(
        (candidate) =>
          new URL(candidate.url()).pathname === "/api/foundry-cms/media" &&
          new URL(candidate.url()).searchParams.get("assetId") ===
            asset.assetId,
      );
      await preview
        .locator(`img[src*="assetId=${asset.assetId}"]`)
        .first()
        .scrollIntoViewIfNeeded();
      return { preview, response: await responseReceived };
    });
    await previewButton.click();
    const { preview, response } = await previewMedia;
    if (response.status() !== 200) {
      throw new Error(
        `page_photo_preview_media_status:${response.status()}:${await response.text()}`,
      );
    }
    const previewImage = preview.locator(
      `img[src*="assetId=${asset.assetId}"]`,
    );
    await previewImage.first().waitFor({ state: "visible" });

    // Photos names where each photo is used, page and place together, even
    // when it was placed through an image field rather than a named
    // occurrence place. See issue #232.
    await page.goto(`${origin}/dash/media?workspace=${workspace}`);
    await page.getByRole("heading", { name: "Photos", exact: true }).waitFor();
    const usedTile = page.locator(
      "section.media-library .media-gallery-tile",
      { hasText: "meadow.png" },
    );
    const usedOn = "Used on: Foundry Reference — Full-width image";
    await usedTile
      .locator(".media-gallery-badge", { hasText: usedOn })
      .first()
      .waitFor();

    // A photo the site uses cannot be deleted, and the refusal names the
    // place that uses it.
    await usedTile.click();
    await page
      .getByRole("button", { name: "Delete selected photo" })
      .click();
    await page
      .getByText("Foundry Reference — Full-width image")
      .first()
      .waitFor();
    const refusal = await page.locator("[role='status']").textContent();
    if (!refusal.includes("This photo cannot be deleted.")) {
      throw new Error(`page_photo_delete_not_refused:${refusal}`);
    }
    if (!refusal.includes("Foundry Reference — Full-width image")) {
      throw new Error(`page_photo_refusal_missing_place:${refusal}`);
    }
    await usedTile.waitFor({ state: "visible" });

    process.stdout.write(
      `Page photo change browser acceptance passed at ${origin}: ` +
        `added a full-width image section, changed its photo on the canvas ` +
        `through the shared picker, stored /api/media/${asset.assetId} in the ` +
        `draft, served that photo in the exact preview through the ` +
        `authenticated media route, named its use in Photos, and refused ` +
        `to delete it.\n`,
    );
  } finally {
    await browser?.close();
    stopServer(server);
  }
}

main().catch((error) => {
  process.stderr.write(
    `${error instanceof Error ? error.stack : String(error)}\n`,
  );
  process.exitCode = 1;
});

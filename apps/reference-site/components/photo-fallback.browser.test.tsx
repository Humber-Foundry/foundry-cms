import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { photoFallbackScript } from "@/src/photo-fallback";

/** A real image the browser can load, at an address with no comma. */
async function workingImageUrl(): Promise<string> {
  const canvas = document.createElement("canvas");
  canvas.width = 4;
  canvas.height = 2;
  canvas.getContext("2d")!.fillRect(0, 0, 4, 2);
  const blob = await new Promise<Blob>((resolve) => canvas.toBlob((made) => resolve(made!), "image/png"));
  return URL.createObjectURL(blob);
}

/** A page photo as the static copy step writes it. */
function picture(copy: string, original: string): HTMLImageElement {
  const holder = document.createElement("div");
  holder.innerHTML =
    `<picture style="display:contents"><source srcset="${copy} 480w" sizes="100vw" type="image/webp">` +
    `<img src="${original}" alt="" decoding="async" width="4" height="2"></picture>`;
  document.body.append(holder);
  return holder.querySelector("img")!;
}

function settled(image: HTMLImageElement, events: number): Promise<void> {
  return new Promise((resolve) => {
    let seen = 0;
    const count = () => {
      seen += 1;
      if (seen >= events) resolve();
    };
    image.addEventListener("load", count);
    image.addEventListener("error", count);
  });
}

describe("the photo fallback script", () => {
  beforeAll(() => {
    // The pages run the script before any photo, as an inline script.
    const script = document.createElement("script");
    script.textContent = photoFallbackScript;
    document.head.append(script);
  });

  afterEach(() => {
    document.body.replaceChildren();
  });

  it("loads the original when the chosen copy is missing", async () => {
    const original = await workingImageUrl();
    const image = picture("/photo-fallback-missing-copy-275.webp", original);

    await settled(image, 2);

    expect(image.currentSrc).toBe(original);
    expect(image.naturalWidth).toBe(4);
    expect(image.hasAttribute("data-photo-fallback")).toBe(true);
    expect(image.parentElement!.querySelector("source")!.getAttribute("srcset")).toBe(original);
  });

  it("tries the original only once when it is missing too", async () => {
    const image = picture("/photo-fallback-missing-copy-275.webp", "/photo-fallback-missing-original-275.jpg");
    let errors = 0;
    image.addEventListener("error", () => { errors += 1; });

    await settled(image, 2);
    await new Promise((resolve) => setTimeout(resolve, 1500));

    expect(errors).toBe(2);
    expect(image.naturalWidth).toBe(0);
    expect(image.parentElement!.querySelector("source")!.getAttribute("srcset"))
      .toBe("/photo-fallback-missing-original-275.jpg");
  });

  it("leaves a photo whose copy loads alone", async () => {
    const copy = await workingImageUrl();
    const image = picture(copy, "/photo-fallback-unused-original-275.jpg");

    await settled(image, 1);

    expect(image.currentSrc).toBe(copy);
    expect(image.hasAttribute("data-photo-fallback")).toBe(false);
  });
});

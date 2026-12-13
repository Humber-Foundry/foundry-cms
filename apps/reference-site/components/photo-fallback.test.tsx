import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { photoFallbackScript } from "@/src/photo-fallback";

import { PhotoFallback } from "./photo-fallback";

describe("PhotoFallback", () => {
  it("writes the fallback script into the page once, unchanged", () => {
    expect(renderToStaticMarkup(<PhotoFallback />)).toBe(`<script>${photoFallbackScript}</script>`);
  });
});

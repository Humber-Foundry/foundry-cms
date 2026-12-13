import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { pageViewBeaconScript } from "@/src/page-view-beacon";

import { PageViewBeacon } from "./page-view-beacon";

describe("PageViewBeacon", () => {
  it("writes the beacon script into the page once, unchanged", () => {
    const html = renderToStaticMarkup(<PageViewBeacon />);

    expect(html).toBe(`<script>${pageViewBeaconScript}</script>`);
  });
});

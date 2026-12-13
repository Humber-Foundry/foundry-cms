import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { SitePhoto } from "./site-photo";

describe("SitePhoto", () => {
  it("draws a published gallery photo as a picture the static copy step fills in", () => {
    const markup = renderToStaticMarkup(
      <SitePhoto
        src="/api/media/asset_story"
        alt="The workshop"
        delivery="published"
        sizes="(max-width: 760px) 100vw, 50vw"
      />,
    );
    expect(markup).toBe(
      '<picture style="display:contents">' +
        '<source srcSet="/api/media/asset_story" sizes="(max-width: 760px) 100vw, 50vw"/>' +
        '<img src="/api/media/asset_story" alt="The workshop" loading="lazy" decoding="async"/>' +
        "</picture>",
    );
  });

  it("loads a photo at once only when it is asked to", () => {
    const markup = renderToStaticMarkup(
      <SitePhoto src="/api/media/asset_hero" alt="" delivery="published" sizes="100vw" loading="eager" />,
    );
    expect(markup).not.toContain("loading=");
    expect(markup).toContain('decoding="async"');
  });

  it("draws a plain image for a draft preview, which reads the private route", () => {
    const markup = renderToStaticMarkup(
      <SitePhoto
        src="/api/media/asset_story"
        alt=""
        delivery="authenticated"
        accessToken="token_1"
        sizes="100vw"
      />,
    );
    expect(markup).toBe(
      '<img src="/api/foundry-cms/media?assetId=asset_story&amp;accessToken=token_1" alt="" loading="lazy" decoding="async"/>',
    );
  });

  it("draws a bundled image or an outside address as a plain image", () => {
    for (const src of ["/foundry-workshop.svg", "https://images.example.org/a.jpg"]) {
      const markup = renderToStaticMarkup(
        <SitePhoto src={src} alt="" delivery="published" sizes="100vw" width={1067} height={1600} />,
      );
      expect(markup).toBe(
        `<img src="${src}" alt="" loading="lazy" decoding="async" width="1067" height="1600"/>`,
      );
    }
  });

  it("passes the class and style to the image", () => {
    const markup = renderToStaticMarkup(
      <SitePhoto
        src="/api/media/asset_card"
        alt=""
        delivery="published"
        sizes="33vw"
        className="post-card-thumbnail"
        style={{ width: "200%" }}
      />,
    );
    expect(markup).toContain('<img class="post-card-thumbnail" style="width:200%" src="/api/media/asset_card"');
  });
});

import { describe, expect, it } from "vitest";

import { pageViewBeaconPath, pageViewBeaconScript } from "./page-view-beacon";

type SentBeacon = Readonly<{ url: string; body: unknown }>;

/**
 * Runs the inline script the way a browser runs it once, with a stand-in for
 * the three browser objects it reads.
 */
function runScript({
  pathname = "/about",
  referrer = "",
  sendBeacon,
}: {
  pathname?: string;
  referrer?: string;
  sendBeacon?: (url: string, body: string) => boolean;
}) {
  const sent: SentBeacon[] = [];
  const navigator =
    sendBeacon === undefined
      ? {
          sendBeacon(url: string, body: string) {
            sent.push({ url, body: JSON.parse(body) });
            return true;
          },
        }
      : { sendBeacon };
  const run = new Function(
    "navigator",
    "location",
    "document",
    pageViewBeaconScript,
  );
  run(navigator, { pathname }, { referrer });
  return sent;
}

describe("the page-view beacon script", () => {
  it("sends one beacon to the same-origin beacon route", () => {
    const sent = runScript({ pathname: "/about" });

    expect(sent).toEqual([
      { url: pageViewBeaconPath, body: { path: "/about", referrerHost: "" } },
    ]);
  });

  it("sends only the referring host, never its address or query string", () => {
    const sent = runScript({
      pathname: "/",
      referrer: "https://Partner.Example.com/profile/someone?email=a@b.example",
    });

    expect(sent).toEqual([
      {
        url: pageViewBeaconPath,
        body: { path: "/", referrerHost: "partner.example.com" },
      },
    ]);
  });

  it("sends an empty host when the referrer cannot be read", () => {
    const sent = runScript({ referrer: "not an address" });

    expect(sent[0]?.body).toEqual({ path: "/about", referrerHost: "" });
  });

  it("does nothing, and throws nothing, in a browser with no beacon", () => {
    expect(() =>
      new Function("navigator", "location", "document", pageViewBeaconScript)(
        {},
        { pathname: "/about" },
        { referrer: "" },
      ),
    ).not.toThrow();
  });

  it("throws nothing when the browser refuses the beacon", () => {
    expect(() =>
      runScript({
        sendBeacon() {
          throw new TypeError("refused");
        },
      }),
    ).not.toThrow();
  });

  it("reads no cookie and stores nothing in the browser", () => {
    expect(pageViewBeaconScript).not.toMatch(
      /cookie|localStorage|sessionStorage|indexedDB/u,
    );
  });

  it("is a route below /api/, which the Worker serves", () => {
    expect(pageViewBeaconPath.startsWith("/api/")).toBe(true);
  });
});

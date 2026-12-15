import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import {
  LanguageSettingsControls,
  type LanguageRow,
} from "./language-settings-controls";

/**
 * Settings' language controls (#376), driven the way an owner drives them.
 *
 * Each request here is answered with a refusal, because a saved change
 * reloads the page, and a reload would end the test. The refusal still shows
 * which request the control sent.
 */

const english: LanguageRow = {
  tag: "en",
  name: "English",
  isDefault: true,
  translationCount: 0,
};
const french: LanguageRow = {
  tag: "fr",
  name: "French",
  isDefault: false,
  translationCount: 2,
};
const offered = [
  { tag: "en", name: "English" },
  { tag: "fr", name: "French" },
];
const confirmLines = [
  "/ will show a list of the languages. The home page moves to /en/.",
  "/about-us will show “page not found”. It moves to /en/about-us.",
  "Blog addresses, such as /blog, do not change.",
];

const mounted: Array<{ host: HTMLElement; root: ReturnType<typeof createRoot> }> =
  [];

function mount(
  languages: ReadonlyArray<LanguageRow>,
  options: { defaultLock?: string | null } = {},
) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  flushSync(() => {
    root.render(
      createElement(LanguageSettingsControls, {
        languages,
        offered,
        defaultLock: options.defaultLock ?? null,
        addressMode: "single",
        addressModeLines: confirmLines,
        workspaceId: "workspace_languages_test",
        schemaVersion: "1.8.0",
        baseRevision: 3,
        csrfToken: "csrf-languages-test",
      }),
    );
  });
  mounted.push({ host, root });
  return host;
}

const sent: Array<Record<string, unknown>> = [];
const restoreFetch: Array<() => void> = [];

/** Answer every request with one refusal, and keep each request body. */
function refuseWith(status: number, body: unknown) {
  const original = globalThis.fetch;
  globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
    sent.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  restoreFetch.push(() => {
    globalThis.fetch = original;
  });
}

/** Fail every request the way a dropped network does. */
function failNetwork() {
  const original = globalThis.fetch;
  globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
    sent.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    throw new TypeError("network_down");
  }) as typeof fetch;
  restoreFetch.push(() => {
    globalThis.fetch = original;
  });
}

afterEach(() => {
  for (const { host, root } of mounted.splice(0)) {
    flushSync(() => root.unmount());
    host.remove();
  }
  for (const restore of restoreFetch.splice(0)) restore();
  sent.splice(0);
});

function button(host: HTMLElement, name: string): HTMLButtonElement {
  const found = [...host.querySelectorAll("button")].find(
    (candidate) => (candidate.textContent ?? "").trim() === name,
  );
  if (found === undefined) throw new Error(`no_button_named:${name}`);
  return found;
}

function status(host: HTMLElement) {
  return host.querySelector('[role="status"]')?.textContent ?? "";
}

async function until(check: () => boolean) {
  const deadline = performance.now() + 2_000;
  while (!check()) {
    if (performance.now() > deadline) throw new Error("condition_not_met");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe("Settings language controls", () => {
  it("adds French with the change the revisions route expects", async () => {
    refuseWith(409, { error: "revision_conflict", currentRevision: 4 });
    const host = mount([english]);

    flushSync(() => button(host, "Add language").click());
    await until(() => sent.length === 1);

    expect(sent[0]).toEqual({
      operation: "change_language_settings",
      workspaceId: "workspace_languages_test",
      schemaVersion: "1.8.0",
      baseRevision: 3,
      change: { kind: "add_language", language: "fr" },
    });
    await until(() => status(host) !== "");
    expect(status(host)).toBe(
      "This draft changed somewhere else — maybe in another tab. Reload this page before trying again.",
    );
  });

  it("shows the server's sentence when a removal is refused", async () => {
    const refusal =
      "French has 2 translated texts, so it was not removed. Removing French would delete them. Take out each French text first, then remove French.";
    refuseWith(422, {
      error: "validation_failed",
      fields: { languages: refusal },
      reason: "language_has_translations",
    });
    const host = mount([english, french]);

    expect(host.textContent).toContain("2 translated texts");
    flushSync(() => button(host, "Remove French").click());
    await until(() => status(host) !== "");

    expect(sent[0]?.change).toEqual({ kind: "remove_language", language: "fr" });
    expect(status(host)).toBe(refusal);
  });

  it("locks the default language and says why", () => {
    const lock =
      "The default language cannot change, because the site has 2 translated texts. The default language holds the text every translation was written from.";
    const host = mount([english, french], { defaultLock: lock });

    expect(button(host, "Change default language").disabled).toBe(true);
    const select = host.querySelector<HTMLSelectElement>(
      'select[aria-describedby="default-language-lock"]',
    )!;
    expect(select.disabled).toBe(true);
    expect(host.querySelector("#default-language-lock")?.textContent).toBe(lock);
  });

  it("names this site's addresses before language addresses turn on, and Cancel sends nothing", async () => {
    refuseWith(409, { error: "revision_conflict", currentRevision: 4 });
    const host = mount([english, french]);

    flushSync(() => button(host, "Turn on language addresses").click());
    const dialog = host.querySelector<HTMLDialogElement>(".language-settings-dialog")!;
    expect(dialog.open).toBe(true);
    expect(
      [...dialog.querySelectorAll("li")].map((item) => item.textContent),
    ).toEqual(confirmLines);
    expect(dialog.textContent).toContain(
      "This is saved in your draft. Visitors see it only after you publish the draft.",
    );

    flushSync(() => button(dialog, "Cancel").click());
    expect(dialog.open).toBe(false);
    expect(sent).toEqual([]);

    flushSync(() => button(host, "Turn on language addresses").click());
    flushSync(() =>
      button(dialog, "Turn on language addresses").click(),
    );
    await until(() => sent.length === 1);
    expect(sent[0]?.change).toEqual({
      kind: "set_address_mode",
      addressMode: "prefixed",
    });
  });

  it("sends a new change after an unknown result, not the earlier one", async () => {
    failNetwork();
    const host = mount([english, { ...french, translationCount: 0 }]);

    flushSync(() => button(host, "Remove French").click());
    await until(() => status(host).startsWith("The result is not yet known."));
    flushSync(() => button(host, "Turn on language addresses").click());
    const dialog = host.querySelector<HTMLDialogElement>(".language-settings-dialog")!;
    flushSync(() => button(dialog, "Turn on language addresses").click());
    await until(() => sent.length === 2);

    expect(sent.map(({ change }) => change)).toEqual([
      { kind: "remove_language", language: "fr" },
      { kind: "set_address_mode", addressMode: "prefixed" },
    ]);
  });

  it("keeps a one-language site's own language as a choice when it is not offered", () => {
    const host = mount([{ ...english, tag: "de", name: "German" }]);
    const defaultForm = button(host, "Change default language").closest("form")!;
    const defaultSelect = defaultForm.querySelector<HTMLSelectElement>("select")!;

    expect([...defaultSelect.options].map((option) => option.value)).toEqual([
      "de",
      "en",
      "fr",
    ]);
    expect(defaultSelect.value).toBe("de");
  });

  it("resends the same request when the owner retries the same change", async () => {
    const keys: string[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      keys.push(new Headers(init?.headers).get("idempotency-key") ?? "");
      throw new TypeError("network_down");
    }) as typeof fetch;
    restoreFetch.push(() => {
      globalThis.fetch = original;
    });
    const host = mount([english, { ...french, translationCount: 0 }]);

    flushSync(() => button(host, "Remove French").click());
    await until(() => keys.length === 1 && status(host) !== "");
    flushSync(() => button(host, "Remove French").click());
    await until(() => keys.length === 2);

    expect(keys[1]).toBe(keys[0]);
  });

  it("lets a one-language site choose another language as its one language", async () => {
    refuseWith(409, { error: "revision_conflict", currentRevision: 4 });
    const host = mount([english]);
    const defaultForm = button(host, "Change default language").closest("form")!;
    const defaultSelect = defaultForm.querySelector<HTMLSelectElement>("select")!;

    expect([...defaultSelect.options].map((option) => option.value)).toEqual([
      "en",
      "fr",
    ]);
    expect(host.textContent).toContain(
      "A new default language changes the language of all its text. It does not translate the text.",
    );
    expect(defaultSelect.disabled).toBe(false);
    flushSync(() => {
      defaultSelect.value = "fr";
    });
    flushSync(() => button(host, "Change default language").click());
    await until(() => sent.length === 1);

    expect(sent[0]?.change).toEqual({
      kind: "set_default_language",
      language: "fr",
    });
  });
});

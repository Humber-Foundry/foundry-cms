import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";

import { ContentEditor } from "./content-editor";
import { clearContentEditorOutbox } from "../src/content-editor-outbox";
import { installedSiteDefinition } from "../foundry/site-definition";
import { waitForSavesInFlight } from "../src/test-support/wait-for-saves-in-flight";

/**
 * Issue #386 in a real browser. A site whose first normal build has not
 * finished has no release marker, so the publications route refuses a
 * publish with `release_marker_unavailable`. The owner sees plain words that
 * say what to do. The code is behind the closed "Technical details"
 * disclosure (ADR-0046 section 2).
 */

const workspaceId = "workspace_browser_first_build";

function revision() {
  return {
    workspaceId,
    revision: 4,
    definition: installedSiteDefinition,
    inputs: {
      contentHash: "browser-content-hash",
      schemaVersion: installedSiteDefinition.schemaVersion,
      rendererVersion: "renderer-browser",
      productionBase: "published-browser",
    },
    createdAt: "2026-07-27T00:00:00.000Z",
    createdBy: "membership-browser",
  } as never;
}

async function waitFor(check: () => boolean) {
  for (let index = 0; index < 200 && !check(); index += 1) {
    await new Promise((resolve) => window.setTimeout(resolve, 10));
  }
  return check();
}

function button(host: HTMLElement, text: string) {
  return Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find(
    (candidate) => candidate.textContent === text,
  );
}

describe("publishing before the site's first build (#386)", () => {
  const mounted: Array<ReturnType<typeof createRoot>> = [];

  afterEach(async () => {
    try {
      for (const root of mounted.splice(0)) {
        flushSync(() => root.unmount());
      }
      await waitForSavesInFlight();
    } finally {
      vi.unstubAllGlobals();
      document.body.replaceChildren();
    }
  });

  /**
   * Mounts the editor, opens the preview and clicks "Publish now". The
   * publications route answers each publish with `publishAnswer`.
   */
  async function previewAndPublish(publishAnswer: () => Response) {
    await clearContentEditorOutbox(workspaceId);
    const publishes: Array<{ idempotencyKey: string | null }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("/api/foundry-cms/publications?")) {
          return Response.json({ publication: null });
        }
        const body =
          typeof init?.body === "string"
            ? (JSON.parse(init.body) as Record<string, unknown>)
            : {};
        if (
          url.endsWith("/api/foundry-cms/revisions") &&
          body.operation === "open_preview"
        ) {
          return Response.json({ previewUrl: "/preview/exact-revision" });
        }
        if (url.endsWith("/api/foundry-cms/publications")) {
          if (body.operation === "approve") {
            return Response.json(
              { approval: { id: `approval_${"a".repeat(32)}` } },
              { status: 201 },
            );
          }
          if (body.operation === "publish") {
            publishes.push({
              idempotencyKey: new Headers(init?.headers).get(
                "idempotency-key",
              ),
            });
            return publishAnswer();
          }
        }
        return new Promise<Response>(() => undefined);
      }),
    );
    vi.stubGlobal(
      "open",
      vi.fn().mockReturnValue({
        opener: null,
        location: { href: "" },
        close: vi.fn(),
      }),
    );
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    mounted.push(root);
    flushSync(() => {
      root.render(
        createElement(ContentEditor, {
          csrfToken: "csrf-browser-test",
          initialRevision: revision(),
          initialPreviewUrl: "/preview/browser",
          activeWorkspaceUrl: "/dash?workspace=first-build",
        }),
      );
    });

    await userEvent.click(button(host, "Preview ↗")!);
    expect(
      await waitFor(() =>
        host.textContent?.includes("Previewed. Ready to publish.") ?? false,
      ),
    ).toBe(true);
    await userEvent.click(
      host.querySelector<HTMLElement>(".publish-menu > summary")!,
    );
    const publish = button(host, "Publish now")!;
    expect(await waitFor(() => !publish.disabled)).toBe(true);
    await userEvent.click(publish);
    return { host, publish, publishes };

  }

  it("tells the owner to wait for the next normal build, with the code behind Technical details", async () => {
    const { host, publishes } = await previewAndPublish(() =>
      Response.json({ error: "release_marker_unavailable" }, { status: 409 }),
    );

    const message =
      "This site's current build is not ready for publishing yet. Publishing will work after the next normal build finishes.";
    expect(
      await waitFor(() =>
        Array.from(host.querySelectorAll(".editor-message")).some(
          (note) => note.textContent === message,
        ),
      ),
    ).toBe(true);
    expect(publishes).toHaveLength(1);
    // No technical names in the words the owner reads first.
    const status = Array.from(
      host.querySelectorAll<HTMLElement>(".editor-message"),
    ).find((note) => note.textContent === message)!;
    expect(status.textContent).not.toMatch(/release|marker|_|503|409/iu);

    // The code is behind a closed "Technical details" disclosure.
    const details = status.parentElement!.querySelector("details");
    expect(details).not.toBeNull();
    expect(details!.open).toBe(false);
    expect(details!.querySelector("summary")?.textContent).toBe(
      "Technical details",
    );
    expect(details!.textContent).toContain("release_marker_unavailable");
  });

  it("keeps the same publish attempt after an answer that can be retried, such as a 503 after the claim", async () => {
    // The route answers a release check that fails after the claim with the
    // resumable path, not the refusal. The editor keeps its pending attempt,
    // so the next click sends the same idempotency key.
    const { host, publish, publishes } = await previewAndPublish(() =>
      Response.json({ error: "temporarily_unavailable" }, { status: 503 }),
    );
    expect(await waitFor(() => publishes.length === 1)).toBe(true);
    expect(await waitFor(() => !publish.disabled)).toBe(true);
    expect(host.querySelector(".connection-status-details")).toBeNull();
    expect(host.textContent).not.toContain("not ready for publishing");

    await userEvent.click(publish);

    expect(await waitFor(() => publishes.length === 2)).toBe(true);
    expect(publishes[0]!.idempotencyKey).toMatch(/\S/u);
    expect(publishes[1]!.idempotencyKey).toBe(publishes[0]!.idempotencyKey);
  });
});

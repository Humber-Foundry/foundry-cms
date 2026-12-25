import { afterEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import "../app/globals.css";
import "../app/dash/dashboard.css";
import "@puckeditor/core/no-external.css";

import { clearContentEditorOutbox } from "../src/content-editor-outbox";
import { installedSiteDefinition } from "../foundry/site-definition";
import {
  editButton,
  fakeRevisionsRoute,
  mount,
  unmountAll,
  waitFor,
} from "../src/test-support/page-field-harness";

/**
 * Issue #565 in a real browser: on a phone, in Edit mode, the page canvas is
 * as wide as the screen. Before the fix, the frame and the canvas iframe ran
 * from -16 to 406 on a 390 px screen, so 16 px of the page were cut off at
 * each edge.
 */

afterEach(async () => {
  try {
    await unmountAll();
  } finally {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }
});

describe("the page canvas on a phone (#565)", () => {
  it("runs from the left edge of the screen to the right edge, and no further", async () => {
    await page.viewport(390, 844);
    const workspaceId = "workspace_phone_frame_width";
    await clearContentEditorOutbox(workspaceId);
    fakeRevisionsRoute(installedSiteDefinition);
    const editor = mount(workspaceId, installedSiteDefinition, "en");
    // At 390×844 the Edit button is outside the viewport, so a real click
    // cannot reach it. The script clicks it, as the other phone tests do.
    const edit = editButton(editor.host);
    expect(edit, "the Edit button").toBeDefined();
    edit!.click();
    await waitFor(
      () => editor.host.querySelector("iframe")?.contentDocument != null,
      "the canvas",
    );

    const frame = editor.host.querySelector<HTMLElement>(".puck-editor-frame");
    const canvas = frame?.querySelector("iframe");
    expect(frame, "the canvas frame").not.toBeNull();
    expect(canvas, "the canvas iframe").not.toBeNull();
    const frameBox = frame!.getBoundingClientRect();
    const canvasBox = canvas!.getBoundingClientRect();

    expect(Math.round(frameBox.left), "the frame's left is 0").toBe(0);
    expect(Math.round(frameBox.right), "the frame's right is 390").toBe(390);
    expect(Math.round(canvasBox.left), "the canvas iframe's left is 0").toBe(0);
    expect(Math.round(canvasBox.right), "the canvas iframe's right is 390").toBe(390);
  });
});

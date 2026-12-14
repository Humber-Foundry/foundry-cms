/// <reference types="@vitest/browser-playwright" />
import type { BrowserCommand } from "vitest/node";

/**
 * Drag one element onto the lower half of another with the real Playwright
 * mouse, in small steps.
 *
 * The editor's sortable lists (Puck, through dnd-kit) start a drag on a
 * pointer press and follow the pointer moves after it. One jump from the
 * source to the target, as `userEvent.dragAndDrop` makes, does not move an
 * item. `selector` names the draggable handles in the test frame, and the two
 * numbers are positions in that list.
 */
export const dragByMouse: BrowserCommand<
  [selector: string, fromIndex: number, toIndex: number]
> = async (context, selector, fromIndex, toIndex) => {
  if (context.provider.name !== "playwright") {
    throw new Error("drag_by_mouse_needs_playwright");
  }
  const frame = await context.frame();
  // The mouse reaches only what is on screen, so both elements are scrolled
  // into view before they are measured.
  await frame.locator(selector).nth(toIndex).scrollIntoViewIfNeeded();
  await frame.locator(selector).nth(fromIndex).scrollIntoViewIfNeeded();
  const source = await frame.locator(selector).nth(fromIndex).boundingBox();
  const target = await frame.locator(selector).nth(toIndex).boundingBox();
  if (source === null || target === null) {
    throw new Error("drag_by_mouse_element_not_visible");
  }
  const { mouse } = context.page;
  const pause = (milliseconds: number) =>
    context.page.waitForTimeout(milliseconds);
  const startX = source.x + source.width / 2;
  const startY = source.y + source.height / 2;
  await mouse.move(startX, startY);
  await mouse.down();
  // dnd-kit can wait for a short press before a drag starts.
  await pause(300);
  await mouse.move(startX, startY + 8, { steps: 4 });
  await mouse.move(
    target.x + target.width / 2,
    target.y + (target.height * 3) / 4,
    { steps: 20 },
  );
  await pause(200);
  await mouse.up();
};

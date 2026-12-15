import { vi } from "vitest";

/**
 * Loads a second, separate copy of `@humber-foundry/application`.
 *
 * In development, Next builds the page graph and the route-handler graph as
 * separate module copies, and the development stores on `globalThis` throw
 * the error classes of whichever copy made them first (#409). A test uses
 * this copy's error classes to throw an error the route did not import.
 *
 * Call it inside a test, after the module under test is imported. Modules
 * already imported keep their own copy.
 */
export async function loadSecondApplicationCopy() {
  vi.resetModules();
  return import("@humber-foundry/application");
}

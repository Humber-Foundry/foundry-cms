/// <reference types="@vitest/browser-playwright" />
import type { BrowserCommand } from "vitest/node";

import { formatDashboardMoment } from "../dashboard-time";

/**
 * Format a stored instant the way the server does, in the Node process that
 * runs the browser tests.
 *
 * Node and the test browser each carry their own copy of the time zone
 * database, and the copies can disagree about a zone's rules (#390). A browser
 * test that needs the server's text for a time gets it from here, so the
 * expected value comes from the server's own runtime and not from the
 * browser's.
 */
export const serverDashboardMoment: BrowserCommand<
  [value: string, timeZone: string]
> = async (_context, value, timeZone) =>
  formatDashboardMoment(value, timeZone);

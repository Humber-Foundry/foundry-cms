import { afterEach, beforeEach } from "vitest";

import { clearBrowserStorage } from "./browser-storage";

// Runs around every browser test (vitest.browser.config.ts `setupFiles`).
// Vitest runs after-each hooks in "stack" order, so this hook runs after the
// test file's own hooks have unmounted its editors. See
// browser-storage.ts.
beforeEach(clearBrowserStorage);
afterEach(clearBrowserStorage);

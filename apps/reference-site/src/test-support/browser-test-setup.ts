import { afterEach, beforeEach } from "vitest";

import { clearBrowserStorage } from "./browser-storage";
import { markTestBody } from "./wait-for";

// Runs around every browser test (vitest.browser.config.ts `setupFiles`).
// Vitest runs after-each hooks in "stack" order, so this hook runs after the
// test file's own hooks have unmounted its editors. See
// browser-storage.ts.
beforeEach(clearBrowserStorage);
afterEach(clearBrowserStorage);

// Lets `waitFor` measure each test's budget from the start of its body
// (#509). See wait-for.ts.
beforeEach(markTestBody);

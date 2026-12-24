import { useSyncExternalStore } from "react";

/**
 * The width at which the editor takes its phone layout. It must match the
 * `@media (max-width: 760px)` blocks in app/dash/dashboard.css that close a
 * field group (`.editor-group:has(.editor-group-toggle) .editor-group-fields`)
 * and make the side panel a sheet (`.editor-stage .editor-side`).
 */
export const phoneScreen = "(max-width: 760px)";

/** Whether the window matches `query` now. It follows each change. */
export function useScreenMatches(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const list = window.matchMedia(query);
      list.addEventListener("change", onChange);
      return () => list.removeEventListener("change", onChange);
    },
    () => window.matchMedia(query).matches,
    () => false,
  );
}

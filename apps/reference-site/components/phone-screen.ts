import { useSyncExternalStore } from "react";

/**
 * The width at which the editor takes its phone layout. It must match the
 * `@media (max-width: 760px)` block in app/dash/dashboard.css that makes the
 * side panel a sheet (`.editor-stage .editor-side`), which is off screen
 * while it is closed.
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

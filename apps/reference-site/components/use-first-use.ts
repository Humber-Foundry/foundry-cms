"use client";

import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";

/**
 * Calls `onFirstUse` one time, when a visitor starts to use a public form.
 *
 * A visitor starts to use a form at the first of these:
 *
 * - focus moves into the form;
 * - the visitor types into the form;
 * - the visitor scrolls, and the form is then in view.
 *
 * A page load alone is not a use. A form that is already in view when the
 * page loads waits for a focus, an input or a scroll. So a page view with no
 * form use makes no status request to the Worker. See ADR-0001 and ADR-0031.
 *
 * Put `ref`, `onFocus` and `onInput` on the element that holds the whole form.
 * When `enabled` is false, nothing is called.
 */
export function useFirstUse<Element extends HTMLElement>(
  enabled: boolean,
  onFirstUse: () => void,
) {
  const element = useRef<Element | null>(null);
  const used = useRef(false);
  const callback = useRef(onFirstUse);

  useEffect(() => {
    callback.current = onFirstUse;
  }, [onFirstUse]);

  const start = useCallback(() => {
    if (!enabled || used.current) return;
    used.current = true;
    callback.current();
  }, [enabled]);

  useEffect(() => {
    const target = element.current;
    if (
      !enabled ||
      target === null ||
      typeof IntersectionObserver === "undefined"
    ) {
      return;
    }
    let observer: IntersectionObserver | undefined;
    // The observer starts only after the first scroll. An observer reports at
    // once whether the form is in view, and a form in view at page load is
    // not yet in use.
    const watch = () => {
      document.removeEventListener("scroll", watch, true);
      if (used.current) return;
      observer = new IntersectionObserver((entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          observer?.disconnect();
          start();
        }
      });
      observer.observe(target);
    };
    // A capture listener on the document also hears the scroll of a box
    // inside the page, because a scroll event does not bubble.
    document.addEventListener("scroll", watch, { capture: true, passive: true });
    return () => {
      document.removeEventListener("scroll", watch, true);
      observer?.disconnect();
    };
  }, [enabled, start]);

  return { ref: element, onFocus: start, onInput: start };
}

const noSubscription = () => () => {};

/**
 * False in the server HTML and while React hydrates the page, then true.
 *
 * A public form keeps its fields disabled until this is true. Text typed into
 * a field before hydration is not in React's state, so the form would send
 * empty fields.
 */
export function useHydrated() {
  return useSyncExternalStore(
    noSubscription,
    () => true,
    () => false,
  );
}

"use client";

import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";

/**
 * Calls `onFirstUse` one time, when a visitor starts to use a public form.
 *
 * A visitor starts to use a form at the first of these:
 *
 * - focus moves into the form;
 * - the visitor types into the form;
 * - the visitor scrolls (wheel, touch, pointer or key), and the form is then
 *   in view.
 *
 * A page load alone is not a use. A form that is already in view when the
 * page loads waits for a focus, an input or a scroll. A scroll counts only
 * after a visitor input that can scroll the page: a wheel turn, a touch, a
 * pointer press or a key press. The browser also scrolls with no visitor
 * input, for example to a `#fragment` in the address or back to the old
 * position on a reload. That scroll does not count. So a page view with no
 * form use makes no status request to the Worker. See ADR-0001 and ADR-0031.
 *
 * Put `ref`, `onFocus` and `onInput` on the element that holds the whole form.
 * When `enabled` is false, nothing is called.
 *
 * `onFirstUse` gets a signal that is aborted when the form is removed from the
 * page. Pass it to `fetch`, and set no state after it is aborted.
 */
export function useFirstUse<Target extends HTMLElement>(
  enabled: boolean,
  onFirstUse: (signal: AbortSignal) => void,
) {
  const element = useRef<Target | null>(null);
  const used = useRef(false);
  const callback = useRef(onFirstUse);
  const removal = useRef<AbortController | null>(null);

  useEffect(() => {
    callback.current = onFirstUse;
  }, [onFirstUse]);

  useEffect(() => {
    const controller = new AbortController();
    removal.current = controller;
    return () => controller.abort();
  }, []);

  const start = useCallback(() => {
    const controller = removal.current;
    if (!enabled || used.current || controller === null) return;
    used.current = true;
    callback.current(controller.signal);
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
    const visitorInputs = ["wheel", "touchstart", "pointerdown", "keydown"];
    const listening = { capture: true, passive: true };
    // The scroll listener starts only after a visitor input.
    const arm = () => {
      for (const type of visitorInputs) {
        document.removeEventListener(type, arm, true);
      }
      document.addEventListener("scroll", watch, listening);
    };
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
    for (const type of visitorInputs) {
      document.addEventListener(type, arm, listening);
    }
    return () => {
      for (const type of visitorInputs) {
        document.removeEventListener(type, arm, true);
      }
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

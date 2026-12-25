/**
 * Whether the page asks the browser to warn before it is left.
 *
 * A browser test cannot reload its own page: a reload ends the test. So this
 * sends the event that a reload, a closed tab or a link sends first, and
 * reads the answer the browser reads to show its warning: an event that a
 * listener cancelled.
 */
export function leaveIsWarned(): boolean {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

/**
 * The address of the next page load the page starts. The load is stopped,
 * so the page and the screen on it stay, and a test can still check them.
 */
export function nextNavigation(): Promise<string> {
  const navigation = (window as unknown as { navigation: EventTarget })
    .navigation;
  return new Promise((resolve) => {
    const listener = (event: Event) => {
      const navigate = event as Event & { destination: { url: string } };
      navigation.removeEventListener("navigate", listener);
      event.preventDefault();
      resolve(navigate.destination.url);
    };
    navigation.addEventListener("navigate", listener);
  });
}

import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

// The public stylesheet, so the size and spacing assertions below measure the
// real rules rather than the browser's unstyled defaults.
import "../app/globals.css";
import "../app/public.css";

import { NewsletterSignupForm } from "./newsletter-signup-form";

const props = {
  title: "Get the newsletter",
  body: "A short note every month or so about the work and what we learned from it.",
  actionLabel: "Sign up",
  consentNote:
    "We send you the newsletter and nothing else. Unsubscribe from any message.",
  titleId: "section_newsletter_title",
};

async function waitFor<Value>(read: () => Value | undefined): Promise<Value> {
  const deadline = Date.now() + 5_000;
  for (;;) {
    const value = read();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error("condition_not_reached");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/**
 * A visitor scroll: a wheel turn, then the scroll it causes. A scroll with no
 * visitor input before it does not count as a use of the form.
 */
function visitorScrollsTo(target: HTMLElement) {
  document.dispatchEvent(new WheelEvent("wheel", { bubbles: true }));
  target.scrollIntoView();
}

/** Waits long enough for a request the form should not make to show up. */
async function settle() {
  await new Promise((resolve) => setTimeout(resolve, 300));
}

describe("the public newsletter signup form", () => {
  let root: ReturnType<typeof createRoot> | undefined;
  let host: HTMLElement | undefined;
  /** Every status request the form made. */
  let statusRequests: Request[] = [];

  beforeEach(() => {
    vi.restoreAllMocks();
    delete window.turnstile;
    statusRequests = [];
    window.scrollTo(0, 0);
  });

  afterEach(() => {
    if (root !== undefined) flushSync(() => root!.unmount());
    document.body.replaceChildren();
    root = undefined;
    host = undefined;
    delete window.turnstile;
  });

  function render(extra: Record<string, unknown> = {}, spaceAbove = 0) {
    if (spaceAbove > 0) {
      const space = document.createElement("div");
      space.style.height = `${spaceAbove}px`;
      document.body.append(space);
    }
    host = document.createElement("div");
    host.className = "site-canvas";
    document.body.append(host);
    root = createRoot(host);
    flushSync(() => {
      root!.render(createElement(NewsletterSignupForm, { ...props, ...extra }));
    });
  }

  function answerStatus(value: unknown) {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      statusRequests.push(new Request(input as RequestInfo, init));
      return new Response(JSON.stringify(value), {
        headers: { "content-type": "application/json" },
      });
    });
  }

  function addressField() {
    return document.querySelector<HTMLInputElement>("input");
  }

  function signUpButton() {
    return document.querySelector<HTMLButtonElement>(
      ".newsletter-signup-button",
    );
  }

  /** A stand-in for the automated-traffic widget, so no real one loads. */
  function standInWidget() {
    window.turnstile = {
      render: vi.fn().mockReturnValue("widget-1"),
      reset: vi.fn(),
    };
  }

  /** The visitor starts to use the form: the first focus in it. */
  function startUsing() {
    addressField()!.focus();
  }

  /** Starts to use the form, then waits until the server says it works. */
  async function readyForm() {
    startUsing();
    return waitFor(() =>
      signUpButton()?.disabled === false ? addressField()! : undefined,
    );
  }

  function typeAddress(value: string) {
    const element = addressField()!;
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!;
    setter.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  }

  async function waitForUnavailable() {
    return waitFor(() =>
      [...document.querySelectorAll(".newsletter-signup-note")].find(
        (note) =>
          note.textContent?.includes("Signup is not available yet") === true,
      ) ?? undefined,
    );
  }

  it("says signup is not available, and shows no address field", async () => {
    answerStatus({ available: false, turnstileSiteKey: null });
    render();
    startUsing();
    const note = await waitForUnavailable();
    expect(note.textContent).toContain("will not take your address");
    expect(document.querySelector("input")).toBeNull();
    expect(statusRequests).toHaveLength(1);
  });

  it("asks the server nothing when it first appears", async () => {
    answerStatus({ available: true, turnstileSiteKey: "0xSITEKEY" });
    render();
    await settle();
    expect(statusRequests).toHaveLength(0);
    // The field is there to be used. Only the send waits for the answer.
    expect(addressField()!.disabled).toBe(false);
    expect(signUpButton()!.disabled).toBe(true);
  });

  it("asks once, at the first focus in the form", async () => {
    answerStatus({ available: true, turnstileSiteKey: "0xSITEKEY" });
    standInWidget();
    render();
    startUsing();
    await waitFor(() => statusRequests[0]);
    expect(new URL(statusRequests[0]!.url).pathname).toBe("/api/newsletter/signup");
    expect(statusRequests[0]!.method).toBe("GET");
    await readyForm();
    addressField()!.blur();
    startUsing();
    typeAddress("ada@example.com");
    await settle();
    expect(statusRequests).toHaveLength(1);
  });

  it("asks once, at the first input in the form", async () => {
    answerStatus({ available: true, turnstileSiteKey: "0xSITEKEY" });
    standInWidget();
    render();
    typeAddress("ada@");
    await waitFor(() => statusRequests[0]);
    typeAddress("ada@example.com");
    await settle();
    expect(statusRequests).toHaveLength(1);
  });

  it("asks nothing when the page scrolls with no visitor input", async () => {
    // For example, the browser scrolls to a #fragment in the address, or back
    // to the old position on a reload.
    answerStatus({ available: true, turnstileSiteKey: "0xSITEKEY" });
    standInWidget();
    render({}, 3_000);
    host!.scrollIntoView();
    await settle();
    expect(statusRequests).toHaveLength(0);
  });

  it("asks once, when the visitor scrolls the form into view", async () => {
    answerStatus({ available: true, turnstileSiteKey: "0xSITEKEY" });
    standInWidget();
    render({}, 3_000);
    await settle();
    expect(statusRequests).toHaveLength(0);
    visitorScrollsTo(host!);
    await waitFor(() => statusRequests[0]);
    window.scrollTo(0, 0);
    await settle();
    visitorScrollsTo(host!);
    startUsing();
    await settle();
    expect(statusRequests).toHaveLength(1);
  });

  it("keeps what the visitor typed while the answer is on its way", async () => {
    // The status request is left unanswered, so the form stays waiting.
    vi.spyOn(globalThis, "fetch").mockImplementation(
      () => new Promise(() => {}),
    );
    render();
    typeAddress("ada@example.com");
    await settle();
    expect(addressField()!.disabled).toBe(false);
    expect(addressField()!.value).toBe("ada@example.com");
    expect(signUpButton()!.disabled).toBe(true);
  });

  it("shows the address field once the server says signup works", async () => {
    answerStatus({ available: true, turnstileSiteKey: "0xSITEKEY" });
    render();
    const input = await readyForm();
    expect(input.type).toBe("email");
    expect(document.querySelector("label")!.getAttribute("for")).toBe(
      input.id,
    );
    expect(document.querySelector("button")!.textContent).toBe("Sign up");
  });

  it("gives every control at least 44px of height at 390px", async () => {
    await page.viewport(390, 844);
    answerStatus({ available: true, turnstileSiteKey: "0xSITEKEY" });
    render();
    const input = await readyForm();
    const button = document.querySelector<HTMLButtonElement>("button")!;
    expect(input.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
    expect(button.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
  });

  it("keeps its corner radius on the address field and the button", async () => {
    answerStatus({ available: true, turnstileSiteKey: "0xSITEKEY" });
    render();
    const input = await readyForm();
    const button = document.querySelector<HTMLButtonElement>("button")!;
    for (const element of [input, button]) {
      const radius = Number.parseFloat(
        getComputedStyle(element).borderTopLeftRadius,
      );
      expect(radius).toBeGreaterThan(0);
    }
  });

  it("stacks the field and the button on a phone, and keeps them apart", async () => {
    await page.viewport(390, 844);
    answerStatus({ available: true, turnstileSiteKey: "0xSITEKEY" });
    render();
    const input = await readyForm();
    const button = document.querySelector<HTMLButtonElement>("button")!;
    const gap =
      button.getBoundingClientRect().top - input.getBoundingClientRect().bottom;
    expect(gap).toBeGreaterThanOrEqual(8);
  });

  it("asks the verification widget to fill the row's width, not a fixed narrower one", async () => {
    await page.viewport(390, 844);
    answerStatus({ available: true, turnstileSiteKey: "0xSITEKEY" });
    const renderWidget = vi.fn().mockReturnValue("widget-1");
    window.turnstile = { render: renderWidget, reset: vi.fn() };

    render();
    startUsing();
    await waitFor(() =>
      renderWidget.mock.calls.length > 0 ? true : undefined,
    );

    const [container, options] = renderWidget.mock.calls[0]!;
    expect(options).toMatchObject({ size: "flexible" });
    const button = document.querySelector<HTMLButtonElement>("button")!;
    expect((container as HTMLElement).getBoundingClientRect().width).toBe(
      button.getBoundingClientRect().width,
    );
  });

  it("puts the field and the button on one line at 1440px", async () => {
    await page.viewport(1440, 900);
    answerStatus({ available: true, turnstileSiteKey: "0xSITEKEY" });
    render();
    const input = await readyForm();
    const button = document.querySelector<HTMLButtonElement>("button")!;
    expect(input.getBoundingClientRect().top).toBeCloseTo(
      button.getBoundingClientRect().top,
      0,
    );
    expect(
      button.getBoundingClientRect().left - input.getBoundingClientRect().right,
    ).toBeGreaterThanOrEqual(8);
  });

  it("carries the section's heading id so the section has a name", async () => {
    answerStatus({ available: true, turnstileSiteKey: "0xSITEKEY" });
    render();
    await readyForm();
    expect(document.querySelector("h2")!.id).toBe("section_newsletter_title");
  });

  it("sends nothing at all on the editor canvas", async () => {
    const fetcher = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => new Response("{}"));
    render({ previewOnly: true }, 3_000);
    visitorScrollsTo(host!);
    const input = document.querySelector<HTMLInputElement>("input")!;
    expect(input.disabled).toBe(true);
    expect(document.querySelector<HTMLButtonElement>("button")!.disabled).toBe(
      true,
    );
    input.focus();
    await settle();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("can be tried again after a refused try", async () => {
    answerStatus({ available: true, turnstileSiteKey: "1x00000000000000000000AA" });
    render();
    const input = await readyForm();
    const button = document.querySelector<HTMLButtonElement>("button")!;

    // Sending before the automated-traffic check has finished is refused.
    document.querySelector<HTMLFormElement>("form")!.requestSubmit();
    const note = await waitFor(() =>
      [...document.querySelectorAll(".newsletter-signup-note")].find(
        (candidate) =>
          candidate.textContent?.includes("try again") === true,
      ) ?? undefined,
    );
    expect(note.textContent).toContain("try again");

    // After a refusal the person must be able to correct what they typed and
    // send again, rather than press a button that does nothing.
    expect(input.disabled).toBe(false);
    expect(button.disabled).toBe(false);
  });

  it("carries a message for somebody with JavaScript off", async () => {
    // A browser that runs JavaScript never parses the contents of a noscript
    // element, so only its presence can be checked here. The wording is
    // checked against the server-rendered markup in the node test beside this
    // file.
    answerStatus({ available: true, turnstileSiteKey: "0xSITEKEY" });
    render();
    await readyForm();
    expect(document.querySelector("noscript")).not.toBeNull();
  });

  it("says signup is not available when the status cannot be read", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
    render();
    startUsing();
    await waitForUnavailable();
    expect(document.querySelector("input")).toBeNull();
  });

  /** The one note the form keeps from its first render. */
  function statusNote() {
    return document.querySelector<HTMLElement>(
      '.newsletter-signup-note[role="status"]',
    );
  }

  for (const [answer, setUp] of [
    [
      "a not-available answer",
      () => answerStatus({ available: false, turnstileSiteKey: null }),
    ],
    [
      "a failed status request",
      () =>
        vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline")),
    ],
  ] as const) {
    it(`keeps one status note and moves focus to it after ${answer}`, async () => {
      setUp();
      render();
      const note = statusNote()!;
      expect(note).not.toBeNull();
      expect(note.textContent).toBe(props.consentNote);
      startUsing();
      expect(document.activeElement).toBe(addressField());
      await waitForUnavailable();
      // The same element changes its text, so a screen reader announces it.
      expect(statusNote()).toBe(note);
      expect(note.textContent).toContain("will not take your address");
      // The focused field is gone, so focus moves to the note that says why.
      expect(document.activeElement).toBe(note);
      expect(note.tabIndex).toBe(-1);
    });
  }

  it("moves focus to the note when a send finds signup not available", async () => {
    // The send disables the field and the button, so focus leaves them before
    // the answer comes. The form reads the focus before the send.
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const request = new Request(input as RequestInfo, init);
      if (request.method === "GET") {
        return new Response(
          JSON.stringify({ available: true, turnstileSiteKey: "0xSITEKEY" }),
          { headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ error: "x" }), { status: 503 });
    });
    window.turnstile = {
      render: (_element, options) => {
        (options.callback as (token: string) => void)("browser-token");
        return "widget-1";
      },
      reset: vi.fn(),
    };
    render();
    const note = statusNote()!;
    const input = await readyForm();
    typeAddress("ada@example.com");
    input.focus();
    document.querySelector("form")!.requestSubmit();
    await waitForUnavailable();
    expect(statusNote()).toBe(note);
    expect(document.activeElement).toBe(note);
  });

  it("sends its page language and its block with the sentence on screen (#303)", async () => {
    const sent: unknown[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const request = new Request(input as RequestInfo, init);
      if (request.method === "GET") {
        return new Response(
          JSON.stringify({ available: true, turnstileSiteKey: "0xSITEKEY" }),
          { headers: { "content-type": "application/json" } },
        );
      }
      sent.push(await request.json());
      return new Response(JSON.stringify({ status: "check_your_inbox" }), { status: 202 });
    });
    window.turnstile = {
      render: (_element, options) => {
        (options.callback as (token: string) => void)("browser-token");
        return "widget-1";
      },
      reset: vi.fn(),
    };
    render({ language: "fr", block: "section_newsletter" });
    await readyForm();
    typeAddress("ada@example.com");
    document.querySelector("form")!.requestSubmit();
    const body = await waitFor(() => sent[0]);
    expect(body).toMatchObject({
      consentWording: props.consentNote,
      language: "fr",
      block: "section_newsletter",
    });
  });

  it("leaves focus where the visitor moved it while the send was on its way", async () => {
    let answerSend: (response: Response) => void = () => {};
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const request = new Request(input as RequestInfo, init);
      if (request.method === "GET") {
        return new Response(
          JSON.stringify({ available: true, turnstileSiteKey: "0xSITEKEY" }),
          { headers: { "content-type": "application/json" } },
        );
      }
      return new Promise<Response>((resolve) => {
        answerSend = resolve;
      });
    });
    window.turnstile = {
      render: (_element, options) => {
        (options.callback as (token: string) => void)("browser-token");
        return "widget-1";
      },
      reset: vi.fn(),
    };
    render();
    const input = await readyForm();
    typeAddress("ada@example.com");
    input.focus();
    document.querySelector("form")!.requestSubmit();
    await waitFor(() => (signUpButton()!.disabled ? true : undefined));
    const outside = document.createElement("button");
    document.body.prepend(outside);
    outside.focus();
    answerSend(new Response(JSON.stringify({ error: "x" }), { status: 503 }));
    await waitForUnavailable();
    await settle();
    expect(document.activeElement).toBe(outside);
  });

  it("leaves focus on the page when the visitor left the form during the send", async () => {
    // The visitor sends, clicks a button outside the form, then clicks text
    // that cannot take focus. Focus is then on the page itself. The 503 that
    // comes after that must not pull focus back to the note.
    let answerSend: (response: Response) => void = () => {};
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const request = new Request(input as RequestInfo, init);
      if (request.method === "GET") {
        return new Response(
          JSON.stringify({ available: true, turnstileSiteKey: "0xSITEKEY" }),
          { headers: { "content-type": "application/json" } },
        );
      }
      return new Promise<Response>((resolve) => {
        answerSend = resolve;
      });
    });
    window.turnstile = {
      render: (_element, options) => {
        (options.callback as (token: string) => void)("browser-token");
        return "widget-1";
      },
      reset: vi.fn(),
    };
    const outside = document.createElement("button");
    outside.textContent = "Somewhere else";
    const plainText = document.createElement("p");
    plainText.textContent = "Text that cannot take focus.";
    document.body.prepend(outside, plainText);
    render();
    const input = await readyForm();
    typeAddress("ada@example.com");
    input.focus();
    document.querySelector("form")!.requestSubmit();
    await waitFor(() => (signUpButton()!.disabled ? true : undefined));
    await userEvent.click(outside);
    expect(document.activeElement).toBe(outside);
    await userEvent.click(plainText);
    expect(document.activeElement).toBe(document.body);
    answerSend(new Response(JSON.stringify({ error: "x" }), { status: 503 }));
    await waitForUnavailable();
    await settle();
    expect(document.activeElement).toBe(document.body);
  });

  it("leaves focus alone when the form was not in use", async () => {
    answerStatus({ available: false, turnstileSiteKey: null });
    render({}, 3_000);
    const outside = document.createElement("button");
    document.body.prepend(outside);
    outside.focus();
    visitorScrollsTo(host!);
    await waitForUnavailable();
    expect(document.activeElement).toBe(outside);
  });

  it("asks once per form when two signup forms share a page", async () => {
    answerStatus({ available: true, turnstileSiteKey: "0xSITEKEY" });
    standInWidget();
    host = document.createElement("div");
    host.className = "site-canvas";
    document.body.append(host);
    root = createRoot(host);
    flushSync(() => {
      root!.render(
        createElement("div", null, [
          createElement(NewsletterSignupForm, { ...props, key: "a", titleId: "a" }),
          createElement(NewsletterSignupForm, { ...props, key: "b", titleId: "b" }),
        ]),
      );
    });
    const fields = document.querySelectorAll<HTMLInputElement>("input");
    expect(fields).toHaveLength(2);
    fields[0]!.focus();
    await waitFor(() => statusRequests[0]);
    fields[1]!.focus();
    await waitFor(() => statusRequests[1]);
    fields[0]!.focus();
    fields[1]!.focus();
    await settle();
    expect(statusRequests).toHaveLength(2);
  });

  it("says signup is not available when the status answer is not JSON", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("<html>Server error</html>", { status: 500 }),
    );
    render();
    startUsing();
    await waitForUnavailable();
    expect(document.querySelector("input")).toBeNull();
  });

  it("uses only two type sizes in the block", async () => {
    answerStatus({ available: true, turnstileSiteKey: "0xSITEKEY" });
    render();
    await readyForm();
    const sizes = new Set(
      [
        ...document.querySelectorAll<HTMLElement>(
          "h2, p, label, input, button",
        ),
      ].map((element) => getComputedStyle(element).fontSize),
    );
    expect(sizes.size).toBeLessThanOrEqual(2);
  });
});

import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

// The public stylesheet, so the size and spacing assertions below measure the
// real rules rather than the browser's unstyled defaults.
import "../app/globals.css";
import "../app/public.css";

import { ContactForm } from "./contact-form";

const props = {
  formId: "contact",
  title: "Send a message",
  body: "Tell us what you need. Leave your email address and we will write back.",
  actionLabel: "Send message",
  titleId: "section_contact_form_title",
};

const workingStatus = {
  available: true,
  schemaVersion: "1.0.0",
  turnstileAction: "contact",
  turnstileSiteKey: "0xSITEKEY",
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

/** The form's plain sentence that holds this text, once it is shown. */
function noteContaining(text: string) {
  return [...document.querySelectorAll(".contact-form-note")].find(
    (candidate) => candidate.textContent?.includes(text) === true,
  );
}

function field(name: string) {
  return document.querySelector<HTMLInputElement | HTMLTextAreaElement>(
    `[name="${name}"]`,
  );
}

function type(name: string, value: string) {
  const element = field(name)!;
  const prototype =
    element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(
    element,
    value,
  );
  element.dispatchEvent(new Event("input", { bubbles: true }));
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

describe("the public contact form", () => {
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
      root!.render(createElement(ContactForm, { ...props, ...extra }));
    });
  }

  /** Answers the status request, and records every send. */
  function answerStatus(
    value: unknown,
    send: (request: Request) => Response = () =>
      new Response(JSON.stringify({ receiptId: "receipt_1" }), {
        status: 201,
      }),
  ) {
    const sends: Request[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(
      async (input, init) => {
        const request = new Request(input as RequestInfo, init);
        if (request.method === "GET") {
          statusRequests.push(request);
          return new Response(JSON.stringify(value), {
            headers: { "content-type": "application/json" },
          });
        }
        sends.push(request);
        return send(request);
      },
    );
    return sends;
  }

  /** The visitor starts to use the form: the first focus in it. */
  function startUsing() {
    field("name")!.focus();
  }

  function sendButton() {
    return document.querySelector<HTMLButtonElement>(".contact-form-button");
  }

  /** Starts to use the form, then waits until the server says it works. */
  async function readyForm() {
    startUsing();
    return waitFor(() => {
      const found = sendButton();
      return found !== null && !found.disabled ? field("name")! : undefined;
    });
  }

  function acceptTheCheck() {
    window.turnstile = {
      render: (_element, options) => {
        (options.callback as (token: string) => void)("browser-token");
        return "widget-1";
      },
      reset: vi.fn(),
    };
  }

  it("says the form is not ready, and shows no field", async () => {
    answerStatus({
      available: false,
      schemaVersion: null,
      turnstileAction: null,
      turnstileSiteKey: null,
    });
    render();
    startUsing();
    const note = await waitFor(() => noteContaining("not ready yet"));
    expect(note.textContent).toContain("cannot take your message");
    expect(document.querySelector("input")).toBeNull();
    expect(statusRequests).toHaveLength(1);
  });

  it("asks the server nothing when it first appears", async () => {
    answerStatus(workingStatus);
    render();
    await settle();
    expect(statusRequests).toHaveLength(0);
    // The fields are there to be used. Only the send waits for the answer.
    expect(field("name")!.disabled).toBe(false);
    expect(field("message")!.disabled).toBe(false);
    expect(sendButton()!.disabled).toBe(true);
  });

  it("asks once, at the first focus in the form", async () => {
    answerStatus(workingStatus);
    acceptTheCheck();
    render();
    startUsing();
    await waitFor(() => statusRequests[0]);
    expect(new URL(statusRequests[0]!.url).pathname).toBe(
      "/api/forms/contact/submissions",
    );
    await readyForm();
    field("email")!.focus();
    type("message", "Hello.");
    await settle();
    expect(statusRequests).toHaveLength(1);
  });

  it("asks once, at the first input in the form", async () => {
    answerStatus(workingStatus);
    acceptTheCheck();
    render();
    type("message", "Hello.");
    await waitFor(() => statusRequests[0]);
    type("message", "Hello again.");
    await settle();
    expect(statusRequests).toHaveLength(1);
  });

  it("asks nothing when the page scrolls with no visitor input", async () => {
    // For example, the browser scrolls to a #fragment in the address, or back
    // to the old position on a reload.
    answerStatus(workingStatus);
    acceptTheCheck();
    render({}, 3_000);
    host!.scrollIntoView();
    await settle();
    expect(statusRequests).toHaveLength(0);
  });

  it("asks once, when the visitor scrolls the form into view", async () => {
    answerStatus(workingStatus);
    acceptTheCheck();
    render({}, 3_000);
    await settle();
    expect(statusRequests).toHaveLength(0);
    visitorScrollsTo(host!);
    await waitFor(() => statusRequests[0]);
    window.scrollTo(0, 0);
    await settle();
    visitorScrollsTo(host!);
    field("name")!.focus();
    await settle();
    expect(statusRequests).toHaveLength(1);
  });

  it("keeps what the visitor typed while the answer is on its way", async () => {
    // The status request is left unanswered, so the form stays waiting.
    vi.spyOn(globalThis, "fetch").mockImplementation(
      () => new Promise(() => {}),
    );
    render();
    type("name", "Ada");
    type("message", "Please call me back.");
    await settle();
    expect(field("name")!.disabled).toBe(false);
    expect(field("name")!.value).toBe("Ada");
    expect(field("message")!.value).toBe("Please call me back.");
    expect(sendButton()!.disabled).toBe(true);
  });

  it("says the form is not ready when the status cannot be read", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
    render();
    startUsing();
    await waitFor(() => noteContaining("not ready yet"));
    expect(document.querySelector("input")).toBeNull();
  });

  /** The one note the form keeps from its first render. */
  function statusNote() {
    return document.querySelector<HTMLElement>('.contact-form-note[role="status"]');
  }

  for (const [answer, setUp] of [
    [
      "a not-available answer",
      () =>
        answerStatus({
          available: false,
          schemaVersion: null,
          turnstileAction: null,
          turnstileSiteKey: null,
        }),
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
      expect(note.textContent).toContain("only to reply to you");
      startUsing();
      expect(document.activeElement).toBe(field("name"));
      await waitFor(() => noteContaining("not ready yet"));
      // The same element changes its text, so a screen reader announces it.
      expect(statusNote()).toBe(note);
      expect(note.textContent).toContain("cannot take your message");
      // The focused field is gone, so focus moves to the note that says why.
      expect(document.activeElement).toBe(note);
      expect(note.tabIndex).toBe(-1);
    });
  }

  it("leaves focus alone when the form was not in use", async () => {
    answerStatus({
      available: false,
      schemaVersion: null,
      turnstileAction: null,
      turnstileSiteKey: null,
    });
    render({}, 3_000);
    const outside = document.createElement("button");
    document.body.prepend(outside);
    outside.focus();
    visitorScrollsTo(host!);
    await waitFor(() => noteContaining("not ready yet"));
    expect(document.activeElement).toBe(outside);
  });

  it("asks once per form when two contact forms share a page", async () => {
    answerStatus(workingStatus);
    acceptTheCheck();
    host = document.createElement("div");
    host.className = "site-canvas";
    document.body.append(host);
    root = createRoot(host);
    flushSync(() => {
      root!.render(
        createElement("div", null, [
          createElement(ContactForm, { ...props, key: "a", titleId: "a" }),
          createElement(ContactForm, { ...props, key: "b", titleId: "b" }),
        ]),
      );
    });
    const names = document.querySelectorAll<HTMLInputElement>('[name="name"]');
    expect(names).toHaveLength(2);
    names[0]!.focus();
    await waitFor(() => statusRequests[0]);
    names[1]!.focus();
    await waitFor(() => statusRequests[1]);
    names[0]!.focus();
    names[1]!.focus();
    await settle();
    expect(statusRequests).toHaveLength(2);
  });

  it("says the form is not ready when the status answer is not JSON", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("<html>Server error</html>", { status: 500 }),
    );
    render();
    startUsing();
    await waitFor(() => noteContaining("not ready yet"));
    expect(document.querySelector("input")).toBeNull();
  });

  it("shows the three fields of the contact form once it works", async () => {
    answerStatus(workingStatus);
    render();
    await readyForm();
    expect(field("name")!.type).toBe("text");
    expect(field("email")!.type).toBe("email");
    expect(field("message")!.tagName).toBe("TEXTAREA");
    for (const name of ["name", "email", "message"]) {
      const control = field(name)!;
      expect(
        document.querySelector(`label[for="${control.id}"]`),
      ).not.toBeNull();
    }
    expect(document.querySelector("button")!.textContent).toBe("Send message");
    expect(document.querySelector("h2")!.id).toBe("section_contact_form_title");
  });

  it("asks the check to claim the action the server named", async () => {
    // The server refuses a message whose check reports any other action, so
    // the block must not carry an action name of its own.
    const drawWidget = vi.fn().mockReturnValue("widget-1");
    window.turnstile = { render: drawWidget, reset: vi.fn() };
    answerStatus({ ...workingStatus, turnstileAction: "enquiries" });
    render();
    await readyForm();
    await waitFor(() => (drawWidget.mock.calls.length > 0 ? true : undefined));
    expect(drawWidget.mock.calls[0]![1]).toMatchObject({
      action: "enquiries",
      sitekey: "0xSITEKEY",
      size: "flexible",
    });
  });

  it("sends what the visitor wrote to the form's own address", async () => {
    const sends = answerStatus(workingStatus);
    acceptTheCheck();
    render();
    await readyForm();
    type("name", "Ada");
    type("email", "ada@example.com");
    type("message", "Please call me back.");
    document.querySelector("form")!.requestSubmit();

    const request = await waitFor(() => sends[0]);
    expect(new URL(request.url).pathname).toBe(
      "/api/forms/contact/submissions",
    );
    expect(await request.json()).toMatchObject({
      schemaVersion: "1.0.0",
      fields: {
        name: "Ada",
        email: "ada@example.com",
        message: "Please call me back.",
      },
      turnstileToken: "browser-token",
      honeypot: "",
      // A page that names no language is in the default language, `en`.
      language: "en",
    });
  });

  it("sends the language of its page, so the inbox can show it", async () => {
    const sends = answerStatus(workingStatus);
    acceptTheCheck();
    render({ language: "fr" });
    await readyForm();
    type("name", "Ada");
    type("message", "Pouvez-vous me rappeler ?");
    document.querySelector("form")!.requestSubmit();

    const request = await waitFor(() => sends[0]);
    expect(await request.json()).toMatchObject({ language: "fr" });
  });

  it("leaves a blank address out of the message it sends", async () => {
    const sends = answerStatus(workingStatus);
    acceptTheCheck();
    render();
    await readyForm();
    type("name", "Ada");
    type("message", "No address today.");
    document.querySelector("form")!.requestSubmit();

    const request = await waitFor(() => sends[0]);
    const body = (await request.json()) as {
      fields: Record<string, unknown>;
    };
    expect(body.fields).toEqual({ name: "Ada", message: "No address today." });
  });

  it("thanks the visitor and takes the form away once the message is sent", async () => {
    answerStatus(workingStatus);
    acceptTheCheck();
    render();
    await readyForm();
    type("name", "Ada");
    type("message", "Please call me back.");
    document.querySelector("form")!.requestSubmit();

    const note = await waitFor(() => noteContaining("Thank you"));
    expect(note.getAttribute("role")).toBe("status");
    expect(document.querySelector("form")).toBeNull();
  });

  it("keeps what the visitor wrote when the send fails", async () => {
    answerStatus(
      workingStatus,
      () => new Response(JSON.stringify({ error: "x" }), { status: 400 }),
    );
    acceptTheCheck();
    render();
    await readyForm();
    type("name", "Ada");
    type("message", "Please call me back.");
    document.querySelector("form")!.requestSubmit();

    const note = await waitFor(() => noteContaining("could not send"));
    expect(note.textContent).toContain("Please try again");
    expect(field("name")!.value).toBe("Ada");
    expect(field("message")!.value).toBe("Please call me back.");
  });

  it("says plainly when the form cannot take messages just now", async () => {
    answerStatus(
      workingStatus,
      () => new Response(JSON.stringify({ error: "x" }), { status: 503 }),
    );
    acceptTheCheck();
    render();
    await readyForm();
    type("name", "Ada");
    type("message", "Please call me back.");
    document.querySelector("form")!.requestSubmit();

    const note = await waitFor(() => noteContaining("cannot take messages"));
    expect(note.textContent).toContain("try again later");
    expect(field("message")!.value).toBe("Please call me back.");
  });

  it("sends nothing at all on an editing surface", async () => {
    const fetcher = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => new Response("{}"));
    render({ previewOnly: true }, 3_000);
    visitorScrollsTo(host!);
    expect(field("name")!.disabled).toBe(true);
    expect(document.querySelector<HTMLButtonElement>("button")!.disabled).toBe(
      true,
    );
    document.querySelector("form")!.requestSubmit();
    await settle();
    expect(fetcher).not.toHaveBeenCalled();
    // No automated-traffic widget is drawn on an editing surface either.
    expect(document.querySelector(".contact-form-check")).toBeNull();
  });

  it("gives every control at least 44px of height at 390px", async () => {
    await page.viewport(390, 844);
    answerStatus(workingStatus);
    render();
    await readyForm();
    const button = document.querySelector<HTMLButtonElement>("button")!;
    for (const element of [
      field("name")!,
      field("email")!,
      field("message")!,
      button,
    ]) {
      expect(element.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
    }
  });

  it("keeps the corner radius on every field and the button", async () => {
    answerStatus(workingStatus);
    render();
    await readyForm();
    for (const element of [
      field("name")!,
      field("message")!,
      document.querySelector<HTMLButtonElement>("button")!,
    ]) {
      expect(
        Number.parseFloat(getComputedStyle(element).borderTopLeftRadius),
      ).toBeGreaterThan(0);
    }
  });

  it("keeps at least 8px between one control and the next at 390px", async () => {
    await page.viewport(390, 844);
    answerStatus(workingStatus);
    render();
    await readyForm();
    const order = [
      field("name")!,
      field("email")!,
      field("message")!,
      document.querySelector<HTMLButtonElement>("button")!,
    ];
    for (let index = 1; index < order.length; index += 1) {
      const gap =
        order[index]!.getBoundingClientRect().top -
        order[index - 1]!.getBoundingClientRect().bottom;
      expect(gap).toBeGreaterThanOrEqual(8);
    }
  });

  it("draws itself from the design tokens, so another look changes it", async () => {
    answerStatus(workingStatus);
    render();
    await readyForm();
    const button = document.querySelector<HTMLButtonElement>("button")!;
    const heading = document.querySelector("h2")!;
    const before = {
      button: getComputedStyle(button).backgroundColor,
      heading: getComputedStyle(heading).fontFamily,
    };

    host!.setAttribute("data-colour-accent", "plum");
    host!.setAttribute("data-typography-heading", "technical");

    expect(getComputedStyle(button).backgroundColor).not.toBe(before.button);
    expect(getComputedStyle(heading).fontFamily).not.toBe(before.heading);
  });

  it("fits the page at 1440px without pushing it sideways", async () => {
    await page.viewport(1440, 900);
    answerStatus(workingStatus);
    render();
    await readyForm();
    expect(host!.getBoundingClientRect().width).toBeLessThanOrEqual(1440);
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(1440);
  });
});

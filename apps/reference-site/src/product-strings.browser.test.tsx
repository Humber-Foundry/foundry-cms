import { createElement, type ComponentType } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ContactForm } from "../components/contact-form";
import { NewsletterSignupForm } from "../components/newsletter-signup-form";
import { shippedProductStrings, type ProductStrings } from "./product-strings";

/**
 * Renders the strings of the two public forms in `fr` (#295). Most of them
 * appear only after the visitor uses the form, so each form is driven
 * through every state: not ready, the check not finished, each refused send,
 * no answer from the server, a send on its way, and a send that worked.
 *
 * `product-strings.render.test.tsx` renders the other groups.
 */
const fr = shippedProductStrings.fr;

type FormCase = Readonly<{
  group: keyof ProductStrings;
  component: ComponentType<Record<string, unknown>>;
  props: Record<string, unknown>;
  status: unknown;
  sentStatus: number;
  textField: string;
  /** The answers to a send, each with the string it shows. */
  refusals: ReadonlyArray<Readonly<{ status: number; key: string }>>;
}>;

const forms: readonly FormCase[] = [
  {
    group: "contactForm",
    component: ContactForm as ComponentType<Record<string, unknown>>,
    props: {
      formId: "contact",
      title: "Écrivez-nous",
      body: "Dites-nous ce qu’il vous faut.",
      actionLabel: "Envoyer",
    },
    status: {
      available: true,
      schemaVersion: "1.0.0",
      turnstileAction: "contact",
      turnstileSiteKey: "0xSITEKEY",
    },
    sentStatus: 201,
    textField: "message",
    refusals: [
      { status: 429, key: "tooManyTries" },
      { status: 503, key: "notTakingMessages" },
      { status: 400, key: "sendFailed" },
    ],
  },
  {
    group: "newsletterSignup",
    component: NewsletterSignupForm as ComponentType<Record<string, unknown>>,
    props: {
      title: "Infolettre",
      body: "Recevez nos nouvelles.",
      consentNote: "Vous pouvez vous désabonner en tout temps.",
      actionLabel: "S’inscrire",
    },
    status: { available: true, turnstileSiteKey: "0xSITEKEY" },
    sentStatus: 202,
    textField: "email",
    refusals: [
      { status: 429, key: "tooManyTries" },
      { status: 400, key: "checkAddress" },
    ],
  },
];

async function waitFor<Value>(read: () => Value | undefined): Promise<Value> {
  const deadline = Date.now() + 5_000;
  for (;;) {
    const value = read();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error("condition_not_reached");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

function typeInto(name: string, value: string) {
  const element = document.querySelector<
    HTMLInputElement | HTMLTextAreaElement
  >(`[name="${name}"]`)!;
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

describe.each(forms)("the $group strings, rendered in fr", (form) => {
  let root: ReturnType<typeof createRoot> | undefined;
  const strings = fr[form.group] as Record<string, string>;

  beforeEach(() => {
    vi.restoreAllMocks();
    delete window.turnstile;
  });

  afterEach(() => {
    if (root !== undefined) flushSync(() => root!.unmount());
    document.body.replaceChildren();
    root = undefined;
    delete window.turnstile;
  });

  /** Draws the form in `fr`, with the server answers given. */
  function render(send: (request: Request) => Promise<Response>, status = form.status) {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const request = new Request(input as RequestInfo, init);
      if (request.method === "GET") {
        return new Response(JSON.stringify(status), {
          headers: { "content-type": "application/json" },
        });
      }
      return send(request);
    });
    const host = document.createElement("div");
    host.className = "site-canvas";
    document.body.append(host);
    root = createRoot(host);
    flushSync(() => {
      root!.render(
        createElement(form.component, { ...form.props, language: "fr" }),
      );
    });
  }

  /** The check the visitor passes, or leaves unfinished. */
  function check(finished: boolean) {
    window.turnstile = {
      render: (_element, options) => {
        if (finished) {
          (options.callback as (token: string) => void)("browser-token");
        }
        return "widget-1";
      },
      reset: vi.fn(),
    };
  }

  /** Starts to use the form, waits until it works, then sends it. */
  async function useAndSend() {
    document.querySelector<HTMLElement>(`[name="${form.textField}"]`)!.focus();
    const button = await waitFor(() => {
      const found = document.querySelector<HTMLButtonElement>(
        "button[type=submit]",
      );
      return found !== null && !found.disabled ? found : undefined;
    });
    typeInto(form.textField, "lecteur@example.test");
    // The check widget draws after the form works. Wait for it, so the token
    // is set before the send.
    await new Promise((resolve) => setTimeout(resolve, 50));
    button.form!.requestSubmit();
  }

  async function shownText(text: string) {
    return waitFor(() =>
      document.body.textContent?.includes(text) === true ? text : undefined,
    );
  }

  it("draws the labels, the first note and the no-JavaScript message before any use", () => {
    const html = renderToStaticMarkup(
      createElement(form.component, { ...form.props, language: "fr" }),
    );
    for (const key of Object.keys(strings)) {
      if (["emailLabel", "nameLabel", "messageLabel", "privacyNote", "needsJavaScript"].includes(key)) {
        expect(html, key).toContain(strings[key]);
      }
    }
  });

  it("says in French that the form is not ready", async () => {
    render(async () => new Response(null, { status: 500 }), {
      available: false,
    });
    document.querySelector<HTMLElement>(`[name="${form.textField}"]`)!.focus();
    await shownText(strings.unavailable!);
  });

  it("asks in French to finish the check", async () => {
    check(false);
    render(async () => new Response(null, { status: 500 }));
    await useAndSend();
    await shownText(strings.finishCheck!);
  });

  it("says in French that the send is on its way, then that it worked", async () => {
    check(true);
    let answer: (response: Response) => void = () => undefined;
    render(
      () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    );
    await useAndSend();
    await shownText(strings.sending!);
    answer(new Response("{}", { status: form.sentStatus }));
    const done = form.group === "contactForm" ? "sent" : "confirmationSent";
    await shownText(strings[done]!);
  });

  it.each(form.refusals)("says in French why a send got $status", async ({ status, key }) => {
    check(true);
    render(async () => new Response("{}", { status }));
    await useAndSend();
    await shownText(strings[key]!);
  });

  it("says in French that the server could not be reached", async () => {
    check(true);
    render(async () => {
      throw new TypeError("network down");
    });
    await useAndSend();
    await shownText(strings.serverUnreachable!);
  });

  it("covers every string of the group in the tests above", () => {
    const drawnBeforeUse = [
      "emailLabel",
      "nameLabel",
      "messageLabel",
      "privacyNote",
      "needsJavaScript",
    ];
    const drawnAfterUse = [
      "unavailable",
      "finishCheck",
      "sending",
      "sent",
      "confirmationSent",
      "serverUnreachable",
      ...form.refusals.map((refusal) => refusal.key),
    ];
    for (const key of Object.keys(strings)) {
      expect([...drawnBeforeUse, ...drawnAfterUse], key).toContain(key);
    }
  });
});

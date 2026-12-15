import { flushSync } from "react-dom";
import { hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  contactFormComponent,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import {
  installedPageComponentRegistry,
  newsletterSignupComponent,
} from "@/foundry/page-components";
import { shippedProductStrings } from "@/src/product-strings";
import { publicLanguageContext, publicLanguagePage } from "@/src/public-language";
import { untranslatedTwoLanguageSite } from "@/src/test-support/two-language-site";

import { SiteRenderer } from "./site-renderer";

/**
 * The status note of each public form after a real submit, on a language
 * page (#342).
 *
 * The page comes from the public language route code: `publicLanguagePage`,
 * `publicLanguageContext` and `SiteRenderer`. So the language marks of the
 * product strings come from the renderer, not from this test. The server
 * markup is put on the page and hydrated. Then the visitor fills the form and
 * sends it. The form's own submit handler makes the send. The send gets a 429
 * answer, or it does not reach the server.
 *
 * On `/de/` the product has no German strings, so the note shows the English
 * string inside an element with `lang="en"`. On `/fr/` the note shows the
 * French string with no `lang="en"` mark.
 */

const contactSectionId = "section_form";
const signupSectionId = "section_signup";

/**
 * The two-language fixture with German added, and a contact form and a
 * newsletter signup form on the home page. The product ships no German
 * strings.
 */
function siteWithGerman(): SiteDefinition {
  const base = untranslatedTwoLanguageSite();
  return {
    ...base,
    site: {
      ...base.site,
      languages: { ...base.site.languages, available: ["en", "fr", "de"] },
    },
    pages: base.pages.map((page) =>
      page.slug === ""
        ? {
            ...page,
            sections: [
              ...page.sections,
              contactFormComponent.createDefault(contactSectionId),
              newsletterSignupComponent.createDefault(signupSectionId),
            ],
          }
        : page,
    ),
  };
}

/** The home page of `language`, as the language route draws it. */
function homePage(language: string) {
  const definition = siteWithGerman();
  const found = publicLanguagePage(definition, language, "", installedPageComponentRegistry);
  if (found === null) throw new Error("page_not_found");
  return (
    <SiteRenderer
      definition={found.definition}
      page={found.page}
      language={language}
      publicLanguage={publicLanguageContext(
        definition,
        language,
        found.page.id,
        installedPageComponentRegistry,
      )}
    />
  );
}

type FormCase = Readonly<{
  name: string;
  group: "contactForm" | "newsletterSignup";
  root: string;
  endpoint: string;
  /** The status answer that says the form works. */
  status: unknown;
  /** The visitor fills every field the form needs. */
  fill: () => void;
  /** Checks the extra fields of the send body. */
  checkBody?: (body: Record<string, unknown>, language: string) => void;
}>;

function typeInto(form: Element, name: string, value: string) {
  const element = form.querySelector<HTMLInputElement | HTMLTextAreaElement>(
    `[name="${name}"]`,
  )!;
  const prototype =
    element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
}

const forms: readonly FormCase[] = [
  {
    name: "contact form",
    group: "contactForm",
    root: ".contact-form",
    endpoint: "/api/forms/contact/submissions",
    status: {
      available: true,
      schemaVersion: "1.0.0",
      turnstileAction: "contact",
      turnstileSiteKey: "0xSITEKEY",
    },
    fill: () => {
      const form = document.querySelector(".contact-form")!;
      typeInto(form, "name", "Ada");
      typeInto(form, "email", "ada@example.com");
      typeInto(form, "message", "Hello.");
    },
  },
  {
    name: "newsletter signup form",
    group: "newsletterSignup",
    root: ".newsletter-signup",
    endpoint: "/api/newsletter/signup",
    status: { available: true, turnstileSiteKey: "0xSITEKEY" },
    fill: () => {
      typeInto(document.querySelector(".newsletter-signup")!, "email", "ada@example.com");
    },
    // #303: the signup sends its page language and its block.
    checkBody: (body, language) => {
      expect(body).toMatchObject({ language, block: signupSectionId });
    },
  },
];

/** The two ways a send fails, each with the product string the note shows. */
const failures = [
  {
    name: "a 429 answer",
    key: "tooManyTries",
    answer: async () => new Response("{}", { status: 429 }),
  },
  {
    name: "a send that cannot reach the server",
    key: "serverUnreachable",
    // The error a browser gives when a request does not reach the server.
    answer: async (): Promise<Response> => {
      throw new TypeError("Failed to fetch");
    },
  },
] as const;

async function waitFor<Value>(read: () => Value | undefined): Promise<Value> {
  const deadline = Date.now() + 5_000;
  for (;;) {
    const value = read();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error("condition_not_reached");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

describe.each(forms)("the $name status note after a send", (form) => {
  let root: Root | undefined;
  let sends: Request[] = [];
  let statusRequests: Request[] = [];
  /** Every request that is not a status request or a send of this form. */
  let otherRequests: string[] = [];
  const harnessLanguage = document.documentElement.lang;

  beforeEach(() => {
    vi.restoreAllMocks();
    sends = [];
    statusRequests = [];
    otherRequests = [];
    // The check passes at once, so the form has a token to send.
    window.turnstile = {
      render: (_element, options) => {
        (options.callback as (token: string) => void)("token");
        return "widget_1";
      },
      reset: vi.fn(),
    };
  });

  afterEach(() => {
    if (root !== undefined) flushSync(() => root!.unmount());
    document.body.replaceChildren();
    root = undefined;
    delete window.turnstile;
    document.documentElement.lang = harnessLanguage;
  });

  /**
   * Puts the server markup of the page on screen, then hydrates it. The
   * fetch stub answers only a status GET and a send POST to the form's own
   * endpoint. It records every other request and answers it with 404.
   */
  function showPage(language: string, send: () => Promise<Response>) {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const request = new Request(input as RequestInfo, init);
      const path = new URL(request.url).pathname;
      if (request.method === "GET" && path === form.endpoint) {
        statusRequests.push(request);
        return new Response(JSON.stringify(form.status), {
          headers: { "content-type": "application/json" },
        });
      }
      if (request.method === "POST" && path === form.endpoint) {
        sends.push(request);
        return send();
      }
      otherRequests.push(`${request.method} ${path}`);
      return new Response(null, { status: 404 });
    });
    // The root layout of a language route sets `<html lang>` to the page
    // language (ADR-0053). The test page does the same.
    document.documentElement.lang = language;
    const page = homePage(language);
    const host = document.createElement("div");
    host.innerHTML = renderToString(page);
    document.body.append(host);
    const errors: unknown[] = [];
    flushSync(() => {
      root = hydrateRoot(host, page, {
        onRecoverableError: (error) => errors.push(error),
      });
    });
    return errors;
  }

  /** The visitor uses the form, waits until it works, and sends it. */
  async function useAndSend() {
    const container = document.querySelector<HTMLElement>(form.root)!;
    container.querySelector<HTMLInputElement>('[name="email"]')!.focus();
    const button = await waitFor(() => {
      const found = container.querySelector<HTMLButtonElement>("button[type=submit]");
      return found !== null && !found.disabled ? found : undefined;
    });
    expect(button).toBeDefined();
    form.fill();
    container.querySelector("form")!.requestSubmit();
  }

  /** The status note, once it shows `text`. */
  function noteShowing(text: string) {
    return waitFor(() => {
      const note = document.querySelector(`${form.root} [role="status"]`);
      return note?.textContent === text ? note : undefined;
    });
  }

  /**
   * Checks that the form asked its own status endpoint once, that its own
   * handler made exactly one send, and that nothing else was requested.
   */
  async function expectOneSend(language: string) {
    expect(otherRequests).toEqual([]);
    expect(statusRequests).toHaveLength(1);
    expect(sends).toHaveLength(1);
    const [request] = sends;
    expect(new URL(request!.url).pathname).toBe(form.endpoint);
    expect(request!.method).toBe("POST");
    const body = (await request!.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ language });
    form.checkBody?.(body, language);
  }

  describe.each(failures)("with $name", (failure) => {
    it("on a German page, shows the English string marked lang=\"en\"", async () => {
      const errors = showPage("de", failure.answer);
      expect(errors).toEqual([]);
      await useAndSend();
      const english = shippedProductStrings.en[form.group][failure.key];
      const note = await noteShowing(english);
      expect(note.getAttribute("lang")).toBe("en");
      await expectOneSend("de");
    });

    it("on a French page, shows the French string with no English mark", async () => {
      const errors = showPage("fr", failure.answer);
      expect(errors).toEqual([]);
      await useAndSend();
      const french = shippedProductStrings.fr[form.group][failure.key];
      expect(french).not.toBe(shippedProductStrings.en[form.group][failure.key]);
      const note = await noteShowing(french);
      expect(note.hasAttribute("lang")).toBe(false);
      expect(note.querySelector('[lang="en"]')).toBeNull();
      // The nearest language on the way up is the page language.
      expect(note.closest("[lang]")?.getAttribute("lang")).toBe("fr");
      await expectOneSend("fr");
    });
  });
});

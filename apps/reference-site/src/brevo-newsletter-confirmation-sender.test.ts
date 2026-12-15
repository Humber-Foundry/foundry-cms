import { describe, expect, it, vi } from "vitest";

import { createNewsletterSignupRequestId } from "@humber-foundry/application";

import {
  createBrevoNewsletterConfirmationSender,
  newsletterConfirmationEmail,
} from "./brevo-newsletter-confirmation-sender";

const senders = Object.freeze({
  primary: { id: 1, email: "news@example.test", name: "Studio" },
});

const message = Object.freeze({
  requestId: createNewsletterSignupRequestId("newsletter_signup-1"),
  address: "reader@example.test",
  confirmationUrl: "https://example.test/newsletter/confirm?token=abc",
  senderIdentityId: "primary",
  legalFooter: "Studio · 1 Street, Town · Contact: https://example.test/contact",
  expiresAt: "2026-03-02T10:00:00.000Z",
  language: null,
});

function okResponse() {
  return new Response(JSON.stringify({ messageId: "m1" }), { status: 200 });
}

describe("newsletter confirmation message", () => {
  it("carries the link and the same legal footer a campaign carries", () => {
    const email = newsletterConfirmationEmail(message, "en");
    expect(email.text).toContain(message.confirmationUrl);
    expect(email.text).toContain(message.legalFooter);
    expect(email.subject).toBe("Please confirm your newsletter signup");
  });

  it("says in English when the link stops working, in the same form as before", () => {
    expect(newsletterConfirmationEmail(message, "en").text).toContain(
      "The link works until Mon, 02 Mar 2026 10:00:00 GMT.",
    );
  });

  it("says plainly that nothing happens without the link", () => {
    expect(newsletterConfirmationEmail(message, "en").text).toContain(
      "Nothing happens without the link.",
    );
  });
});

describe("brevo newsletter confirmation sender", () => {
  it("sends one transactional message to the address", async () => {
    const fetcher = vi.fn(async () => okResponse());
    const sender = createBrevoNewsletterConfirmationSender({
      apiKey: "api-key",
      defaultLanguage: "en",
      senders,
      fetcher: fetcher as unknown as typeof fetch,
    });
    expect(await sender.send(message)).toStrictEqual({ outcome: "sent" });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("https://api.brevo.com/v3/smtp/email");
    const body = JSON.parse(String(init.body)) as {
      to: ReadonlyArray<{ email: string }>;
      sender: { email: string };
    };
    expect(body.to).toStrictEqual([{ email: message.address }]);
    expect(body.sender.email).toBe("news@example.test");
  });

  it("writes the message in the signup language, and in the default language when it has none (#303)", async () => {
    const sent: Array<{ subject: string; textContent: string }> = [];
    const fetcher = vi.fn(async (_url: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)));
      return okResponse();
    });
    const sender = createBrevoNewsletterConfirmationSender({
      apiKey: "api-key",
      defaultLanguage: "en",
      senders,
      fetcher: fetcher as unknown as typeof fetch,
    });
    await sender.send({ ...message, language: "fr" });
    await sender.send(message);

    const [french, english] = sent;
    expect(french!.subject).toBe(
      "Veuillez confirmer votre inscription à l’infolettre",
    );
    expect(french!.textContent).toContain(
      "Quelqu’un a demandé d’ajouter cette adresse à notre infolettre.",
    );
    expect(french!.textContent).toContain(
      "Sinon, ignorez ce message. Rien ne se passera sans le lien.",
    );
    expect(french!.textContent).toContain("Le lien est valide jusqu’au 2 mars 2026");
    expect(french!.textContent).toContain(message.legalFooter);
    expect(english!.subject).toBe("Please confirm your newsletter signup");
    expect(english!.textContent).toContain(
      "Somebody asked to add this address to our newsletter.",
    );
  });

  it("gives up rather than retry when the sender identity is unknown", async () => {
    const fetcher = vi.fn(async () => okResponse());
    const sender = createBrevoNewsletterConfirmationSender({
      apiKey: "api-key",
      defaultLanguage: "en",
      senders: {},
      fetcher: fetcher as unknown as typeof fetch,
    });
    expect(await sender.send(message)).toStrictEqual({
      outcome: "permanent_failure",
    });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("asks to retry when the provider is busy or broken", async () => {
    for (const status of [408, 429, 500, 503]) {
      const sender = createBrevoNewsletterConfirmationSender({
        apiKey: "api-key",
        senders,
        defaultLanguage: "en",
        fetcher: (async () =>
          new Response("", { status })) as unknown as typeof fetch,
      });
      expect(await sender.send(message)).toStrictEqual({ outcome: "retry" });
    }
  });

  it("asks to retry when the request never completes", async () => {
    const sender = createBrevoNewsletterConfirmationSender({
      apiKey: "api-key",
      defaultLanguage: "en",
      senders,
      fetcher: (async () => {
        throw new Error("network");
      }) as unknown as typeof fetch,
    });
    expect(await sender.send(message)).toStrictEqual({ outcome: "retry" });
  });

  it("gives up on a refusal the provider will repeat", async () => {
    const sender = createBrevoNewsletterConfirmationSender({
      apiKey: "api-key",
      defaultLanguage: "en",
      senders,
      fetcher: (async () =>
        new Response("", { status: 400 })) as unknown as typeof fetch,
    });
    expect(await sender.send(message)).toStrictEqual({
      outcome: "permanent_failure",
    });
  });

  it("refuses to start without a provider key", () => {
    expect(() =>
      createBrevoNewsletterConfirmationSender({
        apiKey: "  ",
        senders,
        defaultLanguage: "en",
      }),
    ).toThrow("brevo_api_key_missing");
  });

  it("never puts the provider key in the request body", async () => {
    const fetcher = vi.fn(async () => okResponse());
    const sender = createBrevoNewsletterConfirmationSender({
      apiKey: "a-secret-api-key",
      senders,
      defaultLanguage: "en",
      fetcher: fetcher as unknown as typeof fetch,
    });
    await sender.send(message);
    const [, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(String(init.body)).not.toContain("a-secret-api-key");
  });
});

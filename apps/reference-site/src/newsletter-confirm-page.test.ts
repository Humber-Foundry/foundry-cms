import { describe, expect, it, vi } from "vitest";

import { NewsletterConfirmationExpiredError } from "@humber-foundry/application";

import {
  newsletterConfirmAction,
  newsletterConfirmPage,
  type NewsletterConfirmPageDependencies,
} from "./newsletter-confirm-page";

/**
 * The `lang` value on a confirmation link is not signed (#303). It may only
 * choose the language of the page. It must never change what the page does.
 */
const origin = "https://example.test";

function dependencies(confirm = vi.fn().mockResolvedValue({ outcome: "confirmed" })) {
  const value: NewsletterConfirmPageDependencies = {
    loadApplication: async () =>
      ({ confirmSignup: confirm }) as unknown as Awaited<
        ReturnType<NewsletterConfirmPageDependencies["loadApplication"]>
      >,
    defaultLanguage: "en",
    siteLanguages: ["en", "fr"],
  };
  return { value, confirm };
}

function post(query: string) {
  return new Request(`${origin}/newsletter/confirm${query}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: "token=abc",
  });
}

describe("the confirmation page in the signup language (#303)", () => {
  it("shows the button page in the language the link names", async () => {
    const text = await newsletterConfirmPage(
      new Request(`${origin}/newsletter/confirm?token=abc&lang=fr`),
      dependencies().value,
    ).text();
    expect(text).toContain('lang="fr"');
    expect(text).toContain("Confirmer l’inscription");
    // The form posts back to the same address, so the answer keeps the language.
    expect(text).toContain('<form method="post">');
  });

  it("uses the default language for a language the site does not have, or none", async () => {
    for (const query of ["?token=abc&lang=de", "?token=abc&lang=%3Cb%3E", "?token=abc"]) {
      const text = await newsletterConfirmPage(
        new Request(`${origin}/newsletter/confirm${query}`),
        dependencies().value,
      ).text();
      expect(text, query).toContain('lang="en"');
      expect(text, query).toContain("Confirm signup");
    }
  });

  it("confirms the same way whatever language the link names", async () => {
    const results = [];
    for (const query of ["?lang=fr", "?lang=de", ""]) {
      const { value, confirm } = dependencies();
      const response = await newsletterConfirmAction(post(query), value);
      expect(confirm).toHaveBeenCalledExactlyOnceWith({ token: "abc" });
      results.push(response.status);
    }
    expect(results).toEqual([200, 200, 200]);
  });

  it("says the result in the language the link names, and in the default language otherwise", async () => {
    const french = await newsletterConfirmAction(post("?lang=fr"), dependencies().value);
    expect(await french.text()).toContain("Votre inscription est confirmée");
    const unknown = await newsletterConfirmAction(post("?lang=xx"), dependencies().value);
    expect(await unknown.text()).toContain("You are on the list");
  });

  it("refuses an expired link the same way in every language", async () => {
    const expired = () =>
      dependencies(vi.fn().mockRejectedValue(new NewsletterConfirmationExpiredError())).value;
    const french = await newsletterConfirmAction(post("?lang=fr"), expired());
    const english = await newsletterConfirmAction(post(""), expired());
    expect(french.status).toBe(english.status);
    expect(await french.text()).toContain("Ce lien de confirmation n’est plus valide");
    expect(await english.text()).toContain("This confirmation link is no longer valid");
  });
});

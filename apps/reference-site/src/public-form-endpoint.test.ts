import { describe, expect, it, vi } from "vitest";

import type { AcceptPublicFormCommand } from "@humber-foundry/application";

import {
  publicFormSubmissionResponse,
  type PublicFormEndpointDependencies,
} from "./public-form-endpoint";

/** The envelope a page cached from before page languages still sends. */
const envelopeWithoutLanguage = {
  schemaVersion: "1.0.0",
  submissionId: "00000000-0000-4000-8000-000000000303",
  fields: { name: "Ada", message: "Hello" },
  turnstileToken: "browser-token",
  honeypot: "",
  startedAt: "2026-07-27T19:59:00.000Z",
};

function send(body: unknown) {
  const accept = vi.fn<PublicFormEndpointDependencies["accept"]>(
    async () => ({ receiptId: "receipt_1" }),
  );
  const dependencies: PublicFormEndpointDependencies = {
    readStatus: vi.fn(),
    accept,
    siteLanguages: ["en", "fr"],
  };
  const response = publicFormSubmissionResponse(
    new Request("https://foundry.example/api/forms/contact/submissions", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://foundry.example",
      },
      body: JSON.stringify(body),
    }),
    "contact",
    dependencies,
  );
  return { response, accept };
}

function acceptedCommand(
  accept: ReturnType<typeof send>["accept"],
): AcceptPublicFormCommand {
  expect(accept).toHaveBeenCalledTimes(1);
  return accept.mock.calls[0]![0];
}

describe("the public form route and the page language", () => {
  it("accepts a message from a cached page that sends no language, and passes none on", async () => {
    const { response, accept } = send(envelopeWithoutLanguage);

    expect((await response).status).toBe(201);
    expect(acceptedCommand(accept)).not.toHaveProperty("pageLanguage");
  });

  it("passes the language of the page on as the page language", async () => {
    const { response, accept } = send({
      ...envelopeWithoutLanguage,
      language: "fr",
    });

    expect((await response).status).toBe(201);
    const command = acceptedCommand(accept);
    expect(command.pageLanguage).toBe("fr");
    expect(command).not.toHaveProperty("language");
  });

  it.each([
    ["a language the site does not serve", "de"],
    ["a language that is not text", 7],
    ["an empty language", ""],
    ["a null language", null],
  ])("refuses %s like any other invalid envelope", async (_name, language) => {
    const { response, accept } = send({ ...envelopeWithoutLanguage, language });

    const answer = await response;
    expect(answer.status).toBe(400);
    await expect(answer.json()).resolves.toEqual({
      error: "submission_rejected",
    });
    expect(accept).not.toHaveBeenCalled();
  });

  it("still refuses a key the envelope does not have", async () => {
    const { response, accept } = send({
      ...envelopeWithoutLanguage,
      language: "fr",
      note: "extra",
    });

    expect((await response).status).toBe(400);
    expect(accept).not.toHaveBeenCalled();
  });
});

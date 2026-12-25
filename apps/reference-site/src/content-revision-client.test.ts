import { describe, expect, it, vi } from "vitest";

import type { PageComposition } from "@humber-foundry/site-definition";

import {
  saveRefusalMessage,
  sendContentRevisionAttempt,
  sendHumanMutationAttempt,
} from "./content-revision-client";
import { installedPageComponentRegistry } from "../foundry/page-components";
import { installedSiteDefinition } from "../foundry/site-definition";

describe("content revision client", () => {
  it("refreshes an expired mutation token and retries the same attempt", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json(
          { error: "request_check_failed" },
          { status: 403 },
        ),
      )
      .mockResolvedValueOnce(
        Response.json({ mutationToken: "fresh-token" }),
      )
      .mockResolvedValueOnce(
        Response.json({ revision: 3 }, { status: 201 }),
      );
    const attempt = {
      body: '{"baseRevision":2}',
      idempotencyKey: "content-save-client-0001",
    };

    const result = await sendContentRevisionAttempt({
      attempt,
      mutationToken: "expired-token",
      fetcher,
    });

    expect(result.response.status).toBe(201);
    expect(result.mutationToken).toBe("fresh-token");
    expect(fetcher).toHaveBeenNthCalledWith(
      3,
      "/api/foundry-cms/revisions",
      expect.objectContaining({
        body: attempt.body,
        headers: expect.objectContaining({
          "idempotency-key": attempt.idempotencyKey,
          "x-foundry-csrf": "fresh-token",
        }),
      }),
    );
  });

  it("sends a non-revisions route's mutation but still refreshes the token from revisions", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json(
          { error: "request_check_failed" },
          { status: 403 },
        ),
      )
      .mockResolvedValueOnce(
        Response.json({ mutationToken: "fresh-token" }),
      )
      .mockResolvedValueOnce(
        Response.json({ schedule: { id: "schedule-1" } }, { status: 201 }),
      );
    const attempt = {
      body: '{"operation":"activate_schedule"}',
      idempotencyKey: "activate-blog-post-schedule-0001",
    };

    const result = await sendHumanMutationAttempt({
      url: "/api/foundry-cms/blog-operations",
      attempt,
      mutationToken: "expired-token",
      fetcher,
    });

    expect(result.response.status).toBe(201);
    expect(result.mutationToken).toBe("fresh-token");
    expect(fetcher).toHaveBeenNthCalledWith(
      1,
      "/api/foundry-cms/blog-operations",
      expect.objectContaining({ body: attempt.body }),
    );
    expect(fetcher).toHaveBeenNthCalledWith(
      2,
      "/api/foundry-cms/revisions",
      expect.objectContaining({ cache: "no-store" }),
    );
    expect(fetcher).toHaveBeenNthCalledWith(
      3,
      "/api/foundry-cms/blog-operations",
      expect.objectContaining({
        headers: expect.objectContaining({ "x-foundry-csrf": "fresh-token" }),
      }),
    );
  });
});

describe("saveRefusalMessage (#434)", () => {
  it("shows the sentence of a refusal that names no single field", () => {
    const sentence =
      'Section id section_hero is on the home page and page "About" (/about). Remove one of these sections, then save again.';
    expect(saveRefusalMessage({ sections: sentence })).toBe(sentence);
  });

  it("shows the sentence when the refusal of a reused section id names the section", () => {
    const sentence =
      'Section id about_hero is on the home page and page "About" (/about). Remove one of these sections, then save again.';
    expect(saveRefusalMessage({ "about_hero.id": sentence })).toBe(sentence);
  });

  it("names the section when the refusal names a section and no field of its page (#548)", () => {
    expect(
      saveRefusalMessage(
        { "section_hero.primaryAction": "This component scaffolding is protected by the Site Definition." },
        installedSiteDefinition,
        installedPageComponentRegistry,
      ),
    ).toBe(
      "The section \u201cHero\u201d could not be put back, so your changes are not saved. Delete the section, and saving goes on. Your other changes stay.",
    );
  });

  it("names the section from the sent attempt, or says a deleted section when no label is found (#548)", () => {
    const hero = installedSiteDefinition.pages[0]!.sections.find(({ id }) => id === "section_hero")!;
    // The draft no longer holds the hero: the save resent an older attempt.
    const draft = {
      ...installedSiteDefinition,
      pages: installedSiteDefinition.pages.map((candidate) => ({
        ...candidate,
        sections: candidate.sections.filter(({ id }) => id !== "section_hero"),
      })),
    };
    const retired = { id: "section_retired", type: "registered", component: "retiredWidget", props: {} };
    const sent = [{ slotId: "slot_home_sections", components: [hero, retired] }] as PageComposition[];
    const refusal = "This component scaffolding is protected by the Site Definition.";

    expect(
      saveRefusalMessage({ "section_hero.primaryAction": refusal }, draft, installedPageComponentRegistry, sent),
      "the sentence for a section only the attempt holds",
    ).toBe(
      "The section \u201cHero\u201d could not be put back, so your changes are not saved. Delete the section, and saving goes on. Your other changes stay.",
    );
    expect(
      saveRefusalMessage({ "section_retired.component": refusal }, draft, installedPageComponentRegistry, sent),
      "the sentence for a section with no label",
    ).toBe(
      "A deleted section could not be put back, so your changes are not saved. Delete the section, and saving goes on. Your other changes stay.",
    );
  });

  // A guard: this passes on the code before #548 too. A refusal of a field
  // the editor shows is shown beside that field.
  it("points at the highlighted field when the refusal names a field of the section", () => {
    expect(
      saveRefusalMessage(
        { "section_hero.title": "Enter a title." },
        installedSiteDefinition,
        installedPageComponentRegistry,
      ),
    ).toBe("Review the highlighted fields.");
  });

  it("shows the sentence of a refusal of a page's section list, not the highlighted fields (#554)", () => {
    expect(saveRefusalMessage({ slot_home_sections: "Use at most 12 components." })).toBe(
      "Use at most 12 sections on this page.",
    );
  });

  it("points at the highlighted fields for any other refusal", () => {
    expect(saveRefusalMessage({ "site.name": "Enter a name." })).toBe(
      "Review the highlighted fields.",
    );
  });
});

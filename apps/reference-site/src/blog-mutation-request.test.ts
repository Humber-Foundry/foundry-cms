import { describe, expect, it } from "vitest";

import {
  createRichTextDocumentFromPlainText,
  serializeRichTextDocument,
} from "@humber-foundry/site-definition";

import { installedSiteDefinition } from "@/foundry/site-definition";

import { parseBlogMutation } from "./blog-mutation-request";

/**
 * The date a dashboard save of a post sends (#271, ADR-0077). The route's
 * reader checks it by the same rule as the site definition.
 */
function editWithDate(publishedOn: string) {
  return {
    operation: "edit_blog_post",
    workspaceId: "workspace_post_date",
    schemaVersion: installedSiteDefinition.schemaVersion,
    baseRevision: 1,
    postId: "00000000-0000-4000-8000-000000000271",
    post: {
      slug: "tide-notes",
      title: "Tide notes",
      excerpt: "What the tides taught us.",
      seo: { title: "", description: "", keywords: [], shareImage: null },
      mainImage: null,
      body: serializeRichTextDocument(
        createRichTextDocumentFromPlainText("What the tides taught us."),
      ),
      publishedOn,
    },
  };
}

describe("the date in a dashboard save of a post", () => {
  it("refuses a day that does not exist", () => {
    expect(() => parseBlogMutation(editWithDate("2026-02-31"))).toThrow(
      "blog_command_invalid",
    );
  });

  it("refuses a year that starts with 0", () => {
    for (const date of ["0000-01", "0000-01-01", "0021-05-01"]) {
      expect(() => parseBlogMutation(editWithDate(date)), date).toThrow("blog_command_invalid");
    }
  });
});

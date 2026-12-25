import { describe, expect, it } from "vitest";

import {
  BlogPostSchemaError,
  RICH_TEXT_VERSION,
  createBlogPostDefinition,
  createBlogPostId,
  createRichTextDocumentFromPlainText,
  editBlogPostDefinition,
  referenceSiteDefinition,
  type BlogPost,
  type RichTextDocument,
  type SiteDefinition,
} from "./index";

/**
 * Issue #521: the blog's own create and edit refuse a required post body
 * with no visible text, as the field rule does (#516). The dashboard form
 * and the MCP blog tools both write through these two functions.
 */
const postId = createBlogPostId("00000000-0000-4000-8000-000000000521");

const document = (children: unknown[]) =>
  ({ version: RICH_TEXT_VERSION, type: "document", children }) as RichTextDocument;
const paragraph = (text: string) => ({
  type: "paragraph",
  children: text === "" ? [] : [{ type: "text", text, marks: [] }],
});
const picture = { type: "image", src: "/api/media/asset_521", alt: "A boat" };

const blankBodies = [
  { name: "an empty body", body: document([]) },
  // The body the ticket saw stored.
  { name: "a body of one empty paragraph", body: document([paragraph("")]) },
  { name: "a body of only spaces", body: document([paragraph("   ")]) },
  { name: "a body with a picture and no words", body: document([picture]) },
];

function content(body: RichTextDocument): Omit<
  BlogPost,
  "id" | "revision" | "collectionState" | "targetVisibility"
> {
  return {
    slug: "blank-body-check",
    title: "Open day",
    excerpt: "What to expect.",
    seo: { title: "", description: "", keywords: [], shareImage: null },
    mainImage: null,
    body,
  };
}

function siteWithPost(): SiteDefinition {
  return createBlogPostDefinition(
    referenceSiteDefinition,
    referenceSiteDefinition.site.id,
    { id: postId, ...content(createRichTextDocumentFromPlainText("Doors open at ten.")) },
  );
}

function refusalCode(write: () => unknown): string | null {
  try {
    write();
  } catch (error) {
    if (error instanceof BlogPostSchemaError) return error.code;
    throw error;
  }
  return null;
}

describe("a blog post body with no visible text (#521)", () => {
  it.each(blankBodies)("is refused on create: $name", ({ body }) => {
    expect(
      refusalCode(() =>
        createBlogPostDefinition(
          referenceSiteDefinition,
          referenceSiteDefinition.site.id,
          { id: postId, ...content(body) },
        ),
      ),
    ).toBe("post_body_blank");
  });

  it.each(blankBodies)("is refused on edit: $name", ({ body }) => {
    const site = siteWithPost();
    expect(
      refusalCode(() =>
        editBlogPostDefinition(site, site.site.id, postId, content(body)),
      ),
    ).toBe("post_body_blank");
  });

  // A guard: it also passes without the #521 refusal. It checks that
  // the refusal does not refuse a body with words.
  it("is accepted with words, and with a picture and words", () => {
    const site = siteWithPost();
    const body = document([picture, paragraph("New words")]);
    const edited = editBlogPostDefinition(site, site.site.id, postId, content(body));
    expect(edited.blog.posts.find(({ id }) => id === postId)?.body).toEqual(body);
  });
});

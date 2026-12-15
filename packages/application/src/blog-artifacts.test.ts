import { describe, expect, it } from "vitest";

import {
  createBlogPostId,
  createBlogPostRenderModel,
  createBlogPostRenderModels,
  createRichTextDocumentFromPlainText,
  referenceSiteDefinition,
  setTranslation,
  type BlogPost,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import { createBlogPostArtifactFingerprint } from "./blog-artifacts";
import { canonicalJson, sha256Text } from "./deterministic-hash";

describe("blog post artifact fingerprint", () => {
  it("binds the exact stable revision and rendered post inputs", async () => {
    const post = {
      id: createBlogPostId(
        "00000000-0000-4000-8000-000000000009",
      ),
      revision: 1,
      collectionState: "active" as const,
      targetVisibility: "public" as const,
      slug: "exact-pipeline",
      title: "Exact pipeline",
      excerpt: "Published through the site pipeline.",
      seo: {
        title: "Exact pipeline | Foundry",
        description: "A post using the exact site publication pipeline.",
        keywords: [],
        shareImage: null,
      },
      mainImage: null,
      body: createRichTextDocumentFromPlainText("Exact post body."),
    };
    const fingerprint = await createBlogPostArtifactFingerprint({
      definition: referenceSiteDefinition,
      post,
      schemaVersion: referenceSiteDefinition.schemaVersion,
      rendererVersion: "renderer-v1",
    });

    expect(fingerprint).toEqual({
      postId: "00000000-0000-4000-8000-000000000009",
      postRevisionId: "ba3910c5-f244-8ac9-9568-f0b53b831e2b",
      revision: 1,
      contentHash:
        "8a7559c553ea74f71b3db40d2dd622f6e1f905f8c91616867ce0a95739ebae50",
      schemaVersion: "1.8.0",
      rendererVersion: "renderer-v1",
      serializationVersion: "foundry.post-artifact.v1",
      renderedBytesHash:
        "5f3c1e802bd9cb7ffe1aca87f6a7d08c107c37741c53f57c63c1a369b15bac65",
      value:
        "ede2e3b601172da70665a3de6ef7e38c478311fca6652ea6e267954c35108de7",
    });

    const changedChrome = await createBlogPostArtifactFingerprint({
      definition: {
        ...referenceSiteDefinition,
        site: {
          ...referenceSiteDefinition.site,
          footer: "Changed route chrome",
        },
      },
      post,
      schemaVersion: referenceSiteDefinition.schemaVersion,
      rendererVersion: "renderer-v1",
    });
    expect(changedChrome).toMatchObject({
      postRevisionId: fingerprint.postRevisionId,
      contentHash: fingerprint.contentHash,
    });
    expect(changedChrome.renderedBytesHash).not.toBe(
      fingerprint.renderedBytesHash,
    );
    expect(changedChrome.value).not.toBe(fingerprint.value);

    // The SEO and sharing block decides what a search result and a link
    // preview say, so it is part of what a human approved. Changing it must
    // produce a different content hash, or an old approval could cover copy
    // the approver never saw.
    const changedShareImage = await createBlogPostArtifactFingerprint({
      definition: referenceSiteDefinition,
      post: {
        ...post,
        seo: {
          ...post.seo,
          shareImage: { url: "https://cdn.example.com/card.png", alt: "Card" },
        },
      },
      schemaVersion: referenceSiteDefinition.schemaVersion,
      rendererVersion: "renderer-v1",
    });
    expect(changedShareImage.contentHash).not.toBe(fingerprint.contentHash);

    const changedKeywords = await createBlogPostArtifactFingerprint({
      definition: referenceSiteDefinition,
      post: { ...post, seo: { ...post.seo, keywords: ["pipeline"] } },
      schemaVersion: referenceSiteDefinition.schemaVersion,
      rendererVersion: "renderer-v1",
    });
    expect(changedKeywords.contentHash).not.toBe(fingerprint.contentHash);
  });

  describe("in every language of the site (#302)", () => {
    const post: BlogPost = {
      id: createBlogPostId("00000000-0000-4000-8000-000000000302"),
      revision: 1,
      collectionState: "active",
      targetVisibility: "public",
      slug: "open-day",
      title: "Open day",
      excerpt: "What to expect.",
      seo: { title: "", description: "", keywords: [], shareImage: null },
      mainImage: null,
      body: createRichTextDocumentFromPlainText("Doors open at ten."),
    };
    const twoLanguages: SiteDefinition = {
      ...referenceSiteDefinition,
      site: {
        ...referenceSiteDefinition.site,
        languages: { default: "en", available: ["en", "fr"], addressMode: "prefixed" },
      },
      blog: { ...referenceSiteDefinition.blog, posts: [post] },
    };
    const fingerprint = (definition: SiteDefinition) =>
      createBlogPostArtifactFingerprint({
        definition,
        post: definition.blog.posts.find(({ id }) => id === post.id)!,
        schemaVersion: definition.schemaVersion,
        rendererVersion: "renderer-v1",
      });

    it("hashes the one default-language model on a one-language site, byte for byte as before", async () => {
      const oneLanguage: SiteDefinition = {
        ...referenceSiteDefinition,
        blog: { ...referenceSiteDefinition.blog, posts: [post] },
      };

      expect((await fingerprint(oneLanguage)).renderedBytesHash).toBe(
        await sha256Text(
          canonicalJson(createBlogPostRenderModel(oneLanguage, post)),
        ),
      );
    });

    it("hashes the models of every language on a site with more than one", async () => {
      expect((await fingerprint(twoLanguages)).renderedBytesHash).toBe(
        await sha256Text(
          canonicalJson(createBlogPostRenderModels(twoLanguages, post)),
        ),
      );
    });

    it("changes when only the French text changes", async () => {
      const french = setTranslation(
        twoLanguages,
        "fr",
        `${post.id}.title`,
        "Journée portes ouvertes",
      );
      const [before, after] = await Promise.all([
        fingerprint(twoLanguages),
        fingerprint(french),
      ]);

      expect(after.renderedBytesHash).not.toBe(before.renderedBytesHash);
      expect(after.contentHash).not.toBe(before.contentHash);
      expect(after.value).not.toBe(before.value);
    });
  });
});

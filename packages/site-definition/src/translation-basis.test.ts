import { describe, expect, it } from "vitest";

import {
  applySiteDefinitionEdits,
  createBlogPostId,
  editorLanguageView,
  createRichTextDocumentFromPlainText,
  findTranslation,
  homePage,
  referenceSiteDefinition,
  serializeRichTextDocument,
  setTranslation,
  setTranslationEntry,
  translationBasisRefusal,
  translationSaveChanges,
  updateEditableSiteField,
  type SiteDefinition,
  type SiteDefinitionEdit,
} from "./index";

/**
 * Codex round 1 on #300, finding 1: a translation keeps the default-language
 * text the translator checked (`basis`) through a save. A save edit may carry
 * that `basis`. Without it, the server sets `basis` to the text the save
 * leaves in the field, as before.
 */
const path = "section_hero.title";
const richPath = "section_contact.body";

function twoLanguageSite(): SiteDefinition {
  return {
    ...referenceSiteDefinition,
    site: {
      ...referenceSiteDefinition.site,
      languages: { default: "en", available: ["en", "fr"], addressMode: "prefixed" },
    },
  };
}

function withEnglish(definition: SiteDefinition, value: string): SiteDefinition {
  const result = updateEditableSiteField(definition, { path, value });
  if (result === null) throw new Error("no hero title");
  return result;
}

function apply(definition: SiteDefinition, edits: ReadonlyArray<SiteDefinitionEdit>) {
  return applySiteDefinitionEdits(definition, edits);
}

describe("a translation edit that carries its basis", () => {
  it("stores the basis it carries, not the current English", () => {
    const site = withEnglish(twoLanguageSite(), "English C");

    const result = apply(site, [
      { path, value: "Français", language: "fr", basis: "English B" },
    ]);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(findTranslation(result.definition, "fr", path)).toEqual({
      value: "Français",
      basis: "English B",
    });
    expect(
      updateEditableSiteField(result.definition, { path, value: "English C" }),
    ).toEqual(result.definition);
  });

  it("stores a rich-text basis as a document", () => {
    const basis = createRichTextDocumentFromPlainText("Write to us.");
    const result = apply(twoLanguageSite(), [
      {
        path: richPath,
        format: "richText",
        value: serializeRichTextDocument(createRichTextDocumentFromPlainText("Écrivez-nous.")),
        language: "fr",
        basis: serializeRichTextDocument(basis),
      },
    ]);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(findTranslation(result.definition, "fr", richPath)?.basis).toEqual(basis);
  });

  it("sets the basis to the English the save leaves when the edit carries none", () => {
    const result = apply(twoLanguageSite(), [
      { path, value: "English C" },
      { path, value: "Français", language: "fr" },
    ]);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(findTranslation(result.definition, "fr", path)?.basis).toBe("English C");
  });

  it("refuses a basis on a default-language edit", () => {
    const result = apply(twoLanguageSite(), [
      { path, value: "English", basis: "English B" },
    ]);

    expect(result).toEqual({
      ok: false,
      errors: { [path]: "Only a translation keeps the text it was checked against." },
    });
  });

  it("refuses a basis on an edit in the default language", () => {
    const result = apply(twoLanguageSite(), [
      { path, value: "English", language: "en", basis: "English B" },
    ]);

    expect(result).toEqual({
      ok: false,
      errors: { [path]: "Only a translation keeps the text it was checked against." },
    });
  });

  it("refuses a blank basis on a text that may not be blank", () => {
    const result = apply(twoLanguageSite(), [
      { path, value: "Français", language: "fr", basis: "   " },
    ]);

    expect(result).toEqual({
      ok: false,
      errors: { [path]: "Enter at least one visible character." },
    });
  });

  it("refuses a rich-text basis with no visible text", () => {
    const result = apply(twoLanguageSite(), [
      {
        path: richPath,
        format: "richText",
        value: serializeRichTextDocument(createRichTextDocumentFromPlainText("Écrivez-nous.")),
        language: "fr",
        basis: serializeRichTextDocument(createRichTextDocumentFromPlainText("")),
      },
    ]);

    expect(result).toEqual({
      ok: false,
      errors: { [richPath]: "Enter at least one visible character." },
    });
  });

  it("never stores a basis through a single-field update of the English", () => {
    const result = updateEditableSiteField(twoLanguageSite(), {
      path,
      value: "English",
      basis: "English B",
    });

    expect(result).toBeNull();
  });

  it("stores the basis a single-field translation update carries", () => {
    const site = withEnglish(twoLanguageSite(), "English C");
    const result = updateEditableSiteField(site, {
      path,
      value: "Français",
      language: "fr",
      basis: "English B",
    });

    expect(findTranslation(result!, "fr", path)).toEqual({
      value: "Français",
      basis: "English B",
    });
  });

  it("refuses a plain basis on a rich-text field, as it refuses a plain text there", () => {
    const result = apply(twoLanguageSite(), [
      {
        path: richPath,
        format: "richText",
        value: serializeRichTextDocument(createRichTextDocumentFromPlainText("Écrivez-nous.")),
        language: "fr",
        basis: "Write to us." as never,
      },
    ]);

    expect(result).toEqual({
      ok: false,
      errors: {
        [richPath]: "Rich text is invalid or contains unsupported or unsafe content.",
      },
    });
  });
});

describe("a basis checked like the text in its field", () => {
  const seoTitle = "page_home.seo.title";
  const tooLong = "x".repeat(301);

  it("refuses a basis longer than the field allows, with the message a text that long gets", () => {
    const site = twoLanguageSite();
    const longValue = apply(site, [{ path: seoTitle, value: tooLong, language: "fr" }]);
    const longBasis = apply(site, [
      { path: seoTitle, value: "Titre", language: "fr", basis: tooLong },
    ]);

    expect(longValue.ok).toBe(false);
    expect(longBasis.ok).toBe(false);
    if (longValue.ok || longBasis.ok) return;
    expect(longBasis.errors).toEqual(longValue.errors);
  });

  it("refuses a rich-text basis with a photo description longer than allowed, as it refuses such a text", () => {
    const english = createRichTextDocumentFromPlainText("Write to us.");
    const withAlt = (alt: string) =>
      JSON.stringify({
        ...english,
        children: [
          ...english.children,
          { type: "image", src: "/api/media/asset_1", alt },
        ],
      });
    const longAlt = withAlt(tooLong);
    const site = twoLanguageSite();
    const french = serializeRichTextDocument(
      createRichTextDocumentFromPlainText("Écrivez-nous."),
    );
    const longValue = apply(site, [
      { path: richPath, format: "richText", value: longAlt as never, language: "fr" },
    ]);
    const longBasis = apply(site, [
      {
        path: richPath,
        format: "richText",
        value: french,
        language: "fr",
        basis: longAlt as never,
      },
    ]);
    const shortBasis = apply(site, [
      {
        path: richPath,
        format: "richText",
        value: french,
        language: "fr",
        basis: withAlt("A photo") as never,
      },
    ]);

    expect(shortBasis.ok).toBe(true);
    expect(longValue.ok).toBe(false);
    expect(longBasis.ok).toBe(false);
    if (longValue.ok || longBasis.ok) return;
    expect(longBasis.errors).toEqual(longValue.errors);
  });

  it("accepts a basis as long as the field allows", () => {
    const result = apply(twoLanguageSite(), [
      { path: seoTitle, value: "Titre", language: "fr", basis: "x".repeat(300) },
    ]);

    expect(result.ok).toBe(true);
  });
});

describe("the basis a save sends", () => {
  it("sends no basis when the translation was checked against the English the save leaves", () => {
    const stored = setTranslation(withEnglish(twoLanguageSite(), "English A"), "fr", path, "Vieux");
    const working = setTranslation(stored, "fr", path, "Français");

    expect(translationSaveChanges(stored, working, undefined).edits).toEqual([
      { path, format: "plainText", value: "Français", language: "fr" },
    ]);
  });

  it("sends the basis the owner checked when the English changed after the check", () => {
    const stored = setTranslation(withEnglish(twoLanguageSite(), "English A"), "fr", path, "Vieux");
    const checked = setTranslation(withEnglish(stored, "English B"), "fr", path, "Vieux");
    const working = withEnglish(checked, "English C");

    expect(translationSaveChanges(stored, working, undefined).edits).toEqual([
      { path, format: "plainText", value: "Vieux", language: "fr", basis: "English B" },
    ]);
  });

  it("stores what the owner confirmed when one save changes the English and confirms the French", () => {
    const stored = setTranslation(withEnglish(twoLanguageSite(), "English A"), "fr", path, "Vieux");
    // The owner changes the English to B, then confirms the French against B.
    const working = setTranslation(withEnglish(stored, "English B"), "fr", path, "Vieux");
    const { edits } = translationSaveChanges(stored, working, undefined);

    const result = apply(stored, [{ path, value: "English B" }, ...edits]);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(findTranslation(result.definition, "fr", path)).toEqual({
      value: "Vieux",
      basis: "English B",
    });
  });

  it("compares a rich-text basis in its stored form", () => {
    const stored = setTranslation(
      twoLanguageSite(),
      "fr",
      richPath,
      createRichTextDocumentFromPlainText("Écrivez-nous."),
    );
    // The English the translation was written against: the current English.
    const english = findTranslation(stored, "fr", richPath)!.basis;
    const working = setTranslationEntry(stored, "fr", richPath, {
      value: createRichTextDocumentFromPlainText("Écrivez-nous !"),
      basis: structuredClone(english),
    });

    expect(
      translationSaveChanges(stored, working, undefined).edits.every(
        (edit) => !("basis" in edit),
      ),
    ).toBe(true);
  });
});

describe("a post's main image description and the English it was checked against (#300, #374)", () => {
  const postId = createBlogPostId("00000000-0000-4000-8000-000000000300");
  const altPath = `${postId}.mainImage.alt`;
  const excerptPath = `${postId}.excerpt`;

  function siteWithPost(): SiteDefinition {
    const site = twoLanguageSite();
    return {
      ...site,
      blog: {
        ...site.blog,
        posts: [
          {
            id: postId,
            revision: 1,
            collectionState: "active",
            targetVisibility: "public",
            slug: "open-day",
            title: "Open day",
            excerpt: "What to expect.",
            seo: { title: "", description: "", keywords: [], shareImage: null },
            mainImage: { url: "/api/media/asset_open_day", alt: "The open door" },
            body: createRichTextDocumentFromPlainText("Doors open at ten."),
          },
        ],
      },
    };
  }

  /** French for the description and the summary, then new English for both. */
  function englishChanged(): SiteDefinition {
    const translated = setTranslation(
      setTranslation(siteWithPost(), "fr", altPath, "La porte ouverte"),
      "fr",
      excerptPath,
      "À quoi s'attendre.",
    );
    const result = apply(translated, [
      { path: altPath, value: "The open gate" },
      { path: excerptPath, value: "What you will see." },
    ]);
    if (!result.ok) throw new Error(JSON.stringify(result.errors));
    return result.definition;
  }

  it("is marked for checking when its English changes, as the post summary is", () => {
    const { outOfDate } = editorLanguageView(englishChanged(), "fr");

    expect(outOfDate.has(altPath)).toBe(true);
    expect(outOfDate.has(excerptPath)).toBe(true);
  });

  it("keeps the basis a save carries, and sends the English the owner checked", () => {
    const stored = englishChanged();
    const result = apply(stored, [
      { path: altPath, value: "La porte ouverte", language: "fr", basis: "The open door" },
    ]);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(findTranslation(result.definition, "fr", altPath)).toEqual({
      value: "La porte ouverte",
      basis: "The open door",
    });
    expect(editorLanguageView(result.definition, "fr").outOfDate.has(altPath)).toBe(true);

    const working = setTranslationEntry(stored, "fr", altPath, {
      value: "La porte grande ouverte",
      basis: "The open door",
    });
    expect(translationSaveChanges(stored, working, undefined).edits).toContainEqual({
      path: altPath,
      format: "plainText",
      value: "La porte grande ouverte",
      language: "fr",
      basis: "The open door",
    });
  });
});

/**
 * #391: a basis is checked with every limit the field's text meets, through
 * one shared check. The save, load, upgrade, restore and recovery all call
 * it. A page's SEO title allows at most 300 characters.
 */
describe("the shared check of a stored basis (#391)", () => {
  const seoTitle = `${homePage(referenceSiteDefinition).id}.seo.title`;

  it("refuses a basis one character longer than the field allows", () => {
    expect(
      translationBasisRefusal(twoLanguageSite(), "fr", seoTitle, "a".repeat(301)),
    ).not.toBeNull();
  });

  it("accepts a basis at the field's limit", () => {
    expect(
      translationBasisRefusal(twoLanguageSite(), "fr", seoTitle, "a".repeat(300)),
    ).toBeNull();
  });

  it("is the check the save makes on a basis", () => {
    const result = apply(twoLanguageSite(), [
      { path: seoTitle, value: "Titre", language: "fr", basis: "a".repeat(301) },
    ]);

    expect(result.ok).toBe(false);
  });
});

/**
 * #391: a translation with no basis stays without one through a save. The
 * page editor's save carries `basis: null`, so the server does not set the
 * current English as its basis and mark it as checked.
 */
describe("a translation with no basis (#391)", () => {
  it("is saved with basis null, and stored with no basis", () => {
    const persisted = twoLanguageSite();
    const working = setTranslationEntry(persisted, "fr", path, { value: "Titre" });

    const { edits } = translationSaveChanges(persisted, working, undefined);
    expect(edits).toEqual([
      { path, format: "plainText", value: "Titre", language: "fr", basis: null },
    ]);

    const result = apply(persisted, edits);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(findTranslation(result.definition, "fr", path)).toEqual({ value: "Titre" });
    expect(editorLanguageView(result.definition, "fr").outOfDate.has(path)).toBe(true);
  });

  it("keeps no basis when a save changes other fields and not the translation", () => {
    const persisted = setTranslationEntry(twoLanguageSite(), "fr", path, {
      value: "Titre",
    });
    const working = withEnglish(persisted, "A new English title");

    const { edits } = translationSaveChanges(persisted, working, undefined);
    expect(edits).toEqual([]);

    const result = apply(persisted, [{ path, value: "A new English title" }, ...edits]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(findTranslation(result.definition, "fr", path)).toEqual({ value: "Titre" });
    expect(editorLanguageView(result.definition, "fr").outOfDate.has(path)).toBe(true);
  });

  it("gets the current English as its basis when the editor writes new text", () => {
    const persisted = setTranslationEntry(withEnglish(twoLanguageSite(), "English now"), "fr", path, {
      value: "Titre",
    });
    const working = updateEditableSiteField(persisted, {
      path,
      value: "Nouveau titre",
      language: "fr",
    });
    expect(working).not.toBeNull();

    const { edits } = translationSaveChanges(persisted, working!, undefined);
    expect(edits).toEqual([
      { path, format: "plainText", value: "Nouveau titre", language: "fr" },
    ]);
    const result = apply(persisted, edits);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(findTranslation(result.definition, "fr", path)).toEqual({
      value: "Nouveau titre",
      basis: "English now",
    });
    expect(editorLanguageView(result.definition, "fr").outOfDate.has(path)).toBe(false);
  });

  it("refuses basis null on an edit of the default-language text", () => {
    const result = apply(twoLanguageSite(), [{ path, value: "English", basis: null }]);

    expect(result.ok).toBe(false);
  });

  it("sends a rich-text translation with no basis as basis null", () => {
    const persisted = twoLanguageSite();
    const working = setTranslationEntry(persisted, "fr", richPath, {
      value: createRichTextDocumentFromPlainText("Écrivez-nous."),
    });

    expect(translationSaveChanges(persisted, working, undefined).edits).toContainEqual(
      expect.objectContaining({ path: richPath, language: "fr", basis: null }),
    );
  });
});

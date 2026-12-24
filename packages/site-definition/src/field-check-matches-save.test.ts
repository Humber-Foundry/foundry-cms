import { describe, expect, it } from "vitest";

import {
  applySiteDefinitionEdits,
  homePage,
  isSiteDefinitionWithPageComponents,
  referenceSiteDefinition,
  setTranslation,
  siteFieldEditRefusal,
  updateEditableSiteField,
  type SiteDefinition,
  type SiteDefinitionEdit,
  type SitePage,
} from "./index";

/**
 * The page field takes a text exactly when the save takes it (#525). The
 * field check runs the save's own final check, so the editor's draft never
 * holds a text that makes every later save fail.
 */

/** The save's check with no installed page components, as the field uses. */
const isDefinition = (value: unknown): value is SiteDefinition =>
  isSiteDefinitionWithPageComponents(value, undefined);

const siteId = referenceSiteDefinition.site.id;

/** A copy of the home page with its own id, address and section ids. */
function pageLike(id: string, slug: string, title: string): SitePage {
  const home = homePage(referenceSiteDefinition);
  return {
    ...structuredClone(home),
    id,
    slug,
    title,
    // A section id is unique across the whole site (ADR-0072).
    sections: structuredClone(home.sections).map((section) => ({
      ...section,
      id: `${id}_${section.id}`,
    })),
  } as SitePage;
}

type PageInput = Readonly<{ slug: string; french?: string }>;

/**
 * The reference site in English and French with page A (`page_a`) and page
 * B (`page_b`), each with an optional French web address of its own.
 */
function twoPages(
  a: PageInput,
  b: PageInput,
  languages: SiteDefinition["site"]["languages"] = {
    default: "en",
    available: ["en", "fr"],
    addressMode: "single",
  },
): SiteDefinition {
  let definition: SiteDefinition = {
    ...referenceSiteDefinition,
    site: { ...referenceSiteDefinition.site, languages },
    pages: [
      ...referenceSiteDefinition.pages,
      pageLike("page_a", a.slug, "Page A"),
      pageLike("page_b", b.slug, "Page B"),
    ],
  };
  for (const [id, page] of [
    ["page_a", a],
    ["page_b", b],
  ] as const) {
    if (page.french !== undefined) {
      definition = setTranslation(definition, "fr", `${id}.slug`, page.french);
    }
  }
  expect(isDefinition(definition)).toBe(true);
  return definition;
}

const english = twoPages({ slug: "about" }, { slug: "team" });

const fieldOk = (definition: SiteDefinition, edit: SiteDefinitionEdit) =>
  siteFieldEditRefusal(definition, edit) === null;
const saveOk = (definition: SiteDefinition, edits: ReadonlyArray<SiteDefinitionEdit>) =>
  applySiteDefinitionEdits(definition, edits, isDefinition).ok;

const incompleteEmail = "Enter a complete email address, for example name@example.com.";
const shareImageShape =
  "Enter a complete address that starts with https://, or a path on this site that starts with /.";
const siteAddressShape =
  "Enter only the start of the address, for example https://example.com.";

describe("the field takes a text exactly when the save takes it (#525)", () => {
  type Row = Readonly<{ path: string; values: ReadonlyArray<string>; french?: boolean }>;
  const rows: ReadonlyArray<Row> = [
    { path: "nav_work.href", values: ["mailto:", "mailto:name@", "mailto:name@example.com", "#bad anchor", "#work"] },
    { path: "page_a.seo.shareImage.url", values: ["https:/", "//elsewhere.com/a.png", "/a.png", "https://example.com/a.png", ""] },
    { path: `${siteId}.canonicalOrigin`, values: ["example.com", "https://example.com/path", "https://example.com/", ""] },
    { path: "page_a.seo.title", values: ["a".repeat(300), "a".repeat(301)], french: true },
    { path: "page_a.seo.description", values: ["a".repeat(1000), "a".repeat(1001)], french: true },
    { path: "page_a.seo.keywords", values: ["a".repeat(60), "a".repeat(61)], french: true },
    { path: "page_a.seo.shareImage.alt", values: ["a".repeat(300), "a".repeat(301)] },
    { path: "page_b.slug", values: ["about", "x", "team", "a-propos"], french: true },
  ];
  const withShareImage = updateEditableSiteField(english, {
    path: "page_a.seo.shareImage.url",
    value: "/a.png",
  })!;
  for (const row of rows) {
    for (const language of row.french === true ? [undefined, "fr"] : [undefined]) {
      for (const value of row.values) {
        it(`${row.path} = ${JSON.stringify(value.slice(0, 30))} in ${language ?? "en"}`, () => {
          const edit = {
            path: row.path,
            value,
            ...(language === undefined ? {} : { language }),
          } as SiteDefinitionEdit;
          const definition = row.path.endsWith(".alt") ? withShareImage : english;
          expect(
            fieldOk(definition, edit),
            `${row.path} ${JSON.stringify(value)} ${language ?? "en"}`,
          ).toBe(saveOk(definition, [edit]));
        });
      }
    }
  }
});

describe("the longest and shortest allowed values are saved (#525)", () => {
  const accepted: ReadonlyArray<Readonly<{ name: string; edit: SiteDefinitionEdit }>> = [
    { name: "an empty SEO title", edit: { path: "page_a.seo.title", value: "" } },
    { name: "an SEO title of 300 characters", edit: { path: "page_a.seo.title", value: "a".repeat(300) } },
    { name: "an SEO title of 300 emoji", edit: { path: "page_a.seo.title", value: "😀".repeat(300) } },
    { name: "an SEO description of 1000 characters", edit: { path: "page_a.seo.description", value: "a".repeat(1000) } },
    {
      name: "12 keywords of 60 characters",
      edit: {
        path: "page_a.seo.keywords",
        value: Array.from({ length: 12 }, (_, index) => `${"a".repeat(58)}${index.toString().padStart(2, "0")}`).join(", "),
      },
    },
    { name: "one keyword of one letter", edit: { path: "page_a.seo.keywords", value: "a" } },
    { name: "a share image path", edit: { path: "page_a.seo.shareImage.url", value: "/" } },
    {
      name: "a share image address of 2000 characters",
      edit: { path: "page_a.seo.shareImage.url", value: `https://example.com/${"a".repeat(2000 - 20)}` },
    },
    { name: "an empty site address", edit: { path: `${siteId}.canonicalOrigin`, value: "" } },
    { name: "a short site address", edit: { path: `${siteId}.canonicalOrigin`, value: "http://a" } },
    {
      name: "a site address of 2000 characters",
      edit: { path: `${siteId}.canonicalOrigin`, value: `https://${"a".repeat(2000 - 8)}` },
    },
    { name: "a short email", edit: { path: "nav_work.href", value: "mailto:a@b.c" } },
    { name: "a page address of one letter", edit: { path: "page_b.slug", value: "a" } },
    { name: "a page address of 120 characters", edit: { path: "page_b.slug", value: "a".repeat(120) } },
    { name: "a French SEO title of 300 emoji", edit: { path: "page_a.seo.title", value: "😀".repeat(300), language: "fr" } },
  ];
  for (const { name, edit } of accepted) {
    it(name, () => {
      expect(siteFieldEditRefusal(english, edit)).toBeNull();
      expect(saveOk(english, [edit])).toBe(true);
    });
  }
});

describe("each field's own sentence (#525)", () => {
  const sentences: ReadonlyArray<Readonly<{ edit: SiteDefinitionEdit; sentence: string }>> = [
    { edit: { path: "nav_work.href", value: "mailto:name@" }, sentence: incompleteEmail },
    { edit: { path: "nav_work.href", value: "mailto:" }, sentence: incompleteEmail },
    { edit: { path: "page_a.seo.shareImage.url", value: "https:/" }, sentence: shareImageShape },
    {
      edit: { path: "page_a.seo.shareImage.url", value: `https://example.com/${"a".repeat(2000)}` },
      sentence: "Use at most 2000 characters.",
    },
    { edit: { path: `${siteId}.canonicalOrigin`, value: "example.com" }, sentence: siteAddressShape },
    {
      edit: { path: `${siteId}.canonicalOrigin`, value: `https://${"a".repeat(2000)}` },
      sentence: "Use at most 2000 characters.",
    },
    { edit: { path: "page_a.seo.title", value: "a".repeat(301) }, sentence: "Use at most 300 characters." },
    { edit: { path: "page_a.seo.title", value: "a".repeat(301), language: "fr" }, sentence: "Use at most 300 characters." },
    { edit: { path: "page_a.seo.description", value: "a".repeat(1001) }, sentence: "Use at most 1000 characters." },
    { edit: { path: "page_a.seo.keywords", value: "a".repeat(61) }, sentence: "Use at most 60 characters in each keyword." },
  ];
  for (const { edit, sentence } of sentences) {
    it(`${edit.path} = ${JSON.stringify(edit.value.slice(0, 20))}${edit.language === undefined ? "" : ` in ${edit.language}`}`, () => {
      expect(siteFieldEditRefusal(english, edit)).toBe(sentence);
    });
  }

  it("a share image description of 301 characters", () => {
    const withImage = updateEditableSiteField(english, {
      path: "page_a.seo.shareImage.url",
      value: "/a.png",
    })!;
    expect(
      siteFieldEditRefusal(withImage, { path: "page_a.seo.shareImage.alt", value: "a".repeat(301) }),
    ).toBe("Use at most 300 characters.");
  });
});

describe("a page web address in French is compared with the French addresses (#525)", () => {
  const site = twoPages({ slug: "about", french: "a-propos" }, { slug: "contact", french: "nous-joindre" });

  it("refuses page B at A's French address, and leaves the draft as it was", () => {
    const edit = { path: "page_b.slug", value: "a-propos", language: "fr" } as const;
    expect(siteFieldEditRefusal(site, edit)).toBe("Another page already sits at /a-propos in French.");
    expect(updateEditableSiteField(site, edit)).toBeNull();
  });

  it("accepts page B at A's English address in French, because A is elsewhere in French", () => {
    const edit = { path: "page_b.slug", value: "about", language: "fr" } as const;
    expect(siteFieldEditRefusal(site, edit)).toBeNull();
    expect(saveOk(site, [edit])).toBe(true);
  });

  it("refuses an English address that a page uses in French where B has no French address", () => {
    const noFrench = twoPages({ slug: "about", french: "a-propos" }, { slug: "contact" });
    expect(siteFieldEditRefusal(noFrench, { path: "page_b.slug", value: "a-propos" })).toBe(
      "Another page already sits at /a-propos in French.",
    );
  });
});

describe("a page web address may not be the blog's word or a language tag (#525)", () => {
  const prefixed = (): SiteDefinition => {
    const site = twoPages({ slug: "about" }, { slug: "team" }, {
      default: "en",
      available: ["en", "fr"],
      addressMode: "prefixed",
      blogWords: { fr: "blogue" },
    });
    return site;
  };

  it("names the language of the blog word", () => {
    expect(
      siteFieldEditRefusal(prefixed(), { path: "page_b.slug", value: "blogue", language: "fr" }),
    ).toBe("The blog already uses /blogue in French. Choose another web address.");
  });

  it("refuses a language tag", () => {
    expect(siteFieldEditRefusal(prefixed(), { path: "page_b.slug", value: "fr" })).toBe(
      "The site already uses /fr for a language. Choose another web address.",
    );
  });
});

describe("a draft that already fails keeps the field rules only (#525)", () => {
  // A stored draft with an email link that has no address. It fails the
  // final check before any edit.
  const faulty = {
    ...english,
    site: {
      ...english.site,
      navigation: english.site.navigation.map((item) =>
        item.id === "nav_work" ? { ...item, href: "mailto:" } : item,
      ),
    },
  } as SiteDefinition;

  it("still takes another field", () => {
    expect(isDefinition(faulty)).toBe(false);
    expect(siteFieldEditRefusal(faulty, { path: `${siteId}.name`, value: "New name" })).toBeNull();
  });

  it("takes a complete link, and refuses another incomplete one with its sentence", () => {
    expect(siteFieldEditRefusal(faulty, { path: "nav_work.href", value: "mailto:name@example.com" })).toBeNull();
    expect(siteFieldEditRefusal(faulty, { path: "nav_work.href", value: "mailto:x" })).toBe(incompleteEmail);
  });
});

describe("the shared rule alone (#525)", () => {
  it("refuses a text that only the save's final check refuses", () => {
    // An anchor link must be lowercase. No field rule says so.
    expect(siteFieldEditRefusal(english, { path: "nav_work.href", value: "#Bad" })).toBe(
      "This text cannot be stored in this field.",
    );
  });
});

describe("the save's sentence for a draft that fails (#525)", () => {
  it("names no field when the edits are not blog post edits", () => {
    const faulty = {
      ...english,
      site: {
        ...english.site,
        navigation: english.site.navigation.map((item) =>
          item.id === "nav_work" ? { ...item, href: "#Bad" } : item,
        ),
      },
    } as SiteDefinition;
    expect(applySiteDefinitionEdits(faulty, [{ path: "page_a.title", value: "A" }], isDefinition)).toEqual({
      ok: false,
      errors: { draft: "One of these changes does not fit the site's rules." },
    });
  });
});

describe("the cache (#525)", () => {
  it("gives the same answer for a copy of the definition", () => {
    const edit = { path: "nav_work.href", value: "mailto:name@" } as const;
    expect(siteFieldEditRefusal(structuredClone(english), edit)).toBe(siteFieldEditRefusal(english, edit));
    const good = { path: `${siteId}.name`, value: "A name" } as const;
    expect(updateEditableSiteField(structuredClone(english), good)).toEqual(
      updateEditableSiteField(english, good),
    );
  });
});

describe("a batch of web address edits (#525)", () => {
  type Edit = Readonly<{ path: string; value: string; language?: string }>;
  const choices: ReadonlyArray<Edit> = ["page_a", "page_b"].flatMap((page) =>
    [undefined, "fr"].flatMap((language) =>
      ["about", "team", "x"].map((value) => ({
        path: `${page}.slug`,
        value,
        ...(language === undefined ? {} : { language }),
      })),
    ),
  );
  const sequences: Edit[][] = [];
  const grow = (sequence: Edit[]) => {
    if (sequence.length > 0) sequences.push(sequence);
    if (sequence.length === 3) return;
    for (const choice of choices) grow([...sequence, choice]);
  };
  grow([]);

  it("has 1884 sequences of 1 to 3 edits", () => {
    expect(sequences).toHaveLength(1884);
  });

  // A fixed sample of 200 of the 1884 lists, chosen with a fixed seed, so
  // the test fits the normal time limit and gives the same lists in every run.
  let seed = 525;
  const random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let mixed = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
  const sample = [...sequences]
    .map((sequence) => ({ sequence, key: random() }))
    .sort((first, second) => first.key - second.key)
    .slice(0, 200)
    .map(({ sequence }) => sequence);

  it("saves every list of edits the field took, as sent and with the last value per field, in a fixed sample", () => {
    const seen = new Set<string>();
    for (const sequence of sample) {
      let draft = english;
      const kept: Edit[] = [];
      for (const edit of sequence) {
        const next = updateEditableSiteField(draft, edit as SiteDefinitionEdit);
        const language = edit.language === undefined ? "English" : "French";
        seen.add(`${language} address ${next === null ? "refused" : "taken"}`);
        if (next === null) continue;
        draft = next;
        kept.push(edit);
      }
      seen.add(`${sequence.length} edits`);
      if (kept.length < sequence.length && kept.length > 0) seen.add("a list with a refused and a taken edit");
      if (kept.length === 0) continue;
      const last = [
        ...new Map(kept.map((edit) => [`${edit.language ?? ""} ${edit.path}`, edit])).values(),
      ];
      if (last.length < kept.length) seen.add("one field edited twice");
      const name = JSON.stringify(sequence);
      expect(saveOk(english, kept as SiteDefinitionEdit[]), name).toBe(true);
      expect(saveOk(english, last as SiteDefinitionEdit[]), name).toBe(true);
    }
    // A later change cannot empty the sample of a rule without a failure.
    expect([...seen].sort()).toEqual([
      "1 edits",
      "2 edits",
      "3 edits",
      "English address refused",
      "English address taken",
      "French address refused",
      "French address taken",
      "a list with a refused and a taken edit",
      "one field edited twice",
    ]);
  });

  const named: ReadonlyArray<Readonly<{ name: string; edits: ReadonlyArray<Edit> }>> = [
    {
      name: "the address moves from A to B",
      edits: [
        { path: "page_a.slug", value: "x" },
        { path: "page_b.slug", value: "about" },
      ],
    },
    {
      name: "a swap through a third address",
      edits: [
        { path: "page_a.slug", value: "x" },
        { path: "page_b.slug", value: "about" },
        { path: "page_a.slug", value: "team" },
      ],
    },
    {
      name: "a swap through a third address in French",
      edits: [
        { path: "page_a.slug", value: "x", language: "fr" },
        { path: "page_b.slug", value: "about", language: "fr" },
        { path: "page_a.slug", value: "team", language: "fr" },
      ],
    },
  ];
  for (const { name, edits } of named) {
    it(name, () => {
      let draft = english;
      for (const edit of edits) {
        const next = updateEditableSiteField(draft, edit as SiteDefinitionEdit);
        expect(next, `${name}: ${JSON.stringify(edit)}`).not.toBeNull();
        draft = next!;
      }
      expect(saveOk(english, edits as SiteDefinitionEdit[])).toBe(true);
    });
  }
});

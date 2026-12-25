import { describe, expect, it } from "vitest";

import {
  clearTranslation,
  designEditsForDesign,
  designPresets,
  homePage,
  listEditableSiteFields,
  referenceSiteDefinition,
  replacePage,
  serializeRichTextDocument,
  setTranslation,
  setTranslationEntry,
  toPageComposition,
  type SiteDefinition,
  type Translation,
} from "@humber-foundry/site-definition";

import { installedPageComponentRegistry } from "../foundry/page-components";
import { installedSiteDefinition } from "../foundry/site-definition";
import {
  draftRecoveryEdits,
  preserveStaleEdits,
  recoverStaleEdits,
  recoveryEditKey,
  translationRecoveryValues,
} from "./content-editor-recovery";
import {
  contentEditorReducer,
  contentEditorStatusLocked,
  createContentEditorState,
} from "./content-editor-history";

describe("content editor history", () => {
  it("applies a rich-text edit only when its format discriminator is preserved", () => {
    const initial = createContentEditorState({
      definition: referenceSiteDefinition,
      revision: 4,
    });
    const callToAction = homePage(referenceSiteDefinition).sections.find(
      (section) => section.type === "callToAction",
    )!;
    if (callToAction.type !== "callToAction") {
      throw new Error("expected_call_to_action_fixture");
    }
    const body = {
      ...callToAction.body,
      children: [
        {
          type: "heading" as const,
          level: 3 as const,
          children: [
            {
              type: "text" as const,
              text: "Recovered rich heading",
              marks: ["bold" as const],
            },
          ],
        },
      ],
    };

    const edited = contentEditorReducer(initial, {
      type: "edit",
      path: `${callToAction.id}.body`,
      format: "richText",
      value: serializeRichTextDocument(body),
    });
    const missingDiscriminator = contentEditorReducer(initial, {
      type: "edit",
      path: `${callToAction.id}.body`,
      value: serializeRichTextDocument(body),
    });

    expect(
      homePage(edited.workingDefinition).sections.find(
        (section) => section.id === callToAction.id,
      ),
    ).toEqual(expect.objectContaining({ body }));
    expect(missingDiscriminator).toBe(initial);
  });

  it("applies a preset's whole design as one undoable step", () => {
    const initial = createContentEditorState({
      definition: referenceSiteDefinition,
      revision: 4,
    });
    const preset = designPresets.find(({ id }) => id === "gallery")!;

    const applied = contentEditorReducer(initial, {
      type: "editMany",
      edits: designEditsForDesign(
        referenceSiteDefinition.design,
        preset.design,
      ),
    });
    const undone = contentEditorReducer(applied, { type: "undo" });

    expect(applied.workingDefinition.design).toEqual(preset.design);
    expect(applied.status).toBe("dirty");
    expect(applied.past).toHaveLength(1);
    expect(undone.workingDefinition.design).toEqual(
      referenceSiteDefinition.design,
    );
    expect(undone.status).toBe("saved");
  });

  it("keeps the draft untouched when any edit in a batch is unregistered", () => {
    const initial = createContentEditorState({
      definition: referenceSiteDefinition,
      revision: 4,
    });

    const rejected = contentEditorReducer(initial, {
      type: "editMany",
      edits: [
        { path: "design.colour.accent", value: "clay" },
        { path: "design.colour.accent", value: "not-a-registered-colour" },
      ],
    });

    expect(rejected).toBe(initial);
  });

  it("ignores a batch that changes nothing", () => {
    const initial = createContentEditorState({
      definition: referenceSiteDefinition,
      revision: 4,
    });

    expect(contentEditorReducer(initial, { type: "editMany", edits: [] })).toBe(
      initial,
    );
  });

  it("locks mutation controls until a structural conflict is recovered", () => {
    expect(contentEditorStatusLocked("conflict")).toBe(true);
    expect(contentEditorStatusLocked("stale")).toBe(true);
    // A running save does not lock edits (#326).
    expect(contentEditorStatusLocked("saving")).toBe(false);
    expect(contentEditorStatusLocked("dirty")).toBe(false);
    expect(contentEditorStatusLocked("saved")).toBe(false);
  });

  it("undoes and redoes working copy without mutating the persisted revision", () => {
    const initial = createContentEditorState({
      definition: referenceSiteDefinition,
      revision: 4,
    });
    const edited = contentEditorReducer(initial, {
      type: "edit",
      path: "section_hero.title",
      value: "Working headline",
    });
    const undone = contentEditorReducer(edited, { type: "undo" });
    const redone = contentEditorReducer(undone, { type: "redo" });

    expect(edited.persistedRevision).toBe(4);
    expect(undone.persistedRevision).toBe(4);
    expect(undone.workingDefinition).toEqual(referenceSiteDefinition);
    expect(redone.persistedRevision).toBe(4);
    expect(homePage(redone.workingDefinition).sections[0]).toEqual(
      expect.objectContaining({ title: "Working headline" }),
    );
  });

  it("undoes visual composition as one editor action", () => {
    const initial = createContentEditorState({
      definition: referenceSiteDefinition,
      revision: 4,
    });
    const definition = {
      ...referenceSiteDefinition,
      pages: [
        {
          ...homePage(referenceSiteDefinition),
          sections: [...homePage(referenceSiteDefinition).sections].reverse(),
        },
      ],
    } as SiteDefinition;
    const composed = contentEditorReducer(initial, {
      type: "compose",
      definition,
    });
    const undone = contentEditorReducer(composed, { type: "undo" });

    expect(homePage(composed.workingDefinition).sections[0]?.id).toBe(
      "section_contact",
    );
    expect(composed.projectionVersion).toBe(initial.projectionVersion);
    expect(undone.projectionVersion).toBe(initial.projectionVersion + 1);
    expect(undone.workingDefinition).toEqual(referenceSiteDefinition);
    expect(undone.persistedRevision).toBe(4);
  });

  it("marks a semantically restored composition as saved", () => {
    const initial = createContentEditorState({
      definition: referenceSiteDefinition,
      revision: 4,
    });
    const changed = {
      ...referenceSiteDefinition,
      pages: [
        {
          ...homePage(referenceSiteDefinition),
          sections: [...homePage(referenceSiteDefinition).sections].reverse(),
        },
      ],
    } as SiteDefinition;
    const dirty = contentEditorReducer(initial, {
      type: "compose",
      definition: changed,
    });
    const restored = contentEditorReducer(dirty, {
      type: "compose",
      definition: structuredClone(referenceSiteDefinition),
    });

    expect(restored.status).toBe("saved");
  });

  it("marks semantically persisted clones as saved after undo and redo", () => {
    const initial = createContentEditorState({
      definition: referenceSiteDefinition,
      revision: 4,
    });
    const cloned = contentEditorReducer(initial, {
      type: "compose",
      definition: structuredClone(referenceSiteDefinition),
    });
    const edited = contentEditorReducer(cloned, {
      type: "edit",
      path: "section_hero.title",
      value: "Working headline",
    });
    const undoneToClone = contentEditorReducer(edited, { type: "undo" });
    const undoneToOriginal = contentEditorReducer(undoneToClone, {
      type: "undo",
    });
    const redoneToClone = contentEditorReducer(undoneToOriginal, {
      type: "redo",
    });

    expect(undoneToClone.status).toBe("saved");
    expect(redoneToClone.status).toBe("saved");
  });

  it("refreshes the Puck projection for externally recovered composition", () => {
    const initial = createContentEditorState({
      definition: referenceSiteDefinition,
      revision: 4,
    });
    const recovered = {
      ...referenceSiteDefinition,
      pages: [
        {
          ...homePage(referenceSiteDefinition),
          sections: [...homePage(referenceSiteDefinition).sections].reverse(),
        },
      ],
    } as SiteDefinition;

    const next = contentEditorReducer(initial, {
      type: "compose",
      definition: recovered,
      refreshProjection: true,
    });

    expect(next.projectionVersion).toBe(initial.projectionVersion + 1);
  });

  it("draws an edit from the page field list in place, and builds the canvas again for other edits (#490)", () => {
    const initial = createContentEditorState({
      definition: referenceSiteDefinition,
      revision: 4,
    });
    const typed = contentEditorReducer(initial, {
      type: "edit",
      path: "nav_work.label",
      value: "Selected work and more",
      drawInPlace: true,
    });
    expect(typed.projectionVersion).toBe(initial.projectionVersion);
    expect(typed.fieldEditVersion).toBe(initial.fieldEditVersion + 1);
    // Still one undo step for the edit.
    expect(typed.past).toHaveLength(initial.past.length + 1);

    const recovered = contentEditorReducer(typed, {
      type: "edit",
      path: "nav_work.label",
      value: "Recovered label",
    });
    expect(recovered.projectionVersion).toBe(typed.projectionVersion + 1);
    expect(recovered.fieldEditVersion).toBe(typed.fieldEditVersion);

    // A refused edit changes neither count.
    const refused = contentEditorReducer(typed, {
      type: "edit",
      path: "no_such.field",
      value: "x",
      drawInPlace: true,
    });
    expect(refused).toBe(typed);
  });

  it("can undo after save while preserving the newly persisted revision", () => {
    const initial = createContentEditorState({
      definition: referenceSiteDefinition,
      revision: 4,
    });
    const edited = contentEditorReducer(initial, {
      type: "edit",
      path: "section_hero.title",
      value: "Saved headline",
    });
    const saved = contentEditorReducer(edited, {
      type: "saved",
      definition: edited.workingDefinition,
      revision: 5,
      sent: edited.workingDefinition,
    });
    const undone = contentEditorReducer(saved, { type: "undo" });

    expect(undone.persistedRevision).toBe(5);
    expect(homePage(undone.persistedDefinition).sections[0]).toEqual(
      expect.objectContaining({ title: "Saved headline" }),
    );
    expect(undone.workingDefinition).toEqual(referenceSiteDefinition);
    expect(undone.status).toBe("dirty");
  });

  it("surfaces a stale production base as a distinct non-retry state", () => {
    const initial = createContentEditorState({
      definition: referenceSiteDefinition,
      revision: 4,
    });
    const stale = contentEditorReducer(initial, {
      type: "failed",
      conflict: "stale",
      errors: {},
    });

    expect(stale.status).toBe("stale");
    expect(stale.persistedRevision).toBe(4);
  });

  it("shows the immutable revision acknowledged by a stale replay", () => {
    const initial = createContentEditorState({
      definition: referenceSiteDefinition,
      revision: 4,
    });
    const edited = contentEditorReducer(initial, {
      type: "edit",
      path: "section_hero.title",
      value: "Saved before deployment changed",
    });
    const stale = contentEditorReducer(edited, {
      type: "failed",
      conflict: "stale",
      acknowledgedRevision: 5,
      errors: {},
    });

    expect(stale.status).toBe("stale");
    expect(stale.persistedRevision).toBe(5);
    expect(stale.workingDefinition).toBe(edited.workingDefinition);
    expect(stale.persistedDefinition).toBe(initial.persistedDefinition);
  });

  it("keeps a stale editor locked across edit, undo, and redo actions", () => {
    const initial = createContentEditorState({
      definition: referenceSiteDefinition,
      revision: 4,
    });
    const edited = contentEditorReducer(initial, {
      type: "edit",
      path: "section_hero.title",
      value: "Unsaved headline",
    });
    const stale = contentEditorReducer(edited, {
      type: "failed",
      conflict: "stale",
      errors: {},
    });

    expect(
      contentEditorReducer(stale, {
        type: "edit",
        path: "section_hero.title",
        value: "Another headline",
      }),
    ).toBe(stale);
    expect(contentEditorReducer(stale, { type: "undo" })).toBe(stale);
    expect(contentEditorReducer(stale, { type: "redo" })).toBe(stale);
  });

  it("can initialize a reopened stale workspace as locked", () => {
    const stale = createContentEditorState({
      definition: referenceSiteDefinition,
      revision: 4,
      stale: true,
    });

    expect(stale.status).toBe("stale");
    expect(stale.persistedRevision).toBe(4);
  });

  it("advances a shared media revision head without discarding unsaved copy", () => {
    const initial = createContentEditorState({
      definition: referenceSiteDefinition,
      revision: 1,
    });
    const edited = contentEditorReducer(initial, {
      type: "edit",
      path: "section_hero.title",
      value: "Unsaved headline",
    });
    const definition = {
      ...structuredClone(referenceSiteDefinition),
      site: {
        ...structuredClone(referenceSiteDefinition.site),
        footer: "Concurrent footer",
      },
      pages: [
        {
          ...structuredClone(homePage(referenceSiteDefinition)),
          media: [
            {
              occurrenceId: "occurrence_home_hero" as const,
              revision: 1,
              asset: {
                assetId: "asset_hero",
                width: 1600,
                height: 900,
                contentType: "image/png" as const,
              },
              crop: null,
            },
          ],
        },
      ],
    };

    const synchronized = contentEditorReducer(edited, {
      type: "externalRevision",
      definition,
      revision: 2,
    });

    expect(synchronized.persistedRevision).toBe(2);
    expect(homePage(synchronized.workingDefinition).media).toEqual(
      homePage(definition).media,
    );
    expect(homePage(synchronized.workingDefinition).sections[0]).toMatchObject({
      title: "Unsaved headline",
    });
    expect(synchronized.workingDefinition.site.footer).toBe(
      "Concurrent footer",
    );
    expect(synchronized.status).toBe("dirty");
  });

  it("conflicts when an external media revision overlaps a local copy edit", () => {
    const initial = createContentEditorState({
      definition: referenceSiteDefinition,
      revision: 1,
    });
    const edited = contentEditorReducer(initial, {
      type: "edit",
      path: "section_hero.title",
      value: "Local headline",
    });
    const incoming = {
      ...structuredClone(referenceSiteDefinition),
      site: {
        ...structuredClone(referenceSiteDefinition.site),
        footer: "Concurrent footer",
      },
      pages: [
        {
          ...structuredClone(homePage(referenceSiteDefinition)),
          sections: homePage(referenceSiteDefinition).sections.map((section) =>
            section.id === "section_hero"
              ? { ...section, title: "Concurrent headline" }
              : section,
          ),
        },
      ],
    };

    const synchronized = contentEditorReducer(edited, {
      type: "externalRevision",
      definition: incoming,
      revision: 2,
    });

    expect(synchronized.persistedDefinition).toEqual(incoming);
    expect(synchronized.persistedRevision).toBe(2);
    expect(homePage(synchronized.workingDefinition).sections[0]).toEqual(
      expect.objectContaining({ title: "Local headline" }),
    );
    expect(synchronized.status).toBe("conflict");
    expect(synchronized.errors).toEqual({
      "section_hero.title":
        "This field changed elsewhere. Reload latest to reconcile your unsaved value.",
    });
  });

  it("preserves a local field edit when the incoming revision removes its section", () => {
    const initial = createContentEditorState({
      definition: referenceSiteDefinition,
      revision: 1,
    });
    const edited = contentEditorReducer(initial, {
      type: "edit",
      path: "section_hero.title",
      value: "Local headline",
    });
    const incoming = {
      ...structuredClone(referenceSiteDefinition),
      site: {
        ...structuredClone(referenceSiteDefinition.site),
        footer: "Concurrent footer",
      },
      pages: [
        {
          ...structuredClone(homePage(referenceSiteDefinition)),
          sections: homePage(referenceSiteDefinition).sections.filter(
            (section) => section.id !== "section_hero",
          ),
        },
      ],
    };

    const synchronized = contentEditorReducer(edited, {
      type: "externalRevision",
      definition: incoming,
      revision: 2,
    });

    expect(synchronized.status).toBe("conflict");
    expect(
      homePage(synchronized.persistedDefinition).sections.some(
        (section) => section.id === "section_hero",
      ),
    ).toBe(false);
    expect(homePage(synchronized.workingDefinition).sections[0]).toEqual(
      expect.objectContaining({
        id: "section_hero",
        title: "Local headline",
      }),
    );
    expect(synchronized.workingDefinition.site.footer).toBe(
      "Concurrent footer",
    );
  });

  it("conflicts when a locally removed section is edited externally", () => {
    const initial = createContentEditorState({
      definition: referenceSiteDefinition,
      revision: 1,
    });
    const locallyRemoved = {
      ...structuredClone(referenceSiteDefinition),
      pages: [
        {
          ...structuredClone(homePage(referenceSiteDefinition)),
          sections: homePage(referenceSiteDefinition).sections.filter(
            (section) => section.id !== "section_hero",
          ),
        },
      ],
    };
    const edited = contentEditorReducer(initial, {
      type: "compose",
      definition: locallyRemoved,
    });
    const incoming = {
      ...structuredClone(referenceSiteDefinition),
      pages: [
        {
          ...structuredClone(homePage(referenceSiteDefinition)),
          sections: homePage(referenceSiteDefinition).sections.map((section) =>
            section.id === "section_hero"
              ? { ...section, title: "Concurrent headline" }
              : section,
          ),
        },
      ],
    };

    const synchronized = contentEditorReducer(edited, {
      type: "externalRevision",
      definition: incoming,
      revision: 2,
    });

    expect(synchronized.status).toBe("conflict");
    expect(
      homePage(synchronized.workingDefinition).sections.some(
        (section) => section.id === "section_hero",
      ),
    ).toBe(false);
    expect(homePage(synchronized.persistedDefinition).sections[0]).toEqual(
      expect.objectContaining({
        id: "section_hero",
        title: "Concurrent headline",
      }),
    );
  });

  it("advances a shared media revision without discarding unsaved composition", () => {
    const initial = createContentEditorState({
      definition: referenceSiteDefinition,
      revision: 1,
    });
    const reordered = {
      ...structuredClone(referenceSiteDefinition),
      pages: [
        {
          ...structuredClone(homePage(referenceSiteDefinition)),
          sections: [...homePage(referenceSiteDefinition).sections].reverse(),
        },
      ],
    };
    const edited = contentEditorReducer(initial, {
      type: "compose",
      definition: reordered,
    });
    const incoming = {
      ...structuredClone(referenceSiteDefinition),
      pages: [
        {
          ...structuredClone(homePage(referenceSiteDefinition)),
          sections: homePage(referenceSiteDefinition).sections.map((section) =>
            section.id === "section_services"
              ? { ...section, title: "Concurrent services title" }
              : section,
          ),
          media: [
            {
              occurrenceId: "occurrence_home_hero" as const,
              revision: 1,
              asset: {
                assetId: "asset_hero",
                width: 1600,
                height: 900,
                contentType: "image/png" as const,
              },
              crop: null,
            },
          ],
        },
      ],
    };

    const synchronized = contentEditorReducer(edited, {
      type: "externalRevision",
      definition: incoming,
      revision: 2,
    });

    expect(
      homePage(synchronized.workingDefinition).sections.map(({ id }) => id),
    ).toEqual(homePage(reordered).sections.map(({ id }) => id));
    expect(homePage(synchronized.workingDefinition).media).toEqual(
      homePage(incoming).media,
    );
    expect(
      homePage(synchronized.workingDefinition).sections.find(
        ({ id }) => id === "section_services",
      ),
    ).toMatchObject({ title: "Concurrent services title" });
    expect(synchronized.persistedDefinition).toEqual(incoming);
    expect(synchronized.status).toBe("dirty");
  });

  it.each(["addition", "removal"] as const)(
    "surfaces a conflict for concurrent structural %s",
    (incomingChange) => {
      const initial = createContentEditorState({
        definition: referenceSiteDefinition,
        revision: 1,
      });
      const locallyReordered = {
        ...structuredClone(referenceSiteDefinition),
        pages: [
          {
            ...structuredClone(homePage(referenceSiteDefinition)),
            sections: [...homePage(referenceSiteDefinition).sections].reverse(),
          },
        ],
      };
      const edited = contentEditorReducer(initial, {
        type: "compose",
        definition: locallyReordered,
      });
      const incomingSections =
        incomingChange === "addition"
          ? [
              ...homePage(referenceSiteDefinition).sections,
              {
                ...structuredClone(
                  homePage(referenceSiteDefinition).sections[0]!,
                ),
                id: "section_concurrent_hero",
              },
            ]
          : homePage(referenceSiteDefinition).sections.slice(1);
      const incoming = {
        ...structuredClone(referenceSiteDefinition),
        pages: [
          {
            ...structuredClone(homePage(referenceSiteDefinition)),
            sections: incomingSections,
          },
        ],
      } as SiteDefinition;

      const synchronized = contentEditorReducer(edited, {
        type: "externalRevision",
        definition: incoming,
        revision: 2,
      });

      expect(synchronized.persistedDefinition).toEqual(incoming);
      expect(synchronized.status).toBe("conflict");
      expect(synchronized.errors).toHaveProperty("slot_home_sections");
      expect(
        contentEditorReducer(synchronized, {
          type: "compose",
          definition: referenceSiteDefinition,
        }),
      ).toBe(synchronized);
    },
  );

  it("adopts all concurrent fields when a clean editor receives a media revision", () => {
    const initial = createContentEditorState({
      definition: referenceSiteDefinition,
      revision: 1,
    });
    const incoming = {
      ...structuredClone(referenceSiteDefinition),
      site: {
        ...structuredClone(referenceSiteDefinition.site),
        footer: "Concurrent footer",
      },
      pages: [
        {
          ...structuredClone(homePage(referenceSiteDefinition)),
          media: [],
        },
      ],
    };

    const synchronized = contentEditorReducer(initial, {
      type: "externalRevision",
      definition: incoming,
      revision: 2,
    });

    expect(synchronized.persistedDefinition).toEqual(incoming);
    expect(synchronized.workingDefinition).toEqual(incoming);
    expect(synchronized.status).toBe("saved");
  });

  describe("translations (#299)", () => {
    const twoLanguages: SiteDefinition = {
      ...referenceSiteDefinition,
      site: {
        ...referenceSiteDefinition.site,
        languages: { default: "en", available: ["en", "fr"], addressMode: "single" },
      },
    };

    it("writes a French edit as a translation and undoes it", () => {
      const initial = createContentEditorState({ definition: twoLanguages, revision: 1 });
      const edited = contentEditorReducer(initial, {
        type: "edit",
        path: "section_hero.title",
        value: "Titre",
        language: "fr",
      });

      expect(homePage(edited.workingDefinition).sections[0]).toEqual(
        homePage(twoLanguages).sections[0],
      );
      expect(homePage(edited.workingDefinition).translations?.fr).toEqual({
        "section_hero.title": {
          value: "Titre",
          basis: "Turn a good idea into something people can use.",
        },
      });
      expect(edited.status).toBe("dirty");
      expect(contentEditorReducer(edited, { type: "undo" }).workingDefinition).toBe(
        twoLanguages,
      );
    });

    it("keeps an unsaved French text when another tab saves English text", () => {
      const initial = createContentEditorState({ definition: twoLanguages, revision: 1 });
      const edited = contentEditorReducer(initial, {
        type: "edit",
        path: "section_hero.title",
        value: "Titre",
        language: "fr",
      });
      const elsewhere = {
        ...twoLanguages,
        site: { ...twoLanguages.site, footer: "Saved in another tab." },
      };

      const merged = contentEditorReducer(edited, {
        type: "externalRevision",
        definition: elsewhere,
        revision: 2,
      });

      expect(merged.workingDefinition.site.footer).toBe("Saved in another tab.");
      expect(homePage(merged.workingDefinition).translations?.fr?.["section_hero.title"]?.value).toBe(
        "Titre",
      );
      expect(merged.status).toBe("dirty");
    });

    describe("a registered section's text in a merge", () => {
      const installedTwoLanguages: SiteDefinition = {
        ...installedSiteDefinition,
        site: {
          ...installedSiteDefinition.site,
          languages: { default: "en", available: ["en", "fr"], addressMode: "single" },
        },
      };
      const path = "section_newsletter.props.title";
      const elsewhere = {
        ...installedTwoLanguages,
        site: { ...installedTwoLanguages.site, footer: "Saved in another tab." },
      };

      it("keeps an unsaved English edit when another tab saves something else", () => {
        const initial = createContentEditorState({
          definition: installedTwoLanguages,
          revision: 1,
        });
        const edited = contentEditorReducer(initial, {
          type: "edit",
          path,
          value: "My unsaved title",
        });

        const merged = contentEditorReducer(edited, {
          type: "externalRevision",
          definition: elsewhere,
          revision: 2,
        });

        const newsletter = homePage(merged.workingDefinition).sections.find(
          ({ id }) => id === "section_newsletter",
        );
        expect(newsletter?.type === "registered" && newsletter.props.title).toBe(
          "My unsaved title",
        );
        expect(merged.workingDefinition.site.footer).toBe("Saved in another tab.");
        expect(merged.status).toBe("dirty");
      });

      it("keeps the English edit and its French translation together", () => {
        const initial = createContentEditorState({
          definition: installedTwoLanguages,
          revision: 1,
        });
        const english = contentEditorReducer(initial, {
          type: "edit",
          path,
          value: "My unsaved title",
        });
        const french = contentEditorReducer(english, {
          type: "edit",
          path,
          value: "Mon titre",
          language: "fr",
        });

        const merged = contentEditorReducer(french, {
          type: "externalRevision",
          definition: elsewhere,
          revision: 2,
        });

        const newsletter = homePage(merged.workingDefinition).sections.find(
          ({ id }) => id === "section_newsletter",
        );
        expect(newsletter?.type === "registered" && newsletter.props.title).toBe(
          "My unsaved title",
        );
        expect(
          homePage(merged.workingDefinition).translations?.fr?.[path]?.value,
        ).toBe("Mon titre");
      });

      it("conflicts when another tab saved different English text at the same field", () => {
        const initial = createContentEditorState({
          definition: installedTwoLanguages,
          revision: 1,
        });
        const edited = contentEditorReducer(initial, {
          type: "edit",
          path,
          value: "My unsaved title",
        });
        const sameField = {
          ...installedTwoLanguages,
          pages: installedTwoLanguages.pages.map((page) =>
            page.id !== homePage(installedTwoLanguages).id
              ? page
              : {
                  ...page,
                  sections: page.sections.map((section) =>
                    section.id === "section_newsletter" && section.type === "registered"
                      ? { ...section, props: { ...section.props, title: "Their title" } }
                      : section,
                  ),
                },
          ),
        };

        const merged = contentEditorReducer(edited, {
          type: "externalRevision",
          definition: sameField,
          revision: 2,
        });

        expect(merged.status).toBe("conflict");
        expect(Object.keys(merged.errors)).toContain(path);
      });
    });

    const frenchConflict = {
      '["fr","section_hero.title"]':
        "The French text of this field changed elsewhere. Reload latest to reconcile your unsaved French text.",
    };

    it("conflicts when another tab saves a different French text at the same field", () => {
      const initial = createContentEditorState({ definition: twoLanguages, revision: 1 });
      const edited = contentEditorReducer(initial, {
        type: "edit",
        path: "section_hero.title",
        value: "Titre local",
        language: "fr",
      });
      const elsewhere = setTranslation(
        twoLanguages,
        "fr",
        "section_hero.title",
        "Titre ailleurs",
      );

      const merged = contentEditorReducer(edited, {
        type: "externalRevision",
        definition: elsewhere,
        revision: 2,
      });

      expect(merged.status).toBe("conflict");
      expect(merged.errors).toEqual(frenchConflict);
      expect(
        homePage(merged.workingDefinition).translations?.fr?.["section_hero.title"]?.value,
      ).toBe("Titre local");
    });

    it("conflicts when the owner took out a French text that another tab changed", () => {
      const withFrench = setTranslation(
        twoLanguages,
        "fr",
        "section_hero.title",
        "Titre",
      );
      const initial = createContentEditorState({ definition: withFrench, revision: 1 });
      const cleared = contentEditorReducer(initial, {
        type: "compose",
        definition: clearTranslation(withFrench, "fr", "section_hero.title"),
      });
      const elsewhere = setTranslation(
        twoLanguages,
        "fr",
        "section_hero.title",
        "Titre ailleurs",
      );

      const merged = contentEditorReducer(cleared, {
        type: "externalRevision",
        definition: elsewhere,
        revision: 2,
      });

      expect(merged.status).toBe("conflict");
      expect(merged.errors).toEqual(frenchConflict);
    });

    it("keeps unsaved French text and conflicts when another tab removes its section", () => {
      const initial = createContentEditorState({ definition: twoLanguages, revision: 1 });
      const edited = contentEditorReducer(initial, {
        type: "edit",
        path: "section_hero.title",
        value: "Titre",
        language: "fr",
      });
      const elsewhere = {
        ...twoLanguages,
        pages: [
          {
            ...homePage(twoLanguages),
            sections: homePage(twoLanguages).sections.filter(
              (section) => section.id !== "section_hero",
            ),
          },
        ],
      };

      const merged = contentEditorReducer(edited, {
        type: "externalRevision",
        definition: elsewhere,
        revision: 2,
      });

      expect(merged.status).toBe("conflict");
      expect(merged.errors).toEqual(frenchConflict);
      expect(
        homePage(merged.workingDefinition).sections.some(
          (section) => section.id === "section_hero",
        ),
      ).toBe(true);
      expect(
        homePage(merged.workingDefinition).translations?.fr?.["section_hero.title"]?.value,
      ).toBe("Titre");
    });
  });
});

describe("'Reload latest' after a conflict (#299)", () => {
  const twoLanguages: SiteDefinition = {
    ...referenceSiteDefinition,
    site: {
      ...referenceSiteDefinition.site,
      languages: { default: "en", available: ["en", "fr"], addressMode: "single" },
    },
  };
  const path = "section_hero.title";

  function withHeroTitle(definition: SiteDefinition, title: string): SiteDefinition {
    return {
      ...definition,
      pages: definition.pages.map((page) =>
        page.id !== homePage(definition).id
          ? page
          : {
              ...page,
              sections: page.sections.map((section) =>
                section.id === "section_hero" ? { ...section, title } : section,
              ),
            },
      ),
    };
  }

  /**
   * What "Reload latest" stores, read back by the recovery the editor runs
   * on the reloaded draft. `latest` is the draft after the reload.
   */
  function reloadLatest(
    state: ReturnType<typeof contentEditorReducer>,
    latest: SiteDefinition,
  ) {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      removeItem: (key: string) => void values.delete(key),
      setItem: (key: string, value: string) => void values.set(key, value),
    };
    expect(
      preserveStaleEdits(
        storage,
        "recovery_reload_latest",
        "workspace_reload_latest",
        draftRecoveryEdits(
          state.persistedDefinition,
          state.workingDefinition,
          state.conflictBaseDefinition,
        ),
      ),
    ).toBe(true);
    return recoverStaleEdits(
      storage,
      "recovery_reload_latest",
      "workspace_reload_latest",
      new Map([
        ...listEditableSiteFields(latest).map(
          (field) => [field.path, field.value] as const,
        ),
        ...translationRecoveryValues(latest),
      ]),
    );
  }

  it("still offers the choice for an English text that changed elsewhere", () => {
    const initial = createContentEditorState({ definition: twoLanguages, revision: 1 });
    const edited = contentEditorReducer(initial, {
      type: "edit",
      path,
      value: "Mine",
    });
    const elsewhere = withHeroTitle(twoLanguages, "Theirs");
    const conflicted = contentEditorReducer(edited, {
      type: "externalRevision",
      definition: elsewhere,
      revision: 2,
    });
    expect(conflicted.status).toBe("conflict");

    const recovery = reloadLatest(conflicted, elsewhere);

    expect(recovery.recovered).toEqual([]);
    expect(recovery.conflicts.map(recoveryEditKey)).toEqual([path]);
    expect(recovery.conflicts[0]).toMatchObject({ value: "Mine", currentValue: "Theirs" });
  });

  it("still offers the choice after a later revision from elsewhere", () => {
    const initial = createContentEditorState({ definition: twoLanguages, revision: 1 });
    const edited = contentEditorReducer(initial, {
      type: "edit",
      path,
      value: "Mine",
    });
    const elsewhere = withHeroTitle(twoLanguages, "Theirs");
    const conflicted = contentEditorReducer(edited, {
      type: "externalRevision",
      definition: elsewhere,
      revision: 2,
    });
    const later = {
      ...elsewhere,
      site: { ...elsewhere.site, footer: "A later save elsewhere." },
    };
    const stillConflicted = contentEditorReducer(conflicted, {
      type: "externalRevision",
      definition: later,
      revision: 3,
    });
    expect(stillConflicted.status).toBe("conflict");

    const recovery = reloadLatest(stillConflicted, later);

    expect(recovery.recovered).toEqual([]);
    expect(recovery.conflicts.map(recoveryEditKey)).toEqual([path]);
  });

  it("still offers the choice for a French text that changed elsewhere", () => {
    const withFrench = setTranslation(twoLanguages, "fr", path, "Base");
    const initial = createContentEditorState({ definition: withFrench, revision: 1 });
    const edited = contentEditorReducer(initial, {
      type: "edit",
      path,
      value: "Mine",
      language: "fr",
    });
    const elsewhere = setTranslation(twoLanguages, "fr", path, "Theirs");
    const conflicted = contentEditorReducer(edited, {
      type: "externalRevision",
      definition: elsewhere,
      revision: 2,
    });
    expect(conflicted.status).toBe("conflict");

    const recovery = reloadLatest(conflicted, elsewhere);

    expect(recovery.recovered).toEqual([]);
    expect(recovery.conflicts.map(recoveryEditKey)).toEqual([
      recoveryEditKey({ language: "fr", path }),
    ]);
    expect(recovery.conflicts[0]).toMatchObject({ value: "Mine", currentValue: "Theirs" });
  });

  it("still offers the choice for a French text the owner took out", () => {
    const withFrench = setTranslation(twoLanguages, "fr", path, "Base");
    const initial = createContentEditorState({ definition: withFrench, revision: 1 });
    const cleared = contentEditorReducer(initial, {
      type: "compose",
      definition: clearTranslation(withFrench, "fr", path),
    });
    const elsewhere = setTranslation(twoLanguages, "fr", path, "Theirs");
    const conflicted = contentEditorReducer(cleared, {
      type: "externalRevision",
      definition: elsewhere,
      revision: 2,
    });
    expect(conflicted.status).toBe("conflict");

    const recovery = reloadLatest(conflicted, elsewhere);

    expect(recovery.recovered).toEqual([]);
    expect(recovery.conflicts.map(recoveryEditKey)).toEqual([
      recoveryEditKey({ language: "fr", path }),
    ]);
  });
});

/**
 * Autosave runs a short time after each edit. An owner who keeps working while
 * it runs must not lose what they do next (#326).
 */
describe("content editor edits made while a save is running", () => {
  function savingAfterEdit(title: string) {
    const edited = contentEditorReducer(
      createContentEditorState({
        definition: referenceSiteDefinition,
        revision: 4,
      }),
      { type: "edit", path: "section_hero.title", value: title },
    );
    return contentEditorReducer(edited, { type: "saving" });
  }

  it("applies the edit and keeps the save marked as running", () => {
    const saving = savingAfterEdit("Sent headline");

    const edited = contentEditorReducer(saving, {
      type: "edit",
      path: "section_hero.title",
      value: "Newer headline",
    });

    expect(homePage(edited.workingDefinition).sections[0]).toEqual(
      expect.objectContaining({ title: "Newer headline" }),
    );
    expect(edited.status).toBe("saving");
  });

  it("keeps the newer edit when the save finishes, on the revision it returned", () => {
    const saving = savingAfterEdit("Sent headline");
    const sent = saving.workingDefinition;
    const edited = contentEditorReducer(saving, {
      type: "edit",
      path: "section_hero.title",
      value: "Newer headline",
    });

    const saved = contentEditorReducer(edited, {
      type: "saved",
      definition: sent,
      revision: 5,
      sent,
    });

    expect(homePage(saved.workingDefinition).sections[0]).toEqual(
      expect.objectContaining({ title: "Newer headline" }),
    );
    expect(saved.persistedRevision).toBe(5);
    expect(homePage(saved.persistedDefinition).sections[0]).toEqual(
      expect.objectContaining({ title: "Sent headline" }),
    );
    expect(saved.status).toBe("dirty");
  });

  it("ends saved when an undo during the save returns to the sent draft", () => {
    const saving = savingAfterEdit("Sent headline");
    const sent = saving.workingDefinition;
    const edited = contentEditorReducer(saving, {
      type: "edit",
      path: "section_hero.title",
      value: "Newer headline",
    });
    const undone = contentEditorReducer(edited, { type: "undo" });
    expect(undone.status).toBe("saving");

    const saved = contentEditorReducer(undone, {
      type: "saved",
      definition: sent,
      revision: 5,
      sent,
    });

    expect(saved.workingDefinition).toBe(sent);
    expect(saved.status).toBe("saved");
  });

  it("keeps a redo made during the save as a change still to send", () => {
    const saving = savingAfterEdit("Sent headline");
    const sent = saving.workingDefinition;
    const edited = contentEditorReducer(saving, {
      type: "edit",
      path: "section_hero.title",
      value: "Newer headline",
    });
    const redone = contentEditorReducer(
      contentEditorReducer(edited, { type: "undo" }),
      { type: "redo" },
    );
    expect(redone.status).toBe("saving");

    const saved = contentEditorReducer(redone, {
      type: "saved",
      definition: sent,
      revision: 5,
      sent,
    });

    expect(homePage(saved.workingDefinition).sections[0]).toEqual(
      expect.objectContaining({ title: "Newer headline" }),
    );
    expect(saved.status).toBe("dirty");
  });

  it("keeps a canvas change made during the save", () => {
    const saving = savingAfterEdit("Sent headline");
    const sent = saving.workingDefinition;
    const home = homePage(sent);
    const recomposed = replacePage(sent, {
      ...home,
      sections: home.sections.slice(1),
    });

    const composed = contentEditorReducer(saving, {
      type: "compose",
      definition: recomposed,
    });
    expect(composed.status).toBe("saving");
    const saved = contentEditorReducer(composed, {
      type: "saved",
      definition: sent,
      revision: 5,
      sent,
    });

    expect(saved.workingDefinition).toBe(recomposed);
    expect(saved.status).toBe("dirty");
  });

  // Issue #462: typing in a canvas text that is still unsent when the save is
  // refused with a conflict goes into the draft first, as leaving the text
  // puts it there. The refusal then locks the editor. The typing is one
  // undo step, and the refusal keeps it.
  it("keeps a canvas change made just before the save is refused with a conflict, as one undo step (#462)", () => {
    const saving = savingAfterEdit("Sent headline");
    const sent = saving.workingDefinition;
    const recomposed = replacePage(sent, {
      ...homePage(sent),
      sections: homePage(sent).sections.map((section) =>
        section.id === "section_hero" ? { ...section, title: "Typed headline" } : section,
      ),
    });

    const composed = contentEditorReducer(saving, {
      type: "compose",
      definition: recomposed,
    });
    const refused = contentEditorReducer(composed, {
      type: "failed",
      baseRevision: 4,
      conflict: "conflict",
      errors: {},
    });

    expect(refused.status).toBe("conflict");
    expect(refused.workingDefinition).toBe(recomposed);
    expect(refused.past).toHaveLength(saving.past.length + 1);
    expect(refused.past.at(-1)).toBe(sent);
  });

  it("keeps the newer edit when the save fails, with the save's errors", () => {
    const saving = savingAfterEdit("Sent headline");
    const edited = contentEditorReducer(saving, {
      type: "edit",
      path: "section_hero.title",
      value: "Newer headline",
    });

    const failed = contentEditorReducer(edited, {
      type: "failed",
      errors: {},
    });
    const conflicted = contentEditorReducer(edited, {
      type: "failed",
      conflict: "conflict",
      errors: {},
    });

    for (const state of [failed, conflicted]) {
      expect(homePage(state.workingDefinition).sections[0]).toEqual(
        expect.objectContaining({ title: "Newer headline" }),
      );
      expect(state.persistedRevision).toBe(4);
    }
    expect(failed.status).toBe("dirty");
    expect(conflicted.status).toBe("conflict");
  });

  it("keeps an undo made during a save when a newer revision holds the sent value", () => {
    const saving = savingAfterEdit("Sent headline");
    const sent = saving.workingDefinition;
    const undone = contentEditorReducer(saving, { type: "undo" });

    const merged = contentEditorReducer(undone, {
      type: "externalRevision",
      definition: sent,
      revision: 5,
      sent,
    });

    expect(merged.workingDefinition).toEqual(referenceSiteDefinition);
    expect(merged.persistedRevision).toBe(5);
    expect(merged.status).toBe("saving");
  });

  it("reports a conflict when a newer revision holds another value than an undo made during a save", () => {
    const saving = savingAfterEdit("Sent headline");
    const sent = saving.workingDefinition;
    const undone = contentEditorReducer(saving, { type: "undo" });
    const elsewhere = contentEditorReducer(undone, {
      type: "edit",
      path: "section_hero.title",
      value: "Headline from another editor",
    }).workingDefinition;

    const merged = contentEditorReducer(undone, {
      type: "externalRevision",
      definition: elsewhere,
      revision: 5,
      sent,
    });

    expect(merged.workingDefinition).toEqual(referenceSiteDefinition);
    expect(merged.status).toBe("conflict");
    expect(Object.keys(merged.errors)).toContain("section_hero.title");
  });

  it("keeps a recovered newer draft when a save restored after a reload ends", () => {
    // After a reload the editor knows the stored attempt only by its key, not
    // the draft it was built from. The working draft holds newer recovered
    // edits, so the save's answer must not replace them.
    const saving = savingAfterEdit("Recovered newer headline");
    const stored = homePage(referenceSiteDefinition).sections[0]!;
    const storedDefinition = replacePage(referenceSiteDefinition, {
      ...homePage(referenceSiteDefinition),
      sections: [
        { ...stored, title: "Sent before the reload" } as typeof stored,
        ...homePage(referenceSiteDefinition).sections.slice(1),
      ],
    });

    const saved = contentEditorReducer(saving, {
      type: "saved",
      definition: storedDefinition,
      revision: 5,
      sent: null,
    });

    expect(homePage(saved.workingDefinition).sections[0]).toEqual(
      expect.objectContaining({ title: "Recovered newer headline" }),
    );
    expect(saved.persistedRevision).toBe(5);
    expect(saved.persistedDefinition).toBe(storedDefinition);
    expect(saved.status).toBe("dirty");
  });

  it("ends saved when a restored save stored exactly the working draft", () => {
    const saving = savingAfterEdit("Same on both sides");
    const storedDefinition = structuredClone(saving.workingDefinition);

    const saved = contentEditorReducer(saving, {
      type: "saved",
      definition: storedDefinition,
      revision: 5,
      sent: null,
    });

    expect(saved.workingDefinition).toBe(storedDefinition);
    expect(saved.status).toBe("saved");
  });
});

/**
 * The rule of #326 holds for translations too: a French text that differs
 * from the draft a running save was sent from is a local change (#299).
 */
describe("French text edited while a save is running (#299)", () => {
  const twoLanguages: SiteDefinition = {
    ...referenceSiteDefinition,
    site: {
      ...referenceSiteDefinition.site,
      languages: { default: "en", available: ["en", "fr"], addressMode: "single" },
    },
  };
  const path = "section_hero.title";
  const frenchKey = recoveryEditKey({ language: "fr", path });

  /** The French text of the hero title, or undefined when there is none. */
  function french(definition: SiteDefinition): string | undefined {
    return new Map(translationRecoveryValues(definition)).get(frenchKey);
  }

  /** A save running for the French text "Envoyé", from `start`. */
  function savingFrench(start: SiteDefinition) {
    const edited = contentEditorReducer(
      createContentEditorState({ definition: start, revision: 4 }),
      { type: "edit", path, value: "Envoyé", language: "fr" },
    );
    return contentEditorReducer(edited, { type: "saving" });
  }

  it("keeps a French undo made during a save when a newer revision holds the sent French", () => {
    const start = setTranslation(twoLanguages, "fr", path, "Base");
    const saving = savingFrench(start);
    const sent = saving.workingDefinition;
    const undone = contentEditorReducer(saving, { type: "undo" });
    expect(french(undone.workingDefinition)).toBe(french(start));

    const merged = contentEditorReducer(undone, {
      type: "externalRevision",
      definition: sent,
      revision: 5,
      sent,
    });

    expect(french(merged.workingDefinition)).toBe(french(start));
    expect(merged.persistedRevision).toBe(5);
    expect(merged.status).toBe("saving");
  });

  it("reports a conflict when a newer revision holds other French than an undo made during a save", () => {
    const start = setTranslation(twoLanguages, "fr", path, "Base");
    const saving = savingFrench(start);
    const sent = saving.workingDefinition;
    const undone = contentEditorReducer(saving, { type: "undo" });
    const elsewhere = setTranslation(twoLanguages, "fr", path, "D'ailleurs");

    const merged = contentEditorReducer(undone, {
      type: "externalRevision",
      definition: elsewhere,
      revision: 5,
      sent,
    });

    expect(french(merged.workingDefinition)).toBe(french(start));
    expect(merged.status).toBe("conflict");
    expect(Object.keys(merged.errors)).toContain(frenchKey);
  });

  it("keeps a French text taken out during a save when a newer revision holds the sent French", () => {
    // No French at the start. The save sends "Envoyé"; the owner then takes
    // the French text out again while the save runs.
    const saving = savingFrench(twoLanguages);
    const sent = saving.workingDefinition;
    const undone = contentEditorReducer(saving, { type: "undo" });
    expect(french(undone.workingDefinition)).toBe(french(twoLanguages));

    const merged = contentEditorReducer(undone, {
      type: "externalRevision",
      definition: sent,
      revision: 5,
      sent,
    });

    expect(french(merged.workingDefinition)).toBe(french(twoLanguages));
    expect(merged.status).toBe("saving");
  });
});

/**
 * Codex round 1 on #391, finding 1: a merge with a revision saved elsewhere
 * judges each translation as a whole entry, its text and its basis, with an
 * absent basis counted as a value. "Still correct" changes only the basis.
 * If both tabs changed the same entry in different ways, it is a conflict.
 * If only one tab changed it, that tab's whole entry is kept. A text from one
 * tab is never put together with a basis from the other.
 */
describe("a translation entry changed in two tabs (#391)", () => {
  const path = "section_hero.title";
  const english = "Turn a good idea into something people can use.";
  const twoLanguages: SiteDefinition = {
    ...referenceSiteDefinition,
    site: {
      ...referenceSiteDefinition.site,
      languages: { default: "en", available: ["en", "fr"], addressMode: "single" },
    },
  };
  const frenchConflict = {
    '["fr","section_hero.title"]':
      "The French text of this field changed elsewhere. Reload latest to reconcile your unsaved French text.",
  };
  const withEntry = (definition: SiteDefinition, entry: Translation) =>
    setTranslationEntry(definition, "fr", path, entry);
  const entryOf = (definition: SiteDefinition) =>
    homePage(definition).translations?.fr?.[path];
  /** "Still correct": the same text, checked against the current English. */
  const stillCorrect = (definition: SiteDefinition) =>
    setTranslation(definition, "fr", path, entryOf(definition)!.value);

  function merge(start: SiteDefinition, local: SiteDefinition, elsewhere: SiteDefinition) {
    const initial = createContentEditorState({ definition: start, revision: 1 });
    const changed = contentEditorReducer(initial, { type: "compose", definition: local });
    return contentEditorReducer(changed, {
      type: "externalRevision",
      definition: elsewhere,
      revision: 2,
    });
  }

  for (const [name, startEntry] of [
    ["with no basis", { value: "Titre" }],
    ["with an older basis", { value: "Titre", basis: "Old English" }],
  ] as const) {
    describe(name, () => {
      const start = withEntry(twoLanguages, startEntry);

      it("conflicts when this tab checks the text and another tab saves new text", () => {
        const elsewhere = withEntry(start, { value: "Nouveau titre", basis: english });

        const merged = merge(start, stillCorrect(start), elsewhere);

        expect(merged.status).toBe("conflict");
        expect(contentEditorStatusLocked(merged.status)).toBe(true);
        expect(merged.errors).toEqual(frenchConflict);
        expect(entryOf(merged.persistedDefinition)).toEqual({
          value: "Nouveau titre",
          basis: english,
        });
        // The working draft holds one tab's whole entry, never a mix.
        expect([
          { value: "Titre", basis: english },
          { value: "Nouveau titre", basis: english },
        ]).toContainEqual(entryOf(merged.workingDefinition));
      });

      it("keeps this tab's check when the other tab did not change the entry", () => {
        const elsewhere = {
          ...start,
          site: { ...start.site, footer: "Saved in another tab." },
        };

        const merged = merge(start, stillCorrect(start), elsewhere);

        expect(merged.status).toBe("dirty");
        expect(entryOf(merged.workingDefinition)).toEqual({ value: "Titre", basis: english });
        expect(merged.workingDefinition.site.footer).toBe("Saved in another tab.");
      });

      it("takes the other tab's check when this tab did not change the entry", () => {
        const local = { ...start, site: { ...start.site, footer: "Typed here." } };

        const merged = merge(start, local, stillCorrect(start));

        expect(merged.status).not.toBe("conflict");
        expect(entryOf(merged.workingDefinition)).toEqual({ value: "Titre", basis: english });
        expect(merged.workingDefinition.site.footer).toBe("Typed here.");
      });

      it("conflicts when this tab takes the text out and another tab checks it", () => {
        const merged = merge(
          start,
          clearTranslation(start, "fr", path),
          stillCorrect(start),
        );

        expect(merged.status).toBe("conflict");
        expect(merged.errors).toEqual(frenchConflict);
      });

      it("conflicts when this tab checks the text and another tab takes it out", () => {
        const merged = merge(
          start,
          stillCorrect(start),
          clearTranslation(start, "fr", path),
        );

        expect(merged.status).toBe("conflict");
        expect(merged.errors).toEqual(frenchConflict);
      });
    });
  }
});

describe("a registered section's photo when another tab saves (#547)", () => {
  const storyId = "section_story";
  const photoPath = `${storyId}.props.imageSrc`;
  const withStory = (definition: SiteDefinition): SiteDefinition =>
    replacePage(definition, {
      ...homePage(definition),
      sections: [
        ...homePage(definition).sections,
        installedPageComponentRegistry.createDefault("attentionStory", storyId),
      ],
    });
  const site = withStory(installedSiteDefinition);
  const withPhoto = (definition: SiteDefinition, photo: string): SiteDefinition =>
    replacePage(definition, {
      ...homePage(definition),
      sections: homePage(definition).sections.map((section) =>
        section.id === storyId && section.type === "registered"
          ? { ...section, props: { ...section.props, imageSrc: photo } }
          : section,
      ),
    });
  const photoOf = (definition: SiteDefinition) => {
    const story = homePage(definition).sections.find(({ id }) => id === storyId);
    return story?.type === "registered" ? story.props.imageSrc : undefined;
  };
  const edited = () =>
    contentEditorReducer(createContentEditorState({ definition: site, revision: 1 }), {
      type: "compose",
      definition: withPhoto(site, "/foundry-gathering.svg"),
    });
  /** The photo in the home page's composition record, if there is one. */
  const recordedPhoto = (state: ReturnType<typeof contentEditorReducer>) => {
    const record = draftRecoveryEdits(
      state.persistedDefinition,
      state.workingDefinition,
      state.conflictBaseDefinition,
    ).find(({ path }) => path === toPageComposition(homePage(site)).slotId);
    if (record === undefined) return undefined;
    const composition = JSON.parse(record.value) as ReturnType<typeof toPageComposition>;
    const story = composition.components.find(({ id }) => id === storyId);
    return story?.type === "registered" ? story.props.imageSrc : undefined;
  };

  it("keeps the Owner's unsaved photo when another tab saves something else", () => {
    const elsewhere = { ...site, site: { ...site.site, footer: "Saved in another tab." } };

    const merged = contentEditorReducer(edited(), {
      type: "externalRevision",
      definition: elsewhere,
      revision: 2,
    });

    expect(photoOf(merged.workingDefinition), "the Owner's photo").toBe("/foundry-gathering.svg");
    expect(merged.workingDefinition.site.footer).toBe("Saved in another tab.");
    expect(merged.status).toBe("dirty");
  });

  it("keeps the page composition with the unsaved photo in the recovery record", () => {
    const state = edited();

    expect(
      draftRecoveryEdits(state.persistedDefinition, state.workingDefinition),
    ).toContainEqual(
      expect.objectContaining({
        path: toPageComposition(homePage(site)).slotId,
        value: JSON.stringify(toPageComposition(homePage(state.workingDefinition))),
      }),
    );
    expect(recordedPhoto(state), "the record holds the photo").toBe("/foundry-gathering.svg");
  });

  it("reports a conflict when another tab saved another photo, and records the Owner's", () => {
    const merged = contentEditorReducer(edited(), {
      type: "externalRevision",
      definition: withPhoto(site, "/foundry-workshop-two.svg"),
      revision: 2,
    });

    expect(merged.status).toBe("conflict");
    expect(Object.keys(merged.errors)).toContain(photoPath);
    // What "Reload latest" stores before the reload.
    expect(recordedPhoto(merged), "the record holds the Owner's photo").toBe(
      "/foundry-gathering.svg",
    );
  });
});

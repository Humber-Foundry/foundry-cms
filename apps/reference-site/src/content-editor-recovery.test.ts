import { describe, expect, it } from "vitest";

import {
  applyPageComposition,
  applySiteDefinitionEdits,
  clearTranslation,
  createDefaultPageSection,
  editorLanguageView,
  findTranslation,
  setTranslation,
  homePage,
  pruneTranslations,
  referenceSiteDefinition,
  createSerializedRichTextDocument,
  remapPageSectionNestedIds,
  serializeRichTextDocument,
  toPageComposition,
  translationSaveChanges,
  toPageCompositionIdentity,
  type SerializedRichTextDocument,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import {
  addRecoveryConflicts,
  applyRecoveredFieldEdit,
  applyRecoveryEdit,
  isBlankRichTextRecoveryEdit,
  removeStaleRecoveryEdits,
  applyStructuralRecovery,
  noTranslation,
  recoveryEditKey,
  translationRecoveryEdits,
  comparableRecoveryValue,
  clearStaleEdits,
  draftRecoveryEdits,
  excludeCompositionOwnedEdits,
  mergeRecoverySources,
  mergeStaleRecoveryEdits,
  planStructuralFirstRecovery,
  preserveStaleEdits,
  recoveryToForward,
  recoverStaleEdits,
  resolveStructuralRecovery,
  synchronizeStaleEdits,
  translationsToCheckNote,
  upgradeLegacyRichTextRecoveryEdit,
  withFieldCheckedBasis,
  withFieldRecordsFromStructure,
  type StaleRecoveryEdit,
} from "./content-editor-recovery";
import { installedPageComponentRegistry } from "../foundry/page-components";
import {
  installedSiteDefinition,
  isInstalledSiteDefinition,
} from "../foundry/site-definition";

function createStorage() {
  const values = new Map<string, string>();
  return {
    getItem(key: string) {
      return values.get(key) ?? null;
    },
    removeItem(key: string) {
      values.delete(key);
    },
    setItem(key: string, value: string) {
      values.set(key, value);
    },
  };
}

const referenceSectionContext = {
  definition: referenceSiteDefinition,
  page: homePage(referenceSiteDefinition),
};

const edit = {
  path: "section_hero.title",
  baseValue: "Original title",
  value: "My unsaved title",
};

function legacyComposition(definition: SiteDefinition) {
  return {
    ...toPageComposition(homePage(definition)),
    components: homePage(definition).sections.map((section) => {
      if (section.type !== "callToAction") {
        return section;
      }
      const body = section.body.children
        .map((block) => {
          if (block.type !== "paragraph") {
            throw new Error("expected_plain_legacy_fixture");
          }
          return block.children.map(({ text }) => text).join("");
        })
        .join("\n");
      return { ...section, body };
    }),
  };
}

describe("stale edit recovery", () => {
  it("preserves the rich-text discriminator through durable recovery", () => {
    const storage = createStorage();
    const callToAction = homePage(referenceSiteDefinition).sections.find(
      (section) => section.type === "callToAction",
    )!;
    if (callToAction.type !== "callToAction") {
      throw new Error("expected_call_to_action_fixture");
    }
    const baseValue = serializeRichTextDocument(callToAction.body);
    const value = serializeRichTextDocument({
      ...callToAction.body,
      children: [
        {
          type: "paragraph",
          children: [
            {
              type: "text",
              text: "Recovered safely",
              marks: ["italic"],
            },
          ],
        },
      ],
    });
    const richEdit = {
      path: `${callToAction.id}.body`,
      format: "richText" as const,
      baseValue,
      value,
    };

    expect(
      preserveStaleEdits(storage, "rich-recovery", "workspace-old", [
        richEdit,
      ]),
    ).toBe(true);
    expect(
      recoverStaleEdits(
        storage,
        "rich-recovery",
        "workspace-old",
        new Map([[richEdit.path, baseValue]]),
      ).recovered,
    ).toEqual([richEdit]);
  });

  it("upgrades a legacy plain CTA recovery record before comparison", () => {
    const storage = createStorage();
    const legacyEdit = {
      path: "section_contact.body",
      baseValue:
        "Bring the rough notes, the constraints, and the thing that still feels unresolved. That is enough to start.",
      value: "Recovered from a pre-rich-text browser outbox.",
    };
    preserveStaleEdits(
      storage,
      "legacy-rich-recovery",
      "workspace-old",
      [legacyEdit],
    );
    const currentBody = serializeRichTextDocument(
      homePage(referenceSiteDefinition).sections.find(
        (section) => section.type === "callToAction",
      )!.body,
    );

    const result = recoverStaleEdits(
      storage,
      "legacy-rich-recovery",
      "workspace-old",
      new Map([[legacyEdit.path, currentBody]]),
      new Set([legacyEdit.path]),
    );

    expect(result.conflicts).toEqual([]);
    expect(result.recovered).toEqual([
      {
        path: legacyEdit.path,
        format: "richText",
        baseValue: currentBody,
        value: expect.stringContaining(
          "Recovered from a pre-rich-text browser outbox.",
        ),
      },
    ]);
  });

  it("recognizes serialized rich text when an older chain lost its format", () => {
    const callToAction = homePage(referenceSiteDefinition).sections.find(
      (section) => section.type === "callToAction",
    )!;
    if (callToAction.type !== "callToAction") {
      throw new Error("expected_call_to_action_fixture");
    }
    const serialized = serializeRichTextDocument(callToAction.body);
    const editWithoutDiscriminator = {
      path: `${callToAction.id}.body`,
      baseValue: serialized,
      value: serialized,
    };

    expect(
      upgradeLegacyRichTextRecoveryEdit(
        editWithoutDiscriminator,
        new Set([editWithoutDiscriminator.path]),
      ),
    ).toEqual({
      ...editWithoutDiscriminator,
      format: "richText",
    });
  });

  it("compares a structural command by stable composition identity", () => {
    expect(
      comparableRecoveryValue({
        path: "slot_home_sections",
        baseValue: "",
        value: JSON.stringify({
          slotId: "slot_home_sections",
          components: [
            {
              ...homePage(referenceSiteDefinition).sections[0],
              title: "Copy already saved by another attempt",
            },
          ],
        }),
      }),
    ).toBe(
      JSON.stringify({
        slotId: "slot_home_sections",
        components: [
          {
            id: homePage(referenceSiteDefinition).sections[0]!.id,
            type: homePage(referenceSiteDefinition).sections[0]!.type,
          },
        ],
      }),
    );
  });

  it("acknowledges stale-workspace edits already present at the destination", () => {
    const storage = createStorage();
    expect(
      preserveStaleEdits(storage, "already-applied", "workspace-old", [
        edit,
      ]),
    ).toBe(true);

    expect(
      recoverStaleEdits(
        storage,
        "already-applied",
        "workspace-old",
        new Map([[edit.path, edit.value]]),
      ),
    ).toEqual({
      available: true,
      recovered: [],
      conflicts: [],
    });
  });

  it("forwards an active recovery when its destination later becomes stale", () => {
    const active = {
      id: "recovery-chain",
      sourceWorkspaceId: "workspace-original",
    };

    expect(recoveryToForward(false, active)).toBeUndefined();
    expect(recoveryToForward(true, active)).toBe(active);
  });

  it("merges intermediate edits into a forwarded recovery chain", () => {
    const storage = createStorage();
    const recovered = {
      ...edit,
      value: "Recovered title",
    };
    const changedAgain = {
      ...recovered,
      value: "Edited again before stale",
      baseValue: "Destination title",
    };
    const added = {
      path: "page_home.seo.title",
      value: "New SEO title",
      baseValue: "Old SEO title",
    };

    const merged = mergeStaleRecoveryEdits(
      [recovered],
      [changedAgain, added],
      new Set(),
    );
    expect(merged).toEqual([
      {
        ...changedAgain,
        baseValue: edit.baseValue,
      },
      added,
    ]);
    expect(
      preserveStaleEdits(
        storage,
        "recovery-chain",
        "workspace-original",
        merged,
      ),
    ).toBe(true);
    expect(
      recoverStaleEdits(
        storage,
        "recovery-chain",
        "workspace-original",
        new Map([
          [changedAgain.path, edit.baseValue],
          [added.path, added.baseValue],
        ]),
      ).recovered,
    ).toEqual(merged);
  });

  it("preserves rich-text format while chaining recovered edits", () => {
    const callToAction = homePage(referenceSiteDefinition).sections.find(
      (section) => section.type === "callToAction",
    )!;
    if (callToAction.type !== "callToAction") {
      throw new Error("expected_call_to_action_fixture");
    }
    const baseValue = serializeRichTextDocument(callToAction.body);
    const recoveredValue = serializeRichTextDocument({
      ...callToAction.body,
      children: [
        {
          type: "paragraph",
          children: [
            { type: "text", text: "Recovered once", marks: [] },
          ],
        },
      ],
    });
    const editedAgainValue = serializeRichTextDocument({
      ...callToAction.body,
      children: [
        {
          type: "paragraph",
          children: [
            { type: "text", text: "Edited again", marks: ["bold"] },
          ],
        },
      ],
    });
    const pending = {
      path: `${callToAction.id}.body`,
      format: "richText" as const,
      baseValue,
      value: recoveredValue,
    };
    const currentWithoutDiscriminator = {
      path: pending.path,
      baseValue: recoveredValue,
      value: editedAgainValue,
    };
    const expected = {
      ...currentWithoutDiscriminator,
      format: "richText",
      baseValue,
    };

    expect(
      mergeStaleRecoveryEdits(
        [pending],
        [currentWithoutDiscriminator],
        new Set(),
      ),
    ).toEqual([expected]);
    expect(
      mergeRecoverySources([pending], [currentWithoutDiscriminator]),
    ).toEqual([expected]);
  });

  it("merges disjoint durable recovery sources before forwarding", () => {
    const fromOutbox = {
      ...edit,
      value: "Recovered from IndexedDB",
    };
    const fromStaleWorkspace = {
      path: "page_home.seo.title",
      value: "Recovered from local storage",
      baseValue: "Old SEO title",
    };

    expect(
      mergeRecoverySources([fromOutbox], [fromStaleWorkspace]),
    ).toEqual([fromOutbox, fromStaleWorkspace]);
    expect(
      mergeRecoverySources(
        [edit],
        [{ ...edit, value: "Edited again in the next workspace" }],
      ),
    ).toEqual([
      {
        ...edit,
        value: "Edited again in the next workspace",
      },
    ]);
  });

  it("does not resurrect a recovered edit reverted before another stale hop", () => {
    expect(mergeStaleRecoveryEdits([edit], [], new Set())).toEqual([]);
  });

  it("retains unresolved conflicts that are absent from the current delta", () => {
    expect(
      mergeStaleRecoveryEdits([edit], [], new Set([edit.path])),
    ).toEqual([edit]);
  });

  it("retains and auto-applies a non-overlapping edit until save", () => {
    const storage = createStorage();
    preserveStaleEdits(storage, "recovery-1", "workspace-first", [edit]);
    const destination = new Map([[edit.path, edit.baseValue]]);

    expect(
      recoverStaleEdits(
        storage,
        "recovery-1",
        "workspace-first",
        destination,
      ),
    ).toEqual({ available: true, recovered: [edit], conflicts: [] });
    expect(
      recoverStaleEdits(
        storage,
        "recovery-1",
        "workspace-first",
        destination,
      ),
    ).toEqual({ available: true, recovered: [edit], conflicts: [] });
    expect(
      clearStaleEdits(storage, "recovery-1", "workspace-first"),
    ).toBe(true);
    expect(
      recoverStaleEdits(
        storage,
        "recovery-1",
        "workspace-first",
        destination,
      ),
    ).toEqual({ available: true, recovered: [], conflicts: [] });
  });

  it("preserves one canonical structural slot command for stale recovery", () => {
    const storage = createStorage();
    const composition = {
      path: "slot_home_sections",
      baseValue: JSON.stringify({
        slotId: "slot_home_sections",
        components: [{ id: "section_hero", type: "hero" }],
      }),
      value: JSON.stringify({
        slotId: "slot_home_sections",
        components: [
          { id: "section_hero", type: "hero" },
          { id: "section_proof", type: "proof" },
        ],
      }),
    };
    preserveStaleEdits(
      storage,
      "recovery-structure",
      "workspace-first",
      [composition],
    );

    expect(
      recoverStaleEdits(
        storage,
        "recovery-structure",
        "workspace-first",
        new Map([[composition.path, composition.baseValue]]),
      ).recovered,
    ).toEqual([composition]);
  });

  it("does not duplicate fields already owned by a structural recovery command", () => {
    const section = createDefaultPageSection(
      "callToAction",
      "section_new_contact",
    );
    if (section.type !== "callToAction") {
      throw new Error("expected_call_to_action_fixture");
    }
    const edits = [
      {
        path: "section_new_contact.title",
        baseValue: "",
        value: section.title,
      },
      {
        path: "section_new_contact_action.label",
        baseValue: "",
        value: section.action.label,
      },
      {
        path: "page_home.seo.title",
        baseValue: "Old",
        value: "New",
      },
    ];

    expect(
      excludeCompositionOwnedEdits(
        edits,
        homePage(referenceSiteDefinition),
        [section],
      ),
    ).toEqual([edits[2]]);
  });

  it("uses one fail-closed structural recovery path", () => {
    const edit = {
      path: "slot_home_sections",
      baseValue: "",
      value: JSON.stringify(
        toPageComposition(homePage(referenceSiteDefinition)),
      ),
    };

    expect(
      applyStructuralRecovery(referenceSiteDefinition, edit),
    ).toEqual({
      ok: true,
      definition: referenceSiteDefinition,
    });
    expect(
      applyStructuralRecovery(referenceSiteDefinition, {
        ...edit,
        value: "{malformed",
      }),
    ).toEqual({ ok: false });
  });

  it.each([
    ["adds", false],
    ["duplicates", true],
  ] as const)(
    "%s a CTA from a legacy structural recovery command",
    (_operation, duplicate) => {
      const added = duplicate
        ? remapPageSectionNestedIds({
            ...structuredClone(
              homePage(referenceSiteDefinition).sections.find(
                (section) => section.type === "callToAction",
              )!,
            ),
            id: "section_legacy_contact_copy",
          })
        : createDefaultPageSection(
            "callToAction",
            "section_legacy_contact_added",
            referenceSectionContext,
          );
      const target = {
        ...referenceSiteDefinition,
        pages: [
          {
            ...homePage(referenceSiteDefinition),
            sections: [...homePage(referenceSiteDefinition).sections, added],
          },
        ],
      } as SiteDefinition;
      const result = applyStructuralRecovery(referenceSiteDefinition, {
        path: "slot_home_sections",
        baseValue: JSON.stringify(
          legacyComposition(referenceSiteDefinition),
        ),
        value: JSON.stringify(legacyComposition(target)),
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(
          homePage(result.definition).sections.find(
            ({ id }) => id === added.id,
          ),
        ).toEqual(added);
      }
    },
  );

  it("removes an unreferenced CTA from a legacy structural recovery command", () => {
    const removable = createDefaultPageSection(
      "callToAction",
      "section_legacy_contact_removable",
      referenceSectionContext,
    );
    const source = {
      ...referenceSiteDefinition,
      pages: [
        {
          ...homePage(referenceSiteDefinition),
          sections: [...homePage(referenceSiteDefinition).sections, removable],
        },
      ],
    } as SiteDefinition;
    const result = applyStructuralRecovery(source, {
      path: "slot_home_sections",
      baseValue: JSON.stringify(legacyComposition(source)),
      value: JSON.stringify({
        ...legacyComposition(source),
        components: legacyComposition(source).components.filter(
          ({ id }) => id !== removable.id,
        ),
      }),
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(
        homePage(result.definition).sections.some(
          ({ id }) => id === removable.id,
        ),
      ).toBe(false);
    }
  });

  it("retains a recovered structural edit as a conflict when revalidation fails", () => {
    const currentValue = JSON.stringify(
      toPageComposition(homePage(referenceSiteDefinition)),
    );
    const composition = toPageComposition(
      homePage(referenceSiteDefinition),
    );
    const edit = {
      path: "slot_home_sections",
      baseValue: currentValue,
      value: JSON.stringify({
        ...composition,
        components: composition.components.filter(
          ({ id }) => id !== "section_contact",
        ),
      }),
    };

    expect(
      resolveStructuralRecovery(
        referenceSiteDefinition,
        edit,
        currentValue,
      ),
    ).toEqual({
      ok: false,
      conflict: {
        ...edit,
        currentValue,
        reason: "changed",
      },
    });
  });

  it("recovers structure without overwriting disjoint concurrent copy", () => {
    const sourceComposition = toPageComposition(
      homePage(referenceSiteDefinition),
    );
    const reordered = {
      ...sourceComposition,
      components: [...sourceComposition.components].reverse(),
    };
    const edit = {
      path: "slot_home_sections",
      baseValue: JSON.stringify(
        toPageCompositionIdentity(homePage(referenceSiteDefinition)),
      ),
      value: JSON.stringify(reordered),
    };
    const concurrent = {
      ...referenceSiteDefinition,
      pages: [
        {
          ...homePage(referenceSiteDefinition),
          sections: [
            {
              ...homePage(referenceSiteDefinition).sections[0]!,
              title: "Concurrent headline",
            },
            ...homePage(referenceSiteDefinition).sections.slice(1),
          ],
        },
      ],
    };
    const storage = createStorage();
    preserveStaleEdits(
      storage,
      "recovery-disjoint-copy",
      "workspace-disjoint-copy",
      [edit],
    );
    const recovered = recoverStaleEdits(
      storage,
      "recovery-disjoint-copy",
      "workspace-disjoint-copy",
      new Map([
        [
          edit.path,
          JSON.stringify(toPageCompositionIdentity(homePage(concurrent))),
        ],
      ]),
    );
    const result = applyStructuralRecovery(concurrent, edit);

    expect(recovered.conflicts).toEqual([]);
    expect(recovered.recovered).toEqual([edit]);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(homePage(result.definition).sections[0]?.id).toBe(
        "section_contact",
      );
      const hero = homePage(result.definition).sections.find(
        ({ id }) => id === "section_hero",
      );
      expect(hero?.type === "hero" ? hero.title : undefined).toBe(
        "Concurrent headline",
      );
    }
  });

  it("rejects removal of a component with concurrent copy changes", () => {
    const sourceComposition = toPageComposition(
      homePage(referenceSiteDefinition),
    );
    const edit = {
      path: "slot_home_sections",
      baseValue: JSON.stringify(sourceComposition),
      value: JSON.stringify({
        ...sourceComposition,
        components: sourceComposition.components.filter(
          ({ id }) => id !== "section_hero",
        ),
      }),
    };
    const concurrent = {
      ...referenceSiteDefinition,
      pages: [
        {
          ...homePage(referenceSiteDefinition),
          sections: [
            {
              ...homePage(referenceSiteDefinition).sections[0]!,
              title: "Concurrent headline that must survive",
            },
            ...homePage(referenceSiteDefinition).sections.slice(1),
          ],
        },
      ],
    };

    expect(applyStructuralRecovery(concurrent, edit)).toEqual({
      ok: false,
    });
  });

  it("preserves a component added after the structural recovery baseline", () => {
    const sourceComposition = toPageComposition(
      homePage(referenceSiteDefinition),
    );
    const edit = {
      path: "slot_home_sections",
      baseValue: JSON.stringify(sourceComposition),
      value: JSON.stringify({
        ...sourceComposition,
        components: [...sourceComposition.components].reverse(),
      }),
    };
    const concurrentAddition = createDefaultPageSection(
      "proof",
      "section_concurrent_proof",
      referenceSectionContext,
    );
    const concurrent = {
      ...referenceSiteDefinition,
      pages: [
        {
          ...homePage(referenceSiteDefinition),
          sections: [
            ...homePage(referenceSiteDefinition).sections,
            concurrentAddition,
          ],
        },
      ],
    };

    const result = applyStructuralRecovery(concurrent, edit);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(homePage(result.definition).sections.map(({ id }) => id)).toEqual([
        "section_contact",
        "section_proof",
        "section_services",
        "section_hero",
        "section_concurrent_proof",
      ]);
    }
  });

  it("does not project dependent fields when the structural base conflicts", () => {
    const sourceComposition = toPageComposition(
      homePage(referenceSiteDefinition),
    );
    const recoveredAddition = createDefaultPageSection(
      "proof",
      "section_recovered_proof",
      referenceSectionContext,
    );
    const concurrentAddition = createDefaultPageSection(
      "services",
      "section_concurrent_services",
      referenceSectionContext,
    );
    const concurrent = {
      ...referenceSiteDefinition,
      pages: [
        {
          ...homePage(referenceSiteDefinition),
          sections: [
            ...homePage(referenceSiteDefinition).sections,
            concurrentAddition,
          ],
        },
      ],
    };
    const plan = planStructuralFirstRecovery(concurrent, [
      {
        path: "section_recovered_proof.quote",
        baseValue:
          recoveredAddition.type === "proof"
            ? recoveredAddition.quote
            : "",
        value: "Newer browser value",
      },
      {
        path: "slot_home_sections",
        baseValue: JSON.stringify(sourceComposition),
        value: JSON.stringify({
          ...sourceComposition,
          components: [
            ...sourceComposition.components,
            recoveredAddition,
          ],
        }),
      },
    ]);

    expect(plan.projected).toBe(false);
    expect(
      plan.destinationValues.has("section_recovered_proof.quote"),
    ).toBe(false);
    expect(
      plan.destinationValues.has("section_concurrent_services.title"),
    ).toBe(true);
  });

  it("surfaces a same-path concurrent change as a three-way conflict", () => {
    const storage = createStorage();
    preserveStaleEdits(storage, "recovery-overlap", "workspace-shared", [edit]);

    expect(
      recoverStaleEdits(
        storage,
        "recovery-overlap",
        "workspace-shared",
        new Map([[edit.path, "Collaborator's newer title"]]),
      ),
    ).toEqual({
      available: true,
      recovered: [],
      conflicts: [
        {
          ...edit,
          currentValue: "Collaborator's newer title",
          reason: "changed",
        },
      ],
    });
  });

  it("keeps renamed fields available as explicit conflicts", () => {
    const storage = createStorage();
    const removed = {
      path: "section_old.title",
      baseValue: "Old title",
      value: "Preserve me",
    };
    preserveStaleEdits(
      storage,
      "recovery-removed",
      "workspace-old",
      [removed],
    );

    expect(
      recoverStaleEdits(
        storage,
        "recovery-removed",
        "workspace-old",
        new Map([["section_new.title", "New title"]]),
      ),
    ).toEqual({
      available: true,
      recovered: [],
      conflicts: [
        { ...removed, currentValue: null, reason: "missing" },
      ],
    });
  });

  it("fails safely when browser storage is unavailable", () => {
    const blockedStorage = {
      getItem() {
        throw new DOMException("blocked", "SecurityError");
      },
      removeItem() {
        throw new DOMException("blocked", "SecurityError");
      },
      setItem() {
        throw new DOMException("blocked", "SecurityError");
      },
    };

    expect(
      preserveStaleEdits(
        blockedStorage,
        "recovery-blocked",
        "workspace-blocked",
        [edit],
      ),
    ).toBe(false);
    expect(
      recoverStaleEdits(
        blockedStorage,
        "recovery-blocked",
        "workspace-blocked",
        new Map([[edit.path, edit.baseValue]]),
      ),
    ).toEqual({ available: false, recovered: [], conflicts: [] });
    expect(
      clearStaleEdits(
        blockedStorage,
        "recovery-blocked",
        "workspace-blocked",
      ),
    ).toBe(false);
    expect(
      synchronizeStaleEdits(
        blockedStorage,
        "recovery-blocked",
        "workspace-blocked",
        [edit],
      ),
    ).toBe(false);
    expect(
      synchronizeStaleEdits(
        blockedStorage,
        "recovery-blocked",
        "workspace-blocked",
        [],
      ),
    ).toBe(false);
  });

  it("isolates simultaneous recoveries by workspace and one-time id", () => {
    const storage = createStorage();
    const first = { ...edit, value: "First tab" };
    const second = { ...edit, value: "Second tab" };
    preserveStaleEdits(storage, "recovery-a", "workspace-a", [first]);
    preserveStaleEdits(storage, "recovery-b", "workspace-b", [second]);
    const destination = new Map([[edit.path, edit.baseValue]]);

    expect(
      recoverStaleEdits(
        storage,
        "recovery-b",
        "workspace-b",
        destination,
      ).recovered,
    ).toEqual([second]);
    expect(
      recoverStaleEdits(
        storage,
        "recovery-a",
        "workspace-a",
        destination,
      ).recovered,
    ).toEqual([first]);
  });

  describe("an edit in another language (#299)", () => {
    const twoLanguages: SiteDefinition = {
      ...referenceSiteDefinition,
      site: {
        ...referenceSiteDefinition.site,
        languages: { default: "en", available: ["en", "fr"], addressMode: "single" },
      },
    };
    const french = {
      path: "section_hero.title",
      language: "fr",
      baseValue: noTranslation,
      value: "Titre en français",
    };

    it("keys an edit by its language and its path", () => {
      expect(recoveryEditKey(edit)).toBe("section_hero.title");
      expect(recoveryEditKey(french)).not.toBe(recoveryEditKey(edit));
    });

    it("keeps an English and a French edit at the same path when sources merge", () => {
      expect(mergeRecoverySources([edit], [french])).toEqual([edit, french]);
      expect(mergeStaleRecoveryEdits([edit, french], [french], new Set())).toEqual([french]);
      expect(
        mergeStaleRecoveryEdits([edit, french], [], new Set([recoveryEditKey(french)])),
      ).toEqual([french]);
    });

    it("stores both edits in browser storage and offers the French text back", () => {
      const storage = createStorage();
      preserveStaleEdits(storage, "recovery-fr", "workspace-first", [edit, french]);
      const plan = planStructuralFirstRecovery(twoLanguages, [edit, french]);

      expect(plan.destinationValues.get(recoveryEditKey(french))).toBe(noTranslation);
      expect(
        recoverStaleEdits(
          storage,
          "recovery-fr",
          "workspace-first",
          new Map([
            ...plan.destinationValues,
            [edit.path, edit.baseValue],
          ]),
        ),
      ).toEqual({ available: true, recovered: [edit, french], conflicts: [] });
    });

    it("writes a recovered French edit as a translation, with English unchanged", () => {
      const recovered = applyRecoveryEdit(twoLanguages, french)!;
      expect(homePage(recovered).sections[0]).toEqual(
        homePage(twoLanguages).sections[0],
      );
      expect(homePage(recovered).translations?.fr?.["section_hero.title"]?.value).toBe(
        "Titre en français",
      );
      // A cleared translation is recovered as a clear.
      expect(
        homePage(
          applyRecoveryEdit(recovered, {
            ...french,
            baseValue: "Titre en français",
            value: noTranslation,
          })!,
        ).translations,
      ).toBeUndefined();
    });

    // A browser recovery record written before #487 can hold a blank required
    // English text. It never goes back into the draft, in either language,
    // because every save refuses it.
    it.each([
      { languageName: "English", languageTag: undefined },
      { languageName: "French", languageTag: "fr" },
    ])("does not put a blank required $languageName page name back into the draft (#487)", ({ languageTag }) => {
      const title = homePage(twoLanguages).title;
      expect(
        applyRecoveryEdit(twoLanguages, {
          path: `${homePage(twoLanguages).id}.title`,
          ...(languageTag === undefined ? {} : { language: languageTag }),
          baseValue: languageTag === undefined ? title : noTranslation,
          value: "",
        }),
      ).toBeNull();
    });

    // A browser recovery record written before #516 can hold a call to
    // action body with no visible text. It never goes back into the draft,
    // in either language: the page cannot draw the section, and every save
    // refuses it.
    it.each([
      { languageName: "English", languageTag: undefined },
      { languageName: "French", languageTag: "fr" },
    ])("does not put a blank $languageName call to action body back into the draft (#516)", ({ languageTag }) => {
      const callToAction = homePage(twoLanguages).sections.find(
        (section) => section.type === "callToAction",
      );
      if (callToAction?.type !== "callToAction") {
        throw new Error("expected_call_to_action_fixture");
      }
      const body = serializeRichTextDocument(callToAction.body);
      const blank = serializeRichTextDocument({
        ...callToAction.body,
        children: [{ type: "paragraph", children: [] }],
      });
      expect(
        applyRecoveryEdit(twoLanguages, {
          path: `${callToAction.id}.body`,
          format: "richText",
          ...(languageTag === undefined ? {} : { language: languageTag }),
          baseValue: languageTag === undefined ? body : noTranslation,
          value: blank,
        }),
      ).toBeNull();
    });

    it("keeps a French edit to a section the structural record adds", () => {
      const section = createDefaultPageSection(
        "proof",
        "section_new_proof",
        referenceSectionContext,
      );
      const frenchInNewSection = {
        path: "section_new_proof.quote",
        language: "fr",
        baseValue: noTranslation,
        value: "Une citation",
      };
      expect(
        excludeCompositionOwnedEdits(
          [frenchInNewSection, { ...edit, path: "section_new_proof.quote" }],
          homePage(referenceSiteDefinition),
          [section],
        ),
      ).toEqual([frenchInNewSection]);
    });

    it("lists the translations a draft writes and clears as recovery edits", () => {
      const persisted = setTranslation(twoLanguages, "fr", "section_hero.eyebrow", "Avant");
      const working = clearTranslation(
        setTranslation(persisted, "fr", "section_hero.title", "Titre en français"),
        "fr",
        "section_hero.eyebrow",
      );
      expect(translationRecoveryEdits(persisted, working)).toEqual([
        // A written translation keeps the English it was written against
        // (#300).
        {
          ...french,
          format: "plainText",
          basis: findTranslation(working, "fr", "section_hero.title")!.basis,
        },
        {
          path: "section_hero.eyebrow",
          language: "fr",
          format: "plainText",
          baseValue: "Avant",
          value: noTranslation,
        },
      ]);
    });

    // #391: recovery runs the same field checks as the save. A basis the
    // field refuses is dropped, the French text is kept, and the next save
    // does not fail on it. A page's SEO title allows 300 characters.
    it("asks the owner to check when recovery took out a basis (#391)", () => {
      const seoTitle = `${homePage(twoLanguages).id}.seo.title`;
      const edit = {
        path: seoTitle,
        language: "fr",
        format: "plainText" as const,
        baseValue: noTranslation,
        value: "Titre en français",
        basis: "a".repeat(301),
      };

      expect(withFieldCheckedBasis(twoLanguages, edit)).toEqual({ ...edit, basis: null });
      expect(
        withFieldCheckedBasis(twoLanguages, { ...edit, basis: "a".repeat(300) }),
      ).toEqual({ ...edit, basis: "a".repeat(300) });
      expect(translationsToCheckNote(true)).toBe(
        " One or more translations need checking: the text they were checked against no longer fits its field.",
      );
      expect(translationsToCheckNote(false)).toBe("");
    });

    it("drops a recovered basis the field refuses and keeps the French text", () => {
      const seoTitle = `${homePage(twoLanguages).id}.seo.title`;
      const recovered = applyRecoveryEdit(twoLanguages, {
        path: seoTitle,
        language: "fr",
        format: "plainText",
        baseValue: noTranslation,
        value: "Titre en français",
        basis: "a".repeat(301),
      });

      expect(recovered).not.toBeNull();
      // The dropped basis leaves the translation with no basis, so it shows
      // as out of date (#391).
      expect(findTranslation(recovered!, "fr", seoTitle)).toEqual({
        value: "Titre en français",
      });
      expect(
        editorLanguageView(recovered!, "fr", installedPageComponentRegistry).outOfDate.has(
          seoTitle,
        ),
      ).toBe(true);
      // The save sends basis null, so the server stores it with no basis.
      const { edits } = translationSaveChanges(
        twoLanguages,
        recovered!,
        installedPageComponentRegistry,
      );
      expect(edits).toEqual([
        {
          path: seoTitle,
          format: "plainText",
          value: "Titre en français",
          language: "fr",
          basis: null,
        },
      ]);
      const saved = applySiteDefinitionEdits(
        twoLanguages,
        edits,
        undefined,
        installedPageComponentRegistry,
      );
      expect(saved.ok).toBe(true);
      if (!saved.ok) return;
      expect(findTranslation(saved.definition, "fr", seoTitle)).toEqual({
        value: "Titre en français",
      });
    });
  });
});

describe("the conflicts from two recovery sources (#299)", () => {
  const conflict = (
    path: string,
    currentValue: string,
    language?: string,
  ) => ({
    path,
    ...(language === undefined ? {} : { language }),
    format: "plainText" as const,
    value: "Mine",
    baseValue: "Base",
    currentValue,
    reason: "changed" as const,
  });

  it("keeps the conflicts one source found when the other adds its own", () => {
    const fromOutbox = [conflict("section_hero.title", "Theirs", "fr")];
    const fromReload = [conflict("site_foundry_reference.footer", "Theirs")];

    expect(addRecoveryConflicts(fromOutbox, fromReload)).toEqual([
      ...fromOutbox,
      ...fromReload,
    ]);
    expect(addRecoveryConflicts(fromOutbox, [])).toEqual(fromOutbox);
  });

  it("lists a conflict both sources found once, as the later one says", () => {
    const earlier = conflict("section_hero.title", "Old", "fr");
    const later = conflict("section_hero.title", "Theirs", "fr");
    const english = conflict("section_hero.title", "Theirs");

    expect(addRecoveryConflicts([earlier, english], [later])).toEqual([
      english,
      later,
    ]);
  });
});

describe("the text of a registered section (#343)", () => {
  const titlePath = "section_newsletter.props.title";
  const registry = installedPageComponentRegistry;

  function withNewsletterTitle(
    definition: SiteDefinition,
    title: string,
  ): SiteDefinition {
    return {
      ...definition,
      pages: definition.pages.map((page) => ({
        ...page,
        sections: page.sections.map((section) =>
          section.id === "section_newsletter" && section.type === "registered"
            ? { ...section, props: { ...section.props, title } }
            : section,
        ),
      })),
    };
  }

  const start = installedSiteDefinition;
  const startTitle = (() => {
    const section = homePage(start).sections.find(
      ({ id }) => id === "section_newsletter",
    );
    if (section?.type !== "registered") throw new Error("expected_newsletter");
    return section.props.title as string;
  })();
  const typed = withNewsletterTitle(start, "Typed title");
  const elsewhere = withNewsletterTitle(start, "Title saved elsewhere");

  it("keeps a registered text edit as a field record beside the structure record", () => {
    const edits = draftRecoveryEdits(start, typed);

    expect(edits).toContainEqual({
      path: titlePath,
      format: "plainText",
      value: "Typed title",
      baseValue: startTitle,
    });
    expect(
      edits.some(({ path }) => path === pageCompositionSlotIdOfHome()),
    ).toBe(true);
  });

  it("keeps the start draft as the base when another draft was saved meanwhile", () => {
    // After the merge keeps the owner's value, the stored draft is the one
    // saved elsewhere, and the base stays the draft from before it.
    expect(draftRecoveryEdits(elsewhere, typed, start)).toContainEqual({
      path: titlePath,
      format: "plainText",
      value: "Typed title",
      baseValue: startTitle,
    });
  });

  it("reads a structure record as the page it was made on when the page holds a registered section", () => {
    const record = {
      path: toPageComposition(homePage(typed)).slotId,
      value: JSON.stringify(toPageComposition(homePage(typed))),
      baseValue: JSON.stringify(toPageComposition(homePage(start))),
    };
    const identity = JSON.stringify(
      toPageCompositionIdentity(homePage(start), registry),
    );
    // The text is not part of a page's structure, so the record names the
    // structure the page already has.
    expect(comparableRecoveryValue(record)).toBe(identity);
    expect(
      planStructuralFirstRecovery(start, [record]).destinationValues.get(
        record.path,
      ),
    ).toBe(identity);
  });

  describe("a record written by an editor before #343", () => {
    // Such an editor kept registered text only inside the page's structure
    // record, with no field record.
    const oldRecord = (working: SiteDefinition) => ({
      path: toPageComposition(homePage(working)).slotId,
      value: JSON.stringify(toPageComposition(homePage(working))),
      baseValue: JSON.stringify(toPageComposition(homePage(start))),
    });
    const titleRecord = {
      path: titlePath,
      format: "plainText" as const,
      value: "Typed title",
      baseValue: startTitle,
    };
    const recover = (
      record: ReturnType<typeof oldRecord>,
      destination: SiteDefinition,
    ) => {
      const storage = createStorage();
      preserveStaleEdits(storage, "recovery-old", "workspace-old", [record]);
      return recoverStaleEdits(
        storage,
        "recovery-old",
        "workspace-old",
        planStructuralFirstRecovery(destination, []).destinationValues,
        new Set(),
        destination,
      );
    };

    it("offers its registered text back when the draft still holds the start text", () => {
      expect(recover(oldRecord(typed), start).recovered).toContainEqual(
        titleRecord,
      );
    });

    it("offers its registered text as a conflict when another draft changed it", () => {
      expect(recover(oldRecord(typed), elsewhere).conflicts).toContainEqual({
        ...titleRecord,
        currentValue: "Title saved elsewhere",
        reason: "changed",
      });
    });

    it("offers its registered text back when the record also moves the section", () => {
      const home = homePage(typed);
      const at = home.sections.findIndex(({ id }) => id === "section_newsletter");
      const sections = [...home.sections];
      [sections[at - 1], sections[at]] = [sections[at]!, sections[at - 1]!];
      const moved: SiteDefinition = {
        ...typed,
        pages: typed.pages.map((page) =>
          page.id === home.id ? { ...page, sections } : page,
        ),
      };
      const { recovered } = recover(oldRecord(moved), start);
      expect(recovered).toContainEqual(titleRecord);
      expect(recovered.some(({ path }) => path === oldRecord(moved).path)).toBe(
        true,
      );
    });

    it("gives no field record for the text of a built-in section", () => {
      // An editor before #343 kept its own field record for that text.
      const heroTyped: SiteDefinition = {
        ...start,
        pages: start.pages.map((page) => ({
          ...page,
          sections: page.sections.map((section) =>
            section.type === "hero" ? { ...section, title: "Typed hero" } : section,
          ),
        })),
      };
      expect(withFieldRecordsFromStructure(start, [oldRecord(heroTyped)])).toEqual([
        oldRecord(heroTyped),
      ]);
    });

    it("gives a list item the record adds a record with no earlier text", () => {
      const story = (notes: ReadonlyArray<{ id: string; body: string; tone: string }>) =>
        ({
          id: "section_story",
          type: "registered",
          component: "attentionStory",
          props: {
            title: "How it works",
            introduction: "Intro",
            statementBefore: "Before ",
            statementHighlight: "attention",
            body: "Body",
            attentionLabel: "Label",
            attentionHint: "Hint",
            notes,
            quote: "Quote",
            imageSrc: "/foundry-workshop.svg",
            imageAlt: "A presenter writing on a whiteboard.",
          },
        }) as unknown as SiteDefinition["pages"][number]["sections"][number];
      const withStory = (section: ReturnType<typeof story>): SiteDefinition => ({
        ...start,
        pages: start.pages.map((page) =>
          page.id === homePage(start).id
            ? { ...page, sections: [...page.sections, section] }
            : page,
        ),
      });
      const note = { id: "note_one", body: "First", tone: "green" };
      const added = { id: "note_two", body: "Second", tone: "green" };
      const before = withStory(story([note]));
      const after = withStory(story([note, added]));
      const record = {
        path: "slot_home_sections",
        value: JSON.stringify(toPageComposition(homePage(after))),
        baseValue: JSON.stringify(toPageComposition(homePage(before))),
      };
      expect(withFieldRecordsFromStructure(before, [record])).toContainEqual({
        path: "section_story.props.notes.note_two.body",
        format: "plainText",
        value: "Second",
        baseValue: "",
      });
    });

    it("gives no record for a stored section with text of the wrong type, and still gives the others", () => {
      const unreadable = {
        id: "section_unreadable",
        type: "registered",
        component: "attentionStory",
        props: { title: 42 },
      } as unknown as SiteDefinition["pages"][number]["sections"][number];
      const withUnreadable = (definition: SiteDefinition): SiteDefinition => ({
        ...definition,
        pages: definition.pages.map((page) =>
          page.id === homePage(definition).id
            ? { ...page, sections: [...page.sections, unreadable] }
            : page,
        ),
      });
      const record = {
        path: "slot_home_sections",
        value: JSON.stringify(toPageComposition(homePage(withUnreadable(typed)))),
        baseValue: JSON.stringify(toPageComposition(homePage(withUnreadable(start)))),
      };
      const edits = withFieldRecordsFromStructure(start, [record]);
      expect(edits).toContainEqual(titleRecord);
      expect(edits.some(({ path }) => path.startsWith("section_unreadable."))).toBe(
        false,
      );
    });

    it("keeps a field record the record already holds", () => {
      const own = { ...titleRecord, value: "Field record title" };
      expect(
        withFieldRecordsFromStructure(start, [oldRecord(typed), own]),
      ).toEqual([oldRecord(typed), own]);
    });
  });

  it("offers the current value of a registered text to recovery", () => {
    const plan = planStructuralFirstRecovery(elsewhere, []);
    expect(plan.destinationValues.get(titlePath)).toBe("Title saved elsewhere");
  });

  it("puts the owner's registered text back into a draft", () => {
    const recovered = applyRecoveryEdit(elsewhere, {
      path: titlePath,
      format: "plainText",
      value: "Typed title",
      baseValue: startTitle,
    });
    expect(recovered).toEqual(typed);
  });

  it("keeps the French text of the section when the English text changes", () => {
    const french = (definition: SiteDefinition) =>
      setTranslation(definition, "fr", titlePath, "Titre en français", registry);
    const twoLanguages = (definition: SiteDefinition): SiteDefinition =>
      french({
        ...definition,
        site: {
          ...definition.site,
          languages: { default: "en", available: ["en", "fr"], addressMode: "single" },
        },
      });
    const edits = draftRecoveryEdits(twoLanguages(start), twoLanguages(typed));

    expect(edits).toContainEqual({
      path: titlePath,
      format: "plainText",
      value: "Typed title",
      baseValue: startTitle,
    });
    // The French text is not changed by the English edit.
    expect(
      edits
        .filter(({ language }) => language !== undefined)
        .every(({ value, baseValue }) => value === baseValue),
    ).toBe(true);
  });

  function pageCompositionSlotIdOfHome(): string {
    return toPageComposition(homePage(start)).slotId;
  }
});

describe("a stored recovery record at the size limit (#343)", () => {
  const edits = (count: number, prefix = "Value") =>
    Array.from({ length: count }, (_, index) => ({
      path: `section_hero.title_${index}`,
      baseValue: "Base",
      value: `${prefix} ${index}`,
    }));

  it("refuses to store more than 500 edits and keeps the record it holds", () => {
    const storage = createStorage();
    expect(preserveStaleEdits(storage, "recovery-limit", "workspace-limit", edits(500))).toBe(
      true,
    );
    expect(
      preserveStaleEdits(storage, "recovery-limit", "workspace-limit", edits(501, "Newer")),
    ).toBe(false);
    expect(
      synchronizeStaleEdits(storage, "recovery-limit", "workspace-limit", edits(501, "Newer")),
    ).toBe(false);
    const kept = recoverStaleEdits(
      storage,
      "recovery-limit",
      "workspace-limit",
      new Map(edits(500).map(({ path }) => [path, "Base"] as const)),
    );
    expect(kept.recovered).toEqual(edits(500));
  });

  it("stops recovery from a stored record with more than 500 edits, and keeps it", () => {
    const storage = createStorage();
    const key = "foundry-cms:stale-edit-recovery:workspace-limit:recovery-limit";
    const stored = JSON.stringify({
      sourceWorkspaceId: "workspace-limit",
      edits: edits(501),
    });
    storage.setItem(key, stored);
    expect(
      recoverStaleEdits(storage, "recovery-limit", "workspace-limit", new Map()),
    ).toEqual({ available: false, recovered: [], conflicts: [] });
    expect(storage.getItem(key)).toBe(stored);
  });
});


/**
 * Issue #516: a recovered rich text with no visible text is not a conflict.
 * The editor keeps it out of the draft and out of the record.
 */
describe("a blank recovered rich text (#516)", () => {
  const path = "section_contact.body";
  const document = (children: unknown[]) =>
    createSerializedRichTextDocument(JSON.stringify({ version: "1.0.0", type: "document", children }));
  const paragraph = (text: string) => ({
    type: "paragraph",
    children: text === "" ? [] : [{ type: "text", text, marks: [] }],
  });
  const richText = (value: SerializedRichTextDocument): StaleRecoveryEdit => ({
    path,
    format: "richText",
    baseValue: "",
    value,
  });
  // A stored record is read with no check of its rich text, so a rich-text
  // edit can hold a value that is not a rich text document. Such an edit
  // comes only from storage, so the test reads it from a stored record.
  const stored = (value: string, language?: string): StaleRecoveryEdit => {
    const storage = createStorage();
    storage.setItem(
      "foundry-cms:stale-edit-recovery:workspace-blank:recovery-blank",
      JSON.stringify({
        sourceWorkspaceId: "workspace-blank",
        edits: [{ path, format: "richText", ...(language === undefined ? {} : { language }), baseValue: "", value }],
      }),
    );
    const key = recoveryEditKey({ path, ...(language === undefined ? {} : { language }) });
    const { recovered } = recoverStaleEdits(storage, "recovery-blank", "workspace-blank", new Map([[key, ""]]));
    if (recovered.length !== 1) throw new Error("the stored rich-text edit was not read");
    return recovered[0]!;
  };
  const rows: { name: string; edit: StaleRecoveryEdit; blank: boolean }[] = [
    { name: "an empty rich text", edit: richText(document([])), blank: true },
    { name: "an empty paragraph", edit: richText(document([paragraph("")])), blank: true },
    { name: "a paragraph of spaces", edit: richText(document([paragraph("  ")])), blank: true },
    {
      name: "a picture and no words",
      edit: richText(document([{ type: "image", src: "/api/media/asset_516", alt: "" }])),
      blank: true,
    },
    { name: "a rich text with words", edit: richText(document([paragraph("Words")])), blank: false },
    { name: "no translation", edit: stored(noTranslation, "fr"), blank: false },
    { name: "a rich text that does not parse", edit: stored("{"), blank: false },
    { name: "a blank plain text", edit: { path, format: "plainText", baseValue: "", value: "" }, blank: false },
  ];
  it.each(rows)("says $name is blank: $blank", ({ edit, blank }) => {
    expect(isBlankRichTextRecoveryEdit(edit)).toBe(blank);
  });
});

/**
 * Issue #516: a blank recovered rich text leaves a stale-workspace record at
 * once. The editor's record sync does not run again when nothing else
 * changes, so the record would keep it and show it again on every load.
 */
describe("taking blank texts out of a stale-workspace record (#516)", () => {
  function storageWithKeys() {
    const values = new Map<string, string>();
    return {
      values,
      getItem: (key: string) => values.get(key) ?? null,
      removeItem: (key: string) => void values.delete(key),
      setItem: (key: string, value: string) => void values.set(key, value),
    };
  }
  const blankBody = {
    path: "section_contact.body",
    format: "richText" as const,
    baseValue: JSON.stringify({ version: "1.0.0", type: "document", children: [] }),
    value: createSerializedRichTextDocument(
      JSON.stringify({
        version: "1.0.0",
        type: "document",
        children: [{ type: "paragraph", children: [] }],
      }),
    ),
  };

  it("removes the record when the blank body was its only edit", () => {
    const storage = storageWithKeys();
    expect(preserveStaleEdits(storage, "blank-only", "workspace-old", [blankBody])).toBe(true);
    expect(storage.values.size).toBe(1);
    expect(
      removeStaleRecoveryEdits(storage, "blank-only", "workspace-old", [blankBody], [blankBody]),
    ).toEqual([]);
    expect(storage.values.size).toBe(0);
  });

  it("keeps the record's other edits", () => {
    const storage = storageWithKeys();
    expect(
      preserveStaleEdits(storage, "blank-and-title", "workspace-old", [blankBody, edit]),
    ).toBe(true);
    expect(
      removeStaleRecoveryEdits(
        storage,
        "blank-and-title",
        "workspace-old",
        [blankBody, edit],
        [blankBody],
      ),
    ).toEqual([edit]);
    const [stored] = [...storage.values.values()];
    expect(stored).toContain(edit.value);
    expect(stored).not.toContain("section_contact.body");
  });
});

describe("a recovered edit the save would refuse (#525)", () => {
  it("is not put into the draft", () => {
    expect(
      applyRecoveryEdit(referenceSiteDefinition, {
        path: "nav_work.href",
        value: "mailto:name@",
        baseValue: "#section_services",
      }),
    ).toBeNull();
  });
});

describe("a section brought back after a saved deletion (#548)", () => {
  const home = homePage(installedSiteDefinition);
  const afterDeletion: SiteDefinition = {
    ...installedSiteDefinition,
    pages: installedSiteDefinition.pages.map((page) =>
      page.id === home.id
        ? { ...page, sections: page.sections.filter(({ id }) => id !== "section_hero") }
        : page,
    ),
  };
  // The record a reload finds after Undo brought the hero back and before
  // the save stored it.
  const record = draftRecoveryEdits(afterDeletion, installedSiteDefinition).find(
    ({ path }) => path === "slot_home_sections",
  )!;

  it("restores the section and leaves it to the save to judge", () => {
    const result = applyStructuralRecovery(afterDeletion, record);

    expect(result.ok, "the hero is restored").toBe(true);
    if (result.ok) {
      expect(homePage(result.definition).sections).toEqual(home.sections);
    }
  });

  it("restores it again with 'Use my value' when the page changed elsewhere", () => {
    const reordered: SiteDefinition = {
      ...afterDeletion,
      pages: afterDeletion.pages.map((page) =>
        page.id === home.id ? { ...page, sections: [...page.sections].reverse() } : page,
      ),
    };

    const result = resolveStructuralRecovery(reordered, record, "the latest structure");

    expect(result.ok, "the hero is restored").toBe(true);
  });
});

describe("the props of a registered section after a reload (#576)", () => {
  // The path form of a part is the field path form: the page's prefix (none
  // on the home page), the section id, then `props.<key>`, or
  // `props.<list>` for a whole list. It is the same prefix that
  // `withFieldRecordsFromStructure` gives the text records.
  const photoPath = "section_story.props.imageSrc";
  const notesPath = "section_story.props.notes";
  const startPhoto = "/foundry-workshop.svg";
  const chosenPhoto = "/foundry-gathering.svg";
  const otherPhoto = "/foundry-other-tab.svg";
  const space = { id: "note_space", body: "the space between people", tone: "green" };

  type Note = Readonly<{ id: string; body: string; tone: string }>;

  /** A registered story section with a photo and a list of notes. */
  function story(
    imageSrc: string,
    notes: ReadonlyArray<Note> = [space],
    title = "How it works",
  ) {
    return {
      id: "section_story",
      type: "registered",
      component: "attentionStory",
      props: {
        title,
        introduction: "Intro",
        statementBefore: "Before ",
        statementHighlight: "attention",
        body: "Body",
        attentionLabel: "Label",
        attentionHint: "Hint",
        notes,
        quote: "Quote",
        imageSrc,
        imageAlt: "A presenter writing on a whiteboard.",
      },
    } as unknown as SiteDefinition["pages"][number]["sections"][number];
  }

  /** The installed site with the story section at the end of the home page. */
  function withStory(
    section: ReturnType<typeof story>,
    site: SiteDefinition = installedSiteDefinition,
  ): SiteDefinition {
    return {
      ...site,
      pages: site.pages.map((page) =>
        page.id === homePage(site).id
          ? { ...page, sections: [...page.sections, section] }
          : page,
      ),
    };
  }

  function recover(
    edits: ReadonlyArray<StaleRecoveryEdit>,
    destination: SiteDefinition,
  ) {
    const storage = createStorage();
    preserveStaleEdits(storage, "recovery-576", "workspace-576", edits);
    return recoverStaleEdits(
      storage,
      "recovery-576",
      "workspace-576",
      planStructuralFirstRecovery(destination, []).destinationValues,
      new Set(),
      destination,
    );
  }

  /** Whether a recovery edit carries the part mark. Main has no such field. */
  const isPart = (edit: StaleRecoveryEdit) =>
    (edit as StaleRecoveryEdit & { part?: unknown }).part === true;

  const before = withStory(story(startPhoto));
  const after = withStory(story(chosenPhoto));

  it("keeps a photo change as one page record, as before", () => {
    const edits = draftRecoveryEdits(before, after);

    expect(
      edits.map(({ path }) => path),
      "only the page record",
    ).toEqual(["slot_home_sections"]);
    expect(edits.some(isPart), "no part in the stored record").toBe(false);
  });

  it("makes a part for the photo from the page record", () => {
    const edits = withFieldRecordsFromStructure(
      before,
      draftRecoveryEdits(before, after),
    );

    expect(edits, "the photo part").toContainEqual(
      expect.objectContaining({
        path: photoPath,
        value: chosenPhoto,
        baseValue: startPhoto,
        part: true,
      }),
    );
  });

  describe("a section that the record and the current page hold, and the record's base does not", () => {
    // A record from an older editor, with no newer-edits list, can hold
    // this: the section was added, and its first save was stored before
    // the reload.
    const record = draftRecoveryEdits(
      installedSiteDefinition,
      withStory(story(chosenPhoto)),
    );

    it("gives a conflict for its photo when another tab changed it", () => {
      const { conflicts } = recover(record, withStory(story(otherPhoto)));

      expect(conflicts, "a conflict for the photo part").toContainEqual(
        expect.objectContaining({
          path: photoPath,
          part: true,
          reason: "changed",
        }),
      );
    });

    it("gives a record for its text with no earlier text", () => {
      const destination = withStory(
        story(chosenPhoto, [space], "Title saved elsewhere"),
      );

      expect(
        withFieldRecordsFromStructure(destination, record),
        "the title record of a section the base lacks",
      ).toContainEqual({
        path: "section_story.props.title",
        format: "plainText",
        value: "How it works",
        baseValue: "",
      });
    });
  });

  it("gives no part for a section that is gone from the current page", () => {
    const { conflicts } = recover(
      draftRecoveryEdits(before, after),
      installedSiteDefinition,
    );

    // The page record's row holds the whole section.
    expect(
      conflicts.some(({ path }) => path === "slot_home_sections"),
      "the page record's conflict",
    ).toBe(true);
    expect(conflicts.some(isPart), "no part conflict").toBe(false);
  });

  it("compares a list part by the order of its item ids", () => {
    const listPart = (notes: ReadonlyArray<Note>) =>
      ({
        path: notesPath,
        value: JSON.stringify(notes),
        baseValue: JSON.stringify([space]),
        part: true,
      }) as StaleRecoveryEdit;
    const words = { id: "note_words", body: "the words we use", tone: "green" };

    expect(
      comparableRecoveryValue(listPart([space, words])),
      "the id order",
    ).toBe(
      comparableRecoveryValue(
        listPart([space, { ...words, body: "another tab's words" }]),
      ),
    );
    expect(
      comparableRecoveryValue(listPart([words, space])),
      "another order gives another value",
    ).not.toBe(comparableRecoveryValue(listPart([space, words])));
  });

  it("compares a list whole when its ids are repeated or badly formed, so a changed note text counts", () => {
    // The merge reads no text inside such a list, so only the whole list
    // can carry the Owner's changed note text. A saved draft never holds
    // such ids, so a whole recovery cannot reach this case; the test checks
    // the comparison step.
    for (const [name, ids] of [
      ["repeated ids", ["note_twice", "note_twice"]],
      ["badly formed ids", ["Note-A", "Note-B"]],
    ] as const) {
      const notes = ids.map((id, at) => ({ id, body: `Note ${at}`, tone: "green" }));
      const listPart = (value: ReadonlyArray<(typeof notes)[number]>) =>
        ({
          path: notesPath,
          value: JSON.stringify(value),
          baseValue: JSON.stringify(notes),
          part: true,
        }) as StaleRecoveryEdit;
      const owner = [{ ...notes[0]!, body: "The Owner's words" }, notes[1]!];

      expect.soft(
        comparableRecoveryValue(listPart(owner)),
        `a changed note text gives another value, with ${name}`,
      ).not.toBe(comparableRecoveryValue(listPart(notes)));
    }
  });

  it("puts a new note in place before its text is compared", () => {
    const typed = "A note typed by the Owner";
    const owner = withStory(
      story(startPhoto, [space, { id: "note_owner", body: typed, tone: "yellow" }]),
    );
    const plan = planStructuralFirstRecovery(
      before,
      withFieldRecordsFromStructure(before, draftRecoveryEdits(before, owner)),
    );

    expect(
      plan.destinationValues.get("section_story.props.notes.note_owner.body"),
      "the new note's text",
    ).toBe(typed);
  });

  /** The recovered parts of `edits`, written into `draft` one by one. */
  function withRecoveredParts(
    draft: SiteDefinition,
    edits: ReadonlyArray<StaleRecoveryEdit>,
  ): SiteDefinition {
    const { orderedEdits } = planStructuralFirstRecovery(
      draft,
      withFieldRecordsFromStructure(draft, edits),
    );
    return orderedEdits.filter(isPart).reduce((current, edit) => {
      const outcome = applyRecoveredFieldEdit(current, edit);
      return outcome.kind === "applied" ? outcome.definition : current;
    }, draft);
  }

  it("takes out the French text of a note the Owner removed, so the draft passes the final check", () => {
    // Words that no other text of the site holds. A French text keeps the
    // English it was checked against, so the French check reads both.
    const words = { id: "note_words", body: "only this note says so", tone: "green" };
    const wordsPath = `${notesPath}.note_words.body`;
    const inFrench = (definition: SiteDefinition): SiteDefinition => ({
      ...definition,
      site: {
        ...definition.site,
        languages: { default: "en", available: ["en", "fr"], addressMode: "single" },
      },
    });
    const start = setTranslation(
      inFrench(withStory(story(startPhoto, [space, words]))),
      "fr",
      wordsPath,
      "les mots que nous utilisons",
      installedPageComponentRegistry,
    );
    // The Owner removed the note, and its French text went with it. The
    // tab closed before the save.
    const owner = inFrench(withStory(story(startPhoto, [space])));
    expect(isInstalledSiteDefinition(start), "the start passes the final check").toBe(true);

    const recovered = withRecoveredParts(start, draftRecoveryEdits(start, owner));

    const notes = homePage(recovered).sections.find(({ id }) => id === "section_story");
    expect(
      (notes as unknown as { props: { notes: Note[] } }).props.notes.map(({ id }) => id),
      "the removed note is taken out",
    ).toEqual([space.id]);
    expect(
      JSON.stringify(recovered).includes("les mots que nous utilisons"),
      "no French text of the removed note",
    ).toBe(false);
    expect(isInstalledSiteDefinition(recovered), "the draft passes the final check").toBe(true);
    // The same removal made in the editor: the page's new structure, by the
    // step the editor's canvas uses. The editor keeps the French text in its
    // draft, and the save takes it out (ADR-0056), so the draft the save
    // stores is compared.
    const removed = applyPageComposition(
      start,
      homePage(start),
      toPageComposition(homePage(owner)),
      installedPageComponentRegistry,
    );
    expect(removed.ok, "the editor's removal is taken").toBe(true);
    expect(recovered, "the draft a normal removal stores").toEqual(
      pruneTranslations(
        (removed as Extract<typeof removed, { ok: true }>).definition,
        installedPageComponentRegistry,
      ),
    );
  });

  it("gives a conflict, not the sentence about an option, when the section is refused for another reason", () => {
    // The paper is one of the field's options. The title the current page
    // holds is empty, so the section check refuses the whole section.
    const destination = withStory(story(startPhoto, [space], ""));
    const paper = {
      path: `${notesPath}.note_space.tone`,
      value: "yellow",
      baseValue: "green",
      part: true,
    } as StaleRecoveryEdit;

    expect(
      applyRecoveredFieldEdit(destination, paper).kind,
      "a conflict for an option the site offers",
    ).toBe("conflict");
  });

  it("never makes a row for a choice the site no longer offers, also when another tab changed it", () => {
    // Another tab chose the third paper. The Owner's paper is not one of the
    // field's options, so "Use my value" could never put it in. The choice
    // goes on to be set aside with the sentence about an option.
    const destination = withStory(story(startPhoto, [{ ...space, tone: "yellow" }]));
    const paper = {
      path: `${notesPath}.note_space.tone`,
      value: "orange",
      baseValue: "green",
      part: true,
    } as StaleRecoveryEdit;
    const { recovered, conflicts } = recover([paper], destination);

    expect(
      conflicts.map(({ path }) => path),
      "no row for a choice the site no longer offers",
    ).toEqual([]);
    expect(
      recovered.map(({ path, value }) => [path, value]),
      "the choice goes on to the step that sets it aside",
    ).toEqual([[paper.path, "orange"]]);
    expect(
      applyRecoveredFieldEdit(destination, paper).kind,
      "the choice is set aside as not offered",
    ).toBe("notOffered");
  });
});

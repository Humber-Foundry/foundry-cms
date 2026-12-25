import { describe, expect, it, vi } from "vitest";

import { createContentWorkspaceId } from "@humber-foundry/application";
import {
  createRichTextDocumentFromPlainText,
  homePage,
  referenceSiteDefinition,
  serializeRichTextDocument,
} from "@humber-foundry/site-definition";

import { preparePreservedRevisionRecovery } from "./content-draft-recovery";
import { durableSchemaRecoveryEdits } from "../src/content-schema-recovery";
import type { StaleRecoveryEdit } from "../src/content-editor-recovery";
import { installedSiteDefinition } from "../foundry/site-definition";

const preservedRevision = {
  workspaceId: createContentWorkspaceId("workspace_legacy"),
  revision: 4,
  schemaVersion: "1.0.0",
} as const;

describe("content workspace schema recovery", () => {
  it("forwards pending legacy outbox edits into the fresh workspace recovery", async () => {
    const setItem = vi.fn();
    await expect(
      preparePreservedRevisionRecovery({
        preservedRevision,
        readOutbox: async () => ({
          workspaceId: preservedRevision.workspaceId,
          baseRevision: preservedRevision.revision,
          edits: [
            {
              path: "site_foundry_reference.name",
              baseValue: "Foundry Reference",
              value: "Pending legacy edit",
            },
          ],
        }),
        storage: {
          getItem: () => null,
          removeItem: vi.fn(),
          setItem,
        },
        createRecoveryId: () =>
          "12345678-1234-4123-8123-123456789abc",
      }),
    ).resolves.toEqual({
      id: "12345678-1234-4123-8123-123456789abc",
      sourceWorkspaceId: "workspace_legacy",
    });
    expect(setItem).toHaveBeenCalledWith(
      "foundry-cms:stale-edit-recovery:workspace_legacy:12345678-1234-4123-8123-123456789abc",
      expect.stringContaining("Pending legacy edit"),
    );
  });

  it("does not create a recovery pointer when no pending edits exist", async () => {
    await expect(
      preparePreservedRevisionRecovery({
        preservedRevision,
        readOutbox: async () => null,
        storage: {
          getItem: () => null,
          removeItem: vi.fn(),
          setItem: vi.fn(),
        },
      }),
    ).resolves.toBeUndefined();
  });

  it("forwards a saved legacy edit when the browser outbox is empty", async () => {
    const setItem = vi.fn();
    await expect(
      preparePreservedRevisionRecovery({
        preservedRevision,
        durableRecoveryEdits: [
          {
            path: "site_foundry_reference.name",
            baseValue: "Foundry Reference",
            value: "Saved legacy draft",
          },
        ],
        readOutbox: async () => null,
        storage: {
          getItem: () => null,
          removeItem: vi.fn(),
          setItem,
        },
        createRecoveryId: () =>
          "12345678-1234-4123-8123-123456789abc",
      }),
    ).resolves.toEqual({
      id: "12345678-1234-4123-8123-123456789abc",
      sourceWorkspaceId: "workspace_legacy",
    });
    expect(setItem).toHaveBeenCalledWith(
      expect.any(String),
      expect.stringContaining("Saved legacy draft"),
    );
  });

  it("fails closed when an older outbox overlaps a newer saved revision", async () => {
    await expect(
      preparePreservedRevisionRecovery({
        preservedRevision: { ...preservedRevision, revision: 5 },
        durableRecoveryEdits: [
          {
            path: "site_foundry_reference.name",
            baseValue: "Foundry Reference",
            value: "Newer saved draft",
          },
        ],
        readOutbox: async () => ({
          workspaceId: preservedRevision.workspaceId,
          baseRevision: 4,
          edits: [
            {
              path: "site_foundry_reference.name",
              baseValue: "Older saved draft",
              value: "Older browser edit",
            },
          ],
        }),
        storage: {
          getItem: () => null,
          removeItem: vi.fn(),
          setItem: vi.fn(),
        },
      }),
    ).rejects.toThrow("content_editor_recovery_revision_conflict");
  });

  it("rebases each edit when a reconciled outbox reports the latest revision", async () => {
    await expect(
      preparePreservedRevisionRecovery({
        preservedRevision: { ...preservedRevision, revision: 5 },
        durableRecoveryEdits: [
          {
            path: "site_foundry_reference.name",
            baseValue: "Foundry Reference",
            value: "Newer saved draft",
          },
        ],
        readOutbox: async () => ({
          workspaceId: preservedRevision.workspaceId,
          baseRevision: 5,
          edits: [
            {
              path: "site_foundry_reference.name",
              baseValue: "Older saved draft",
              value: "Older tab edit",
            },
          ],
        }),
        storage: {
          getItem: () => null,
          removeItem: vi.fn(),
          setItem: vi.fn(),
        },
      }),
    ).rejects.toThrow("content_editor_recovery_revision_conflict");
  });

  it("rebases a legacy plain rich-text outbox over its saved rich-text edit", async () => {
    const baseValue = serializeRichTextDocument(
      createRichTextDocumentFromPlainText("Published body"),
    );
    const durableValue = serializeRichTextDocument(
      createRichTextDocumentFromPlainText("Saved legacy body"),
    );
    const expectedValue = serializeRichTextDocument(
      createRichTextDocumentFromPlainText(
        "Unsaved legacy browser body",
      ),
    );
    const setItem = vi.fn();

    await expect(
      preparePreservedRevisionRecovery({
        preservedRevision: { ...preservedRevision, revision: 5 },
        durableRecoveryEdits: [
          {
            path: "section_contact.body",
            format: "richText",
            baseValue,
            value: durableValue,
          },
        ],
        readOutbox: async () => ({
          workspaceId: preservedRevision.workspaceId,
          baseRevision: 5,
          edits: [
            {
              path: "section_contact.body",
              baseValue: "Saved legacy body",
              value: "Unsaved legacy browser body",
            },
          ],
        }),
        storage: {
          getItem: () => null,
          removeItem: vi.fn(),
          setItem,
        },
        createRecoveryId: () =>
          "abcdefab-cdef-4abc-8def-abcdefabcdef",
      }),
    ).resolves.toEqual({
      id: "abcdefab-cdef-4abc-8def-abcdefabcdef",
      sourceWorkspaceId: "workspace_legacy",
    });
    expect(JSON.parse(setItem.mock.calls[0]![1]).edits).toEqual([
      {
        path: "section_contact.body",
        format: "richText",
        baseValue,
        value: expectedValue,
      },
    ]);
  });

  it("normalizes legacy structural ancestry before rebasing it", async () => {
    const legacyProof = {
      id: "section_saved_proof",
      type: "proof",
      quote: "Saved proof",
      attribution: "Saved author",
      metrics: [],
    };
    const currentProof = { ...legacyProof, variant: "panel" };
    const composition = (components: ReadonlyArray<unknown>) =>
      JSON.stringify({ slotId: "slot_home_sections", components });
    const setItem = vi.fn();
    await expect(
      preparePreservedRevisionRecovery({
        preservedRevision: { ...preservedRevision, revision: 5 },
        durableRecoveryEdits: [
          {
            path: "slot_home_sections",
            baseValue: composition([]),
            value: composition([currentProof]),
          },
        ],
        readOutbox: async () => ({
          workspaceId: preservedRevision.workspaceId,
          baseRevision: 5,
          edits: [
            {
              path: "slot_home_sections",
              baseValue: composition([legacyProof]),
              value: composition([
                { ...legacyProof, quote: "Unsaved proof" },
              ]),
            },
          ],
        }),
        storage: {
          getItem: () => null,
          removeItem: vi.fn(),
          setItem,
        },
        createRecoveryId: () =>
          "abcdefab-cdef-4abc-8def-abcdefabcdef",
      }),
    ).resolves.toEqual({
      id: "abcdefab-cdef-4abc-8def-abcdefabcdef",
      sourceWorkspaceId: "workspace_legacy",
    });
    expect(setItem).toHaveBeenCalledWith(
      expect.any(String),
      expect.stringContaining('\\"variant\\":\\"panel\\"'),
    );
  });

  it("compares structural ancestry independent of property order", async () => {
    const durableProof = {
      variant: "panel",
      type: "proof",
      id: "section_saved_proof",
      metrics: [],
      attribution: "Saved author",
      quote: "Saved proof",
    };
    const legacyProof = {
      id: "section_saved_proof",
      type: "proof",
      quote: "Saved proof",
      attribution: "Saved author",
      metrics: [],
    };
    const composition = (components: ReadonlyArray<unknown>) =>
      JSON.stringify({ slotId: "slot_home_sections", components });
    const setItem = vi.fn();
    await expect(
      preparePreservedRevisionRecovery({
        preservedRevision: { ...preservedRevision, revision: 5 },
        durableRecoveryEdits: [
          {
            path: "slot_home_sections",
            baseValue: composition([]),
            value: composition([durableProof]),
          },
        ],
        readOutbox: async () => ({
          workspaceId: preservedRevision.workspaceId,
          baseRevision: 5,
          edits: [
            {
              path: "slot_home_sections",
              baseValue: composition([legacyProof]),
              value: composition([
                { ...legacyProof, quote: "Unsaved proof" },
              ]),
            },
          ],
        }),
        storage: {
          getItem: () => null,
          removeItem: vi.fn(),
          setItem,
        },
        createRecoveryId: () =>
          "abcdefab-cdef-4abc-8def-abcdefabcdef",
      }),
    ).resolves.toEqual({
      id: "abcdefab-cdef-4abc-8def-abcdefabcdef",
      sourceWorkspaceId: "workspace_legacy",
    });
    expect(setItem).toHaveBeenCalledWith(
      expect.any(String),
      expect.stringContaining("Unsaved proof"),
    );
  });

  it("accepts identity-only structural ancestry without dropping the full value", async () => {
    const savedProof = {
      id: "section_saved_proof",
      type: "proof",
      variant: "panel",
      quote: "Saved proof",
      attribution: "Saved author",
      metrics: [],
    };
    const composition = (components: ReadonlyArray<unknown>) =>
      JSON.stringify({ slotId: "slot_home_sections", components });
    const setItem = vi.fn();
    await expect(
      preparePreservedRevisionRecovery({
        preservedRevision: { ...preservedRevision, revision: 5 },
        durableRecoveryEdits: [
          {
            path: "slot_home_sections",
            baseValue: composition([]),
            value: composition([savedProof]),
          },
        ],
        readOutbox: async () => ({
          workspaceId: preservedRevision.workspaceId,
          baseRevision: 5,
          edits: [
            {
              path: "slot_home_sections",
              baseValue: composition([
                { id: savedProof.id, type: savedProof.type },
              ]),
              value: composition([
                { ...savedProof, quote: "Unsaved identity recovery" },
              ]),
            },
          ],
        }),
        storage: {
          getItem: () => null,
          removeItem: vi.fn(),
          setItem,
        },
        createRecoveryId: () =>
          "abcdefab-cdef-4abc-8def-abcdefabcdef",
      }),
    ).resolves.toEqual({
      id: "abcdefab-cdef-4abc-8def-abcdefabcdef",
      sourceWorkspaceId: "workspace_legacy",
    });
    expect(setItem).toHaveBeenCalledWith(
      expect.any(String),
      expect.stringContaining("Unsaved identity recovery"),
    );
  });

  it("copies an active recovery record through another schema transition", async () => {
    const recoveryId = "12345678-1234-4123-8123-123456789abc";
    const sourceWorkspaceId = "workspace_original";
    const setItem = vi.fn();
    await expect(
      preparePreservedRevisionRecovery({
        preservedRevision,
        activeRecovery: { id: recoveryId, sourceWorkspaceId },
        readOutbox: async () => null,
        storage: {
          getItem: (key) =>
            key.includes(sourceWorkspaceId)
              ? JSON.stringify({
                  sourceWorkspaceId,
                  edits: [
                    {
                      path: "section_hero.title",
                      baseValue: "Published title",
                      value: "Recovered title",
                    },
                  ],
                })
              : null,
          removeItem: vi.fn(),
          setItem,
        },
        createRecoveryId: () =>
          "abcdefab-cdef-4abc-8def-abcdefabcdef",
      }),
    ).resolves.toEqual({
      id: "abcdefab-cdef-4abc-8def-abcdefabcdef",
      sourceWorkspaceId: "workspace_legacy",
    });
    expect(setItem).toHaveBeenCalledWith(
      expect.stringContaining("workspace_legacy"),
      expect.stringContaining("Recovered title"),
    );
  });

  it("preserves rich-text format through an otherwise unchanged recovery hop", async () => {
    const recoveryId = "12345678-1234-4123-8123-123456789abc";
    const sourceWorkspaceId = "workspace_original";
    const callToAction = homePage(referenceSiteDefinition).sections.find(
      (section) => section.type === "callToAction",
    )!;
    if (callToAction.type !== "callToAction") {
      throw new Error("expected_call_to_action_fixture");
    }
    const richEdit = {
      path: `${callToAction.id}.body`,
      format: "richText" as const,
      baseValue: serializeRichTextDocument(callToAction.body),
      value: serializeRichTextDocument({
        ...callToAction.body,
        children: [
          {
            type: "paragraph",
            children: [
              {
                type: "text",
                text: "Recovered through two schema transitions",
                marks: ["italic"],
              },
            ],
          },
        ],
      }),
    };
    const setItem = vi.fn();

    await preparePreservedRevisionRecovery({
      preservedRevision,
      activeRecovery: { id: recoveryId, sourceWorkspaceId },
      readOutbox: async () => null,
      storage: {
        getItem: (key) =>
          key.includes(sourceWorkspaceId)
            ? JSON.stringify({
                sourceWorkspaceId,
                edits: [richEdit],
              })
            : null,
        removeItem: vi.fn(),
        setItem,
      },
      createRecoveryId: () =>
        "abcdefab-cdef-4abc-8def-abcdefabcdef",
    });

    expect(JSON.parse(setItem.mock.calls[0]![1]).edits).toEqual([
      richEdit,
    ]);
  });
});

describe("recovering edits in another site language (#299)", () => {
  /** A browser storage held in memory, so a test can read what was kept. */
  function memoryStorage() {
    const items = new Map<string, string>();
    return {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => void items.set(key, value),
      removeItem: (key: string) => void items.delete(key),
      items,
    };
  }

  function keptEdits(storage: ReturnType<typeof memoryStorage>, id: string) {
    const kept = [...storage.items].find(([key]) => key.endsWith(`:${id}`));
    expect(kept).toBeDefined();
    return JSON.parse(kept![1]).edits as unknown[];
  }

  const englishName = {
    path: "site_foundry_reference.name",
    baseValue: "Foundry Reference",
    value: "Saved English name",
  };
  const frenchName = {
    path: "site_foundry_reference.name",
    baseValue: "\u0000no-translation",
    value: "Nom en français",
    format: "plainText" as const,
    language: "fr",
  };

  it("keeps a French browser edit beside a saved English edit at the same path", async () => {
    const storage = memoryStorage();
    const pointer = await preparePreservedRevisionRecovery({
      preservedRevision,
      durableRecoveryEdits: [englishName],
      readOutbox: async () => ({
        workspaceId: preservedRevision.workspaceId,
        baseRevision: preservedRevision.revision,
        edits: [frenchName],
      }),
      storage,
      createRecoveryId: () => "12345678-1234-4123-8123-123456789abc",
    });
    expect(pointer).toBeDefined();
    expect(keptEdits(storage, pointer!.id)).toEqual([englishName, frenchName]);
  });

  it("keeps the language of an edit carried over from an earlier recovery", async () => {
    const storage = memoryStorage();
    const earlier = await preparePreservedRevisionRecovery({
      preservedRevision,
      readOutbox: async () => ({
        workspaceId: preservedRevision.workspaceId,
        baseRevision: preservedRevision.revision,
        edits: [frenchName],
      }),
      storage,
      createRecoveryId: () => "11111111-1111-4111-8111-111111111111",
    });
    const later = await preparePreservedRevisionRecovery({
      preservedRevision: {
        ...preservedRevision,
        workspaceId: createContentWorkspaceId("workspace_later"),
      },
      activeRecovery: earlier,
      readOutbox: async () => null,
      storage,
      createRecoveryId: () => "22222222-2222-4222-8222-222222222222",
    });
    expect(keptEdits(storage, later!.id)).toEqual([frenchName]);
  });

  it("does not turn a cleared French rich text into an English rich-text edit", async () => {
    const storage = memoryStorage();
    const contact = homePage(referenceSiteDefinition).sections.find(
      ({ id }) => id === "section_contact",
    );
    expect(contact).toBeDefined();
    const clear = {
      path: "section_contact.body",
      baseValue: "earlier French",
      value: "\u0000no-translation",
      language: "fr",
    };
    const richBody = serializeRichTextDocument(
      createRichTextDocumentFromPlainText("Saved English body"),
    );
    const pointer = await preparePreservedRevisionRecovery({
      preservedRevision,
      durableRecoveryEdits: [
        {
          path: "section_contact.body",
          format: "richText",
          baseValue: richBody,
          value: richBody,
        },
      ],
      readOutbox: async () => ({
        workspaceId: preservedRevision.workspaceId,
        baseRevision: preservedRevision.revision,
        edits: [clear],
      }),
      storage,
      createRecoveryId: () => "12345678-1234-4123-8123-123456789abc",
    });
    expect(keptEdits(storage, pointer!.id)).toContainEqual(clear);
  });

  it("keeps the newer registered text of an old outbox record over the saved one (#343)", async () => {
    // V0 is the start, V1 was saved in the old workspace, and V2 was typed
    // after it. An editor before #343 kept V2 only inside the structure
    // record.
    const withTitle = (title: string) => ({
      ...installedSiteDefinition,
      pages: installedSiteDefinition.pages.map((page) => ({
        ...page,
        sections: page.sections.map((section) =>
          section.id === "section_newsletter" && section.type === "registered"
            ? { ...section, props: { ...section.props, title } }
            : section,
        ),
      })),
    });
    const saved = withTitle("Title saved in the old workspace");
    const typed = withTitle("Title typed after the save");
    const structure = (definition: typeof installedSiteDefinition) =>
      JSON.stringify({
        slotId: "slot_home_sections",
        components: homePage(definition).sections,
      });
    const storage = memoryStorage();
    const pointer = await preparePreservedRevisionRecovery({
      preservedRevision: {
        ...preservedRevision,
        schemaVersion: installedSiteDefinition.schemaVersion,
        definition: saved,
      },
      durableRecoveryEdits: durableSchemaRecoveryEdits(
        installedSiteDefinition,
        saved,
      ),
      readOutbox: async () => ({
        workspaceId: preservedRevision.workspaceId,
        baseRevision: preservedRevision.revision,
        edits: [
          {
            path: "slot_home_sections",
            value: structure(typed),
            baseValue: structure(saved),
          },
        ],
      }),
      storage,
      createRecoveryId: () => "33333333-3333-4333-8333-333333333333",
    });
    const title = (
      keptEdits(storage, pointer!.id) as ReadonlyArray<{ path: string }>
    ).find(({ path }) => path === "section_newsletter.props.title");
    expect(title).toMatchObject({
      value: "Title typed after the save",
      baseValue: "Get the newsletter",
    });
  });
});

describe("an edit carried over from an earlier 'Reload latest' record (#576)", () => {
  /** A browser storage held in memory, so a test can read what was kept. */
  function memoryStorage() {
    const items = new Map<string, string>();
    return {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => void items.set(key, value),
      removeItem: (key: string) => void items.delete(key),
      items,
    };
  }

  function keptEdits(storage: ReturnType<typeof memoryStorage>, id: string) {
    const kept = [...storage.items].find(([key]) => key.endsWith(`:${id}`));
    expect(kept).toBeDefined();
    return JSON.parse(kept![1]).edits as unknown[];
  }

  /**
   * Keeps `edits` in a first "Reload latest" record, then carries them over
   * into a second one, as a second "Reload latest" does. Returns the edits
   * of the second record.
   */
  async function carriedOver(edits: ReadonlyArray<StaleRecoveryEdit>) {
    const storage = memoryStorage();
    const earlier = await preparePreservedRevisionRecovery({
      preservedRevision,
      readOutbox: async () => ({
        workspaceId: preservedRevision.workspaceId,
        baseRevision: preservedRevision.revision,
        edits,
      }),
      storage,
      createRecoveryId: () => "11111111-1111-4111-8111-111111111111",
    });
    expect(keptEdits(storage, earlier!.id), "the edits in the first record").toEqual(edits);
    const later = await preparePreservedRevisionRecovery({
      preservedRevision: {
        ...preservedRevision,
        workspaceId: createContentWorkspaceId("workspace_later"),
      },
      activeRecovery: earlier,
      readOutbox: async () => null,
      storage,
      createRecoveryId: () => "22222222-2222-4222-8222-222222222222",
    });
    return keptEdits(storage, later!.id);
  }

  /** A home page with one registered story section that shows `imageSrc`. */
  const structure = (imageSrc: string) =>
    JSON.stringify({
      slotId: "slot_home_sections",
      components: [
        {
          id: "section_story",
          type: "registered",
          component: "attentionStory",
          props: { title: "How it works", imageSrc },
        },
      ],
    });

  it("keeps the part mark of a section photo", async () => {
    // `part` says that the value is a prop and not a text. Without it the
    // next editor reads the photo as a text at a path it does not know.
    const photoPart = {
      path: "section_story.props.imageSrc",
      value: "/foundry-gathering.svg",
      baseValue: "/foundry-workshop.svg",
      part: true,
    };

    expect(await carriedOver([photoPart]), "the part mark is kept").toEqual([photoPart]);
  });

  it("keeps a page record with a photo change whole, with its props", async () => {
    const pageRecord = {
      path: "slot_home_sections",
      value: structure("/foundry-gathering.svg"),
      baseValue: structure("/foundry-workshop.svg"),
    };

    expect(await carriedOver([pageRecord]), "the page record with its props").toEqual([
      pageRecord,
    ]);
  });

  it("keeps the English that a French text was checked against", async () => {
    // A French text the Owner marked "Still correct" carries the English it
    // was checked against (#300, #391).
    const checkedFrench = {
      path: "site_foundry_reference.name",
      baseValue: "\u0000no-translation",
      value: "Nom en français",
      format: "plainText" as const,
      language: "fr",
      basis: "Foundry Reference",
    };

    expect(await carriedOver([checkedFrench]), "the basis is kept").toEqual([checkedFrench]);
  });
});

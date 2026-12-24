import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createPageComponentRegistry,
  createRegisteredPageComponent,
  foundationPageComponentRegistry,
  homePage,
  referenceSiteDefinition,
  setTranslation,
  type PageComponentRegistry,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import { withOriginalDefaultText } from "./duplicated-item-text";
import { withNewListItemIds } from "./new-list-item-ids";

/**
 * A list item that the Owner duplicates while the editor shows a language
 * that is not the default language (#506). The copy takes the
 * default-language texts of the item it copies, from the working draft. Each
 * other value stays as Puck copied it.
 */

/** A test section: rows, each with a title, a choice and a list of cells. */
const rowsComponent = createRegisteredPageComponent({
  type: "rowList",
  label: "Row list",
  fields: {
    rows: {
      control: "array",
      label: "Rows",
      fields: {
        title: { control: "text", label: "Title", defaultValue: "A row" },
        tone: {
          control: "select",
          label: "Tone",
          defaultValue: "green",
          options: [
            { label: "First", value: "green" },
            { label: "Second", value: "yellow" },
          ],
        },
        cells: {
          control: "array",
          label: "Cells",
          fields: { label: { control: "text", label: "Label", defaultValue: "A cell" } },
          defaultValue: [{ label: "A cell" }],
        },
      },
      defaultValue: [
        { title: "First row", tone: "green", cells: [{ label: "First cell" }] },
        { title: "Second row", tone: "yellow", cells: [{ label: "Second cell" }] },
      ],
    },
  },
});

const registry: PageComponentRegistry = createPageComponentRegistry(
  foundationPageComponentRegistry,
  [rowsComponent],
);

const sectionId = "section_rows";

type Row = { id: string; title: string; tone: string; cells: Array<{ id: string; label: string }> };

const homeId = homePage(referenceSiteDefinition).id;
/** A second page, below the home page, with its own id and web address. */
const otherPageId = "page_more";

/**
 * The reference site in English and French, with a second page, the rows
 * section on the page `pageId`, and French text for the second row and its
 * cell.
 */
function siteWithRows(pageId: string): SiteDefinition {
  const home = homePage(referenceSiteDefinition);
  const otherPage = { ...home, id: otherPageId, slug: "more", sections: [] } as unknown as typeof home;
  const site: SiteDefinition = {
    ...referenceSiteDefinition,
    site: {
      ...referenceSiteDefinition.site,
      languages: { default: "en", available: ["en", "fr"], addressMode: "single" },
    },
    pages: [...referenceSiteDefinition.pages, otherPage].map((page) =>
      page.id === pageId
        ? { ...page, sections: [...page.sections, rowsComponent.createDefault(sectionId)] }
        : page,
    ),
  };
  const [, second] = rowsOf(site, pageId);
  const prefix = pageId === homePage(site).id ? "" : `${pageId}.`;
  const inRow = `${prefix}${sectionId}.props.rows.${second!.id}`;
  const withTitle = setTranslation(site, "fr", `${inRow}.title`, "Deuxième ligne", registry);
  return setTranslation(
    withTitle,
    "fr",
    `${inRow}.cells.${second!.cells[0]!.id}.label`,
    "Deuxième cellule",
    registry,
  );
}

function rowsOf(site: SiteDefinition, pageId: string): Row[] {
  const section = site.pages
    .find(({ id }) => id === pageId)!
    .sections.find(({ id }) => id === sectionId) as unknown as { props: { rows: Row[] } };
  return section.props.rows;
}

/** The copy of `row` as the French view shows it: its French texts. */
function frenchViewCopy(row: Row): Row {
  return {
    ...structuredClone(row),
    title: "Deuxième ligne",
    cells: [{ ...row.cells[0]!, label: "Deuxième cellule" }],
  };
}


afterEach(() => {
  vi.restoreAllMocks();
});

describe("the texts of a copy that Duplicate makes in another language (#506)", () => {
  it.each([
    { where: "the home page", pageId: homeId },
    { where: "a page below the home page", pageId: otherPageId },
  ])("takes the default-language texts of the item it copies, on $where", ({ pageId }) => {
    const site = siteWithRows(pageId);
    const second = rowsOf(site, pageId)[1]!;
    const copy = { ...frenchViewCopy(second), id: "section_rows_item_rcopy", cells: [{ id: "section_rows_item_rcell", label: "Deuxième cellule" }] };
    const renamed = new Map([
      [second.id, "section_rows_item_rcopy"],
      [second.cells[0]!.id, "section_rows_item_rcell"],
    ]);
    const next = withOriginalDefaultText(copy, second.id, renamed, {
      definition: site,
      pageId,
      sectionId,
      pageComponents: registry,
    });
    expect(next).toEqual({
      id: "section_rows_item_rcopy",
      title: "Second row",
      tone: "yellow",
      cells: [{ id: "section_rows_item_rcell", label: "Second cell" }],
    });
  });

  it("keeps each value that is not a text as Puck copied it", () => {
    const site = siteWithRows(homeId);
    const second = rowsOf(site, homeId)[1]!;
    const copy = { ...frenchViewCopy(second), id: "section_rows_item_rcopy", tone: "green" };
    const next = withOriginalDefaultText(copy, second.id, new Map([[second.id, copy.id]]), {
      definition: site,
      pageId: homeId,
      sectionId,
      pageComponents: registry,
    });
    expect(next.tone).toBe("green");
    expect(next.title).toBe("Second row");
  });

  it("takes the text of the working draft it is given, with an edit that is not saved", () => {
    const site = siteWithRows(homeId);
    const second = rowsOf(site, homeId)[1]!;
    const edited = JSON.parse(JSON.stringify(site)) as SiteDefinition;
    rowsOf(edited, homeId)[1]!.title = "Second row, edited";
    const copy = { ...frenchViewCopy(second), id: "section_rows_item_rcopy" };
    const next = withOriginalDefaultText(copy, second.id, new Map([[second.id, copy.id]]), {
      definition: edited,
      pageId: homeId,
      sectionId,
      pageComponents: registry,
    });
    expect(next.title).toBe("Second row, edited");
  });

  it("changes nothing in the copy and writes an error when the item it copies is not in the working draft", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const site = siteWithRows(homeId);
    const second = rowsOf(site, homeId)[1]!;
    const copy = { ...frenchViewCopy(second), id: "section_rows_item_rcopy" };
    const next = withOriginalDefaultText(copy, "section_rows_item_99", new Map(), {
      definition: site,
      pageId: homeId,
      sectionId,
      pageComponents: registry,
    });
    expect(next).toBe(copy);
    expect(error).toHaveBeenCalledTimes(1);
    expect(String(error.mock.calls[0]![0])).toContain("section_rows_item_99");
  });

  it("goes through Duplicate's new ids: the later item takes the default-language texts, with new ids for its cells", () => {
    const site = siteWithRows(homeId);
    const rows = rowsOf(site, homeId);
    const shown = frenchViewCopy(rows[1]!);
    const parts = ["00000000000000a1", "00000000000000a2"];
    const next = withNewListItemIds(
      sectionId,
      rowsComponent.fields.rows,
      [rows[0], shown, structuredClone(shown)],
      () => parts.shift() ?? "ffffffffffffffff",
      (copy, originalId, renamed) =>
        withOriginalDefaultText(copy, originalId, renamed, {
          definition: site,
          pageId: homeId,
          sectionId,
          pageComponents: registry,
        }),
    ) as Row[];
    expect(next[1]).toBe(shown);
    expect(next[2]).toEqual({
      id: "section_rows_item_r00000000000000a1",
      title: "Second row",
      tone: "yellow",
      cells: [{ id: "section_rows_item_r00000000000000a2", label: "Second cell" }],
    });
  });

  it("does not give an item with no id, as Add item makes, to the copied-text step", () => {
    const copiedText = vi.fn((copy: Record<string, unknown>) => copy);
    const next = withNewListItemIds(
      sectionId,
      rowsComponent.fields.rows,
      [{ title: "A row", tone: "green", cells: [] }],
      () => "00000000000000b1",
      copiedText,
    ) as Row[];
    expect(copiedText).not.toHaveBeenCalled();
    expect(next[0]!.id).toBe("section_rows_item_r00000000000000b1");
  });
});

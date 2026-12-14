import { gzipSync } from "node:zlib";

import { describe, expect, it } from "vitest";

import {
  isSiteDefinition,
  listTranslatableSiteFields,
  referenceSiteDefinition,
  setTranslation,
  type SiteDefinition,
} from "./index";

/** Cloudflare D1: maximum string, BLOB or table row size, in bytes. */
const d1RowLimitBytes = 2_000_000;

function bytes(definition: SiteDefinition): number {
  return Buffer.byteLength(JSON.stringify(definition));
}

/**
 * Spec #291 section 2.3 and #293 criterion 6: each translation holds its own
 * text and a copy of the default-language text (`basis`, decision 14). This
 * records how much a fully translated language adds, measured on the
 * reference site.
 */
describe("the size of a translated Site Definition", () => {
  it("grows by about two times the default-language text for each fully translated language", () => {
    const before: SiteDefinition = {
      ...referenceSiteDefinition,
      site: {
        ...referenceSiteDefinition.site,
        languages: { default: "en", available: ["en", "fr"], addressMode: "prefixed" },
      },
    };
    const fields = listTranslatableSiteFields(before).filter(
      // A blank field has nothing to translate.
      ({ value }) => typeof value !== "string" || value.trim() !== "",
    );
    // Translate every field with text of the same length as the default
    // text, the case a French site is close to.
    const after = fields.reduce(
      (definition, field) =>
        setTranslation(definition, "fr", field.path, field.value),
      before,
    );
    expect(isSiteDefinition(after)).toBe(true);

    const textBytes = fields.reduce(
      (total, { value }) => total + Buffer.byteLength(JSON.stringify(value)),
      0,
    );
    const beforeBytes = bytes(before);
    const afterBytes = bytes(after);
    const growth = afterBytes - beforeBytes;
    // Two copies of the text, plus the field path key and the
    // `{"value":…,"basis":…}` wrapper of each entry.
    const overheadPerEntry = (growth - 2 * textBytes) / fields.length;
    const result = {
      translatedFields: fields.length,
      defaultTextBytes: textBytes,
      beforeBytes,
      afterBytes,
      growthBytes: growth,
      growthOverText: Number((growth / textBytes).toFixed(2)),
      overheadBytesPerEntry: Math.round(overheadPerEntry),
      beforeGzipBytes: gzipSync(JSON.stringify(before)).byteLength,
      afterGzipBytes: gzipSync(JSON.stringify(after)).byteLength,
      d1RowLimitBytes,
    };
    console.info(`translation size: ${JSON.stringify(result)}`);

    expect(growth).toBeGreaterThan(2 * textBytes);
    expect(growth / textBytes).toBeLessThan(3.5);
    expect(afterBytes).toBeLessThan(d1RowLimitBytes / 100);
  });
});

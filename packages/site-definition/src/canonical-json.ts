/**
 * The internal canonical JSON text of site-definition. The package index
 * does not export this file, so `canonicalJson` is not part of the public
 * interface and does not clash with the one in the application package.
 *
 * The same JSON text for the same value, whatever order its keys were
 * written in. Two values are the same text when this gives the same string.
 */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  if (typeof value === "object" && value !== null) {
    return `{${Object.keys(value)
      .sort()
      .map(
        (key) =>
          `${JSON.stringify(key)}:${canonicalJson(
            (value as Record<string, unknown>)[key],
          )}`,
      )
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

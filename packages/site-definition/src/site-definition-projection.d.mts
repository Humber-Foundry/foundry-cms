export const projectedRichTextVersion: "1.0.0";
export const projectedHomePageSlug: "";
export const projectedReservedPageSlugs: readonly [
  "__foundry",
  "api",
  "blog",
  "dash",
  "newsletter",
];
export const projectedSingleLanguageSite: Readonly<{
  default: "en";
  available: readonly ["en"];
  addressMode: "single";
}>;
export const projectedItemIdPattern: RegExp;

export function registeredArrayItems(
  props: unknown,
): Array<Record<string, unknown>>;
export function sectionItemId(sectionId: string, position: number): string;
export function assignRegisteredItemIds<Section>(section: Section): Section;
export function projectPlainTextRichTextDocument(value: string): unknown;
export function projectSiteDefinitionSchema(value: unknown): unknown;
export function projectPublishedSiteDefinition(value: unknown): unknown;

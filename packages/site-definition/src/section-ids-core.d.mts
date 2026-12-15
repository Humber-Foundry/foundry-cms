type PageLike = Readonly<{
  id: string;
  slug: string;
  title: string;
  sections: ReadonlyArray<Readonly<{ id: string }>>;
}>;

type DefinitionLike = Readonly<{ pages: ReadonlyArray<PageLike> }>;

export type RepeatedSectionId<Page extends PageLike = PageLike> = Readonly<{
  sectionId: string;
  pages: ReadonlyArray<Readonly<{ page: Page; copies: number }>>;
}>;

export function repeatedSectionIds<Page extends PageLike>(
  definition: Readonly<{ pages: ReadonlyArray<Page> }>,
): ReadonlyArray<RepeatedSectionId<Page>>;

export function repeatedSectionIdSentence(
  definition: DefinitionLike,
  options?: Readonly<{ installed?: boolean }>,
): string | null;

export function isRepeatedSectionIdSentence(text: unknown): boolean;

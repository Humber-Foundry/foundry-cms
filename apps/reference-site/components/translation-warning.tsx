import {
  translationNeedLine,
  type ContentTranslationNeed,
} from "@humber-foundry/application";
import { languageName } from "@humber-foundry/site-definition";
import type { MouseEvent } from "react";

/** "French: 2 pages need updating". */
export function translationWarningLine(
  language: string,
  pageCount: number,
): string {
  return `${languageName(language)}: ${pageCount} ${
    pageCount === 1 ? "page needs" : "pages need"
  } updating`;
}

/** The needs of each language, in the order the languages first appear. */
function needsByLanguage(
  needs: ReadonlyArray<ContentTranslationNeed>,
): ReadonlyArray<readonly [string, ReadonlyArray<ContentTranslationNeed>]> {
  const groups = new Map<string, ContentTranslationNeed[]>();
  for (const item of needs) {
    const group = groups.get(item.language) ?? [];
    group.push(item);
    groups.set(item.language, group);
  }
  return [...groups.entries()];
}

/**
 * The warning before a publish when a page has missing or out-of-date
 * translations (spec #291 section 5.1). It never stops a publish or an
 * approval (decision 6).
 *
 * First one short line per language: "French: 2 pages need updating". The
 * list of pages is in a closed disclosure, shown when asked for (ADR-0046
 * section 2). Each page opens in the page editor in that language, with the
 * texts to write and to check counted ("12 texts to write, 2 texts to
 * check").
 *
 * The Draft review screen and the page editor's Publish panel both draw this
 * component from `contentTranslationNeeds`, so the two use the same rule.
 * The review screen counts the draft under review. The Publish panel counts
 * the draft open in the editor.
 *
 * It draws nothing when no page needs a text, so a one-language site shows
 * no warning.
 */
export function TranslationWarning({
  needs,
  pageHref,
  onOpenPage,
}: Readonly<{
  needs: ReadonlyArray<ContentTranslationNeed>;
  /** The page editor's address for one page in one language. */
  pageHref: (pageId: string, language: string) => string;
  /** Lets the page editor ask about unsaved edits before it leaves. */
  onOpenPage?: (event: MouseEvent<HTMLAnchorElement>, href: string) => void;
}>) {
  if (needs.length === 0) return null;
  const groups = needsByLanguage(needs);
  return (
    <div className="translation-warning">
      <p className="translation-warning-title">
        Some pages have texts to translate. You can still publish: a missing
        text shows the default-language text.
      </p>
      <ul className="translation-warning-languages">
        {groups.map(([language, items]) => (
          <li key={language}>{translationWarningLine(language, items.length)}</li>
        ))}
      </ul>
      <details className="translation-warning-pages">
        <summary>Show the pages</summary>
        <ul>
          {needs.map((item) => {
            const href = pageHref(item.pageId, item.language);
            return (
              <li key={`${item.pageId}-${item.language}`}>
                <a
                  href={href}
                  onClick={
                    onOpenPage === undefined
                      ? undefined
                      : (event) => onOpenPage(event, href)
                  }
                >
                  {translationNeedLine(item)}
                </a>
              </li>
            );
          })}
        </ul>
      </details>
    </div>
  );
}

import { installedSiteDefinition } from "@/foundry/site-definition";
import { productStringsFor } from "@/src/product-strings";

/**
 * The site's not-found page. Every root layout has a `not-found.tsx` that
 * shows it, and `app/global-not-found.tsx` shows it for an address no route
 * matches (ADR-0053). The static copy step writes it as `404.html`.
 *
 * A not-found page cannot read the address segments, so it is in the
 * default language of the site.
 *
 * It reads the installed definition, which the published site is built
 * from, and not the async `getPublishedSite()`. An async component here
 * would add a row to the page data of every page that holds this not-found
 * boundary, so a one-language site's HTML would change.
 */
export default function SiteNotFound() {
  return (
    <SiteNotFoundPage language={installedSiteDefinition.site.languages.default} />
  );
}

/** The not-found page in one language. */
export function SiteNotFoundPage({ language }: Readonly<{ language: string }>) {
  const strings = productStringsFor(language).notFound;
  return (
    <main className="not-found">
      <p className="eyebrow">{strings.eyebrow}</p>
      <h1>{strings.title}</h1>
      <p>{strings.body}</p>
      <a className="button button-primary" href="/">
        {strings.returnLink}
      </a>
    </main>
  );
}

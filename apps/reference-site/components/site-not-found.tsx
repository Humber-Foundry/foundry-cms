import { installedSite } from "@/foundry/site-definition.server";
import { publicStringsFor } from "@/src/public-strings";

/**
 * The site's not-found page. Every root layout has a `not-found.tsx` that
 * shows it, and `app/global-not-found.tsx` shows it for an address no route
 * matches (ADR-0053). The static copy step writes it as `404.html`.
 *
 * A not-found page cannot read the address segments, so it is in the
 * default language of the site.
 */
export default async function SiteNotFound() {
  const definition = await installedSite.application.queries.getPublishedSite();
  return <SiteNotFoundPage language={definition.site.languages.default} />;
}

/** The not-found page in one language. */
export function SiteNotFoundPage({ language }: Readonly<{ language: string }>) {
  const strings = publicStringsFor(language).notFound;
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

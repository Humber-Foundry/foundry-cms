import {
  addressModeChanges,
  blogWord,
  languageName,
  sameLanguageSettings,
  siteTranslationCount,
} from "@humber-foundry/site-definition";

import { DashboardPageHeader } from "@/components/dashboard-page-header";
import { LanguageSettingsControls } from "@/components/language-settings-controls";
import { SettingsTabs, settingsTab } from "@/components/settings-tabs";
import {
  loadDashboardWorkspace,
  loadMutationToken,
  loadPublishedDefinition,
} from "@/src/dashboard-page-context";
import {
  addressModeConfirmLines,
  addressModeSentence,
  defaultLanguageLock,
  languagesSentence,
} from "@/src/language-settings-view";
import { offeredSiteLanguages } from "@/src/product-strings";
import { requireAuthorizedSettingsAccess } from "@/src/settings-page-context";

export const dynamic = "force-dynamic";

/**
 * Settings' Languages tab (#376): the site languages, the default language,
 * the address mode and, with language addresses on, the blog address word of
 * each language (#302), in plain words, and the controls that change them.
 *
 * It reads the owner's draft, not the published site, because every change
 * here is saved in the draft like any other site change (ADR-0004). The owner
 * publishes the draft from Pages. The Owner-only check is the one every
 * Settings tab uses.
 */
export default async function DashboardSettingsLanguagesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireAuthorizedSettingsAccess();
  const tab = settingsTab.languages;
  const requested = await searchParams;
  const dashboardWorkspace = await loadDashboardWorkspace(
    typeof requested.workspace === "string" ? requested.workspace : undefined,
    tab.href,
    undefined,
  );
  const mutationToken = await loadMutationToken();
  const published = await loadPublishedDefinition();
  const { contentRevision } = dashboardWorkspace;
  const definition = contentRevision.definition;
  const languages = definition.site.languages;
  const pagesUrl = `/dash/pages?workspace=${encodeURIComponent(
    contentRevision.workspaceId,
  )}`;
  // A draft behind the live site, or written against an older schema, cannot
  // take a new revision until Pages brings it up to date.
  const draftUsable =
    dashboardWorkspace.schemaRecovery === undefined &&
    !dashboardWorkspace.contentStale;
  const live = published.site.languages;
  const notLiveYet =
    live.available.join(",") !== languages.available.join(",") ||
    !sameLanguageSettings(live, languages);
  const nextAddressMode =
    languages.addressMode === "single" ? "prefixed" : "single";

  return (
    <main className="dashboard-main" id="main">
      <DashboardPageHeader title="Settings" description={tab.description} />
      <SettingsTabs current="languages" />

      <section aria-labelledby="languages-now">
        <h2 id="languages-now">Languages and addresses</h2>
        <p>{languagesSentence(languages)}</p>
        <p>{addressModeSentence(languages)}</p>
        <p>
          Changes here are saved in your draft. They reach the live site when
          you publish the draft from Pages.
        </p>
        {notLiveYet ? (
          <p>
            Your draft has language changes that are not on the live site yet.{" "}
            <a href={pagesUrl}>Open Pages to publish them.</a>
          </p>
        ) : null}
      </section>

      {draftUsable ? (
        <LanguageSettingsControls
          languages={languages.available.map((tag) => ({
            tag,
            name: languageName(tag),
            isDefault: tag === languages.default,
            translationCount: siteTranslationCount(definition, tag),
            blogWord: blogWord(definition, tag),
          }))}
          offered={offeredSiteLanguages.map((tag) => ({
            tag,
            name: languageName(tag),
          }))}
          defaultLock={defaultLanguageLock(siteTranslationCount(definition))}
          addressMode={languages.addressMode}
          addressModeLines={addressModeConfirmLines(
            nextAddressMode,
            addressModeChanges(definition, nextAddressMode),
          )}
          workspaceId={contentRevision.workspaceId}
          schemaVersion={definition.schemaVersion}
          baseRevision={contentRevision.revision}
          csrfToken={mutationToken}
        />
      ) : (
        <p>
          Your draft is behind your live site.{" "}
          <a href={pagesUrl}>Open Pages to bring it up to date</a>, then come
          back here.
        </p>
      )}
    </main>
  );
}

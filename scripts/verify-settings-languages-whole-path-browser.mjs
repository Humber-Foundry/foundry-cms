import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { connectMcp } from "./lib/mcp-client.mjs";
import { withWorkerHarness } from "./lib/worker-harness.mjs";

/**
 * The Owner turns on French in Settings, then edits French in the editor,
 * against the built Worker (#376, with the path #298 left for this ticket).
 *
 * 1. Settings > Languages lists English only. The Owner adds French. The
 *    page reloads and lists English and French.
 * 2. The Owner opens the address change and cancels it. The confirm names
 *    the real addresses of this site, and nothing is saved.
 * 3. The editor offers English and French. The Owner notes the English page
 *    title, switches to French, and types a French page title. The editor
 *    saves it as a new draft revision.
 * 4. The Owner reloads. The address keeps `lang=fr`, and the French title is
 *    still there. In English, the page title is the same as before.
 * 5. The public home page still shows English, because the draft is not
 *    published.
 * 6. An MCP client opens a new draft workspace. That draft starts from the
 *    published site, which has English only, so a French
 *    `foundry.content.patch` is refused. The refusal names French in plain
 *    words and says the owner must publish the language change (#382). The
 *    name comes from `Intl.DisplayNames`, so this step proves that lookup in
 *    workerd. The draft revision does not change. `foundry.translation.list`
 *    is a read, so it keeps its own refusal words.
 *
 * `verify-mcp-tool-call-whole-path.mjs` checks the other MCP draft writes
 * on the built Worker. The browser test
 * `apps/reference-site/components/mcp-language-write.browser.test.tsx`
 * (#298) proves the MCP-plus-editor language path on the dev path.
 *
 * The second language comes only from the Settings control. No tracked file
 * is changed to set it up.
 *
 * Screenshots at 1440px go to `.shots/verify-settings-languages/`.
 *
 * `--reuse-build` skips the build when the current source has just been
 * built, as Product CI does.
 */

const repositoryRoot = resolve(import.meta.dirname, "..");
const screenshotDir = resolve(
  repositoryRoot,
  ".shots/verify-settings-languages",
);
const frenchTitle = "Accueil (essai de bout en bout)";
const pageTitleInput = '[data-field-path="page_home.title"] input';

function isRevisionSave(request, origin) {
  if (
    request.method() !== "POST" ||
    request.url() !== `${origin}/api/foundry-cms/revisions`
  ) {
    return false;
  }
  try {
    return !("operation" in JSON.parse(request.postData() ?? "{}"));
  } catch {
    return false;
  }
}

async function siteLanguageNames(page) {
  const table = page.getByRole("table", { name: "Site languages" });
  await table.waitFor();
  return (await table.getByRole("row").allInnerTexts()).map((text) =>
    text.trim(),
  );
}

async function startEditing(page) {
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const input = page.locator(pageTitleInput);
  await input.waitFor({ state: "visible" });
  return input;
}

try {
  await mkdir(screenshotDir, { recursive: true });
  await withWorkerHarness(
    { build: !process.argv.includes("--reuse-build") },
    async (harness) => {
      const { origin } = harness;
      const page = await harness.newSignedInPage();
      let languageChanges = 0;
      page.on("request", (request) => {
        if (
          request.method() === "POST" &&
          request.url() === `${origin}/api/foundry-cms/revisions` &&
          (request.postData() ?? "").includes("change_language_settings")
        ) {
          languageChanges += 1;
        }
      });

      // When a step fails, the check saves what each open page shows, and
      // the status and address of its last page load, so the failure can
      // be read without running the check again.
      const lastLoads = new Map();
      function watchLoads(target) {
        target.on("response", (response) => {
          if (
            response.request().isNavigationRequest() &&
            response.frame() === target.mainFrame()
          ) {
            lastLoads.set(target, `${response.status()} ${response.url()}`);
          }
        });
      }
      watchLoads(page);

      try {
        // 1. Settings lists English only, and the Owner adds French.
        await page.goto(`${origin}/dash/settings/languages`);
        await page.getByRole("heading", { name: "Your languages" }).waitFor();
        const before = await siteLanguageNames(page);
        if (!before.some((row) => row.includes("English"))) {
          throw new Error(`settings_languages_english_missing:${before}`);
        }
        if (before.some((row) => row.includes("French"))) {
          throw new Error(`settings_languages_french_already_on:${before}`);
        }
        await page.getByLabel("Add a language").selectOption("fr");
        const added = page.waitForResponse(
          (response) =>
            response.request().method() === "POST" &&
            response.url() === `${origin}/api/foundry-cms/revisions`,
        );
        await page.getByRole("button", { name: "Add language" }).click();
        const addAnswer = await added;
        if (addAnswer.status() !== 201) {
          throw new Error(
            `settings_languages_add_refused:${addAnswer.status()}`,
          );
        }
        // The control reloads the page after a saved change.
        await page.waitForLoadState("load");
        await page
          .getByRole("button", { name: "Remove French" })
          .waitFor({ state: "visible" });
        const after = await siteLanguageNames(page);
        if (!after.some((row) => row.includes("French"))) {
          throw new Error(`settings_languages_french_not_listed:${after}`);
        }
        await page.screenshot({
          path: resolve(screenshotDir, "settings-languages-1440.png"),
          fullPage: true,
        });

        // 2. The address change shows its confirm, and Cancel saves nothing.
        const changesBeforeConfirm = languageChanges;
        await page
          .getByRole("button", { name: "Turn on language addresses" })
          .click();
        const dialog = page.getByRole("dialog");
        await dialog.waitFor({ state: "visible" });
        const confirmText = await dialog.innerText();
        for (const expected of [
          "/ will show a list of the languages. The home page moves to /en/.",
          "/blog will show “page not found”. It moves to /en/blog.",
          "Visitors see it only after you publish the draft.",
        ]) {
          if (!confirmText.includes(expected)) {
            throw new Error(
              `settings_languages_confirm_missing:${expected}\n${confirmText}`,
            );
          }
        }
        await page.screenshot({
          path: resolve(screenshotDir, "address-mode-confirm-1440.png"),
        });
        await dialog.getByRole("button", { name: "Cancel" }).click();
        await dialog.waitFor({ state: "hidden" });
        if (languageChanges !== changesBeforeConfirm) {
          throw new Error("settings_languages_cancel_sent_a_change");
        }

        // 3. The editor offers French. The Owner types a French page title.
        await page.goto(`${origin}/dash`);
        await page.getByRole("link", { name: "Edit site" }).click();
        await page.waitForURL(
          /\/dash\/pages\?workspace=workspace_[a-f0-9]{24}&page=/u,
        );
        const switcher = page.getByRole("group", { name: "Language" });
        await switcher.getByRole("button", { name: "French" }).waitFor();
        let titleInput = await startEditing(page);
        const englishTitle = await titleInput.inputValue();
        if (englishTitle === "") {
          throw new Error("settings_languages_english_title_empty");
        }
        await switcher.getByRole("button", { name: "French" }).click();
        await page.waitForURL(/[?&]lang=fr(&|$)/u);
        titleInput = page.locator(pageTitleInput);
        await titleInput.waitFor({ state: "visible" });
        const saved = page.waitForResponse((response) =>
          isRevisionSave(response.request(), origin),
        );
        await titleInput.fill(frenchTitle);
        await titleInput.press("Tab");
        const saveAnswer = await saved;
        if (saveAnswer.status() !== 201) {
          throw new Error(
            `settings_languages_french_save_refused:${saveAnswer.status()}`,
          );
        }
        const { revision } = await saveAnswer.json();
        await page
          .locator(`.state-label.state-saved[data-revision="${revision}"]`)
          .waitFor();

        // 4. After a reload the editor is still in French, with the French
        //    title. English kept its own title.
        await page.reload();
        if (new URL(page.url()).searchParams.get("lang") !== "fr") {
          throw new Error(`settings_languages_reload_lost_language:${page.url()}`);
        }
        await switcher
          .getByRole("button", { name: "French", pressed: true })
          .waitFor();
        titleInput = await startEditing(page);
        const frenchAfterReload = await titleInput.inputValue();
        if (frenchAfterReload !== frenchTitle) {
          throw new Error(
            `settings_languages_french_title_lost:${frenchAfterReload}`,
          );
        }
        await page.screenshot({
          path: resolve(screenshotDir, "editor-french-1440.png"),
        });
        await switcher.getByRole("button", { name: "English" }).click();
        await switcher
          .getByRole("button", { name: "English", pressed: true })
          .waitFor();
        const englishAfter = await page.locator(pageTitleInput).inputValue();
        if (englishAfter !== englishTitle) {
          throw new Error(
            `settings_languages_english_title_changed:${englishTitle} -> ${englishAfter}`,
          );
        }

        // 5. The draft is not published, so visitors still get English only.
        const visitor = await harness.newVisitorPage();
        watchLoads(visitor);
        const home = await visitor.goto(`${origin}/`);
        if (home?.status() !== 200) {
          throw new Error(`settings_languages_public_home:${home?.status()}`);
        }
        const publicText = await visitor.locator("body").innerText();
        if (publicText.includes(frenchTitle)) {
          throw new Error("settings_languages_unpublished_french_is_public");
        }

        // 6. An MCP draft starts from the published site, so French is not
        // on for it yet. A French write is refused, and the Worker names the
        // language in plain words (#382). This proves the language name
        // lookup in workerd. The refused write changes nothing, and the
        // translation list, a read, keeps its own words.
        const send = await connectMcp(harness, visitor.context().request, {
          scope: "site.read content.draft",
        });
        const opened = await send(2, "tools/call", {
          name: "foundry.workspace.open",
          arguments: { expectedRevision: 0, idempotencyKey: randomUUID() },
        });
        const workspaceId = opened?.result?.structuredContent?.result?.workspaceId;
        const openedRevision =
          opened?.result?.structuredContent?.result?.revision;
        if (
          opened?.result?.isError !== false ||
          typeof workspaceId !== "string" ||
          typeof openedRevision !== "number"
        ) {
          throw new Error(`mcp_workspace_open_failed:${JSON.stringify(opened)}`);
        }
        const patched = await send(3, "tools/call", {
          name: "foundry.content.patch",
          arguments: {
            workspaceId,
            expectedRevision: openedRevision,
            idempotencyKey: randomUUID(),
            operations: [
              {
                op: "set",
                field: "section_hero.title",
                value: "Un titre en français",
                language: "fr",
              },
            ],
          },
        });
        const patchError = patched?.result?.structuredContent?.error;
        if (
          patched?.result?.isError !== true ||
          patchError?.code !== "VALIDATION_FAILED" ||
          patchError?.reason !== "translation_language_invalid" ||
          patchError?.message !==
            "French is not on in the published site yet. Ask the owner to publish the language change."
        ) {
          throw new Error(
            `mcp_language_not_on_refusal_changed:${JSON.stringify(patched)}`,
          );
        }
        const workspace = await send(4, "tools/call", {
          name: "foundry.workspace.get",
          arguments: { workspaceId },
        });
        const state = workspace?.result?.structuredContent?.result?.state;
        if (
          workspace?.result?.isError !== false ||
          state?.currentRevision !== openedRevision
        ) {
          throw new Error(
            `mcp_refused_language_write_changed_the_draft:${JSON.stringify(workspace)}`,
          );
        }
        const listed = await send(5, "tools/call", {
          name: "foundry.translation.list",
          arguments: { workspaceId, language: "fr" },
        });
        const listError = listed?.result?.structuredContent?.error;
        if (
          listed?.result?.isError !== true ||
          listError?.reason !== "translation_language_invalid" ||
          listError?.message !==
            'This site holds no translations in fr. Read foundry://site for its languages; the default language is written without "language".'
        ) {
          throw new Error(
            `mcp_translation_list_refusal_changed:${JSON.stringify(listed)}`,
          );
        }

        await visitor.context().close();
        await page.context().close();

      } catch (error) {
        const evidence = [];
        for (const [index, target] of [...lastLoads.keys()].entries()) {
          if (target.isClosed()) continue;
          const name = resolve(screenshotDir, `failure-page-${index + 1}`);
          await target
            .screenshot({ path: `${name}.png`, fullPage: true })
            .catch(() => undefined);
          const text = await target
            .locator("body")
            .innerText({ timeout: 5_000 })
            .catch((textError) => `(no text: ${textError.message})`);
          await writeFile(`${name}.txt`, text);
          evidence.push(
            `page ${index + 1}: last load ${lastLoads.get(target)}, now at ${target.url()}, saved ${name}.png and ${name}.txt`,
          );
        }
        throw new Error(
          `${error?.message ?? String(error)}\nfailure evidence:\n${evidence.join("\n")}`,
          { cause: error },
        );
      }

      if (harness.refusedOutbound.length > 0) {
        throw new Error(
          `worker_sent_unexpected_requests:${harness.refusedOutbound.join(", ")}`,
        );
      }
    },
  );
  process.stdout.write("Settings languages whole path: ok\n");
} catch (error) {
  process.stderr.write(`${error?.stack ?? String(error)}\n`);
  process.exitCode = 1;
}

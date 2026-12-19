import { withWorkerHarness } from "./lib/worker-harness.mjs";

/**
 * A signed-in Owner uses the dashboard campaign API on the built Worker
 * (#413).
 *
 * The Worker gives the verified dashboard identity header only to requests
 * under /dash. Before #413 the campaign API read only that header, so every
 * signed-in campaign request answered 500 on the built Worker. The
 * subscribers list had the same fault.
 *
 * 1. The Owner opens the campaign list at /dash/campaigns.
 * 2. From that page, the Owner saves a new draft email with one campaign
 *    API request (`create_standalone`). The answer is 201 with the new
 *    campaign.
 * 3. The campaign API list then has that draft.
 * 4. The subscribers API list answers 200. This site has no subscriber yet,
 *    so the list is empty.
 * 5. The campaign report renders the draft in the published site's default
 *    language (#304, ADR-0071). The email says `<html lang>` in that
 *    language, and the send review gives a count for each language that
 *    adds up to the total, with no address in it.
 *
 * Each request goes from the signed-in page, so it carries the same Access
 * assertion a browser sends. The request token comes from the revisions API,
 * as in `verify-page-lifecycle-browser.mjs`.
 *
 * `--reuse-build` skips the build when the current source has just been
 * built, as Product CI does.
 */

const subject = "Campaign API whole-path check";

try {
  await withWorkerHarness(
    { build: !process.argv.includes("--reuse-build") },
    async (harness) => {
      const { origin } = harness;
      const page = await harness.newSignedInPage();

      // 1. The campaign list opens for the signed-in Owner.
      const listPage = await page.goto(`${origin}/dash/campaigns`);
      if (listPage?.status() !== 200) {
        throw new Error(`campaign_list_page:${listPage?.status()}`);
      }

      // 2 to 4. The API requests, sent from the signed-in page.
      const answers = await page.evaluate(async (wantedSubject) => {
        async function read(response) {
          const text = await response.text();
          try {
            return { status: response.status, body: JSON.parse(text) };
          } catch {
            return { status: response.status, body: { unparsed: text.slice(0, 300) } };
          }
        }
        const tokenAnswer = await read(
          await fetch("/api/foundry-cms/revisions", { cache: "no-store" }),
        );
        const mutationToken = tokenAnswer.body?.mutationToken;
        if (typeof mutationToken !== "string") {
          return { tokenAnswer };
        }
        const created = await read(
          await fetch("/api/foundry-cms/campaigns", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "idempotency-key": `campaign:${crypto.randomUUID()}`,
              "x-foundry-csrf": mutationToken,
            },
            body: JSON.stringify({
              action: "create_standalone",
              input: {
                subject: wantedSubject,
                previewText: "A draft saved by the whole-path check.",
                callToAction: {
                  label: "Read more",
                  href: "https://example.com/",
                },
                emailContent: {
                  version: "1.0.0",
                  type: "document",
                  children: [
                    {
                      type: "paragraph",
                      children: [
                        { type: "text", text: "A short test email.", marks: [] },
                      ],
                    },
                  ],
                },
              },
            }),
          }),
        );
        const listed = await read(
          await fetch("/api/foundry-cms/campaigns", { cache: "no-store" }),
        );
        const subscribers = await read(
          await fetch("/api/foundry-cms/subscribers", { cache: "no-store" }),
        );
        const createdId = created.body?.campaign?.id;
        const report =
          typeof createdId === "string"
            ? await read(
                await fetch(
                  `/api/foundry-cms/campaigns?campaignId=${createdId}`,
                  { cache: "no-store" },
                ),
              )
            : undefined;
        return { tokenAnswer, created, listed, subscribers, report };
      }, subject);

      const describe = (answer) => JSON.stringify(answer ?? null);
      if (answers.created === undefined) {
        throw new Error(`request_token_unreadable:${describe(answers.tokenAnswer)}`);
      }
      const campaignId = answers.created.body?.campaign?.id;
      if (answers.created.status !== 201 || typeof campaignId !== "string") {
        throw new Error(`campaign_create_refused:${describe(answers.created)}`);
      }
      const listedSubjects = (answers.listed.body?.campaigns ?? [])
        .filter(({ campaign }) => campaign?.id === campaignId)
        .map(({ revision }) => revision?.subject);
      if (answers.listed.status !== 200 || listedSubjects[0] !== subject) {
        throw new Error(`campaign_list_missing_draft:${describe(answers.listed)}`);
      }
      if (
        answers.subscribers.status !== 200 ||
        !Array.isArray(answers.subscribers.body?.subscribers) ||
        answers.subscribers.body.subscribers.length !== 0
      ) {
        throw new Error(`subscriber_list_refused:${describe(answers.subscribers)}`);
      }

      // 5. The report renders in the published default language.
      const rendered = answers.report?.body?.rendered;
      const summary = answers.report?.body?.sendSummary;
      const defaultLanguage = rendered?.defaultLanguage;
      const counts = summary?.recipientCountByLanguage;
      if (
        answers.report?.status !== 200 ||
        typeof defaultLanguage !== "string" ||
        summary?.defaultLanguage !== defaultLanguage ||
        rendered?.languages?.[0]?.language !== defaultLanguage ||
        !String(rendered?.html?.bytes).includes(`<html lang="${defaultLanguage}"`) ||
        counts === null ||
        typeof counts !== "object" ||
        Object.values(counts).reduce((sum, count) => sum + count, 0) !==
          summary.recipientCount ||
        JSON.stringify(counts).includes("@")
      ) {
        throw new Error(`campaign_report_languages:${describe(answers.report)}`);
      }

      await page.context().close();
      if (harness.refusedOutbound.length > 0) {
        throw new Error(
          `worker_sent_unexpected_requests:${harness.refusedOutbound.join(", ")}`,
        );
      }
    },
  );
  process.stdout.write("Campaign API whole path: ok\n");
} catch (error) {
  process.stderr.write(`${error?.stack ?? String(error)}\n`);
  process.exitCode = 1;
}

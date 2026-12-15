import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, describe, expect, it } from "vitest";

import { projectPublishedSiteDefinition } from "../packages/site-definition/src/site-definition-projection.mjs";

const repositoryRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const script = join(repositoryRoot, "scripts", "check-section-ids.mjs");
const referenceFile = join(
  repositoryRoot,
  "apps/reference-site/foundry/published-site.json",
);
const scratch = mkdtempSync(join(tmpdir(), "check-section-ids-"));

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function run(file) {
  const result = spawnSync(process.execPath, [script, file], {
    encoding: "utf8",
  });
  return {
    status: result.status,
    stdout: result.stdout.trim(),
    stderr: result.stderr.trim(),
  };
}

describe("check:section-ids (#434)", () => {
  it("passes the reference site definition and changes nothing in it", () => {
    const before = readFileSync(referenceFile, "utf8");
    const result = run(referenceFile);
    expect(result).toEqual({
      status: 0,
      stdout: "No section id is used more than once.",
      stderr: "",
    });
    expect(readFileSync(referenceFile, "utf8")).toBe(before);
  });

  it("names each repeated id and its pages, and fails", () => {
    const definition = projectPublishedSiteDefinition(
      JSON.parse(readFileSync(referenceFile, "utf8")),
    );
    const home = definition.pages[0];
    definition.pages.push({
      ...home,
      id: "page_about",
      slug: "about",
      title: "About",
      sections: [home.sections[0]],
    });
    const file = join(scratch, "repeated.json");
    writeFileSync(file, JSON.stringify(definition));

    const result = run(file);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe(
      `Section id ${home.sections[0].id} is on the home page (/, ${home.id}) and page "About" (/about, page_about). Remove one of these sections. Fix the installed site definition before you deploy.`,
    );
  });

  it("refuses a file that is not a site definition with a list of pages", () => {
    const file = join(scratch, "not-a-site.json");
    writeFileSync(file, JSON.stringify({ home: {} }));
    const result = run(file);
    expect(result.status).toBe(2);
    expect(result.stderr).toBe(
      `${file} is not a site definition with a list of pages.`,
    );
  });

  it("asks for a file when none is given", () => {
    const result = spawnSync(process.execPath, [script], { encoding: "utf8" });
    expect(result.status).toBe(2);
    expect(result.stderr.trim()).toBe(
      "Give one site definition file: npm run check:section-ids -- <file>",
    );
  });
});

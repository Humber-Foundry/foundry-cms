#!/usr/bin/env node
/**
 * Reads one site definition file and reports every section id that is used
 * more than once on the site (#434, ADR-0072). It changes nothing.
 *
 *   npm run check:section-ids -- <file>
 *
 * Exit status: 0 when every section id is used once, 1 when an id is
 * repeated, 2 when the file cannot be loaded the way the site loads it: for
 * example, it is not JSON, has an unsupported version, has a page at a
 * reserved web address, or has no list of pages with sections. Exit 0 means
 * only that no section id is used more than once. It does not check the rest
 * of the site definition.
 */
import { readFileSync } from "node:fs";

import { repeatedSectionIdSentence } from "../packages/site-definition/src/section-ids-core.mjs";
import { projectPublishedSiteDefinition } from "../packages/site-definition/src/site-definition-projection.mjs";

const file = process.argv[2];
if (file === undefined) {
  console.error("Give one site definition file: npm run check:section-ids -- <file>");
  process.exit(2);
}

let stored;
try {
  stored = JSON.parse(readFileSync(file, "utf8"));
} catch (error) {
  console.error(`${file} could not be read as JSON: ${error.message}`);
  process.exit(2);
}

// An installed site definition is stored in an older shape, with one `home`
// object. It is read through the same projection the site uses when it
// loads it, which gives the list of pages.
let definition;
try {
  definition = projectPublishedSiteDefinition(stored);
} catch {
  console.error(`${file} is not a site definition with a list of pages.`);
  process.exit(2);
}

if (
  typeof definition !== "object" ||
  definition === null ||
  !Array.isArray(definition.pages) ||
  !definition.pages.every(
    (page) =>
      typeof page === "object" &&
      page !== null &&
      typeof page.id === "string" &&
      typeof page.slug === "string" &&
      Array.isArray(page.sections),
  )
) {
  console.error(`${file} is not a site definition with a list of pages.`);
  process.exit(2);
}

const sentence = repeatedSectionIdSentence(definition, { installed: true });
if (sentence === null) {
  console.log("No section id is used more than once.");
  process.exit(0);
}
console.error(sentence);
process.exit(1);

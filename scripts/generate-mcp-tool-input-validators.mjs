import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import Ajv2020 from "ajv/dist/2020.js";
import { _ } from "ajv/dist/compile/codegen/index.js";
import standaloneCode from "ajv/dist/standalone/index.js";
import { createServer } from "vite";

/**
 * Writes `apps/reference-site/src/mcp-tool-input-validators.mjs`: one
 * precompiled validator for each MCP tool's input schema.
 *
 * A Cloudflare Worker refuses code made from strings, so Ajv cannot compile a
 * schema there when a tool is called (#290). This script compiles them ahead
 * of time, as `generate-validator.mjs` does for the Site Definition.
 *
 * The installation decides one part of the input schemas: which section types
 * exist. The generated file must be the same for every installation, so the
 * script puts the `xFoundryInstalledSectionType` keyword in place of that
 * list. The keyword reads `this.installedSectionTypes`, which
 * `mcp-tool-registry.ts` passes when it calls a validator.
 *
 * `--check` fails when the file on disk is not what this script would write.
 */

const root = resolve(import.meta.dirname, "..");
const output = resolve(
  root,
  "apps/reference-site/src/mcp-tool-input-validators.mjs",
);

const installedSectionTypeKeyword = {
  keyword: "xFoundryInstalledSectionType",
  schemaType: "boolean",
  code(context) {
    if (context.schema === true) {
      const { data } = context;
      // With no list passed, nothing is a section type, so the call is
      // refused rather than let through.
      context.fail(
        _`!(typeof ${data} === "string" && this !== undefined && Array.isArray(this.installedSectionTypes) && this.installedSectionTypes.includes(${data}))`,
      );
    }
  },
};

/**
 * A copy of `schema` in which every use of the installed section type schema
 * is replaced by the keyword. It also returns how many uses it replaced.
 */
function withInstalledSectionTypeKeyword(schema, installedSectionTypeSchema) {
  let replaced = 0;
  const copy = (value) => {
    if (value === installedSectionTypeSchema) {
      replaced += 1;
      return { [installedSectionTypeKeyword.keyword]: true };
    }
    if (Array.isArray(value)) return value.map(copy);
    if (typeof value === "object" && value !== null) {
      return Object.fromEntries(
        Object.entries(value).map(([key, entry]) => [key, copy(entry)]),
      );
    }
    return value;
  };
  return { schema: copy(schema), replaced };
}

function exportName(toolName) {
  return toolName.replaceAll(/[^A-Za-z0-9]/gu, "_");
}

// The registry imports the file this script writes. While the script reads
// the schemas, that import gets an empty module, so a missing or broken
// generated file cannot stop the script from writing a new one.
const generatedModuleStandIn = "\0foundry-mcp-tool-input-validators-stand-in";
const vite = await createServer({
  root,
  appType: "custom",
  configFile: false,
  logLevel: "error",
  server: { middlewareMode: true, hmr: false },
  // The same module settings as `vitest.config.ts`: the registry reaches the
  // installation's page components, which are React.
  resolve: {
    alias: { "@": resolve(root, "apps/reference-site") },
  },
  oxc: { jsx: { runtime: "automatic" } },
  plugins: [
    {
      name: "foundry-mcp-tool-input-validators-stand-in",
      enforce: "pre",
      resolveId(source) {
        return source === "./mcp-tool-input-validators.mjs"
          ? generatedModuleStandIn
          : null;
      },
      load(id) {
        return id === generatedModuleStandIn
          ? "export const mcpToolInputValidators = {};"
          : null;
      },
    },
  ],
});

try {
  const { mcpToolInputSchemas, mcpInstalledSectionTypeSchema } =
    await vite.ssrLoadModule("/apps/reference-site/src/mcp-tool-registry.ts");

  // The same options the MCP runtime used when it compiled at call time.
  const ajv = new Ajv2020({
    strict: false,
    passContext: true,
    formats: {
      uuid: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu,
      "date-time": true,
      uri: true,
      "uri-reference": true,
    },
    code: { esm: true, source: true },
  });
  ajv.addKeyword(installedSectionTypeKeyword);

  const installedSectionTypeList = JSON.stringify(
    mcpInstalledSectionTypeSchema.enum,
  );
  const exports = {};
  let replacedSectionTypes = 0;
  for (const [toolName, inputSchema] of Object.entries(mcpToolInputSchemas)) {
    const name = exportName(toolName);
    if (Object.hasOwn(exports, name)) {
      throw new Error(`mcp_tool_input_validator_name_clash:${toolName}`);
    }
    const id = `urn:foundry:mcp-tool-input:${toolName}`;
    const { schema, replaced } = withInstalledSectionTypeKeyword(
      inputSchema,
      mcpInstalledSectionTypeSchema,
    );
    replacedSectionTypes += replaced;
    // A copy of the section type schema is a different object, so the
    // replacement above misses it. Then this installation's list would be
    // compiled into the file. Refuse that.
    if (JSON.stringify(schema).includes(installedSectionTypeList)) {
      throw new Error(`mcp_tool_input_installed_section_types_compiled:${toolName}`);
    }
    ajv.addSchema({ $id: id, ...schema });
    exports[name] = id;
  }
  // If no tool used the installed list, the registry changed shape and the
  // installation's section types would be compiled into this file.
  if (replacedSectionTypes === 0) {
    throw new Error("mcp_tool_input_installed_section_type_not_found");
  }

  const toolMap = Object.keys(mcpToolInputSchemas)
    .map((toolName) => `  ${JSON.stringify(toolName)}: ${exportName(toolName)},`)
    .join("\n");
  const generatedValidators = standaloneCode(ajv, exports).replaceAll(
    'require("ajv/dist/runtime/ucs2length").default',
    "((value) => [...value].length)",
  );
  if (generatedValidators.includes("require(")) {
    throw new Error("standalone_mcp_validator_has_runtime_import");
  }
  const generated = [
    "// Generated by scripts/generate-mcp-tool-input-validators.mjs.",
    "// Do not edit by hand; run npm run generate:mcp-validators after",
    "// changing an MCP tool's input schema.",
    generatedValidators,
    "export const mcpToolInputValidators = Object.freeze({",
    toolMap,
    "});",
    "",
  ].join("\n");

  if (process.argv.includes("--check")) {
    const current = await readFile(output, "utf8").catch(() => null);
    if (current !== generated) {
      throw new Error(
        "mcp_tool_input_validators_out_of_date: run npm run generate:mcp-validators",
      );
    }
    console.log("Verified the generated MCP tool input validators are current.");
  } else {
    await writeFile(output, generated, "utf8");
  }
} finally {
  await vite.close();
}

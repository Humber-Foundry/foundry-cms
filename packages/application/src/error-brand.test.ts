import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";

import * as application from "./index";

/**
 * The error classes the development stores on `globalThis` throw, which a
 * route, page or service in another module copy must recognise (#409,
 * ADR-0067).
 */
const brandedClassNames = [
  "BlogPostOperationError",
  "CampaignBulkDeliveryError",
  "CampaignIdempotencyError",
  "CampaignScheduleProposalError",
  "CampaignValidationError",
  "ContentPublicationIdempotencyError",
  "ContentRevisionConflictError",
  "ContentRevisionIdempotencyError",
  "ContentRevisionValidationError",
  "ContentWorkspaceAccessError",
  "ErasedSubscriberError",
  "MediaAssetReferencedError",
  "MediaOccurrenceConflictError",
  "MediaSiteAccessError",
  "MediaValidationError",
  "SubscriberAlreadyExistsError",
] as const;

type ApplicationModule = typeof application;
type BrandedClassName = (typeof brandedClassNames)[number];

function guardFor(copy: ApplicationModule, className: BrandedClassName) {
  return copy[`is${className}`] as (value: unknown) => boolean;
}

/** An instance of the class, made without its constructor arguments. */
function instanceOf(copy: ApplicationModule, className: BrandedClassName) {
  return Object.create(copy[className].prototype) as Error;
}

const repositoryRoot = join(import.meta.dirname, "../../..");

async function loadSecondCopy(): Promise<ApplicationModule> {
  vi.resetModules();
  return import("./index");
}

describe("error guards across module copies", () => {
  it.each(brandedClassNames)(
    "recognises a %s made by another module copy",
    async (className) => {
      const otherCopy = await loadSecondCopy();
      expect(otherCopy[className]).not.toBe(application[className]);
      const error = instanceOf(otherCopy, className);

      expect(error instanceof application[className]).toBe(false);
      expect(guardFor(application, className)(error)).toBe(true);
    },
  );

  it("gives the route the fields of another copy's error", async () => {
    const otherCopy = await loadSecondCopy();
    const error: unknown = new otherCopy.CampaignScheduleProposalError(
      "schedule_request_not_found",
    );

    expect(
      application.isCampaignScheduleProposalError(error) ? error.code : null,
    ).toBe("schedule_request_not_found");
  });

  it("recognises a subclass of a branded class, as instanceof does", async () => {
    const otherCopy = await loadSecondCopy();
    const error: unknown = Object.create(
      otherCopy.ContentPageOperationError.prototype,
    );

    expect(error instanceof otherCopy.ContentRevisionValidationError).toBe(true);
    expect(application.isContentRevisionValidationError(error)).toBe(true);
  });

  it("accepts an object that copies the brand key, because the brand is not an authenticity check", () => {
    // ADR-0067: the brand identifies the class across module copies. Code
    // that must trust where an error came from cannot rely on the guard.
    const lookalike = {
      [Symbol.for(
        "@humber-foundry/application/error/CampaignScheduleProposalError",
      )]: true,
    };

    expect(application.isCampaignScheduleProposalError(lookalike)).toBe(true);
  });

  it.each(brandedClassNames)(
    "refuses everything that is not a %s",
    (className) => {
      const guard = guardFor(application, className);
      const others = brandedClassNames
        .filter((other) => other !== className)
        .map((other) => instanceOf(application, other));

      for (const value of [
        null,
        undefined,
        0,
        "",
        className,
        true,
        Symbol.for(className),
        {},
        { name: className, message: "lookalike" },
        new Error(className),
        ...others,
      ]) {
        expect({ value, recognised: guard(value) }).toEqual({
          value,
          recognised: false,
        });
      }
    },
  );
});

/**
 * Every `instanceof` check, in the given files, whose right-hand side is a
 * branded class. The class's own file is no exception: it can receive
 * another copy's error too. `files` maps a path to its source.
 *
 * The TypeScript checker resolves each right-hand side to the class it
 * names, so an aliased import, a renamed re-export and a namespace import are
 * found too. A branded class is one passed to `brandErrorClass`.
 */
function brandedInstanceofChecks(files: ReadonlyMap<string, string>): string[] {
  const options: ts.CompilerOptions = {
    allowJs: true,
    noLib: true,
    noEmit: true,
    types: [],
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.Preserve,
    baseUrl: repositoryRoot,
    paths: {
      "@/*": ["apps/reference-site/*"],
      "@humber-foundry/application": ["packages/application/src/index.ts"],
      "@humber-foundry/site-definition": [
        "packages/site-definition/src/index.ts",
      ],
    },
  };
  // Only the given files exist, so the program reads no package types and
  // stays fast. An import from outside them stays unresolved, which is
  // correct: no branded class is declared there.
  const host = ts.createCompilerHost(options);
  host.fileExists = (file) => files.has(file);
  host.readFile = (file) => files.get(file);
  host.getSourceFile = (file, languageVersion) => {
    const source = files.get(file);
    return source === undefined
      ? undefined
      : ts.createSourceFile(file, source, languageVersion, true);
  };
  host.directoryExists = () => true;
  host.getDirectories = () => [];
  const program = ts.createProgram([...files.keys()], options, host);
  const checker = program.getTypeChecker();

  function resolved(node: ts.Node): ts.Symbol | undefined {
    let symbol = checker.getSymbolAtLocation(node);
    while (symbol !== undefined && symbol.flags & ts.SymbolFlags.Alias) {
      symbol = checker.getAliasedSymbol(symbol);
    }
    return symbol;
  }

  function visitAll(visit: (node: ts.Node, file: ts.SourceFile) => void) {
    for (const file of program.getSourceFiles()) {
      const walk = (node: ts.Node) => {
        visit(node, file);
        ts.forEachChild(node, walk);
      };
      walk(file);
    }
  }

  const branded = new Set<ts.Symbol>();
  visitAll((node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "brandErrorClass" &&
      node.arguments[0] !== undefined
    ) {
      const symbol = resolved(node.arguments[0]);
      if (symbol !== undefined) branded.add(symbol);
    }
  });

  const offences: string[] = [];
  visitAll((node, file) => {
    if (
      !ts.isBinaryExpression(node) ||
      node.operatorToken.kind !== ts.SyntaxKind.InstanceOfKeyword
    ) {
      return;
    }
    const right = ts.isPropertyAccessExpression(node.right)
      ? node.right.name
      : node.right;
    const symbol = resolved(right);
    if (symbol !== undefined && branded.has(symbol)) {
      offences.push(`${file.fileName}: instanceof ${symbol.name}`);
    }
  });
  return offences;
}

describe("the scan for instanceof checks of a branded class", () => {
  // A small module set: one branded class and one plain class.
  const errorsModule = [
    "/fixture/error-brand.ts",
    [
      "export function brandErrorClass(errorClass: unknown, stableName: string) {",
      "  return (value: unknown) => value !== errorClass && stableName !== \"\";",
      "}",
    ].join("\n"),
  ] as const;
  const brandedModule = [
    "/fixture/errors.ts",
    [
      'import { brandErrorClass } from "./error-brand";',
      "export class BrandedError extends Error {}",
      'export const isBrandedError = brandErrorClass(BrandedError, "BrandedError");',
      "export class PlainError extends Error {}",
    ].join("\n"),
  ] as const;

  function scan(...extra: ReadonlyArray<readonly [string, string]>) {
    return brandedInstanceofChecks(
      new Map([errorsModule, brandedModule, ...extra]),
    );
  }

  it("finds a check in the class's own file", () => {
    // The class's own file can also receive another copy's error, so its
    // own `instanceof` check is false there too.
    const [path, source] = brandedModule;
    expect(
      brandedInstanceofChecks(
        new Map([
          errorsModule,
          [
            path,
            `${source}\nexport const ownCheck = (e: unknown) => e instanceof BrandedError;`,
          ],
        ]),
      ),
    ).toEqual(["/fixture/errors.ts: instanceof BrandedError"]);
  });

  it("allows a check of a plain class", () => {
    expect(
      scan([
        "/fixture/plain.ts",
        [
          'import { PlainError } from "./errors";',
          "export const check = (e: unknown) => e instanceof PlainError;",
        ].join("\n"),
      ]),
    ).toEqual([]);
  });

  it("finds a check through a direct import", () => {
    expect(
      scan([
        "/fixture/direct.ts",
        [
          'import { BrandedError } from "./errors";',
          "export const check = (e: unknown) => e instanceof BrandedError;",
        ].join("\n"),
      ]),
    ).toEqual(["/fixture/direct.ts: instanceof BrandedError"]);
  });

  it("finds a check through an aliased import", () => {
    expect(
      scan([
        "/fixture/aliased.ts",
        [
          'import { BrandedError as Renamed } from "./errors";',
          "export const check = (e: unknown) => e instanceof Renamed;",
        ].join("\n"),
      ]),
    ).toEqual(["/fixture/aliased.ts: instanceof BrandedError"]);
  });

  it("finds a check through a renamed re-export", () => {
    expect(
      scan(
        [
          "/fixture/reexport.ts",
          'export { BrandedError as OtherName } from "./errors";',
        ],
        [
          "/fixture/reexported.ts",
          [
            'import { OtherName } from "./reexport";',
            "export const check = (e: unknown) => e instanceof OtherName;",
          ].join("\n"),
        ],
      ),
    ).toEqual(["/fixture/reexported.ts: instanceof BrandedError"]);
  });

  it("finds a check through a namespace import", () => {
    expect(
      scan([
        "/fixture/namespace.ts",
        [
          'import * as Application from "./errors";',
          "export const check = (e: unknown) => e instanceof Application.BrandedError;",
        ].join("\n"),
      ]),
    ).toEqual(["/fixture/namespace.ts: instanceof BrandedError"]);
  });
});

describe("the source of the application and the reference site", () => {

  function sourceFiles(directory: string): string[] {
    return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        return entry.name === "node_modules" || entry.name.startsWith(".")
          ? []
          : sourceFiles(path);
      }
      return /\.(ts|tsx|mts|mjs)$/.test(entry.name) &&
        !/\.test\.(ts|tsx|mjs)$/.test(entry.name) &&
        !entry.name.endsWith(".d.ts")
        ? [path]
        : [];
    });
  }

  const files = [
    ...sourceFiles(join(repositoryRoot, "packages")),
    ...sourceFiles(join(repositoryRoot, "apps/reference-site/app")),
    ...sourceFiles(join(repositoryRoot, "apps/reference-site/src")),
    ...sourceFiles(join(repositoryRoot, "apps/reference-site/components")),
    ...sourceFiles(join(repositoryRoot, "apps/reference-site/foundry")),
  ];
  const brandings = files.flatMap((file) =>
    [
      ...readFileSync(file, "utf8").matchAll(
        /brandErrorClass\(\s*(\w+),\s*"([^"]+)",?\s*\)/g,
      ),
    ].map(([, className, stableName]) => ({
      file: relative(repositoryRoot, file),
      className: className!,
      stableName: stableName!,
    })),
  );

  it("brands exactly the classes the development stores throw", () => {
    expect(brandings.map(({ className }) => className).sort()).toEqual([
      ...brandedClassNames,
    ]);
  });

  it("gives each branded class its own stable name", () => {
    const stableNames = brandings.map(({ stableName }) => stableName);
    expect(new Set(stableNames).size).toBe(stableNames.length);
  });

  it("finds a check of a real branded class through the package name", () => {
    // Proves the repository scan resolves the path aliases and the
    // `export *` lines of the package index, not only the fixtures above.
    const offender = join(repositoryRoot, "apps/reference-site/src/offender.ts");
    expect(
      brandedInstanceofChecks(
        new Map([
          ...files.map((file) => [file, readFileSync(file, "utf8")] as const),
          [
            offender,
            [
              'import * as Application from "@humber-foundry/application";',
              "export const check = (e: unknown) =>",
              "  e instanceof Application.CampaignScheduleProposalError;",
            ].join("\n"),
          ] as const,
        ]),
      ),
    ).toEqual([`${offender}: instanceof CampaignScheduleProposalError`]);
  });

  it("checks a branded class only with its guard, never with instanceof", () => {
    // `instanceof` is false for an error from another module copy (#409).
    expect(
      brandedInstanceofChecks(
        new Map(files.map((file) => [file, readFileSync(file, "utf8")])),
      ),
    ).toEqual([]);
  });
});

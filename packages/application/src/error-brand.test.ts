import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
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

describe("the source of the application and the reference site", () => {
  const repositoryRoot = join(import.meta.dirname, "../../..");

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

  it("checks a branded class only with its guard, never with instanceof", () => {
    // `instanceof` is false for an error from another module copy (#409).
    const offences = files.flatMap((file) => {
      const source = readFileSync(file, "utf8");
      return brandings.flatMap(({ className }) =>
        new RegExp(`instanceof\\s+${className}\\b`).test(source)
          ? [`${relative(repositoryRoot, file)}: instanceof ${className}`]
          : [],
      );
    });
    expect(offences).toEqual([]);
  });
});

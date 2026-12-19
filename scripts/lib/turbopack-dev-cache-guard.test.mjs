import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  cacheWriteFailureMessage,
  listCacheFiles,
  writtenCacheFiles,
} from "./turbopack-dev-cache-guard.mjs";

let folder;
let cacheFolder;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "turbopack-dev-cache-guard-"));
  cacheFolder = join(folder, ".next", "dev", "cache", "turbopack");
});

afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

describe("the Turbopack dev cache guard", () => {
  it("finds no written files when the cache folder does not exist before or after", () => {
    const before = listCacheFiles(cacheFolder);
    const after = listCacheFiles(cacheFolder);

    expect(before.size).toBe(0);
    expect(writtenCacheFiles(before, after)).toEqual([]);
  });

  it("names each file created in a cache folder that did not exist before", () => {
    const before = listCacheFiles(cacheFolder);
    mkdirSync(join(cacheFolder, "abc123"), { recursive: true });
    writeFileSync(join(cacheFolder, "abc123", "00000001.sst"), "data");
    writeFileSync(join(cacheFolder, "LOG"), "log");

    expect(writtenCacheFiles(before, listCacheFiles(cacheFolder))).toEqual([
      "LOG",
      "abc123/00000001.sst",
    ]);
  });

  it("gives the same relative paths when the folder path ends with a separator", () => {
    mkdirSync(join(cacheFolder, "abc123"), { recursive: true });
    writeFileSync(join(cacheFolder, "abc123", "00000001.sst"), "data");

    expect([...listCacheFiles(`${cacheFolder}/`).keys()]).toEqual(["abc123/00000001.sst"]);
  });

  describe("with an older cache folder already present", () => {
    const oldTime = new Date("2026-01-01T00:00:00Z");

    beforeEach(() => {
      mkdirSync(join(cacheFolder, "abc123"), { recursive: true });
      for (const name of ["abc123/00000001.sst", "abc123/00000002.sst", "LOG"]) {
        writeFileSync(join(cacheFolder, name), "old");
        utimesSync(join(cacheFolder, name), oldTime, oldTime);
      }
    });

    it("finds no written files when no file changes", () => {
      const before = listCacheFiles(cacheFolder);

      expect([...before.keys()].sort()).toEqual([
        "LOG",
        "abc123/00000001.sst",
        "abc123/00000002.sst",
      ]);
      expect(writtenCacheFiles(before, listCacheFiles(cacheFolder))).toEqual([]);
    });

    it("names a file whose size changed and a file whose change time changed", () => {
      const before = listCacheFiles(cacheFolder);
      writeFileSync(join(cacheFolder, "abc123/00000001.sst"), "longer data");
      utimesSync(join(cacheFolder, "LOG"), oldTime, new Date("2026-01-02T00:00:00Z"));

      expect(writtenCacheFiles(before, listCacheFiles(cacheFolder))).toEqual([
        "LOG",
        "abc123/00000001.sst",
      ]);
    });

    it("names a new file but not a removed file", () => {
      const before = listCacheFiles(cacheFolder);
      rmSync(join(cacheFolder, "abc123/00000002.sst"));
      writeFileSync(join(cacheFolder, "abc123/00000003.sst"), "new");

      expect(writtenCacheFiles(before, listCacheFiles(cacheFolder))).toEqual([
        "abc123/00000003.sst",
      ]);
    });
  });

  it("gives a failure message that names each written file and links #404", () => {
    const message = cacheWriteFailureMessage("apps/reference-site/.next/dev/cache/turbopack", [
      "LOG",
      "abc123/00000001.sst",
    ]);

    expect(message).toContain("apps/reference-site/.next/dev/cache/turbopack/LOG");
    expect(message).toContain("apps/reference-site/.next/dev/cache/turbopack/abc123/00000001.sst");
    expect(message).toContain("Turbopack dev cache on");
    expect(message).toContain("https://github.com/Humber-Foundry/foundry-cms/issues/404");
  });
});

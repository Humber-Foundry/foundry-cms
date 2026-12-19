import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  browserRunExitCode,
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

  it("refuses a cache folder that is itself a symbolic link, and names it", () => {
    const realCache = join(folder, "real-cache");
    mkdirSync(realCache);
    writeFileSync(join(realCache, "LOG"), "log");
    mkdirSync(join(cacheFolder, ".."), { recursive: true });
    symlinkSync(realCache, cacheFolder);

    expect(() => listCacheFiles(cacheFolder)).toThrow(`${cacheFolder} is a symbolic link`);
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

    it("names a file rewritten with the same size and its old change time set back", () => {
      const before = listCacheFiles(cacheFolder);
      writeFileSync(join(cacheFolder, "LOG"), "new");
      utimesSync(join(cacheFolder, "LOG"), oldTime, oldTime);

      expect(writtenCacheFiles(before, listCacheFiles(cacheFolder))).toEqual(["LOG"]);
    });

    it("names a file replaced by a rename with the same size and change time", () => {
      const before = listCacheFiles(cacheFolder);
      writeFileSync(join(cacheFolder, "LOG.tmp"), "new");
      utimesSync(join(cacheFolder, "LOG.tmp"), oldTime, oldTime);
      renameSync(join(cacheFolder, "LOG.tmp"), join(cacheFolder, "LOG"));

      expect(writtenCacheFiles(before, listCacheFiles(cacheFolder))).toEqual(["LOG"]);
    });

    it("refuses a cache folder that holds a symbolic link, and names the link", () => {
      const outside = join(folder, "outside");
      mkdirSync(outside);
      symlinkSync(outside, join(cacheFolder, "abc123", "linked"));

      expect(() => listCacheFiles(cacheFolder)).toThrow(
        `${cacheFolder}/abc123/linked is a symbolic link`,
      );
    });

    it("does not read inside a folder that a symbolic link points to", () => {
      // Node reads through links to folders when it reads a folder tree. The
      // folder that the link points to has a folder that no one can read.
      const outside = join(folder, "outside");
      mkdirSync(join(outside, "closed"), { recursive: true });
      chmodSync(join(outside, "closed"), 0o000);
      symlinkSync(outside, join(cacheFolder, "abc123", "linked"));

      try {
        expect(() => listCacheFiles(cacheFolder)).toThrow(
          `${cacheFolder}/abc123/linked is a symbolic link`,
        );
      } finally {
        chmodSync(join(outside, "closed"), 0o755);
      }
    });

    it("refuses a folder that is replaced by a symbolic link after its parent was read", () => {
      // The test lstat replaces the real folder abc123 with a link to a copy
      // of it, after the cache folder was read and before abc123 is read.
      const listed = join(cacheFolder, "abc123");
      let replaced = false;
      const lstat = (path) => {
        if (path === listed && !replaced) {
          replaced = true;
          renameSync(listed, join(folder, "abc123-moved"));
          symlinkSync(join(folder, "abc123-moved"), listed);
        }
        return lstatSync(path);
      };

      expect(() => listCacheFiles(cacheFolder, { lstat })).toThrow(`${listed} is a symbolic link`);
      expect(replaced).toBe(true);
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

  describe("the exit code of test:browser", () => {
    it.each([
      ["the browser tests pass and the cache is not written", { code: 0 }, 0],
      ["the browser tests pass and the cache is written", { code: 0, cacheWritten: true }, 1],
      ["the browser tests fail and the cache is not written", { code: 4 }, 4],
      ["the browser tests fail and the cache is written", { code: 4, cacheWritten: true }, 4],
      ["the run gets SIGINT", { code: 0, interruptedBy: "SIGINT", cacheWritten: true }, 130],
      ["the run gets SIGTERM", { code: 2, interruptedBy: "SIGTERM" }, 143],
      ["npm stops on another signal", { code: null, signal: "SIGKILL" }, 1],
      ["npm gives no exit code", { code: null }, 1],
    ])("when %s", (_case, run, exitCode) => {
      expect(browserRunExitCode(run)).toBe(exitCode);
    });
  });
});

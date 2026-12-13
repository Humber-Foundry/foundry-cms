import { describe, expect, it, vi } from "vitest";
import { createHash, createHmac } from "node:crypto";
import { readFileSync } from "node:fs";

import {
  createReferenceSiteDefinition,
  homePage,
  referenceSiteDefinition,
} from "@humber-foundry/site-definition";

import {
  assertExactProductionContent,
  assertExactProductionRelease,
} from "./assert-exact-production-content.mjs";

const liveCommit = "a".repeat(40);
const failedCommit = "b".repeat(40);
const expectedCommit = "c".repeat(40);
const publicationId = `publish_${"d".repeat(32)}`;
const bytes = `${canonicalJson(referenceSiteDefinition)}\n`;
const currentDefinitionWithoutMedia = structuredClone(
  referenceSiteDefinition,
);
delete currentDefinitionWithoutMedia.pages[0].media;
const currentBytesWithoutMedia =
  `${JSON.stringify(currentDefinitionWithoutMedia)}\n`;
const currentContentHashWithoutMedia = canonicalHash(
  currentDefinitionWithoutMedia,
);
const richTextPath = "content/rich-text/section_contact/body.md";
const richTextBytes = "A deterministic **Markdown** artifact.\n";
const signingSecret = "publication-signing-secret-32-bytes";

function canonicalJson(value) {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  if (typeof value === "object" && value !== null) {
    return `{${Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function canonicalHash(value) {
  return createHash("sha256")
    .update(canonicalJson(value))
    .digest("hex");
}

const contentHash = canonicalHash(JSON.parse(bytes));
const trackedPublishedBytes = readFileSync(
  new URL(
    "../foundry/published-site.json",
    import.meta.url,
  ),
  "utf8",
);
const trackedPublishedDefinition = JSON.parse(trackedPublishedBytes);
const trackedPublishedContentHash = canonicalHash(trackedPublishedDefinition);
// The tracked file is stored under a schema older than 1.7.0, so it still
// carries one `home` object rather than a page collection.
const fixedBaseRuntimeContentHash = canonicalHash({
  ...trackedPublishedDefinition,
  home: {
    ...trackedPublishedDefinition.home,
    media: trackedPublishedDefinition.home.media ?? [],
  },
});
const trackedRuntime180Definition = createReferenceSiteDefinition(
  trackedPublishedDefinition,
);
/**
 * The runtime definition as the 1.7.0 reader built it: no language settings.
 * The tracked file has no registered section with an array, so no item id is
 * removed. Every older hash below starts from this shape.
 */
const { languages: _languages, ...trackedRuntime170Site } =
  trackedRuntime180Definition.site;
const trackedRuntimeDefinition = {
  ...trackedRuntime180Definition,
  site: trackedRuntime170Site,
};
const {
  typography: { body: _previousBody, ...previousTypography },
  colour: { neutral: _previousNeutral, ...previousColour },
  ...previousDesign
} = trackedRuntimeDefinition.design;
const { canonicalOrigin: _canonicalOrigin, ...previousSite } =
  trackedRuntimeDefinition.site;
const withoutSharingFields = (seo) => {
  const { keywords: _keywords, shareImage: _shareImage, ...previous } = seo;
  return previous;
};
/**
 * The one page of the runtime definition in the pre-1.7.0 `home` shape: no
 * slug and no title, because neither field existed then.
 */
const previousHomeShape = (changeSeo = (seo) => seo) => {
  const { slug: _slug, title: _title, ...home } = homePage(
    trackedRuntimeDefinition,
  );
  return { ...home, seo: changeSeo(home.seo) };
};
const { pages: _projectedPages, ...trackedRuntimeWithoutPages } =
  trackedRuntimeDefinition;
const previousProjectedContentHash = canonicalHash({
  ...trackedRuntimeWithoutPages,
  definitionVersion: "1.3.0",
  schemaVersion: "1.3.0",
  design: {
    ...previousDesign,
    typography: previousTypography,
    colour: previousColour,
  },
  site: previousSite,
  home: previousHomeShape(withoutSharingFields),
  blog: {
    ...trackedRuntimeDefinition.blog,
    posts: trackedRuntimeDefinition.blog.posts.map((post) => ({
      ...post,
      seo: withoutSharingFields(post.seo),
    })),
  },
});
const runtimePublishedContentHash = canonicalHash(trackedRuntime180Definition);
const contentHashUnderSchema170 = canonicalHash({
  ...trackedRuntimeDefinition,
  definitionVersion: "1.7.0",
  schemaVersion: "1.7.0",
});
const contentHashUnderSchema160 = canonicalHash({
  ...trackedRuntimeWithoutPages,
  definitionVersion: "1.6.0",
  schemaVersion: "1.6.0",
  home: previousHomeShape(),
});

function defaultArtifacts() {
  return [
    {
      path: "foundry/published-site.json",
      bytes,
    },
    { path: richTextPath, bytes: richTextBytes },
  ];
}

function artifactHash(artifacts = defaultArtifacts()) {
  const manifest = [...artifacts]
    .sort((left, right) => left.path.localeCompare(right.path))
    .map((artifact) => ({
    byteLength: Buffer.byteLength(artifact.bytes),
    path: artifact.path,
    sha256: createHash("sha256")
      .update(artifact.bytes)
      .digest("hex"),
    }));
  return createHash("sha256")
    .update(JSON.stringify(manifest))
    .digest("hex");
}

function signedMessage(
  parent = liveCommit,
  artifacts = defaultArtifacts(),
  expectedContentHash = contentHash,
) {
  const message =
    `Publish\n\nFoundry-Publish-Id: ${publicationId}\n` +
    `Foundry-Content-Hash: ${expectedContentHash}`;
  const signature = createHmac("sha256", signingSecret)
    .update(
      [
        "foundry-publication-signature-v2",
        parent,
        artifactHash(artifacts),
        expectedContentHash,
        message,
      ].join("\0"),
    )
    .digest("hex");
  return `${message}\nFoundry-Publication-Signature: v2=${signature}`;
}

function inputs(overrides = {}) {
  return {
    environment: {
      WORKERS_CI_COMMIT_SHA: expectedCommit,
      FOUNDRY_PUBLIC_ORIGIN: "https://site.example",
      FOUNDRY_PUBLICATION_SIGNING_SECRET: signingSecret,
    },
    readLiveMarker: vi.fn().mockResolvedValue({
      commitSha: liveCommit,
      contentHash: "e".repeat(64),
    }),
    readCommitParents: vi.fn().mockReturnValue(
      `${expectedCommit} ${liveCommit}\n`,
    ),
    readChangedPaths: vi.fn().mockReturnValue(
      "foundry/published-site.json\n" +
        `${richTextPath}\n`,
    ),
    readCommitMessage: vi.fn().mockReturnValue(`${signedMessage()}\n\n`),
    readPublishedContent: vi.fn().mockReturnValue(bytes),
    readManagedRichTextPaths: vi.fn().mockReturnValue(
      `${richTextPath}\n`,
    ),
    readArtifact: vi.fn((_commit, path) =>
      path === richTextPath ? richTextBytes : bytes,
    ),
    ...overrides,
  };
}

describe("exact production content authorization", () => {
  it("verifies that the exact build commit is live", async () => {
    await expect(
      assertExactProductionRelease({
        environment: { WORKERS_CI_COMMIT_SHA: expectedCommit },
        readLiveMarker: vi.fn().mockResolvedValue({
          commitSha: expectedCommit,
          contentHash,
        }),
      }),
    ).resolves.toBeUndefined();
  });

  it("rejects unchanged content served by an older commit", async () => {
    await expect(
      assertExactProductionRelease({
        environment: { WORKERS_CI_COMMIT_SHA: expectedCommit },
        readLiveMarker: vi.fn().mockResolvedValue({
          commitSha: liveCommit,
          contentHash,
        }),
      }),
    ).rejects.toThrow("exact_release_commit_not_live");
  });

  it("rejects a redirected release marker", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(null, {
        status: 302,
        headers: { location: "https://other.example/marker.json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    try {
      await expect(
        assertExactProductionRelease({
          environment: {
            WORKERS_CI_COMMIT_SHA: expectedCommit,
            FOUNDRY_PUBLIC_ORIGIN: "https://site.example",
          },
        }),
      ).rejects.toThrow("exact_live_marker_unavailable");
      expect(fetchMock).toHaveBeenCalledWith(
        expect.any(URL),
        expect.objectContaining({ redirect: "manual" }),
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("allows a build with no unserved content delta", async () => {
    const options = inputs({
      readLiveMarker: vi.fn().mockResolvedValue({
        commitSha: liveCommit,
        contentHash,
      }),
      readChangedPaths: vi
        .fn()
        .mockReturnValue("apps/reference-site/app/page.tsx\n"),
    });

    await expect(
      assertExactProductionContent(options),
    ).resolves.toBeUndefined();
    expect(options.readCommitParents).not.toHaveBeenCalled();
  });

  it("authorizes unchanged legacy bytes through the runtime schema projection", async () => {
    const options = inputs({
      readLiveMarker: vi.fn().mockResolvedValue({
        commitSha: liveCommit,
        contentHash: runtimePublishedContentHash,
      }),
      readChangedPaths: vi
        .fn()
        .mockReturnValue("apps/reference-site/app/page.tsx\n"),
      readPublishedContent: vi
        .fn()
        .mockReturnValue(trackedPublishedBytes),
    });

    await expect(
      assertExactProductionContent(options),
    ).resolves.toBeUndefined();
    expect(options.readCommitParents).not.toHaveBeenCalled();
  });

  it("authorizes the first code-only reader upgrade against a legacy live hash", async () => {
    const options = inputs({
      readLiveMarker: vi.fn().mockResolvedValue({
        commitSha: liveCommit,
        contentHash: trackedPublishedContentHash,
      }),
      readChangedPaths: vi
        .fn()
        .mockReturnValue("apps/reference-site/app/page.tsx\n"),
      readPublishedContent: vi
        .fn()
        .mockReturnValue(trackedPublishedBytes),
    });

    await expect(
      assertExactProductionContent(options),
    ).resolves.toBeUndefined();
    expect(options.readCommitParents).not.toHaveBeenCalled();
  });

  it("authorizes the first code-only reader upgrade against the fixed-base runtime hash", async () => {
    // Pinned so a change to the hashing rules is caught. It moves whenever
    // the tracked published content changes: it last moved when the home page
    // gained the contact form block (#235).
    expect(fixedBaseRuntimeContentHash).toBe(
      "9aeb764fc4bad0945ad45a1fd2778bf0a84d51b7a19923bac0aa7be9e379ac59",
    );
    expect(fixedBaseRuntimeContentHash).not.toBe(
      trackedPublishedContentHash,
    );
    expect(fixedBaseRuntimeContentHash).not.toBe(
      runtimePublishedContentHash,
    );
    const options = inputs({
      readLiveMarker: vi.fn().mockResolvedValue({
        commitSha: liveCommit,
        contentHash: fixedBaseRuntimeContentHash,
      }),
      readChangedPaths: vi
        .fn()
        .mockReturnValue("apps/reference-site/app/page.tsx\n"),
      readPublishedContent: vi
        .fn()
        .mockReturnValue(trackedPublishedBytes),
    });

    await expect(
      assertExactProductionContent(options),
    ).resolves.toBeUndefined();
    expect(options.readCommitParents).not.toHaveBeenCalled();
  });

  it("authorizes the 1.7 page-collection upgrade against the 1.6 hash", async () => {
    expect(contentHashUnderSchema160).not.toBe(runtimePublishedContentHash);
    const options = inputs({
      readLiveMarker: vi.fn().mockResolvedValue({
        commitSha: liveCommit,
        contentHash: contentHashUnderSchema160,
      }),
      readChangedPaths: vi
        .fn()
        .mockReturnValue("apps/reference-site/app/page.tsx\n"),
      readPublishedContent: vi
        .fn()
        .mockReturnValue(trackedPublishedBytes),
    });

    await expect(
      assertExactProductionContent(options),
    ).resolves.toBeUndefined();
    expect(options.readCommitParents).not.toHaveBeenCalled();
  });

  it("authorizes the 1.8 language upgrade against the 1.7 hash", async () => {
    expect(contentHashUnderSchema170).not.toBe(runtimePublishedContentHash);
    const options = inputs({
      readLiveMarker: vi.fn().mockResolvedValue({
        commitSha: liveCommit,
        contentHash: contentHashUnderSchema170,
      }),
      readChangedPaths: vi
        .fn()
        .mockReturnValue("apps/reference-site/app/page.tsx\n"),
      readPublishedContent: vi
        .fn()
        .mockReturnValue(trackedPublishedBytes),
    });

    await expect(
      assertExactProductionContent(options),
    ).resolves.toBeUndefined();
    expect(options.readCommitParents).not.toHaveBeenCalled();
  });

  it("authorizes a code-only 1.4 reader upgrade against the prior 1.3 projection hash", async () => {
    const options = inputs({
      readLiveMarker: vi.fn().mockResolvedValue({
        commitSha: liveCommit,
        contentHash: previousProjectedContentHash,
      }),
      readChangedPaths: vi
        .fn()
        .mockReturnValue("apps/reference-site/app/page.tsx\n"),
      readPublishedContent: vi
        .fn()
        .mockReturnValue(trackedPublishedBytes),
    });

    await expect(
      assertExactProductionContent(options),
    ).resolves.toBeUndefined();
    expect(options.readCommitParents).not.toHaveBeenCalled();
  });

  it("does not let a rename out of the managed tree bypass equal JSON content", async () => {
    await expect(
      assertExactProductionContent(
        inputs({
          readLiveMarker: vi.fn().mockResolvedValue({
            commitSha: liveCommit,
            contentHash,
          }),
          readChangedPaths: vi
            .fn()
            .mockReturnValue(`${richTextPath}\ndocs/body.md\n`),
          readCommitMessage: vi
            .fn()
            .mockReturnValue("Ordinary code commit\n"),
        }),
      ),
    ).rejects.toThrow("exact_content_release_not_authorized");
  });

  it("allows one exact Foundry JSON and Markdown artifact commit on the live release", async () => {
    await expect(
      assertExactProductionContent(inputs()),
    ).resolves.toBeUndefined();
  });

  it("preserves the publisher hash for a current definition without optional media", async () => {
    const artifacts = [
      {
        path: "foundry/published-site.json",
        bytes: currentBytesWithoutMedia,
      },
      { path: richTextPath, bytes: richTextBytes },
    ];

    await expect(
      assertExactProductionContent(
        inputs({
          readCommitMessage: vi.fn().mockReturnValue(
            `${signedMessage(
              liveCommit,
              artifacts,
              currentContentHashWithoutMedia,
            )}\n`,
          ),
          readPublishedContent: vi
            .fn()
            .mockReturnValue(currentBytesWithoutMedia),
          readArtifact: vi.fn((_commit, path) =>
            path === richTextPath
              ? richTextBytes
              : currentBytesWithoutMedia,
          ),
        }),
      ),
    ).resolves.toBeUndefined();
  });

  it("rejects an unrelated file in the publication commit", async () => {
    await expect(
      assertExactProductionContent(
        inputs({
          readChangedPaths: vi.fn().mockReturnValue(
            "foundry/published-site.json\n" +
              "apps/reference-site/app/page.tsx\n",
          ),
        }),
      ),
    ).rejects.toThrow("exact_content_release_not_authorized");
  });

  it("allows an obsolete managed Markdown path to be removed", async () => {
    const currentArtifacts = [
      {
        path: "foundry/published-site.json",
        bytes,
      },
    ];
    await expect(
      assertExactProductionContent(
        inputs({
          readChangedPaths: vi.fn().mockReturnValue(
            "foundry/published-site.json\n" +
              "content/rich-text/section_old/body.md\n",
          ),
          readManagedRichTextPaths: vi.fn().mockReturnValue(""),
          readCommitMessage: vi
            .fn()
            .mockReturnValue(
              `${signedMessage(liveCommit, currentArtifacts)}\n`,
            ),
        }),
      ),
    ).resolves.toBeUndefined();
  });

  it("blocks a later build from inheriting a failed content commit", async () => {
    await expect(
      assertExactProductionContent(
        inputs({
          readCommitParents: vi.fn().mockReturnValue(
            `${expectedCommit} ${failedCommit}\n`,
          ),
        }),
      ),
    ).rejects.toThrow("exact_content_release_not_authorized");
  });

  it("rejects a forged Foundry trailer without the publication signature", async () => {
    await expect(
      assertExactProductionContent(
        inputs({
          readCommitMessage: vi.fn().mockReturnValue(
            `Publish\n\nFoundry-Publish-Id: ${publicationId}\n` +
              `Foundry-Content-Hash: ${contentHash}`,
          ),
        }),
      ),
    ).rejects.toThrow("exact_content_release_not_authorized");
  });

  it("requires an existing live marker baseline", async () => {
    const readLiveMarker = vi
      .fn()
      .mockRejectedValue(new Error("exact_live_marker_unavailable"));

    await expect(
      assertExactProductionContent(
        inputs({
          readLiveMarker,
        }),
      ),
    ).rejects.toThrow("exact_live_marker_unavailable");
  });
});

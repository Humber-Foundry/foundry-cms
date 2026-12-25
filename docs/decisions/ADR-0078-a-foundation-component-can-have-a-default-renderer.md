# ADR-0078: A foundation component can have a default renderer in the product

- **Status:** Accepted
- **Date:** 2026-12-25
- **Issue:** [#272](https://github.com/Humber-Foundry/foundry-cms/issues/272)
- **Amends:** [ADR-0044](ADR-0044-contact-form-component-and-form-to-inbox-contract.md)
- **Related:** [ADR-0061](ADR-0061-prefixed-language-pages-and-the-language-chooser.md),
  [ADR-0077](ADR-0077-a-blog-post-stores-the-date-it-shows.md)

## Context

ADR-0044 says that the installation supplies the renderer of each foundation
component. An installation's registry holds only what its own
`foundry/page-components.tsx` installs. The installation owns that file, and
a new release does not change it. So a new foundation component is absent
from every installation that takes the release with no change of its own.

The Recent posts section (#272) shows the newest public posts of the site.
It needs no installation content: it draws the site's own posts with the
site's own post list styles. An Owner should get it with the release.

## Decision

1. **A foundation registration can have a default renderer.** The
   registration says so with `hasDefaultRenderer: true`. The renderer is in
   the product (`apps/reference-site/components/recent-posts.tsx`), not in
   the installation.
2. **An installation that does not register the component gets it.**
   `createPageComponentRegistryFromRegistrations` adds each foundation
   registration with a default renderer that the installation's list does
   not have. The save, the publication, MCP, the preview and the editor all
   read that one registry, so they all see the same components.
3. **The installation's own registration wins.** When the installation
   registers the component with its own renderer, the product draws the
   section with that renderer. The default renderer marks its own
   default-language text (ADR-0061).
4. **Only `recentPosts` has a default renderer.** The hero and the other
   foundation components do not change: the installation still supplies
   their renderers.

## Consequences

- The section is in the "+ Add section" menu, and in the section types that
  MCP lists, of every installation that takes the release.
- A release before this change refuses a page that holds a Recent posts
  section, because its registry does not have the component. So once a page
  holds one, the code cannot go back past this release by a rebuild, the same
  as in ADR-0077: the build stops, and the live site stays as it is.

## Alternatives considered

- **Each installation installs the renderer.** An installation that takes
  the release with no change of its own would not get the section.
- **A wrapper of the installation's registry in the product.** About twenty
  product files read the installation's registry, and each would have to
  change its import.

# Installation-owned Site Definition

This directory is the client repository's boundary from the synchronized
Foundry foundation.

- `published-site.json` is the installation-owned Git publication target.
  Import or edit content through Foundry so revisions continue through the
  normal preview, approval, and publication path.
- `site-definition.ts` is browser-safe. It validates and types that published
  content together with the client's registered renderer inputs.
  Never import environment variables, credentials, database bindings, or
  server adapters there.
- `page-components.tsx` is the browser-safe installation registry. Add a
  component there with a stable type, declarative field schema, defaults, and
  its real React renderer. Public pages, exact revision previews, and the Puck
  canvas all dispatch through that registry; unknown or schema-invalid
  components are rejected before they can be saved or published.
- On a site with more than one language, a page in a language other than the
  default shows default-language text for each missing translation (see
  `CONTEXT.md`). That text must carry `lang="<default language>"`, so a screen reader reads it
  with the right voice. A component in `page-components.tsx` can mark its own
  text (ADR-0061):
  - Set `marksDefaultText: true` as the third argument of
    `installPageComponent`.
  - For each text prop, render `propText(context, "title", props.title)`, or
    put `lang={propLanguage(context, "body")}` on the element that holds the
    text. Inside a list, name the item by its id:
    ``propLanguage(context, `cards.${card.id}.title`)``. An image
    description goes in `alt`, so pass `lang` to `SitePhoto`.
  - Both helpers are in `page-component-renderers.tsx`. They return the
    text unchanged, or `undefined`, on a one-language site, in a preview and
    in the editor.

  A component that does not mark its own text is wrapped in
  `<div lang="<default language>">` when none of its text has a translation.
  When only some of its text has a translation, it is not wrapped, and its
  missing translations carry the page language. A component that shows product
  strings, such as a form label, must mark its own text, or the wrapper would
  mark the translated labels with the wrong language.
- In the editor, a text with no translation in the language shown is dimmed
  on the canvas, with a mark such as "needs French" beside it (#341). Draw
  every visible text prop through the editor's renderers, so it gets the
  mark:
  - A text that edits in place goes through `context.inlineText`.
  - Any other text goes through
    `context.missingTranslationText(path, value)`. `path` is the place of
    the text in `props`, with a list item by its position, such as
    `` `cards.${index}.title` ``. When `missingTranslationText` is absent,
    as on the public site, draw the plain string.

  `foundry/page-components-missing-text.test.tsx` renders every registered
  section and fails when a visible text skips both renderers. An image
  description is the photo's `alt`, so it gets no canvas mark.
- `public-forms.ts` is the browser-safe list of the forms this site publishes.
  Each field states its length limit and whether it is required. `inboxRole`
  states what a field means in the Messages inbox — `sender`, `replyAddress`
  or `preview` — so the inbox can name the person, offer a reply link and show
  a preview line. Declare each role at most once. A form with no roles still
  works. Its messages then show no sender name and no reply link, and the
  preview falls back to the first field the form declares.
- `product-strings.ts` is the browser-safe list of product strings this
  installation changes. The product ships the fixed text of the public site
  in `en` and `fr` (`src/product-strings.ts`). Name a language, a group and a
  key here to change one string. See ADR-0060.
- `site-definition.server.ts` is server-only. It binds that definition to the
  site-scoped application runtime. Client-owned private adapters belong on this
  side of the boundary.

Foundation runtime modules obtain site identity and published content through
these files. An adopted repository can therefore change its installation
without modifying published `@humber-foundry/*` packages or synchronized
foundation source.

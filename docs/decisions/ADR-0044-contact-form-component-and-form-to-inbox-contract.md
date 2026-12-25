# ADR-0044: The contact form is a foundation page component, and a page block names the declared form it sends to

- **Status:** Accepted
- **Date:** 2026-09-21
- **Amended by:** [ADR-0078](ADR-0078-a-foundation-component-can-have-a-default-renderer.md)

## Context

Before #235 a site could declare a public form and serve its endpoint, but no
page component put that form on a page. `apps/reference-site/foundry/public-forms.ts`
declared the `contact` form, and
`apps/reference-site/app/api/forms/[formId]/submissions/route.ts` accepted
messages for it, yet nothing on the public site ever posted to that route. So
no visitor could send a message, and the Messages inbox could never fill. The
owner read the empty inbox as "this has not been built".

The Messages screen also said nothing about which forms the site has, or where
a visitor would find them. An owner looking at an empty inbox had no way to
tell an unused form from a form nobody can see.

Three questions had to be answered.

**Where does the contact form component live?** In the foundation registry
(`packages/site-definition/src/page-component-registry.ts`), so every
installation has one, or in each installation's own component file
(`apps/reference-site/foundry/page-components.tsx`), so each installation
writes its own.

**How is the component typed?** As its own Site Definition section type, next
to `hero`, `services`, `proof` and `callToAction`, or inside the stable
`registered` envelope every installation-defined component already uses.

**How does a block know which form to send to?** By a fixed rule in code, or
by a stored field on the block.

## Decision

**The contact form is a foundation page component named `contactForm`.** It is
registered in `foundationPageComponentRegistry`, so every installation gets it
and an agent can add it through MCP on any installation. The installation still
supplies the renderer, the same way it does for `hero` and the other foundation
components.

**It uses the `registered` envelope, not a new section type.** The component is
`{ type: "registered", component: "contactForm", props: { … } }`. The reasons:

- **No schema change, so no installation is stranded.** The
  `registeredPageSection` shape is already in the JSON Schema and already
  accepts any component name. A new section type would need a schema version
  bump, a regenerated validator, and an upgrade path for every stored draft and
  published file, for a block that adds no new kind of value.
- **The block's fields are ordinary text.** A heading, a sentence and a button
  label need no new field control, so nothing is gained by giving them their
  own place in the schema.

**A block names the form it sends to, in a field the owner cannot edit.** The
`formId` field is stored with the block and defaults to `contact`. It is
`editable: false`, so the editor and MCP both refuse to change it: a block
pointed at a form the site does not declare would send every message into
nothing. An installation that renames or adds a form changes the value where
the block is scaffolded, not through the editor.

**The form's own fields are fixed, and the words around them are the owner's.**
The heading, the sentence under it and the button label are editable. The three
fields — a name, an address to reply to, and a message — are the fields of a
contact form, and the inbox reads them by the roles the declaration gives them
(`sender`, `replyAddress`, `preview`). An owner who could add a field would
produce messages the inbox cannot summarize.

This block therefore fits a form of that shape. A `formId` that names a form
with different field ids is refused by the server, and the visitor is told the
message could not be sent. Drawing a form from any declared field list is a
larger change and is not made here.

**The block asks before it draws a field.** `GET /api/forms/<formId>/submissions`
answers `available`, `schemaVersion`, `turnstileAction` and `turnstileSiteKey`,
and nothing else. The action name comes from the server because the server
refuses a message whose check reports any other action: a block that carried
its own action name would work only for a form named `contact`.
This mirrors the newsletter signup form (`newsletter-signup-public-status.ts`): a field
that looks ready and then refuses every message is worse than a plain sentence
saying the form is not ready. The answer names no setting and carries no secret,
so a visitor learns nothing about how the site is configured. An unknown form id
and a missing setting give the same answer.

**The block sends nothing on an editing surface.** With `previewOnly` set — the
page editor canvas and the Design preview — the form draws itself, disables
every control, draws no automated-traffic check and makes no request at all. An
owner arranging a page must not fill their own inbox.

**Every declared form is named on its own terms.** `InstalledPublicFormDefinition`
now carries a required `name`, and `isInstalledPublicFormList` refuses a form
without one. Messages prints that name. No screen has to show a form id.

**Messages lists the forms the site has.** "Forms on your site" reads the
declared forms and walks the **draft** definition's pages for `contactForm`
blocks, so a block the owner has just placed is listed before the site is
published. Messages only looks at the site, so it starts no draft and names no
workspace: it reads the draft the person is already editing, and the published
site when there is none. Opening an inbox must write nothing, and taking a
`?workspace=` value would let a stale link redirect and throw away the inbox
cursor the screen already carries in `?older=`. Each row names the form, says which pages it appears on and how many
messages it has received, and opens the page it appears on. A declared form
on no page is listed, says so, and opens Pages so the owner can go and place
it: a form nobody can see is the reason an inbox stays empty.

The rows are the shared dashboard list from #226, which merged while this work
was open, so a form reads like every other thing the owner can open and this
change adds no dashboard styles of its own.

**Counting messages reads no message.** `countInboxByForm` is a separate store
query that groups accepted submissions by form id. It is behind the same
`forms.review` capability as the inbox, and it never loads a stored field.

**The block draws itself from the design tokens.** Its stylesheet rules in
`apps/reference-site/app/public.css` set no literal colour and no literal font
family; every value comes from a design token custom property. A different
preset look therefore changes this block, which is the contract #233 is
writing down for every page component.

## Consequences

- Every installation, including one that hand-ports `page-components.tsx`, has
  a contact form available and must supply a renderer for it if it wants one on
  a page.
- `pageCompositionContract.slot.allowedComponents` gained `contactForm`, so the
  MCP tool schemas that carry that list changed. The MCP snapshots were
  regenerated.
- An installation that declares a form must now give it a `name`. A form list
  without one stops the installation at start-up, which is the same loud
  failure the rest of that guard already gives.
- A visitor's whole path cannot be run end to end on a development machine:
  `next dev` has no D1 database, no rate limiter and no real Turnstile key. The
  path is covered in two joined halves instead —
  `scripts/verify-contact-form-browser.mjs` drives the real rendered form in a
  browser and checks the exact request the route would receive, and
  `apps/reference-site/src/contact-form-to-inbox.test.ts` runs that same
  envelope through the real acceptance rules and the real store, then reads the
  message back as the inbox reads it. Both build the envelope with
  `components/contact-form-envelope.ts`, the one function the form itself
  uses, so the halves cannot drift apart. The same test file also sends that
  envelope through the real route handler: it asks the form's status with
  `GET`, sends with `POST`, and reads the stored message and the "Forms on
  your site" count back. Only the Cloudflare bindings, which hold the migrated
  test database, and Cloudflare's siteverify answer are stand-ins. Since #259,
  `scripts/verify-contact-form-whole-path-browser.mjs` also drives a browser
  send into the real route of the built Worker and reads it on the rendered
  Messages screen (ADR-0050).
- The editing surfaces are inside `/dash`, so the dashboard Content Security
  Policy (ADR-0049) applies there. The block draws no Turnstile widget and
  loads no script on an editing surface, so the policy has nothing to refuse.
  The public site is outside `/dash` and keeps the live challenge.
- #236 rebuilds the inbox rows and the message view. This decision does not
  touch either.

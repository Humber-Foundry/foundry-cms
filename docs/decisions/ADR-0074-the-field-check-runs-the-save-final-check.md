# ADR-0074: The field check runs the save's own final check, and a batch is judged once

- **Status:** Accepted
- **Date:** 2026-12-24
- **Issue:** [#525](https://github.com/Humber-Foundry/foundry-cms/issues/525)
- **Related:** [ADR-0033](ADR-0033-page-lifecycle-operations.md),
  [ADR-0056](ADR-0056-schema-1-8-0-stores-languages-and-translations.md),
  [ADR-0065](ADR-0065-each-language-has-its-own-blog-at-its-blog-word.md)

## Context

The page editor checks each field edit with `updateEditableSiteField`. The
save checks a batch of edits with `applySiteDefinitionEdits`, and at the end
it runs the final check of the whole draft: the generated schema validator,
`isBaseSiteDefinition` with each language's translated definition, and the
check of each registered section.

The field check did not run that final check. So the field took texts that
the save refuses, for example an email link with no address, an SEO title
over its limit, or a French page address that another page uses in French.
The draft then held the text, and every later save of the draft was refused.

The save also judged each page address against the stored draft, not against
the draft with the batch's other edits. So two pages could not swap
addresses in one save, although the field took both edits.

## Decision

1. **One final check.** The save's final check is one function,
   `passesFinalCheck`. The save calls it, and the field check calls it.
   There is no second copy of the rules.
2. **The shared rule.** A field edit is refused when the definition passed
   the final check before the edit and fails it after. A definition that
   already failed keeps the field's own rules only, so the Owner can still
   change the other fields and repair it.
3. **Each field's own sentence first.** A field with a limit checks it
   itself and says what the limit is. Each limit is a named constant, and
   the schema reads the constant, so the number is written once. Any other
   fault gets "This text cannot be stored in this field."
4. **Rules that compare with the rest of the site are judged on the draft
   with every edit.** A binding can have a `siteRule`. The page address has
   one: another page at the same address in the same language, the blog's
   word, and a language tag. The field runs it on the draft after its edit.
   The save runs it on its draft with every edit of the batch, for the last
   edit of each field and language.
5. **A batch is judged once.** A batch writes its edits with
   `applyEditableSiteFieldStep`, which runs the field's own rules only, and
   then judges the result once: an MCP patch through the save, a design
   preset through `breaksFinalCheck`, and a merge of another tab's save
   through `breaksFinalCheck`. A batch is never judged on each step.
6. **A merge keeps a valid draft.** When a local value no longer fits
   beside another tab's save, the merge puts the local values back one at a
   time with the rule for one edit, in passes, and leaves out the values
   that are still refused. The editor names each value left out, with its
   reason.
7. **Speed.** The final check's result is kept for each definition object,
   the field list is built once for each definition object, and the last
   field edit's outcome is kept. A definition is never changed in place
   after its fields are listed, so these give the same answers as checking
   again.

## Consequences

- The field takes a text exactly when the save takes it, so the draft never
  holds a text that makes every later save fail.
- Two pages can swap addresses in one save.
- A French page address is compared with the French addresses only.
- A save refused for a reason that names no field says "One of these
  changes does not fit the site's rules." A batch of blog post edits only
  keeps the blog sentence.
- Two recovered edits that fit only together can give a recovery conflict,
  because recovery puts edits back one at a time. The value is kept and
  shown in the conflict.
- A value that a merge leaves out goes into no save and no recovery
  record. "Reload latest" ends it, and so does opening another page,
  because that loads the editor again (`leaveEditorFor` in
  `content-editor.tsx`). The sentence quotes the whole value, so the Owner
  can copy it first. This is a known limit. It is accepted because only a
  page or blog post web address can be left out: no other field can pass
  its own rules and still fail the final check because of another field.
  A web address is short, and it cannot be stored beside the other save
  anyway.
- A left-out value is shown at its field while the Owner can see the
  field. Otherwise the status line names it. A field group that holds a
  left-out value stays open, also on a phone. On a phone, a closed panel
  sheet hides the fields, so the status line names the value. The closed
  sheet is hidden with `visibility`, so its fields cannot take the focus
  and a screen reader does not read them. A field that was not on screen
  at the merge does not announce the value when the panel opens later:
  the status line already read it.
- On a phone, the status line is in the Menu sheet. The Owner sees it only
  after opening Menu, and opening the panel closes Menu. A screen reader
  still hears the sentence once. This is true for every editor message on
  a phone, and #550 deals with it.

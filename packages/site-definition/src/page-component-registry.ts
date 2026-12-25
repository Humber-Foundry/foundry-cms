import type {
  PageSection,
  RegisteredPageSection,
  SiteDefinition,
  SitePage,
} from "./index";
import { isBaseSiteDefinition } from "./index";
import { assertRegisteredTranslationsValid } from "./languages";
import { parseSiteHref } from "./site-href";
import { designContract } from "./design-tokens";
import {
  assignRegisteredItemIds,
  projectedItemIdPattern,
  registeredArrayItems,
} from "./site-definition-projection.mjs";
import {
  RICH_TEXT_VERSION,
  richTextDocumentHasVisibleText,
  validateRichTextDocument,
  type RichTextDocument,
} from "./rich-text";

type FieldOptions = Readonly<{
  editable?: boolean;
  /**
   * True for a sentence a person agrees to, such as a newsletter consent
   * sentence. A page language with no translation of it asks for consent in
   * the default language, and the translation warning says so (#303).
   */
  consent?: boolean;
}>;

type TextField = FieldOptions & Readonly<{
  control: "text" | "textarea" | "image" | "url" | "siteHref";
  label: string;
  defaultValue: string;
}>;

type SelectField = FieldOptions & Readonly<{
  control: "select";
  label: string;
  defaultValue: string;
  options: ReadonlyArray<Readonly<{ label: string; value: string }>>;
}>;

type RichTextField = FieldOptions & Readonly<{
  control: "richText";
  label: string;
  defaultValue: RichTextDocument;
}>;

type ObjectField = FieldOptions & Readonly<{
  control: "object";
  label: string;
  defaultValue: Readonly<Record<string, unknown>>;
  fields: Readonly<Record<string, PageComponentField>>;
}>;

type ArrayField = FieldOptions & Readonly<{
  control: "array";
  label: string;
  defaultValue: ReadonlyArray<Readonly<Record<string, unknown>>>;
  fields: Readonly<Record<string, PageComponentField>>;
  minItems?: number;
  maxItems?: number;
}>;

export type PageComponentField =
  | TextField
  | SelectField
  | RichTextField
  | ObjectField
  | ArrayField;

type FieldValue<Field extends PageComponentField> =
  Field extends Readonly<{
    control: "array";
    fields: infer Nested extends Readonly<Record<string, PageComponentField>>;
  }>
    ? ReadonlyArray<Readonly<{
        [Key in keyof Nested]: FieldValue<Nested[Key]>;
      }>>
    : Field extends Readonly<{
        control: "object";
        fields: infer Nested extends Readonly<Record<string, PageComponentField>>;
      }>
      ? Readonly<{
          [Key in keyof Nested]: FieldValue<Nested[Key]>;
        }>
      : Field extends RichTextField
        ? RichTextDocument
        : string;

export type RegisteredPageComponentProps<
  Fields extends Readonly<Record<string, PageComponentField>>,
> = Readonly<{
  [Key in keyof Fields]: FieldValue<Fields[Key]>;
}>;

type ValidatedPageComponentField<Field extends PageComponentField> =
  Field extends Readonly<{
    control: "array";
    fields: infer Nested extends Readonly<Record<string, PageComponentField>>;
  }>
    ? Omit<Field, "fields" | "defaultValue"> & Readonly<{
        fields: ValidatedPageComponentFields<Nested>;
        defaultValue: ReadonlyArray<Readonly<{
          [Key in keyof Nested]: FieldValue<Nested[Key]>;
        }>>;
      }>
    : Field extends Readonly<{
        control: "object";
        fields: infer Nested extends Readonly<Record<string, PageComponentField>>;
      }>
      ? Omit<Field, "fields" | "defaultValue"> & Readonly<{
          fields: ValidatedPageComponentFields<Nested>;
          defaultValue: Readonly<{
            [Key in keyof Nested]: FieldValue<Nested[Key]>;
          }>;
        }>
      : Field;

type ValidatedPageComponentFields<
  Fields extends Readonly<Record<string, PageComponentField>>,
> = Readonly<{
  [Key in keyof Fields]: ValidatedPageComponentField<Fields[Key]>;
}>;

export type PageComponentValidation =
  | Readonly<{ ok: true }>
  | Readonly<{
      ok: false;
      errors: Readonly<Record<string, string>>;
    }>;

/**
 * Where a new section is being scaffolded: the whole draft, and the one page
 * the section is going onto.
 *
 * A default section links to another section of the page it lands on, so it
 * cannot be built from the draft alone. Naming the page here means a caller
 * cannot silently scaffold onto the home page while the owner is editing
 * another one. See ADR-0032.
 */
export type PageSectionContext = Readonly<{
  definition: SiteDefinition;
  page: SitePage;
}>;

export type PageComponentRegistration = Readonly<{
  type: string;
  label: string;
  editableFields: ReadonlyArray<string>;
  fields: Readonly<Record<string, PageComponentField>>;
  createDefault(id: string, context?: PageSectionContext): PageSection;
  validate(section: unknown): PageComponentValidation;
  /**
   * True on a foundation component that the product draws with its own
   * default renderer. An installation that does not register the component
   * gets it with that renderer (ADR-0078).
   */
  hasDefaultRenderer?: true;
}>;

export type PageComponentRegistry = Readonly<{
  components: Readonly<Record<string, PageComponentRegistration>>;
  allowedComponents: ReadonlyArray<string>;
  keyFor(section: PageSection): string;
  createDefault(
    type: string,
    id: string,
    context?: PageSectionContext,
  ): PageSection;
  validate(section: unknown): PageComponentValidation;
}>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function pageComponentKey(value: unknown): string | null {
  if (!isRecord(value) || typeof value.type !== "string") return null;
  return value.type === "registered" && typeof value.component === "string"
    ? value.component
    : value.type;
}

function validateSafeImage(value: string): boolean {
  return (
    /^\/[A-Za-z0-9][A-Za-z0-9._~!$&'()*+,;=:@%/-]*$/u.test(value) ||
    /^https:\/\/[A-Za-z0-9.-]+(?::[0-9]+)?(?:\/[^\s]*)?$/u.test(value)
  );
}

/**
 * Whether the items of this array carry the stable `id` the Site Definition
 * gives every item of an array in registered props (ADR-0052 section 2). An
 * installation does not declare it. A field list that declares its own `id`,
 * as the built-in sections do, keeps its own rule. It is false for a field
 * that is not a list. The visual editor uses this rule to give a new list
 * item its id (#506).
 */
export function hasImplicitItemId(
  field: PageComponentField,
): field is Extract<PageComponentField, Readonly<{ control: "array" }>> {
  return field.control === "array" && !Object.hasOwn(field.fields, "id");
}

/**
 * The shape of one field key: one segment of a field path (ADR-0059). It is
 * the segment shape that the MCP `foundry.content.patch` field path accepts,
 * and it is safe in a published rich-text file name. A key with "." would make
 * a path that also names a field inside an object, and a key with "/" would
 * make a file name that also names a file inside a folder.
 */
const fieldKeyPattern = /^[a-z][A-Za-z0-9_]*$/u;

/** What an installation does to change a stored field key (ADR-0059). */
const fieldKeyRenameSteps =
  "Rename the key in the registration. Rename the stored prop in each page that uses the component. Then save the draft, approve it and publish it.";

/**
 * Throws when a field key, at any depth, does not have the field key shape,
 * or when two keys at one level differ only in letter case. The field list
 * joins the keys with "." to make a field path, and publication turns the
 * path into a rich-text file name. On a file system that ignores letter case,
 * `fooBar` and `foobar` give one file.
 */
function requireFieldPathSegmentKeys(
  type: string,
  fields: Readonly<Record<string, PageComponentField>>,
  parent = "",
  itemsGetId = false,
): void {
  // A list item that does not declare `id` gets one in its stored props
  // (ADR-0052 section 2), so `id` is a key at that level too.
  const keysByLowerCase = new Map<string, string>(
    itemsGetId ? [["id", "id"]] : [],
  );
  for (const [key, field] of Object.entries(fields)) {
    const name = `${parent}${key}`;
    if (!fieldKeyPattern.test(key)) {
      throw new TypeError(
        `page_component_field_key_invalid: component "${type}", key "${name}". A field key starts with a lowercase letter and holds only letters, digits and "_". ${fieldKeyRenameSteps}`,
      );
    }
    const twin = keysByLowerCase.get(key.toLowerCase());
    if (twin !== undefined) {
      throw new TypeError(
        `page_component_field_key_case_twin: component "${type}", keys "${parent}${twin}"${itemsGetId && twin === "id" ? " (the id each list item gets)" : ""} and "${name}". These keys differ only in letter case. This applies to every key, because a key can be part of a published rich-text file name, and a file system that ignores letter case gives the two names one file. ${fieldKeyRenameSteps}`,
      );
    }
    keysByLowerCase.set(key.toLowerCase(), key);
    if (field.control === "object") {
      requireFieldPathSegmentKeys(type, field.fields, `${name}.`);
    } else if (field.control === "array") {
      requireFieldPathSegmentKeys(
        type,
        field.fields,
        `${name}.`,
        hasImplicitItemId(field),
      );
    }
  }
}

/**
 * The first item id that two items of one section share, or `null`. Each
 * item id is part of a field path, so two items with one id would give two
 * texts the same path.
 */
function repeatedItemId(props: Readonly<Record<string, unknown>>): string | null {
  const seen = new Set<string>();
  for (const item of registeredArrayItems(props)) {
    if (typeof item.id !== "string") continue;
    if (seen.has(item.id)) return item.id;
    seen.add(item.id);
  }
  return null;
}

function validateField(
  field: PageComponentField,
  value: unknown,
  path: string,
  errors: Record<string, string>,
  registeredProp = false,
): void {
  if (field.control === "richText") {
    try {
      const document = validateRichTextDocument(value as RichTextDocument);
      if (!richTextDocumentHasVisibleText(document)) {
        errors[path] = "Enter at least one visible character.";
      }
    } catch {
      errors[path] =
        "Provide supported, safe rich text in the versioned Site Definition format.";
    }
    return;
  }
  if (field.control === "object") {
    if (
      !isRecord(value) ||
      Object.keys(value).some((key) => !Object.hasOwn(field.fields, key)) ||
      Object.keys(field.fields).some((key) => !Object.hasOwn(value, key))
    ) {
      errors[path] = "Use only fields registered for this item.";
      return;
    }
    Object.entries(field.fields).forEach(([key, nested]) =>
      validateField(
        nested,
        value[key],
        `${path}.${key}`,
        errors,
        registeredProp,
      ),
    );
    return;
  }
  if (field.control === "array") {
    if (!Array.isArray(value)) {
      errors[path] = "Provide the registered item list.";
      return;
    }
    if (
      (field.minItems !== undefined && value.length < field.minItems) ||
      (field.maxItems !== undefined && value.length > field.maxItems)
    ) {
      errors[path] = "Use the registered number of items.";
      return;
    }
    const itemId = registeredProp && hasImplicitItemId(field);
    value.forEach((item, index) => {
      const itemPath = `${path}.${index}`;
      if (
        !isRecord(item) ||
        Object.keys(item).some(
          (key) =>
            !Object.hasOwn(field.fields, key) && !(itemId && key === "id"),
        ) ||
        Object.keys(field.fields).some((key) => !Object.hasOwn(item, key))
      ) {
        errors[itemPath] = "Use only fields registered for this item.";
        return;
      }
      // In registered props, each item id is one field path segment, also
      // when the list declares its own `id` field (ADR-0059).
      if (
        registeredProp &&
        (typeof item.id !== "string" || !projectedItemIdPattern.test(item.id))
      ) {
        errors[itemPath] =
          'Give this item an id that starts with a lowercase letter and holds only lowercase letters, digits and "_".';
        return;
      }
      Object.entries(field.fields).forEach(([key, itemField]) =>
        validateField(
          itemField,
          item[key],
          `${itemPath}.${key}`,
          errors,
          registeredProp,
        ),
      );
    });
    return;
  }
  if (typeof value !== "string" || value.trim() === "") {
    errors[path] = "Enter at least one visible character.";
    return;
  }
  if (field.control === "image" && !validateSafeImage(value)) {
    errors[path] = "Use a safe site image path or HTTPS image URL.";
  } else if (
    // A "siteHref" field — a hero or call-to-action button's link — accepts
    // every `SiteHref` form `parseSiteHref` recognizes: #anchor, mailto:,
    // page:<id>, page:<id>#<anchor>, and blog. This is the same widened set
    // $defs/href accepts (ADR-0022); whether a `page:` id names a real page
    // is checked separately by `isBaseSiteDefinition`, the same as it is for
    // navigation. A "url" field is a different, narrower control — an
    // installation-registered component's own link, which stays #anchor,
    // mailto:, or an HTTPS address.
    field.control === "siteHref" &&
    parseSiteHref(value).kind === "unrecognized"
  ) {
    errors[path] = "Use a safe page, email, or HTTPS URL.";
  } else if (
    field.control === "url" &&
    !(
      /^#[a-z][a-z0-9_]*$/u.test(value) ||
      /^mailto:[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(value) ||
      /^https:\/\/[A-Za-z0-9.-]+(?::[0-9]+)?(?:\/[^\s]*)?$/u.test(value)
    )
  ) {
    errors[path] = "Use a safe page, email, or HTTPS URL.";
  } else if (
    field.control === "select" &&
    !field.options.some((option) => option.value === value)
  ) {
    errors[path] = "Choose a value registered for this component.";
  }
}

export function createRegisteredPageComponent<
  const Type extends string,
  const Fields extends Readonly<Record<string, PageComponentField>>,
>(input: Readonly<{
  type: Type;
  label: string;
  fields: Fields & ValidatedPageComponentFields<Fields>;
}>): PageComponentRegistration & Readonly<{
  type: Type;
  fields: Fields;
  createDefault(
    id: string,
    context?: PageSectionContext,
  ): RegisteredPageSection & Readonly<{
    component: Type;
    props: RegisteredPageComponentProps<Fields>;
  }>;
}> {
  if (!/^[a-z][A-Za-z0-9]*$/u.test(input.type)) {
    throw new TypeError("page_component_type_invalid");
  }
  requireFieldPathSegmentKeys(input.type, input.fields);
  const editableFields = Object.freeze(
    Object.entries(input.fields)
      .filter(([, field]) => field.editable !== false)
      .map(([key]) => key),
  );
  const registration = {
    ...input,
    editableFields,
    createDefault(id: string) {
      // Each default array item gets its stable id, by the same rule the
      // 1.8.0 projection uses.
      return assignRegisteredItemIds({
        id,
        type: "registered" as const,
        component: input.type,
        props: Object.fromEntries(
          Object.entries(input.fields).map(([key, field]) => [
            key,
            structuredClone(field.defaultValue),
          ]),
        ) as RegisteredPageComponentProps<Fields>,
      });
    },
    validate(section: unknown): PageComponentValidation {
      const errors = Object.create(null) as Record<string, string>;
      const id =
        isRecord(section) && typeof section.id === "string"
          ? section.id
          : "component";
      if (
        !isRecord(section) ||
        section.type !== "registered" ||
        section.component !== input.type ||
        typeof section.id !== "string" ||
        !/^[a-z][a-z0-9_]*$/u.test(section.id) ||
        !isRecord(section.props)
      ) {
        return {
          ok: false,
          errors: { [`${id}.type`]: "This component is not registered for the page slot." },
        };
      }
      const props = section.props as Record<string, unknown>;
      const actual = Object.keys(props);
      const expected = Object.keys(input.fields);
      if (
        actual.some((key) => !expected.includes(key)) ||
        expected.some((key) => !actual.includes(key))
      ) {
        errors[`${id}.props`] = "Use only fields registered by this component.";
      }
      Object.entries(input.fields).forEach(([key, field]) =>
        validateField(field, props[key], `${id}.props.${key}`, errors, true),
      );
      const repeated = repeatedItemId(props);
      if (repeated !== null && errors[`${id}.props`] === undefined) {
        errors[`${id}.props`] =
          `Give each item its own id: ${repeated} is used twice.`;
      }
      return Object.keys(errors).length === 0
        ? { ok: true }
        : { ok: false, errors };
    },
  };
  return Object.freeze(registration) as ReturnType<
    typeof createRegisteredPageComponent<Type, Fields>
  >;
}

export function mergePageComponentFieldEdit(
  field: PageComponentField,
  protectedValue: unknown,
  submittedValue: unknown,
): unknown {
  if (field.editable === false) return structuredClone(protectedValue);
  if (field.control === "object") {
    if (!isRecord(submittedValue)) return structuredClone(submittedValue);
    const protectedRecord = isRecord(protectedValue) ? protectedValue : {};
    return Object.fromEntries(
      Object.entries(field.fields).map(([key, nested]) => [
        key,
        mergePageComponentFieldEdit(
          nested,
          protectedRecord[key] ?? nested.defaultValue,
          submittedValue[key],
        ),
      ]),
    );
  }
  if (field.control === "array") {
    if (!Array.isArray(submittedValue)) return structuredClone(submittedValue);
    const protectedItems = Array.isArray(protectedValue) ? protectedValue : [];
    return submittedValue.map((item, index) => {
      if (!isRecord(item)) return structuredClone(item);
      const protectedItem = isRecord(protectedItems[index])
        ? protectedItems[index]
        : {};
      // A registered item keeps the id it was submitted with, so the item
      // keeps its identity when the owner reorders the list. An item with no
      // id gets one from `assignRegisteredItemIds` before it is stored.
      const itemId =
        hasImplicitItemId(field) && typeof item.id === "string"
          ? { id: item.id }
          : {};
      return {
        ...itemId,
        ...Object.fromEntries(
          Object.entries(field.fields).map(([key, nested]) => [
            key,
            mergePageComponentFieldEdit(
              nested,
              protectedItem[key] ?? nested.defaultValue,
              item[key],
            ),
          ]),
        ),
      };
    });
  }
  return structuredClone(submittedValue);
}

function foundationRegistration(
  type: "hero" | "services" | "proof" | "callToAction",
  label: string,
  fields: Readonly<Record<string, PageComponentField>>,
  createDefault: (id: string, context?: PageSectionContext) => PageSection,
): PageComponentRegistration {
  return Object.freeze({
    type,
    label,
    editableFields: Object.freeze(
      Object.entries(fields)
        .filter(([, field]) => field.editable !== false)
        .map(([key]) => key),
    ),
    fields: Object.freeze({ ...fields }),
    createDefault,
    validate(section) {
      const errors = Object.create(null) as Record<string, string>;
      const id = isRecord(section) && typeof section.id === "string"
        ? section.id
        : "component";
      if (
        !isRecord(section) ||
        section.type !== type ||
        typeof section.id !== "string" ||
        !/^[a-z][a-z0-9_]*$/u.test(section.id)
      ) {
        return {
          ok: false,
          errors: { [`${id}.type`]: "This component is not registered for the page slot." },
        };
      }
      // `hiddenIn` is optional and belongs to every section: the languages
      // the section is hidden in (ADR-0052). `isBaseSiteDefinition` checks it.
      const actual = Object.keys(section).filter((key) => key !== "hiddenIn");
      const expected = ["id", "type", ...Object.keys(fields)];
      if (
        actual.some((key) => !expected.includes(key)) ||
        expected.some((key) => !actual.includes(key))
      ) {
        errors[id] = "Use only fields registered by the Site Definition.";
      }
      Object.entries(fields).forEach(([key, field]) =>
        validateField(field, section[key], `${id}.${key}`, errors),
      );
      return Object.keys(errors).length === 0
        ? { ok: true }
        : { ok: false, errors };
    },
  });
}

function foundationDefault(
  type: "hero" | "services" | "proof" | "callToAction",
  id: string,
  context?: PageSectionContext,
): PageSection {
  // A default section links to a section of the page it is going onto, so the
  // anchor it builds always points at something on that same page.
  const sections = context === undefined ? [] : context.page.sections;
  const linkTo = (preferred?: string) => {
    const target =
      sections.find((section) => section.type === preferred) ?? sections[0];
    return target === undefined ? "mailto:hello@example.com" as const : `#${target.id}` as const;
  };
  if (type === "hero") {
    return {
      id, type, variant: designContract.variants.hero.values[0],
      eyebrow: "Introduce this page", title: "A clear page headline",
      summary: "Explain the page in a short, useful sentence.",
      primaryAction: { id: `${id}_primary`, label: "Primary action", href: linkTo("callToAction") },
      secondaryAction: { id: `${id}_secondary`, label: "Learn more", href: linkTo("services") },
    };
  }
  if (type === "services") {
    return {
      id, type, variant: designContract.variants.services.values[0],
      eyebrow: "Services", title: "What we can make together",
      introduction: "Describe the work available here.",
      items: [{ id: `${id}_item`, number: "01", title: "A service", description: "Explain this service." }],
    };
  }
  if (type === "proof") {
    return {
      id, type, variant: designContract.variants.proof.values[0],
      quote: "Add a principle or a piece of evidence.", attribution: "Source",
      metrics: [{ id: `${id}_metric`, value: "1", label: "Meaningful result" }],
    };
  }
  const existing = sections.find(
    (section) => section.type === "callToAction",
  );
  const contact = context?.definition.site.navigation.find((link) =>
    link.href.startsWith("mailto:"),
  );
  return {
    id, type, variant: designContract.variants.callToAction.values[0],
    eyebrow: "Next step", title: "Invite the reader to act",
    body: { version: RICH_TEXT_VERSION, type: "document", children: [{ type: "paragraph", children: [{ type: "text", text: "Explain what will happen next.", marks: [] }] }] },
    action: {
      id: `${id}_action`,
      label: existing?.type === "callToAction" ? existing.action.label : contact?.label ?? "Continue",
      href: existing?.type === "callToAction" ? existing.action.href : contact?.href ?? linkTo(),
    },
  };
}

const linkFields = {
  id: { control: "text", label: "Stable identifier", defaultValue: "action", editable: false },
  label: { control: "text", label: "Label", defaultValue: "Continue", editable: false },
  href: { control: "siteHref", label: "Destination", defaultValue: "mailto:hello@example.com", editable: false },
} as const;

/**
 * The contact form block.
 *
 * It is a foundation component, so every installation has a way to put a
 * working form on a page. The owner writes the heading, the sentence under it
 * and the button label. The fields themselves are fixed, because they are the
 * fields of the public form the installation declares, and the Messages inbox
 * reads them by their registered roles.
 *
 * `formId` names that declared form. It is not editable: pointing a block at a
 * form the site does not declare would send every message into nothing. It
 * uses the stable `registered` envelope, so no installation has to change the
 * Site Definition schema to get this block. See ADR-0044.
 */
export const contactFormComponent = createRegisteredPageComponent({
  type: "contactForm",
  label: "Contact form",
  fields: {
    formId: {
      control: "text",
      label: "Form",
      defaultValue: "contact",
      editable: false,
    },
    title: {
      control: "text",
      label: "Heading",
      defaultValue: "Send a message",
    },
    body: {
      control: "textarea",
      label: "Sentence under the heading",
      defaultValue:
        "Tell us what you need. Leave your email address and we will write back.",
    },
    actionLabel: {
      control: "text",
      label: "Button label",
      defaultValue: "Send message",
    },
  },
});

/**
 * The first words of a new Recent posts section, in the site's default
 * language. Any other language starts with the English words, as the product
 * strings do. The headings are the same words as the product's "Latest posts"
 * list on the home page.
 */
const recentPostsWords: Readonly<Record<string, Readonly<{ heading: string; linkLabel: string }>>> = {
  en: { heading: "Latest posts", linkLabel: "All posts" },
  fr: { heading: "Derniers articles", linkLabel: "Tous les articles" },
};

const recentPostsRegistration = createRegisteredPageComponent({
  type: "recentPosts",
  label: "Recent posts",
  fields: {
    heading: { control: "text", label: "Heading", defaultValue: recentPostsWords.en!.heading },
    count: {
      control: "select",
      label: "Number of posts",
      defaultValue: "3",
      options: ["1", "2", "3", "4", "5", "6"].map((value) => ({ label: value, value })),
    },
    linkLabel: { control: "text", label: "Link text", defaultValue: recentPostsWords.en!.linkLabel },
  },
});

/**
 * The newest public posts of the site, with a link to the blog list (#272).
 * The product draws it (`components/recent-posts.tsx`).
 */
export const recentPostsComponent = Object.freeze({
  ...recentPostsRegistration,
  hasDefaultRenderer: true as const,
  createDefault(id: string, context?: PageSectionContext) {
    // The registration's own default is a registered section with fixed words.
    const section = recentPostsRegistration.createDefault(id) as RegisteredPageSection;
    const language = context?.definition.site.languages.default.split("-")[0] ?? "en";
    return { ...section, props: { ...section.props, ...(recentPostsWords[language] ?? recentPostsWords.en) } };
  },
});

/** True when the section is a Recent posts section. */
export function isRecentPostsSection(section: PageSection): section is RegisteredPageSection {
  return section.type === "registered" && section.component === recentPostsComponent.type;
}

const foundationComponents = {
  hero: foundationRegistration("hero", "Hero", {
    variant: { control: "select", label: "Variant", defaultValue: designContract.variants.hero.values[0], options: designContract.variants.hero.values.map((value) => ({ label: value, value })), editable: false },
    eyebrow: { control: "text", label: "Eyebrow", defaultValue: "Introduce this page" },
    title: { control: "text", label: "Title", defaultValue: "A clear page headline" },
    summary: { control: "textarea", label: "Summary", defaultValue: "Explain the page in a short, useful sentence." },
    primaryAction: { control: "object", label: "Primary action", fields: linkFields, defaultValue: { id: "primary", label: "Primary action", href: "mailto:hello@example.com" }, editable: false },
    secondaryAction: { control: "object", label: "Secondary action", fields: linkFields, defaultValue: { id: "secondary", label: "Learn more", href: "mailto:hello@example.com" }, editable: false },
  }, (id, definition) => foundationDefault("hero", id, definition)),
  services: foundationRegistration("services", "Services", {
    variant: { control: "select", label: "Variant", defaultValue: designContract.variants.services.values[0], options: designContract.variants.services.values.map((value) => ({ label: value, value })), editable: false },
    eyebrow: { control: "text", label: "Eyebrow", defaultValue: "Services" },
    title: { control: "text", label: "Title", defaultValue: "What we can make together" },
    introduction: { control: "textarea", label: "Introduction", defaultValue: "Describe the work available here." },
    items: { control: "array", label: "Services", fields: {
      id: { control: "text", label: "Stable identifier", defaultValue: "item", editable: false },
      number: { control: "text", label: "Number", defaultValue: "01", editable: false },
      title: { control: "text", label: "Title", defaultValue: "A service", editable: false },
      description: { control: "textarea", label: "Description", defaultValue: "Explain this service.", editable: false },
    }, defaultValue: [{ id: "service", number: "01", title: "A service", description: "Explain this service." }], editable: false },
  }, (id, definition) => foundationDefault("services", id, definition)),
  proof: foundationRegistration("proof", "Proof", {
    variant: { control: "select", label: "Variant", defaultValue: designContract.variants.proof.values[0], options: designContract.variants.proof.values.map((value) => ({ label: value, value })), editable: false },
    quote: { control: "textarea", label: "Quote", defaultValue: "Add a principle or a piece of evidence." },
    attribution: { control: "text", label: "Attribution", defaultValue: "Source" },
    metrics: { control: "array", label: "Metrics", fields: {
      id: { control: "text", label: "Stable identifier", defaultValue: "metric", editable: false },
      value: { control: "text", label: "Value", defaultValue: "1", editable: false },
      label: { control: "text", label: "Label", defaultValue: "Meaningful result", editable: false },
    }, defaultValue: [{ id: "metric", value: "1", label: "Meaningful result" }], editable: false },
  }, (id, definition) => foundationDefault("proof", id, definition)),
  callToAction: foundationRegistration("callToAction", "Call to action", {
    variant: { control: "select", label: "Variant", defaultValue: designContract.variants.callToAction.values[0], options: designContract.variants.callToAction.values.map((value) => ({ label: value, value })), editable: false },
    eyebrow: { control: "text", label: "Eyebrow", defaultValue: "Next step" },
    title: { control: "text", label: "Title", defaultValue: "Invite the reader to act" },
    body: { control: "richText", label: "Body", defaultValue: { version: RICH_TEXT_VERSION, type: "document", children: [{ type: "paragraph", children: [{ type: "text", text: "Explain what will happen next.", marks: [] }] }] } },
    action: { control: "object", label: "Action", fields: linkFields, defaultValue: { id: "action", label: "Continue", href: "mailto:hello@example.com" }, editable: false },
  }, (id, definition) => foundationDefault("callToAction", id, definition)),
  contactForm: contactFormComponent,
  recentPosts: recentPostsComponent,
};

function registryFromComponents(
  components: Readonly<Record<string, PageComponentRegistration>>,
): PageComponentRegistry {
  // A registration made by hand does not pass through
  // `createRegisteredPageComponent`, so its keys are checked here too.
  for (const registration of Object.values(components)) {
    requireFieldPathSegmentKeys(registration.type, registration.fields);
  }
  const frozen = Object.freeze({ ...components });
  return Object.freeze({
    components: frozen,
    allowedComponents: Object.freeze(Object.keys(frozen)),
    keyFor(section: PageSection) {
      return section.type === "registered" ? section.component : section.type;
    },
    createDefault(type: string, id: string, context?: PageSectionContext) {
      const registration = frozen[type];
      if (registration === undefined) throw new TypeError("page_component_unregistered");
      return registration.createDefault(id, context);
    },
    validate(section: unknown) {
      const key = pageComponentKey(section);
      const registration = key === null ? undefined : frozen[key];
      return registration === undefined
        ? { ok: false, errors: { component: "This component is not registered for the page slot." } }
        : registration.validate(section);
    },
  });
}

export const foundationPageComponentRegistry = registryFromComponents(
  foundationComponents,
);

export function createPageComponentRegistry(
  foundation: PageComponentRegistry,
  additions: ReadonlyArray<PageComponentRegistration>,
): PageComponentRegistry {
  const components = { ...foundation.components };
  for (const registration of additions) {
    if (Object.hasOwn(components, registration.type)) {
      throw new TypeError("page_component_type_duplicate");
    }
    components[registration.type] = registration;
  }
  return registryFromComponents(components);
}

export function createPageComponentRegistryFromRegistrations(
  registrations: ReadonlyArray<PageComponentRegistration>,
): PageComponentRegistry {
  const components: Record<string, PageComponentRegistration> = {};
  for (const registration of registrations) {
    if (Object.hasOwn(components, registration.type)) {
      throw new TypeError("page_component_type_duplicate");
    }
    components[registration.type] = registration;
  }
  // A foundation component with a default renderer is added when the
  // installation does not register it. Its own registration wins (ADR-0078).
  for (const registration of Object.values(foundationComponents)) {
    if ("hasDefaultRenderer" in registration && !Object.hasOwn(components, registration.type)) {
      components[registration.type] = registration;
    }
  }
  return registryFromComponents(components);
}

export function isSiteDefinitionWithPageComponents(
  value: unknown,
  registry: PageComponentRegistry = foundationPageComponentRegistry,
): value is SiteDefinition {
  if (
    !isBaseSiteDefinition(value) ||
    !value.pages.every((page) =>
      page.sections.every((section) => registry.validate(section).ok),
    )
  ) {
    return false;
  }
  try {
    assertRegisteredTranslationsValid(value, registry);
    return true;
  } catch {
    return false;
  }
}

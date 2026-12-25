import {
  contactFormComponent,
  createPageComponentRegistryFromRegistrations,
  createRegisteredPageComponent,
  editorSectionId,
  foundationPageComponentRegistry,
  mediaAssetIdFromPublishedPath,
  resolveMediaImageSrc,
  type PageComponentField,
  type PageComponentRegistration,
  type PageComponentRegistry,
  type PageSection,
  type RegisteredPageComponentProps,
  type RegisteredPageSection,
  type SiteDefinition,
} from "@humber-foundry/site-definition";
import type { ComponentProps, ReactNode } from "react";
import {
  renderCallToActionPageComponent,
  renderHeroPageComponent,
  renderProofPageComponent,
  renderServicesPageComponent,
  propLanguage,
  propText,
  sectionOccurrence,
  type InlineImageRenderer,
  type PageComponentRenderContext,
  type PageComponentRenderer,
} from "./page-component-renderers";
import { sectionAnchor } from "@/src/section-anchor";
import { clientLanguageProp, type ProductStrings } from "@/src/product-strings";
import { pageProductStringMarks } from "@/src/public-language";
import { AttentionNotes } from "../components/attention-notes";
import { photoSizes, SitePhoto } from "../components/site-photo";
import { ContactForm } from "../components/contact-form";
import { NewsletterSignupForm } from "../components/newsletter-signup-form";

export const imageCopyStoryComponent = createRegisteredPageComponent({
  type: "imageCopyStory",
  label: "Image and copy story",
  fields: {
    eyebrow: { control: "text", label: "Eyebrow", defaultValue: "A shared practice" },
    title: { control: "text", label: "Title", defaultValue: "Make room for a better question" },
    body: { control: "textarea", label: "Story", defaultValue: "Begin with curiosity, listen closely, and make the next step together." },
    imageSrc: { control: "image", label: "Image", defaultValue: "/foundry-workshop.svg" },
    imageAlt: { control: "text", label: "Image description", defaultValue: "People sharing ideas around a workshop table" },
    imagePosition: {
      control: "select",
      label: "Image position",
      defaultValue: "start",
      options: [
        { label: "Start", value: "start" },
        { label: "End", value: "end" },
      ],
    },
  },
});

export const photoBandComponent = createRegisteredPageComponent({
  type: "photoBand",
  label: "Full-width image",
  fields: {
    imageSrc: { control: "image", label: "Image", defaultValue: "/foundry-gathering.svg" },
    imageAlt: { control: "text", label: "Image description", defaultValue: "A bright gathering space ready for a group" },
    caption: { control: "text", label: "Caption", defaultValue: "A place to notice what becomes possible together." },
  },
});

export const connectorCardsComponent = createRegisteredPageComponent({
  type: "connectorCards",
  label: "Connector cards",
  fields: {
    eyebrow: { control: "text", label: "Eyebrow", defaultValue: "Connectors" },
    title: { control: "text", label: "Title", defaultValue: "Bring the right people into the room" },
    introduction: { control: "textarea", label: "Introduction", defaultValue: "Good work grows through generous relationships and clear invitations." },
    cards: {
      control: "array",
      label: "Cards",
      minItems: 1,
      maxItems: 6,
      fields: {
        title: { control: "text", label: "Title", defaultValue: "A thoughtful connection" },
        body: { control: "textarea", label: "Body", defaultValue: "Name who should meet and why the conversation matters." },
      },
      defaultValue: [
        { title: "Ideas to people", body: "Find the collaborators who can move an idea into useful action." },
        { title: "People to purpose", body: "Create the conditions for a group to work with trust and direction." },
        { title: "Purpose to practice", body: "Turn shared intent into habits that can last beyond one gathering." },
      ],
    },
  },
});

export const invitationNewsletterComponent = createRegisteredPageComponent({
  type: "invitationNewsletter",
  label: "Invitation and newsletter",
  fields: {
    eyebrow: { control: "text", label: "Eyebrow", defaultValue: "An invitation" },
    title: { control: "text", label: "Title", defaultValue: "Stay close to the useful questions" },
    body: { control: "textarea", label: "Body", defaultValue: "Occasional notes about gathering people, making change, and finding clarity in the middle." },
    actionLabel: { control: "text", label: "Action label", defaultValue: "Join the list" },
    actionHref: { control: "url", label: "Action URL", defaultValue: "mailto:hello@example.com" },
    note: { control: "text", label: "Privacy note", defaultValue: "A thoughtful note now and then. Unsubscribe anytime." },
  },
});

/**
 * The newsletter signup block a site owner can put on any page.
 *
 * The owner writes the words. The address field, the automated-traffic check
 * and the confirmation step are fixed, because they are what makes the signup
 * lawful. `consentNote` is the sentence the person agrees to, and it is stored
 * with their consent record, so changing it is a real change.
 */
export const newsletterSignupComponent = createRegisteredPageComponent({
  type: "newsletterSignup",
  label: "Newsletter signup",
  fields: {
    title: {
      control: "text",
      label: "Title",
      defaultValue: "Get the newsletter",
    },
    body: {
      control: "textarea",
      label: "Body",
      defaultValue:
        "A short note every month or so about the work and what we learned from it.",
    },
    actionLabel: {
      control: "text",
      label: "Button label",
      defaultValue: "Sign up",
    },
    consentNote: {
      control: "text",
      label: "Consent sentence",
      // A page language with no translation of this sentence asks for consent
      // in the default language. The translation warning says so (#303).
      consent: true,
      defaultValue:
        "We send you the newsletter and nothing else. Unsubscribe from any message.",
    },
  },
});

const text = (label: string, defaultValue: string) =>
  ({ control: "text", label, defaultValue }) as const;
const textarea = (label: string, defaultValue: string) =>
  ({ control: "textarea", label, defaultValue }) as const;
const image = (label: string, defaultValue: string) =>
  ({ control: "image", label, defaultValue }) as const;

/**
 * A story section with movable "attention notes" — sticky-note text a visitor
 * can drag around, or nudge with the arrow keys. It carries the editor's
 * in-place text editing so each sentence is edited where it stands.
 */
export const attentionStoryComponent = createRegisteredPageComponent({
  type: "attentionStory",
  label: "Attention story",
  fields: {
    title: text("Title", "How it works"),
    introduction: textarea("Introduction", "People call it many things. Accurate, but incomplete."),
    statementBefore: text("Statement before highlight", "What it comes down to is "),
    statementHighlight: text("Highlighted statement", "paying attention"),
    body: textarea("Body", "To what is said, and to what sits just beneath the surface — the patterns and quiet signals that show where a group is stuck, and where movement is possible."),
    attentionLabel: text("Notes heading", "Worth paying attention to:"),
    attentionHint: text("Notes invitation", "go on — move them around"),
    notes: {
      control: "array",
      label: "Attention notes",
      minItems: 1,
      maxItems: 8,
      fields: {
        body: textarea("Note", "the space between people"),
        // The three papers follow the site's own colours, so they are named by
        // position rather than by a colour word that would go out of date the
        // moment the owner chooses another look. The stored values are left
        // alone, because they are already in published sites.
        tone: {
          control: "select",
          label: "Note paper",
          defaultValue: "green",
          options: [
            { label: "First paper", value: "green" },
            { label: "Second paper", value: "periwinkle" },
            { label: "Third paper", value: "yellow" },
          ],
        },
      },
      defaultValue: [
        { body: "the space between people", tone: "green" },
        { body: "the words we use, and how they open or close connection", tone: "periwinkle" },
        { body: "small shifts in understanding as people think out loud", tone: "yellow" },
        { body: "what happens just before a group arrives, and what lingers after", tone: "green" },
      ],
    },
    quote: text("Pull quote", "That is not accidental. It is the work."),
    imageSrc: image("Image", "/foundry-workshop.svg"),
    imageAlt: textarea("Image description", "A presenter writing on a whiteboard while a group looks on."),
  },
});

export type InstalledPageComponentRegistration = PageComponentRegistration &
  Readonly<{
    renderer: PageComponentRenderer;
    /**
     * True when the renderer marks each of its own texts that shows
     * default-language text, with `propText` or `propLanguage` from
     * `./page-component-renderers`. The public site then never wraps the
     * section. See `foundry/README.md` and ADR-0061.
     */
    marksDefaultText?: boolean;
  }>;

export type InstalledPageComponentRegistry = Omit<
  PageComponentRegistry,
  "components"
> & Readonly<{
  components: Readonly<Record<string, InstalledPageComponentRegistration>>;
}>;

/**
 * True when the section draws a photo on the page:
 * - a hero or services section with its media occurrence;
 * - a call to action whose body holds an image;
 * - a registered section with a field that has the `image` control.
 */
export function sectionDrawsPhoto(
  section: PageSection,
  definition: SiteDefinition,
): boolean {
  switch (section.type) {
    case "hero":
    case "services":
      return sectionOccurrence(section, definition) !== null;
    case "callToAction":
      return section.body.children.some((block) => block.type === "image");
    case "registered": {
      const registration =
        installedPageComponentRegistry.components[section.component];
      return Object.values(registration?.fields ?? {}).some(
        (field) => field.control === "image",
      );
    }
    case "proof":
      return false;
  }
}

function installPageComponent(
  registration: PageComponentRegistration,
  renderer: PageComponentRenderer,
  options: Readonly<{ marksDefaultText?: boolean }> = {},
): InstalledPageComponentRegistration {
  return Object.freeze({ ...registration, renderer, ...options });
}

function registeredProps<
  const Fields extends Readonly<Record<string, PageComponentField>>,
>(
  registration: PageComponentRegistration & Readonly<{ fields: Fields }>,
  section: PageSection,
): RegisteredPageComponentProps<Fields> {
  if (section.type !== "registered") {
    throw new TypeError("registered_page_component_required");
  }
  const validation = registration.validate(section);
  if (!validation.ok) throw new TypeError("page_component_invalid");
  return section.props as RegisteredPageComponentProps<Fields>;
}

/**
 * The `textLanguages` prop of a public form: the language of each named
 * owner text that shows default-language text (ADR-0061). It is `{}` when
 * there is none, so the form's page data on every other page stays the same.
 */
function formTextLanguages<Key extends string>(
  context: PageComponentRenderContext,
  keys: ReadonlyArray<Key>,
): { textLanguages?: Partial<Record<Key, string>> } {
  const found: Partial<Record<Key, string>> = {};
  for (const key of keys) {
    const lang = propLanguage(context, key);
    if (lang !== undefined) found[key] = lang;
  }
  return propUnlessEmpty("textLanguages", found);
}

/**
 * The `stringLanguages` prop of a public form: the language of each product
 * string that is not in the page language (`pageProductStringMarks`). It is
 * `{}` when there is none, so the form's page data on every other page stays
 * the same (ADR-0061).
 */
function formStringLanguages<Group extends "contactForm" | "newsletterSignup">(
  context: PageComponentRenderContext,
  group: Group,
): { stringLanguages?: Partial<Record<keyof ProductStrings[Group], string>> } {
  return propUnlessEmpty("stringLanguages", pageProductStringMarks(context.publicLanguage, group));
}

/**
 * The prop `name` with the value `languages`, or no prop when `languages`
 * is empty. A form prop that is left out adds nothing to the page data.
 */
function propUnlessEmpty<Name extends string, Languages extends object>(
  name: Name,
  languages: Languages,
): Partial<Record<Name, Languages>> {
  return Object.keys(languages).length === 0
    ? {}
    : ({ [name]: languages } as Record<Name, Languages>);
}

function Highlight({ children }: { children: ReactNode }) {
  return <span className="marker-highlight">{children}</span>;
}

/**
 * The renderer's bridge to in-place editing. When the editor supplies an
 * inline-text renderer (the section is selected in the canvas), each wrapped
 * string renders editable where it stands; everywhere else it renders as the
 * plain string it always was, marked with the default language when it shows
 * default-language text. Labels and multiline behaviour come from the
 * component's own field registration.
 */
function inlineTextFor(
  context: PageComponentRenderContext,
  registration: Readonly<{ fields: Readonly<Record<string, PageComponentField>> }>,
) {
  const { inlineText } = context;
  return (path: string, value: string): ReactNode => {
    // On the public site, a text that shows default-language text is marked
    // with that language (ADR-0061).
    if (inlineText === undefined) return propText(context, path, value);
    const [head, , itemKey] = path.split(".");
    const field = registration.fields[head!];
    const resolved =
      field !== undefined && field.control === "array" && itemKey !== undefined
        ? field.fields[itemKey]
        : field;
    return inlineText(path, value, {
      multiline: resolved?.control === "textarea",
      label: resolved?.label ?? head!,
    });
  };
}

/**
 * Draws one text that is not edited in place. In the editor, a text with no
 * translation in the language shown is dimmed with its "needs French" mark
 * (#341). Everywhere else the text is the plain string it always was, so the
 * public page does not change. `path` names a list item by its position, as
 * the editor's in-place text does.
 */
function missingTranslationTextFor(context: PageComponentRenderContext) {
  const { missingTranslationText } = context;
  return (path: string, value: string): ReactNode =>
    missingTranslationText === undefined ? value : missingTranslationText(path, value);
}

/**
 * The `canvasText` prop of a public form: each owner text as the editor
 * canvas draws it, with its mark when it has no translation (#341). It is
 * `{}` outside the editor, so the form's page data stays the same.
 */
function formCanvasText<Key extends string>(
  context: PageComponentRenderContext,
  props: Readonly<Record<Key, string>>,
  keys: ReadonlyArray<Key>,
): { canvasText?: Partial<Record<Key, ReactNode>> } {
  const { missingTranslationText } = context;
  const drawn: Partial<Record<Key, ReactNode>> = {};
  if (missingTranslationText !== undefined) {
    for (const key of keys) drawn[key] = missingTranslationText(key, props[key]);
  }
  return propUnlessEmpty("canvasText", drawn);
}

/** The owner texts each public form shows, in one list per form. */
const contactFormTexts = ["title", "body", "actionLabel"] as const;
const newsletterSignupTexts = ["title", "body", "actionLabel", "consentNote"] as const;

/**
 * The renderer's bridge to in-place image editing. When the editor supplies an
 * inline-image renderer (the section is selected in the canvas), the photo
 * renders with a "Change photo" control on the image itself; everywhere else it
 * renders as the plain `<img>` it always was.
 */
function imageFor(
  inlineImage: InlineImageRenderer | undefined,
  path: string,
  image: ComponentProps<typeof SitePhoto>,
): ReactNode {
  if (inlineImage !== undefined) {
    return inlineImage(
      path,
      resolveMediaImageSrc(image.src, image.delivery, image.accessToken),
      { alt: image.alt },
    );
  }
  return <SitePhoto {...image} />;
}

/**
 * The image fields each registered renderer edits in place on the canvas. The
 * editor hides these from the side panel so a photo has exactly one place it is
 * changed — the image itself — and the panel never shows a second, colliding
 * photo control.
 */
export const inlineEditedImageFields: Readonly<Record<string, ReadonlySet<string>>> = {
  imageCopyStory: new Set(["imageSrc"]),
  photoBand: new Set(["imageSrc"]),
  attentionStory: new Set(["imageSrc"]),
};

/**
 * The fields each registered renderer edits in place. The editor hides these
 * from the side panel so every piece of text has exactly one editing surface;
 * array fields stay in the panel because items are added and removed there.
 */
export const inlineEditedTextFields: Readonly<Record<string, ReadonlySet<string>>> = {
  hero: new Set(["eyebrow", "title", "summary"]),
  services: new Set(["eyebrow", "title", "introduction"]),
  callToAction: new Set(["eyebrow", "title"]),
  attentionStory: new Set([
    "title", "introduction", "statementBefore", "statementHighlight", "body",
    "attentionLabel", "attentionHint", "quote",
  ]),
};

const installedRegistrations = Object.freeze([
  installPageComponent(
    foundationPageComponentRegistry.components.hero!,
    renderHeroPageComponent,
  ),
  installPageComponent(
    foundationPageComponentRegistry.components.services!,
    renderServicesPageComponent,
  ),
  installPageComponent(
    foundationPageComponentRegistry.components.proof!,
    renderProofPageComponent,
  ),
  installPageComponent(
    foundationPageComponentRegistry.components.callToAction!,
    renderCallToActionPageComponent,
  ),
  /**
   * The contact form block. The words come from the section; the fields, the
   * automated-traffic check and the send belong to the form component, because
   * they are what makes a message safe to save.
   *
   * On an editing surface the form is drawn but sends nothing, so the owner
   * can see the block while they arrange the page without filling their own
   * inbox. See ADR-0044.
   */
  installPageComponent(contactFormComponent, (context) => {
    const { section, editingSurface, language } = context;
    const props = registeredProps(contactFormComponent, section);
    return (
      <section
        className="contact-form-section"
        id={sectionAnchor(section)}
        aria-labelledby={`${section.id}_title`}
      >
        <ContactForm
          formId={props.formId}
          title={props.title}
          body={props.body}
          actionLabel={props.actionLabel}
          titleId={`${section.id}_title`}
          previewOnly={editingSurface === true}
          {...clientLanguageProp(language)}
          {...formTextLanguages(context, contactFormTexts)}
          {...formStringLanguages(context, "contactForm")}
          {...formCanvasText(context, props, contactFormTexts)}
        />
      </section>
    );
  }, { marksDefaultText: true }),
  installPageComponent(imageCopyStoryComponent, (context) => {
    const { section, mediaDelivery = "published", mediaAccessToken, inlineImage, photoLoading } = context;
    const props = registeredProps(imageCopyStoryComponent, section);
    const drawText = missingTranslationTextFor(context);
    return (
      <section
        className="story-section"
        data-image-position={props.imagePosition}
        id={section.id}
        aria-labelledby={`${section.id}_title`}
      >
        <figure>
          {imageFor(inlineImage, "imageSrc", {
            src: props.imageSrc,
            alt: props.imageAlt,
            delivery: mediaDelivery,
            accessToken: mediaAccessToken,
            sizes: photoSizes.halfColumn,
            loading: photoLoading,
          })}
        </figure>
        <div className="story-copy">
          <p className="handwritten-label">{drawText("eyebrow", props.eyebrow)}</p>
          <h2 id={`${section.id}_title`}>{drawText("title", props.title)}</h2>
          <p>{drawText("body", props.body)}</p>
        </div>
      </section>
    );
  }),
  installPageComponent(photoBandComponent, (context) => {
    const { section, mediaDelivery = "published", mediaAccessToken, inlineImage, photoLoading } = context;
    const props = registeredProps(photoBandComponent, section);
    const drawText = missingTranslationTextFor(context);
    return (
      <figure className="photo-band" id={section.id}>
        {imageFor(inlineImage, "imageSrc", {
          src: props.imageSrc,
          alt: props.imageAlt,
          delivery: mediaDelivery,
          accessToken: mediaAccessToken,
          sizes: "100vw",
          loading: photoLoading,
        })}
        <figcaption>{drawText("caption", props.caption)}</figcaption>
      </figure>
    );
  }),
  installPageComponent(connectorCardsComponent, (context) => {
    const { section } = context;
    const props = registeredProps(connectorCardsComponent, section);
    const drawText = missingTranslationTextFor(context);
    const cards = props.cards;
    return (
      <section className="connector-section" id={section.id} aria-labelledby={`${section.id}_title`}>
        <div className="connector-heading">
          <p className="handwritten-label">{drawText("eyebrow", props.eyebrow)}</p>
          <h2 id={`${section.id}_title`}>{drawText("title", props.title)}</h2>
          <p>{drawText("introduction", props.introduction)}</p>
        </div>
        <ul className="connector-grid">
          {cards.map((card, index) => (
            <li key={`${card.title}-${index}`}>
              <span aria-hidden="true">{String(index + 1).padStart(2, "0")}</span>
              <h3>{drawText(`cards.${index}.title`, card.title)}</h3>
              <p>{drawText(`cards.${index}.body`, card.body)}</p>
            </li>
          ))}
        </ul>
      </section>
    );
  }),
  installPageComponent(invitationNewsletterComponent, (context) => {
    const { section } = context;
    const props = registeredProps(invitationNewsletterComponent, section);
    const drawText = missingTranslationTextFor(context);
    return (
      <section className="invitation-section" id={section.id} aria-labelledby={`${section.id}_title`}>
        <p className="handwritten-label">{drawText("eyebrow", props.eyebrow)}</p>
        <h2 id={`${section.id}_title`}>{drawText("title", props.title)}</h2>
        <p>{drawText("body", props.body)}</p>
        <a className="invitation-action" href={props.actionHref}>
          {drawText("actionLabel", props.actionLabel)}
        </a>
        <small>{drawText("note", props.note)}</small>
      </section>
    );
  }),
  installPageComponent(newsletterSignupComponent, (context) => {
    const { section, editingSurface, language } = context;
    const props = registeredProps(newsletterSignupComponent, section);
    return (
      <section
        className="newsletter-section"
        id={section.id}
        aria-labelledby={`${section.id}_title`}
      >
        <NewsletterSignupForm
          title={props.title}
          body={props.body}
          actionLabel={props.actionLabel}
          consentNote={props.consentNote}
          titleId={`${section.id}_title`}
          block={section.id}
          previewOnly={editingSurface === true}
          {...clientLanguageProp(language)}
          {...formTextLanguages(context, newsletterSignupTexts)}
          {...formStringLanguages(context, "newsletterSignup")}
          {...formCanvasText(context, props, newsletterSignupTexts)}
        />
      </section>
    );
  }, { marksDefaultText: true }),
  installPageComponent(attentionStoryComponent, (context) => {
    const { section, inlineImage, mediaDelivery = "published", mediaAccessToken, photoLoading } = context;
    const props = registeredProps(attentionStoryComponent, section);
    const t = inlineTextFor(context, attentionStoryComponent);
    const drawText = missingTranslationTextFor(context);
    return (
      <section className="lh-section" id={section.id} aria-labelledby={`${section.id}_title`}>
        <div className="lh-contained">
          <div className="lh-story-grid lh-story-grid-wide">
            <div>
              <h2 id={`${section.id}_title`}>{t("title", props.title)}</h2>
              <p>{t("introduction", props.introduction)}</p>
              <p className="lh-big-line">
                {t("statementBefore", props.statementBefore)}
                <Highlight>{t("statementHighlight", props.statementHighlight)}</Highlight>.
              </p>
              <p>{t("body", props.body)}</p>
            </div>
            <figure className="lh-bare-photo">
              {imageFor(inlineImage, "imageSrc", {
                src: props.imageSrc,
                alt: props.imageAlt,
                delivery: mediaDelivery,
                accessToken: mediaAccessToken,
                sizes: photoSizes.halfColumn,
                loading: photoLoading,
                lang: propLanguage(context, "imageAlt"),
                // The size of the bundled default photo. A gallery photo gets
                // its own size from the static copy step.
                ...(mediaAssetIdFromPublishedPath(props.imageSrc) === null
                  ? { width: 1067, height: 1600 }
                  : {}),
              })}
            </figure>
          </div>
          <AttentionNotes
            label={t("attentionLabel", props.attentionLabel)}
            hint={t("attentionHint", props.attentionHint)}
            notes={props.notes.map((note, index) => {
              // Every stored list item has an id (ADR-0056 section 2). The
              // prop type does not name it, because the registry adds it.
              const { id } = note as typeof note & Readonly<{ id?: string }>;
              const lang =
                id === undefined ? undefined : propLanguage(context, `notes.${id}.body`);
              const withLang = lang === undefined ? note : { ...note, lang };
              // The language mark names the note by its id. The canvas
              // names it by its position, as in-place text does. The canvas
              // text is set only in the editor, so the page data of the
              // public page stays the same.
              return context.missingTranslationText === undefined
                ? withLang
                : { ...withLang, canvasText: drawText(`notes.${index}.body`, note.body) };
            })}
          />
          <blockquote>{t("quote", props.quote)}</blockquote>
        </div>
      </section>
    );
  }, { marksDefaultText: true }),
]);

export const installedPageComponentRegistry =
  createPageComponentRegistryFromRegistrations(
    installedRegistrations,
  ) as InstalledPageComponentRegistry;

/**
 * The props of a new list item: the default value of each field the item
 * declares, and inside an object field, the default value of each of its
 * fields. Each call gives new objects.
 */
function newItemProps(
  fields: Readonly<Record<string, PageComponentField>>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(fields).map(([key, nested]) => [
      key,
      nested.control === "object"
        ? newItemProps(nested.fields)
        : structuredClone(nested.defaultValue),
    ]),
  );
}

/**
 * The name of a list item as the side panel shows it: its title, else its
 * label, else its body. With none of them, the item has no name, and the side
 * panel shows the list's label. A recovery row names the items of a list the
 * same way (#576).
 */
export function listItemName(item: unknown): string | undefined {
  const { title, label, body } = (
    typeof item === "object" && item !== null ? item : {}
  ) as Record<string, unknown>;
  return [title, label, body].find((candidate) => typeof candidate === "string") as
    | string
    | undefined;
}

export function createPuckField(field: PageComponentField): Record<string, unknown> {
  if (field.editable === false) {
    return { type: "custom", visible: false, render: () => null };
  }
  if (field.control === "object") {
    return {
      type: "object",
      label: field.label,
      objectFields: Object.fromEntries(
        Object.entries(field.fields).map(([key, nested]) => [key, createPuckField(nested)]),
      ),
    };
  }
  if (field.control === "array") {
    return {
      type: "array",
      label: field.label,
      min: field.minItems,
      max: field.maxItems,
      arrayFields: Object.fromEntries(
        Object.entries(field.fields).map(([key, nested]) => [key, createPuckField(nested)]),
      ),
      // A new item starts with example text, as a new section does. An
      // item with an empty field would make every change on the page fail
      // its check (#506). Puck calls this for each new item, so two items
      // never share one object. The save gives the item its id.
      defaultItemProps: () => newItemProps(field.fields),
      getItemSummary: (item: Record<string, unknown>) => listItemName(item) ?? field.label,
    };
  }
  if (field.control === "select") {
    return { type: "select", label: field.label, options: field.options };
  }
  return {
    type: field.control === "textarea" ? "textarea" : "text",
    label: field.label,
  };
}

export function asRegisteredPageSection(
  type: string,
  props: Record<string, unknown>,
  pageId: string,
): RegisteredPageSection {
  // The same rule the editor save uses, so the canvas draws the section
  // under the id it is stored under (ADR-0072).
  const id = editorSectionId(pageId, type, props.id) ?? String(props.id);
  return {
    id,
    type: "registered",
    component: type,
    props: Object.fromEntries(
      Object.keys(installedPageComponentRegistry.components[type]!.fields).map(
        (key) => [key, props[key]],
      ),
    ),
  };
}

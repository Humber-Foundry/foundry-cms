import { productStringOverrides } from "../foundry/product-strings";

/**
 * The fixed text of the public site: the words a visitor reads that no owner
 * wrote. The product ships them in `en` and `fr`. An installation can change
 * a single string in `foundry/product-strings.ts` (spec #291, section 5.8 and
 * decision 11).
 *
 * The strings are in groups, one group for each part of the public site that
 * shows them. A string can hold a placeholder such as `{siteName}`.
 * `formatProductString` puts the value in its place.
 *
 * The owner's own words (a section title, a button label, the consent
 * sentence) are content, not product strings. They are not in this file.
 *
 * This module is browser-safe, because the public forms use it.
 */

const en = {
  /** `foundry/site-shell.tsx`: the header of every page and the blog footer. */
  siteShell: {
    skipToContent: "Skip to main content",
    homeLinkLabel: "{siteName} home",
    primaryNavigation: "Primary navigation",
    blogLink: "Blog",
    backToSite: "Back to the main site",
    languageSwitch: "Language",
  },
  /** `components/language-chooser.tsx`: the chooser at `/` of a `prefixed` site. */
  languageChooser: {
    title: "Choose a language",
  },
  /** `components/site-renderer.tsx`: the post list on the home page. */
  siteRenderer: {
    latestPostsEyebrow: "Journal",
    latestPostsTitle: "Latest posts",
  },
  /** `components/blog-index.tsx`: the blog index. */
  blogIndex: {
    title: "Blog",
    emptyTitle: "There’s nothing published here yet.",
    emptyBody:
      "When the first piece is published, you’ll find it here. In the meantime, head back to the main site.",
    backLink: "Back to the main site",
  },
  /** `foundry/page-component-renderers.tsx`: the built-in proof section. */
  proofSection: {
    label: "Foundry principle and outcomes",
  },
  /** `components/site-not-found.tsx`: the not-found page. */
  notFound: {
    eyebrow: "Unavailable",
    title: "This page is not available.",
    body: "The requested route does not exist, or its required protection has not been configured.",
    returnLink: "Return to the public site",
  },
  /** `components/contact-form.tsx`. */
  contactForm: {
    nameLabel: "Your name",
    emailLabel: "Email address",
    messageLabel: "Message",
    privacyNote: "We use your message and your address only to reply to you.",
    sending: "Sending…",
    sent: "Thank you. Your message has been sent, and we will read it.",
    unavailable:
      "This form is not ready yet, so it cannot take your message. Please try again later.",
    finishCheck: "Please finish the check above, then try again.",
    tooManyTries: "Too many tries just now. Please wait a minute and try again.",
    notTakingMessages:
      "This form cannot take messages just now. Your words are still here — please try again later.",
    sendFailed: "We could not send your message. Please try again.",
    serverUnreachable: "We could not reach the server. Please try again.",
    needsJavaScript:
      "This form needs JavaScript turned on, because every message is checked for automated traffic before it is accepted.",
  },
  /** `components/newsletter-signup-form.tsx`. */
  newsletterSignup: {
    emailLabel: "Email address",
    sending: "Sending…",
    confirmationSent:
      "Check your inbox. Open the link in the message to join the list. Nothing is added until you do.",
    unavailable:
      "Signup is not available yet. This site cannot send the confirmation message, so it will not take your address.",
    finishCheck: "Please finish the check above, then try again.",
    tooManyTries: "Too many tries just now. Please wait a minute and try again.",
    checkAddress: "Please check the address and try again.",
    serverUnreachable: "We could not reach the server. Please try again.",
    needsJavaScript:
      "Signup needs JavaScript turned on, because every signup is checked for automated traffic before it is accepted.",
  },
  /** `src/newsletter-confirm-page.ts`: the page at `/newsletter/confirm`. */
  newsletterConfirmPage: {
    title: "Confirm your newsletter signup",
    linkRequired: "Confirmation link required",
    confirmBody:
      "Press the button to join the list. Nothing is added until you do.",
    confirmButton: "Confirm signup",
    expiredTitle: "This confirmation link is no longer valid",
    expiredBody:
      "Links stop working after a day. Sign up again to get a new one.",
    failedTitle: "We could not confirm your signup just now",
    failedBody: "Please try the link again in a few minutes.",
    confirmedTitle: "You are on the list",
    confirmedBody:
      "Every message we send has an unsubscribe link at the foot of it.",
  },
  /** `src/newsletter-unsubscribe-page.ts`: the page at `/newsletter/unsubscribe`. */
  newsletterUnsubscribePage: {
    title: "Newsletter preferences",
    linkRequired: "Unsubscribe link required",
    linkInvalid: "This unsubscribe link is invalid or expired",
    question: "Unsubscribe from this newsletter?",
    button: "Unsubscribe",
    doneTitle: "You are unsubscribed",
    doneBody: "No further action is required.",
  },
  /**
   * `@humber-foundry/application` `campaign-renderer.ts`: the fixed words of
   * a newsletter campaign email. A campaign revision stores the words of each
   * of its languages when it is written (ADR-0071).
   */
  campaignEmail: {
    unsubscribe: "Unsubscribe",
    readMore: "Read more",
  },
  /** `src/brevo-newsletter-confirmation-sender.ts`: the confirmation email. */
  newsletterConfirmationEmail: {
    subject: "Please confirm your newsletter signup",
    intro: "Somebody asked to add this address to our newsletter.",
    openLink: "If it was you, open this link to confirm:",
    expiry: "The link works until {expires}.",
    notYou:
      "If it was not you, ignore this message. Nothing happens without the link.",
  },
};

/** Every product string, in groups. Each language has every string. */
export type ProductStrings = {
  readonly [Group in keyof typeof en]: {
    readonly [Key in keyof (typeof en)[Group]]: string;
  };
};

/**
 * French. It uses the Canadian French words `blogue`, `courriel` and
 * `infolettre`, and no space before `?`. An installation in France can
 * override single strings.
 */
const fr: ProductStrings = {
  siteShell: {
    skipToContent: "Passer au contenu principal",
    homeLinkLabel: "{siteName} – page d’accueil",
    primaryNavigation: "Navigation principale",
    blogLink: "Blogue",
    backToSite: "Retour au site principal",
    languageSwitch: "Langue",
  },
  languageChooser: {
    title: "Choisissez une langue",
  },
  siteRenderer: {
    latestPostsEyebrow: "Journal",
    latestPostsTitle: "Derniers articles",
  },
  blogIndex: {
    title: "Blogue",
    emptyTitle: "Rien n’est encore publié ici.",
    emptyBody:
      "Quand le premier article sera publié, vous le trouverez ici. En attendant, retournez au site principal.",
    backLink: "Retour au site principal",
  },
  proofSection: {
    label: "Principe Foundry et résultats",
  },
  notFound: {
    eyebrow: "Indisponible",
    title: "Cette page n’est pas disponible.",
    body: "L’adresse demandée n’existe pas ou la protection qu’elle exige n’a pas été configurée.",
    returnLink: "Retour au site public",
  },
  contactForm: {
    nameLabel: "Votre nom",
    emailLabel: "Adresse courriel",
    messageLabel: "Message",
    privacyNote:
      "Nous utilisons votre message et votre adresse uniquement pour vous répondre.",
    sending: "Envoi en cours…",
    sent: "Merci. Votre message a bien été envoyé. Nous le lirons.",
    unavailable:
      "Ce formulaire n’est pas encore prêt et ne peut pas recevoir votre message. Veuillez réessayer plus tard.",
    finishCheck: "Veuillez terminer la vérification ci-dessus, puis réessayer.",
    tooManyTries:
      "Trop de tentatives pour le moment. Veuillez patienter une minute, puis réessayer.",
    notTakingMessages:
      "Ce formulaire ne peut pas recevoir de messages pour le moment. Votre texte est toujours là — veuillez réessayer plus tard.",
    sendFailed: "Nous n’avons pas pu envoyer votre message. Veuillez réessayer.",
    serverUnreachable:
      "Nous n’avons pas pu joindre le serveur. Veuillez réessayer.",
    needsJavaScript:
      "Ce formulaire exige que JavaScript soit activé, car chaque message est vérifié pour écarter le trafic automatisé avant d’être accepté.",
  },
  newsletterSignup: {
    emailLabel: "Adresse courriel",
    sending: "Envoi en cours…",
    confirmationSent:
      "Consultez votre boîte de réception. Ouvrez le lien du message pour vous inscrire à la liste. Rien n’est ajouté tant que vous ne l’avez pas fait.",
    unavailable:
      "L’inscription n’est pas encore possible. Ce site ne peut pas envoyer le message de confirmation. Votre adresse n’est donc pas enregistrée.",
    finishCheck: "Veuillez terminer la vérification ci-dessus, puis réessayer.",
    tooManyTries:
      "Trop de tentatives pour le moment. Veuillez patienter une minute, puis réessayer.",
    checkAddress: "Veuillez vérifier l’adresse, puis réessayer.",
    serverUnreachable:
      "Nous n’avons pas pu joindre le serveur. Veuillez réessayer.",
    needsJavaScript:
      "L’inscription exige que JavaScript soit activé, car chaque inscription est vérifiée pour écarter le trafic automatisé avant d’être acceptée.",
  },
  newsletterConfirmPage: {
    title: "Confirmez votre inscription à l’infolettre",
    linkRequired: "Lien de confirmation requis",
    confirmBody:
      "Appuyez sur le bouton pour vous inscrire à la liste. Rien n’est ajouté tant que vous ne l’avez pas fait.",
    confirmButton: "Confirmer l’inscription",
    expiredTitle: "Ce lien de confirmation n’est plus valide",
    expiredBody:
      "Les liens cessent de fonctionner après une journée. Inscrivez-vous de nouveau pour en recevoir un autre.",
    failedTitle: "Nous n’avons pas pu confirmer votre inscription pour le moment",
    failedBody: "Veuillez rouvrir le lien dans quelques minutes.",
    confirmedTitle: "Votre inscription est confirmée",
    confirmedBody:
      "Chaque message que nous envoyons contient un lien de désabonnement au bas du message.",
  },
  newsletterUnsubscribePage: {
    title: "Préférences de l’infolettre",
    linkRequired: "Lien de désabonnement requis",
    linkInvalid: "Ce lien de désabonnement n’est pas valide ou a expiré",
    question: "Voulez-vous vous désabonner de cette infolettre?",
    button: "Me désabonner",
    doneTitle: "Votre désabonnement est confirmé",
    doneBody: "Vous n’avez rien d’autre à faire.",
  },
  campaignEmail: {
    unsubscribe: "Se désabonner",
    readMore: "Lire la suite",
  },
  newsletterConfirmationEmail: {
    subject: "Veuillez confirmer votre inscription à l’infolettre",
    intro: "Quelqu’un a demandé d’ajouter cette adresse à notre infolettre.",
    openLink:
      "Si vous êtes à l’origine de cette demande, ouvrez ce lien pour confirmer\u00a0:",
    expiry: "Le lien est valide jusqu’au {expires} (UTC).",
    notYou: "Sinon, ignorez ce message. Rien ne se passera sans le lien.",
  },
};

/** The strings the product ships, by language. */
export const shippedProductStrings: Readonly<{
  en: ProductStrings;
  fr: ProductStrings;
}> = deepFreeze({ en, fr });

/**
 * The languages an owner can add to the site in Settings: the languages the
 * product ships strings for (decision 11, #376).
 */
export const offeredSiteLanguages: ReadonlyArray<string> = Object.freeze(
  Object.keys(shippedProductStrings),
);

/** The language the strings fall back to when the product does not ship one. */
export const fallbackProductLanguage = "en" satisfies keyof typeof shippedProductStrings;

/**
 * The strings an installation changes. It is keyed by language tag, then by
 * group, then by string. Every part is optional, so an installation names
 * only the strings it changes.
 */
export type ProductStringOverrides = Readonly<
  Record<
    string,
    {
      readonly [Group in keyof ProductStrings]?: Partial<ProductStrings[Group]>;
    }
  >
>;

/**
 * The strings of one language, with the installation overrides applied.
 *
 * - The product strings are those of the language tag (`fr`), or else of its
 *   base language (`fr` for `fr-CA`), or else `en`.
 * - Then the overrides for the base language are applied, and then the
 *   overrides for the full tag. So an override for `fr-CA` wins over one for
 *   `fr`.
 */
export function resolveProductStrings(
  language: string,
  overrides: ProductStringOverrides,
): ProductStrings {
  const base = baseLanguage(language);
  const product = shippedProductStrings[shippedLanguageFor(language)];
  const layers = [base === language ? undefined : overrides[base], overrides[language]];
  const strings = Object.fromEntries(
    Object.entries(product).map(([group, groupStrings]) => [
      group,
      Object.assign(
        {},
        groupStrings,
        ...layers.map(
          (layer) => layer?.[group as keyof ProductStrings] ?? {},
        ),
      ),
    ]),
  );
  return strings as ProductStrings;
}

/**
 * The shipped language whose product strings a language gets: the full tag,
 * else its base language, else `en`.
 */
export function shippedLanguageFor(
  language: string,
): keyof typeof shippedProductStrings {
  for (const candidate of [language, baseLanguage(language)]) {
    if (Object.hasOwn(shippedProductStrings, candidate)) {
      return candidate as keyof typeof shippedProductStrings;
    }
  }
  return fallbackProductLanguage;
}

/**
 * The language that one string of `language` is written in. An element that
 * shows the string on a page in another language carries it as `lang`.
 *
 * It follows the order of `resolveProductStrings`: an override for the full
 * tag, else an override for the base language, else the shipped language
 * (which is `en` for a language the product does not ship).
 */
export function productStringLanguage<Group extends keyof ProductStrings>(
  language: string,
  group: Group,
  key: keyof ProductStrings[Group],
  overrides: ProductStringOverrides = productStringOverrides,
): string {
  const base = baseLanguage(language);
  for (const candidate of base === language ? [language] : [language, base]) {
    if (overrides[candidate]?.[group]?.[key] !== undefined) return candidate;
  }
  return shippedLanguageFor(language);
}

/**
 * The strings of `group` that are not in the language `language`, each with
 * the language it is in. A page in a language that the product does not ship
 * shows the English strings, so each one needs a `lang` mark. A string in
 * the same base language needs no mark: `fr` text on an `fr-CA` page is
 * French.
 */
export function productStringMarks<Group extends keyof ProductStrings>(
  language: string,
  group: Group,
  overrides: ProductStringOverrides = productStringOverrides,
): Partial<Record<keyof ProductStrings[Group], string>> {
  const marks: Partial<Record<keyof ProductStrings[Group], string>> = {};
  for (const key of Object.keys(shippedProductStrings.en[group]) as Array<
    keyof ProductStrings[Group]
  >) {
    const lang = productStringLanguage(language, group, key, overrides);
    if (baseLanguage(lang) !== baseLanguage(language)) marks[key] = lang;
  }
  return marks;
}

/** The language subtag of a tag: `fr` for `fr-CA`. */
function baseLanguage(language: string) {
  return language.split("-")[0]!;
}

/** The strings of one language on this installation. */
export function productStringsFor(language: string): ProductStrings {
  return resolveProductStrings(language, productStringOverrides);
}

/**
 * The `language` prop of a public form, which is a client component. A form
 * with no `language` prop uses `en`, so the prop is left out for `en`. The
 * page data that Next.js sends with an English page then holds no extra
 * value for each form.
 */
export function clientLanguageProp(
  language: string | undefined,
): { language?: string } {
  return language === undefined || language === fallbackProductLanguage
    ? {}
    : { language };
}

/** Puts each value in place of its `{name}` placeholder. */
export function formatProductString(
  template: string,
  values: Readonly<Record<string, string>>,
): string {
  return template.replace(/\{([a-zA-Z]+)\}/gu, (placeholder, name: string) =>
    Object.hasOwn(values, name) ? values[name]! : placeholder,
  );
}

function deepFreeze<T extends object>(value: T): T {
  for (const child of Object.values(value)) {
    if (typeof child === "object" && child !== null) deepFreeze(child);
  }
  return Object.freeze(value);
}

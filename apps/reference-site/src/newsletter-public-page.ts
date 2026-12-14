/**
 * The text helpers of one newsletter page in one language.
 *
 * - `text(key)` is one product string of the page, made safe for HTML text.
 * - `html(body, status)` is the whole page, with the page title of the
 *   group and the `lang` of the language.
 */
export function newsletterPageText<
  Strings extends Readonly<{ title: string }>,
>(language: string, strings: Strings) {
  return {
    text: (key: keyof Strings & string) => escapeText(String(strings[key])),
    html: (body: string, status = 200) =>
      newsletterPublicPage({ language, title: strings.title, body, status }),
  };
}

/**
 * The plain pages a member of the public reaches from a newsletter message.
 *
 * Unsubscribing and confirming a signup both answer with a small HTML page and
 * no JavaScript, so they work in any mail client's browser. Both use this one
 * builder, so the headers that keep those pages out of caches and out of
 * referrer strings cannot be set on one page and forgotten on the other.
 */
export function newsletterPublicPage({
  language,
  title,
  body,
  status = 200,
}: {
  /** The `lang` of the page. */
  language: string;
  title: string;
  body: string;
  status?: number;
}) {
  return new Response(
    `<!doctype html><html lang="${escapeHtmlAttribute(language)}"><head><meta charset="utf-8">` +
      `<meta name="viewport" content="width=device-width">` +
      `<title>${escapeText(title)}</title></head><body>${body}</body></html>`,
    {
      status,
      headers: {
        "content-type": "text/html; charset=utf-8",
        // These pages are reached from a link in somebody's mailbox. They must
        // not be kept by a cache, and the address of the page must not be
        // passed on to anywhere it links to.
        "cache-control": "private, no-store",
        "referrer-policy": "no-referrer",
      },
    },
  );
}

/** Makes a value safe to place in HTML text. */
export function escapeText(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

/** Makes a value safe to place inside a double-quoted HTML attribute. */
export function escapeHtmlAttribute(value: string) {
  return escapeText(value).replaceAll('"', "&quot;");
}

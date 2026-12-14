import { isValidElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { langAttribute, publicLinkElement } from "./public-link";

type AnchorProps = Readonly<Record<string, unknown>>;

function anchor(node: ReturnType<typeof publicLinkElement>): ReactElement<AnchorProps> {
  if (!isValidElement<AnchorProps>(node)) throw new Error("anchor_element_required");
  return node;
}

describe("publicLinkElement", () => {
  it("draws a same-language link with only the props it had before languages existed", () => {
    const link = anchor(publicLinkElement({ href: "/about" }, ["About"]));

    // A key with an undefined value would still change the page data that
    // Next.js writes into a one-language page (ADR-0061).
    expect(Object.keys(link.props).sort()).toEqual(["children", "href"]);
    expect(link.props.children).toBe("About");
  });

  it("keeps a class name and a key when they are given", () => {
    const link = anchor(
      publicLinkElement({ href: "/about" }, ["About"], { className: "text-link", key: "nav_about" }),
    );

    expect(link.key).toBe("nav_about");
    expect(Object.keys(link.props).sort()).toEqual(["children", "className", "href"]);
  });

  it("names the language of a link to a page in another language", () => {
    const html = renderToStaticMarkup(
      publicLinkElement({ href: "/en/team", hreflang: "en", languageName: "English" }, ["Équipe"]),
    );

    expect(html).toBe('<a href="/en/team" hrefLang="en">Équipe (<span lang="en">English</span>)</a>');
  });
});

describe("langAttribute", () => {
  it("sets no lang prop when there is no language", () => {
    expect(langAttribute(undefined)).toEqual({});
    expect(Object.keys(langAttribute(undefined))).toEqual([]);
    expect(langAttribute("en")).toEqual({ lang: "en" });
  });
});

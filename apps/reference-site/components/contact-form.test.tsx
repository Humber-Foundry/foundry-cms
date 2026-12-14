import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ContactForm } from "./contact-form";

/**
 * What a visitor receives before any JavaScript runs. The server HTML of a
 * public page is written at build time.
 */
function markup() {
  return renderToStaticMarkup(
    <ContactForm
      formId="contact"
      title="Send a message"
      body="Tell us what you need."
      actionLabel="Send message"
      titleId="section_contact_form_title"
    />,
  );
}

describe("the contact form, before any JavaScript runs", () => {
  it("starts with the fields and the button locked until the page hydrates", () => {
    // Text typed before hydration would not reach React's state, so the form
    // would send empty fields.
    const controls = markup().match(/<(input|textarea|button)\b[^>]*>/gu) ?? [];
    expect(controls).toHaveLength(4);
    for (const control of controls) {
      expect(control).toContain('disabled=""');
    }
  });
});

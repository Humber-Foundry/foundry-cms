import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import {
  createPublicFormDeliveryId,
  createPublicFormId,
  createPublicFormReceiptId,
  type FailedPublicFormDelivery,
} from "@humber-foundry/application";

import { OwnerNotificationTable } from "./owner-notification-controls";

const failed: FailedPublicFormDelivery & Readonly<{ updatedAtText: string }> = {
  deliveryId: createPublicFormDeliveryId("delivery-03"),
  formId: createPublicFormId("contact"),
  receiptId: createPublicFormReceiptId("receipt-03"),
  attempts: 3,
  errorCode: "adapter_outcome_unknown",
  updatedAt: "2026-07-21T20:00:00.000Z",
  updatedAtText: "21 Jul 2026, 1:00 pm",
};

function render(
  deliveries: ReadonlyArray<typeof failed>,
  message = "",
) {
  return renderToStaticMarkup(
    <OwnerNotificationTable
      failedDeliveries={deliveries}
      message={message}
      onSendAgain={vi.fn()}
      pending={false}
    />,
  );
}

describe("owner notification controls", () => {
  it("names the alert, not the message, and offers to send it again", () => {
    const markup = render([failed]);

    expect(markup).toContain("Send the alert again");
    expect(markup).toContain("3 attempts");
    expect(markup).not.toContain("Failed delivery");
  });

  it("shows when an alert stopped as the server wrote it (#390)", () => {
    // The server wrote the time in a site time zone of Europe/London. The
    // table shows that text and does not work the time out again.
    const markup = render([{ ...failed, updatedAtText: "21 Jul 2026, 9:00 pm" }]);

    expect(markup).toContain("21 Jul 2026, 9:00 pm");
    expect(markup).not.toContain("1:00 pm");
  });

  it("says why an alert stopped in words, keeping the code for support", () => {
    const markup = render([failed]);

    expect(markup).toContain("The email service did not answer.");
    expect(markup).toContain("<code>adapter_outcome_unknown</code>");
  });

  it("falls back to a plain sentence for a code it does not know", () => {
    const markup = render([{ ...failed, errorCode: "provider_rejected" }]);

    expect(markup).toContain("The email service refused it.");
  });

  it("says no alert stopped, not that every alert arrived", () => {
    const markup = render([]);

    expect(markup).toContain("No alert about a new message has stopped.");
    expect(markup).not.toContain("reached your email");
  });

  it("still says what happened after the last stopped alert is sent again", () => {
    const markup = render([], "Sending again.");

    expect(markup).toContain("Sending again.");
    expect(markup).toContain('role="status"');
  });
});

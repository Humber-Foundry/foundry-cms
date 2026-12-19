import { describe, expect, it } from "vitest";

import { campaignStringsFor } from "./campaign-strings";

describe("the fixed words of a campaign email", () => {
  it("are English for en, so an English campaign keeps its bytes", () => {
    expect(campaignStringsFor("en")).toEqual({
      unsubscribe: "Unsubscribe",
      readMore: "Read more",
    });
  });

  it("are French for fr and for a French regional tag", () => {
    expect(campaignStringsFor("fr")).toEqual({
      unsubscribe: "Se désabonner",
      readMore: "Lire la suite",
    });
    expect(campaignStringsFor("fr-CA").unsubscribe).toBe("Se désabonner");
  });
});

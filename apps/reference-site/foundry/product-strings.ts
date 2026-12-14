import type { ProductStringOverrides } from "../src/product-strings";

/**
 * The product strings this installation changes (spec #291, decision 11).
 *
 * The product ships the fixed text of the public site in `en` and `fr`, in
 * `src/product-strings.ts`. To change one string, name its language, its group
 * and its key here, and give the new text. Keep each `{placeholder}` the
 * product string has. A string that is not named here keeps the product text.
 *
 * For example, to show "Carnet" in place of "Blog" in the French header:
 *
 * ```ts
 * export const productStringOverrides: ProductStringOverrides = {
 *   fr: { siteShell: { blogLink: "Carnet" } },
 * };
 * ```
 *
 * This module is browser-safe, because the public forms read it.
 */
export const productStringOverrides: ProductStringOverrides = {};

/**
 * The language of the dashboard's own text. The dashboard is English only in
 * v1 (spec #291, decision 10), on every site.
 *
 * The dashboard layout uses it for `<html lang>`. A page outside the
 * dashboard that shows dashboard text, such as the preview panel of a site
 * with language addresses, marks that text with it (ADR-0064).
 *
 * This module is browser-safe.
 */
export const dashboardLanguage = "en";

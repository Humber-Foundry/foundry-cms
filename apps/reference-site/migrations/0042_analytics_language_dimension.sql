-- Page views of a page are split by language.
--
-- The page-view beacon route writes a fifth label: the site language of the
-- published address, such as `fr` for `/fr/a-propos`. The projector stores
-- the page views of each page by that language as `content.page_views`
-- facts with the `language` dimension. The page total stays a fact with no
-- dimension. See ADR-0068.
--
-- The language names the page's language, not the reader's. The browser's
-- language setting is never read.

INSERT INTO analytics_dimension_keys (dimension_key)
VALUES ('language');

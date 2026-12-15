-- The language of a form message and of a newsletter signup (#303, spec #291
-- section 5.7).
--
-- Every column is new and nullable, with no default and no backfill. No
-- existing row changes. NULL means "not known": the row was written before
-- this change, or by a page that sent no language. A reader then uses the
-- default language of the site (spec #291 decision 9).

-- The pending signup keeps the exact consent sentence the person saw, the
-- language that sentence is written in, and the language of the page they
-- signed up on. `disclosure_version` stays the fingerprint of that same
-- sentence. The confirmation copies the sentence and its language into the
-- consent evidence, and the page language into the subscriber.
ALTER TABLE newsletter_signup_requests ADD COLUMN disclosure_wording TEXT;
ALTER TABLE newsletter_signup_requests ADD COLUMN disclosure_language TEXT;
ALTER TABLE newsletter_signup_requests ADD COLUMN signup_language TEXT;

-- The language a subscriber gets mail in. It is set only by a confirmed
-- signup, to the language of that signup's page.
ALTER TABLE subscribers ADD COLUMN preferred_language TEXT;

-- The language of the page a form message was sent from. The inbox shows it.
-- The restore stage table has the same column, so a restore keeps it.
ALTER TABLE public_form_submissions ADD COLUMN page_language TEXT;
ALTER TABLE public_form_restore_stage_submissions ADD COLUMN page_language TEXT;

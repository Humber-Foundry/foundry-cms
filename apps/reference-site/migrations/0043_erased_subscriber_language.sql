-- Erasure removes a subscriber's language as it removes the email (#304).
--
-- Before #304, an erasure set `email` to NULL but kept `preferred_language`.
-- The erasure code now clears both. This clears the language of every row
-- erased before that change. Data only: no table changes, and no row that is
-- not erased changes.
UPDATE subscribers
SET preferred_language = NULL
WHERE state = 'erased'
  AND preferred_language IS NOT NULL;

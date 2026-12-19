-- #440: a bulk send that ended blocked, and that never reached the email
-- provider, no longer holds the campaign's one send. A new send operation may
-- replace it. A send that reached, or may have reached, the provider is never
-- replaced.
--
-- A row is REPLACEABLE when it is 'blocked' and either:
-- - it has no provider send proof, so no provider request was ever made; or
-- - provider_absence_confirmed_at is set, which means the provider answered
--   'not_sent' for its attempt after the report lag allowance (ADR-0006).
-- Every other row is LIVE. A campaign has at most one LIVE row.

ALTER TABLE campaign_bulk_send_operations
ADD COLUMN provider_absence_confirmed_at TEXT;

DROP INDEX campaign_bulk_send_one_logical_operation;

CREATE UNIQUE INDEX campaign_bulk_send_one_logical_operation
ON campaign_bulk_send_operations (site_id, campaign_id)
WHERE NOT (
  state = 'blocked'
  AND (
    provider_send_proof IS NULL
    OR provider_absence_confirmed_at IS NOT NULL
  )
);

-- A new row never starts with a confirmed absence.
CREATE TRIGGER campaign_bulk_send_operations_absence_starts_empty
BEFORE INSERT ON campaign_bulk_send_operations
WHEN NEW.provider_absence_confirmed_at IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'campaign_bulk_send_absence_invalid');
END;

-- The absence is written once, only by the move to 'blocked' that ends an
-- attempt the provider answered 'not_sent' for. After that it never changes.
CREATE TRIGGER campaign_bulk_send_operations_absence_written_once
BEFORE UPDATE ON campaign_bulk_send_operations
WHEN NEW.provider_absence_confirmed_at IS NOT OLD.provider_absence_confirmed_at
  AND NOT (
    OLD.provider_absence_confirmed_at IS NULL
    AND OLD.state IN ('attempting', 'ambiguous')
    AND NEW.state = 'blocked'
    AND NEW.provider_send_proof IS NOT NULL
  )
BEGIN
  SELECT RAISE(ABORT, 'campaign_bulk_send_absence_invalid');
END;

-- The same moves as migration 0023, with three changes:
-- - 'ambiguous' may end as 'blocked', but only with a confirmed absence.
-- - A 'blocked' row with a confirmed absence never returns to 'preparing'.
--   It can only be replaced, so its tag is never sent to the provider again.
-- - A replacement that has made no provider request may end as 'failed',
--   but only with the detail bulk_send_earlier_attempt_not_ruled_out. The
--   provider's report for a replaced row's tag then held an event, or could
--   not be read completely. 'failed' is LIVE, so no further send operation
--   can be made for the campaign, and only the Owner's retry reads again.
DROP TRIGGER campaign_bulk_send_operations_legal_transition;

CREATE TRIGGER campaign_bulk_send_operations_legal_transition
BEFORE UPDATE OF state ON campaign_bulk_send_operations
WHEN NEW.state <> OLD.state
  AND NOT (
    (OLD.state = 'preparing' AND NEW.state IN ('attempting', 'blocked'))
    OR (
      OLD.state = 'preparing'
      AND NEW.state = 'failed'
      AND NEW.detail = 'bulk_send_earlier_attempt_not_ruled_out'
      AND NEW.provider_send_proof IS NULL
    )
    OR (
      OLD.state = 'attempting'
      AND NEW.state IN (
        'ambiguous', 'provider_queued', 'failed', 'blocked'
      )
    )
    OR (
      OLD.state = 'ambiguous'
      AND NEW.state IN ('attempting', 'failed', 'sent')
    )
    OR (
      OLD.state = 'ambiguous'
      AND NEW.state = 'blocked'
      AND NEW.provider_absence_confirmed_at IS NOT NULL
    )
    OR (
      OLD.state = 'provider_queued'
      AND NEW.state = 'sent'
    )
    OR (
      OLD.state = 'failed'
      AND NEW.state = 'preparing'
    )
    OR (
      OLD.state = 'blocked'
      AND NEW.state = 'preparing'
      AND OLD.provider_absence_confirmed_at IS NULL
    )
  )
BEGIN
  SELECT RAISE(ABORT, 'campaign_bulk_send_transition_invalid');
END;

-- A schedule competes only with a LIVE send. A replaceable row does not stop
-- the Owner from setting a new send time.
DROP TRIGGER campaign_bulk_schedules_prevent_competing_send;

CREATE TRIGGER campaign_bulk_schedules_prevent_competing_send
BEFORE INSERT ON campaign_bulk_schedules
WHEN EXISTS (
  SELECT 1
  FROM campaign_bulk_send_operations AS operation
  WHERE operation.site_id = NEW.site_id
    AND operation.campaign_id = NEW.campaign_id
    AND NOT (
      operation.state = 'blocked'
      AND (
        operation.provider_send_proof IS NULL
        OR operation.provider_absence_confirmed_at IS NOT NULL
      )
    )
)
BEGIN
  SELECT RAISE(ABORT, 'campaign_bulk_send_already_exists');
END;

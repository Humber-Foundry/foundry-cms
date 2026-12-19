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

-- #478: an executor reads a send operation, then claims it. The claim names
-- the row version it read and takes nothing when the row has changed since.
-- So every write to a row must advance its version by exactly one. These two
-- triggers only refuse. They write nothing, so a store write still changes
-- exactly one row.
ALTER TABLE campaign_bulk_send_operations
ADD COLUMN row_version INTEGER NOT NULL DEFAULT 0;

CREATE TRIGGER campaign_bulk_send_operations_row_version_starts_at_zero
BEFORE INSERT ON campaign_bulk_send_operations
WHEN NEW.row_version <> 0
BEGIN
  SELECT RAISE(ABORT, 'campaign_bulk_send_row_version_invalid');
END;

CREATE TRIGGER campaign_bulk_send_operations_row_version_advances
BEFORE UPDATE ON campaign_bulk_send_operations
WHEN NEW.row_version IS NOT OLD.row_version + 1
BEGIN
  SELECT RAISE(ABORT, 'campaign_bulk_send_row_version_invalid');
END;

-- The same two triggers as migration 0023, but each write to a send
-- operation also advances its row version.
DROP TRIGGER campaign_edit_invalidates_bulk_authority;

CREATE TRIGGER campaign_edit_invalidates_bulk_authority
AFTER UPDATE OF current_revision_id ON campaigns
WHEN NEW.current_revision_id <> OLD.current_revision_id
BEGIN
  UPDATE campaign_bulk_authorizations
  SET state = 'invalidated', invalidated_at = NEW.updated_at
  WHERE site_id = NEW.site_id
    AND campaign_id = NEW.id
    AND state = 'active';

  UPDATE campaign_bulk_schedules
  SET state = 'blocked', updated_at = NEW.updated_at
  WHERE site_id = NEW.site_id
    AND campaign_id = NEW.id
    AND state IN ('active', 'claimed');

  UPDATE campaign_bulk_send_operations
  SET state = 'blocked',
      detail = 'campaign_revision_changed',
      lease_token = NULL,
      lease_expires_at = NULL,
      updated_at = NEW.updated_at,
      row_version = row_version + 1
  WHERE site_id = NEW.site_id
    AND campaign_id = NEW.id
    AND state = 'preparing';
END;

DROP TRIGGER campaign_owner_revocation_invalidates_bulk_authority;

CREATE TRIGGER campaign_owner_revocation_invalidates_bulk_authority
AFTER UPDATE OF status, role ON human_memberships
WHEN OLD.status <> NEW.status
  OR OLD.role <> NEW.role
BEGIN
  UPDATE campaign_bulk_authorizations
  SET state = 'invalidated',
      invalidated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  WHERE site_id = NEW.site_id
    AND owner_actor_id = NEW.id
    AND state = 'active'
    AND (NEW.status <> 'active' OR NEW.role <> 'owner');

  UPDATE campaign_bulk_schedules
  SET state = 'blocked', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  WHERE authorization_id IN (
    SELECT id FROM campaign_bulk_authorizations
    WHERE site_id = NEW.site_id
      AND owner_actor_id = NEW.id
      AND state = 'invalidated'
  )
    AND state IN ('active', 'claimed');

  UPDATE campaign_bulk_send_operations
  SET state = 'blocked',
      detail = 'owner_authority_revoked',
      lease_token = NULL,
      lease_expires_at = NULL,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
      row_version = row_version + 1
  WHERE authorization_id IN (
    SELECT id FROM campaign_bulk_authorizations
    WHERE site_id = NEW.site_id
      AND owner_actor_id = NEW.id
      AND state = 'invalidated'
  )
    AND state = 'preparing';
END;

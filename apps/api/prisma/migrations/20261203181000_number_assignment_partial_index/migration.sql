-- Recreate the partial unique index now that the PAUSED enum value is committed.
DROP INDEX IF EXISTS "number_assignment_active_unique";

CREATE UNIQUE INDEX "number_assignment_active_unique"
ON "NumberAssignment" ("phoneNumberId")
WHERE "status" IN ('RESERVED','PENDING_PAYMENT','PENDING_DOCUMENTATION','ACTIVE','PAUSED','SUSPENDED');

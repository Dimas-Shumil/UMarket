BEGIN;
ALTER TABLE "Employee" ADD COLUMN "deletedAt" TIMESTAMPTZ(3);
ALTER TABLE "Employee" ADD CONSTRAINT "Employee_deleted_inactive_check"
  CHECK ("deletedAt" IS NULL OR NOT "active");
COMMIT;

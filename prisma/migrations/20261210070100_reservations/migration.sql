BEGIN;
CREATE TYPE "ReservationPurpose" AS ENUM ('PURCHASE', 'FITTING', 'PICKUP');
CREATE TYPE "ReservationStatus" AS ENUM ('ACTIVE', 'CANCELLED', 'EXPIRED');
CREATE TYPE "ReservationPaymentState" AS ENUM ('UNKNOWN', 'NOT_STARTED', 'PENDING', 'SUCCEEDED', 'CONFIRMED_UNPAID');

CREATE TABLE "Reservation" (
  id uuid PRIMARY KEY,
  "itemId" uuid NOT NULL REFERENCES "Item"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "branchId" uuid NOT NULL REFERENCES "Branch"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "createdById" uuid NOT NULL REFERENCES "Employee"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  purpose "ReservationPurpose" NOT NULL,
  status "ReservationStatus" NOT NULL DEFAULT 'ACTIVE',
  "paymentState" "ReservationPaymentState" NOT NULL DEFAULT 'UNKNOWN',
  "createdAt" timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expiresAt" timestamptz(3) NOT NULL,
  "releasedAt" timestamptz(3),
  CONSTRAINT "Reservation_time_check" CHECK ("expiresAt" > "createdAt" AND ("releasedAt" IS NULL OR "releasedAt" >= "createdAt")),
  CONSTRAINT "Reservation_expiry_check" CHECK (status <> 'EXPIRED' OR "releasedAt" >= "expiresAt"),
  CONSTRAINT "Reservation_release_check" CHECK ((status = 'ACTIVE' AND "releasedAt" IS NULL) OR
    (status <> 'ACTIVE' AND "releasedAt" IS NOT NULL AND "paymentState" IN ('NOT_STARTED', 'CONFIRMED_UNPAID')))
);
CREATE UNIQUE INDEX "Reservation_one_active_item" ON "Reservation" ("itemId") WHERE status = 'ACTIVE';
CREATE INDEX "Reservation_itemId_status_idx" ON "Reservation" ("itemId", status);
CREATE INDEX "Reservation_status_expiresAt_idx" ON "Reservation" (status, "expiresAt");
CREATE INDEX "Reservation_branchId_status_idx" ON "Reservation" ("branchId", status);

CREATE TABLE "ReservationOperation" (
  id uuid PRIMARY KEY,
  "actorId" uuid NOT NULL REFERENCES "Employee"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  input jsonb NOT NULL,
  outcome jsonb NOT NULL,
  "createdAt" timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Prevent older stock writers (and future offline sales) from moving or selling
-- a held item without explicitly resolving its reservation first.
CREATE FUNCTION guard_reserved_item() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.status IS DISTINCT FROM OLD.status OR NEW."branchId" IS DISTINCT FROM OLD."branchId"
      OR NEW."productId" IS DISTINCT FROM OLD."productId") AND EXISTS (
    SELECT 1 FROM "Reservation" WHERE "itemId" = OLD.id AND status = 'ACTIVE'
  ) THEN
    RAISE EXCEPTION 'Active reservation blocks stock transition' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER item_reservation_guard BEFORE UPDATE OF status, "branchId", "productId" ON "Item"
  FOR EACH ROW EXECUTE FUNCTION guard_reserved_item();

-- Even direct inserts must serialize against stock changes and use the actual branch.
CREATE FUNCTION guard_reservation_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status <> 'ACTIVE' THEN
    RAISE EXCEPTION 'Reservation must start active' USING ERRCODE = '23514';
  END IF;
  PERFORM id FROM "Item" WHERE id = NEW."itemId" AND status = 'AT_BRANCH'
    AND "branchId" = NEW."branchId" FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Item is not at reservation branch' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER reservation_insert_guard BEFORE INSERT ON "Reservation"
  FOR EACH ROW EXECUTE FUNCTION guard_reservation_insert();
COMMIT;

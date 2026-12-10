BEGIN;
ALTER TABLE "Reservation" ADD COLUMN "reservedPriceKopecks" bigint,
 ADD COLUMN "customerName" text, ADD COLUMN "customerPhone" text, ADD COLUMN "codeDigest" text,
 ADD COLUMN "failedAttempts" integer NOT NULL DEFAULT 0, ADD COLUMN "blockedUntil" timestamptz(3),
 ADD COLUMN "policyVersion" integer, ADD COLUMN "extensionCount" integer NOT NULL DEFAULT 0,
 ADD CONSTRAINT "Reservation_identity_check" CHECK (("customerName" IS NULL AND "customerPhone" IS NULL AND "codeDigest" IS NULL AND "reservedPriceKopecks" IS NULL) OR
 ("customerName" IS NOT NULL AND "customerPhone" IS NOT NULL AND "codeDigest" IS NOT NULL AND "reservedPriceKopecks" IS NOT NULL AND "reservedPriceKopecks" > 0)),
 ADD CONSTRAINT "Reservation_extension_check" CHECK ("extensionCount" BETWEEN 0 AND 1 AND "failedAttempts" >= 0);
CREATE TYPE "OfflinePaymentMethod" AS ENUM ('CASH','CARD');
CREATE TABLE "ReservationSettings" (
 id integer PRIMARY KEY DEFAULT 1 CHECK (id=1), "purchaseHours" integer NOT NULL DEFAULT 2 CHECK ("purchaseHours" BETWEEN 1 AND 720),
 "fittingHours" integer NOT NULL DEFAULT 24 CHECK ("fittingHours" BETWEEN 1 AND 720), "pickupHours" integer NOT NULL DEFAULT 48 CHECK ("pickupHours" BETWEEN 1 AND 720),
 version integer NOT NULL DEFAULT 1 CHECK (version>0), "updatedAt" timestamptz(3) NOT NULL DEFAULT now(),
 "updatedById" uuid REFERENCES "Employee"(id) ON DELETE RESTRICT ON UPDATE CASCADE);
INSERT INTO "ReservationSettings" (id) VALUES (1);
CREATE TABLE "SalesSettings" (
 id integer PRIMARY KEY DEFAULT 1 CHECK (id=1), "staffDiscountLimitBps" integer NOT NULL DEFAULT 500 CHECK ("staffDiscountLimitBps" BETWEEN 0 AND 9999),
 "managerDiscountLimitBps" integer NOT NULL DEFAULT 1500 CHECK ("managerDiscountLimitBps" BETWEEN 0 AND 9999),
 version integer NOT NULL DEFAULT 1 CHECK (version>0), "updatedAt" timestamptz(3) NOT NULL DEFAULT now(),
 "updatedById" uuid REFERENCES "Employee"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 CHECK ("staffDiscountLimitBps" <= "managerDiscountLimitBps"));
INSERT INTO "SalesSettings" (id) VALUES (1);
CREATE TABLE "OfflineSale" (
 id uuid PRIMARY KEY, "itemId" uuid NOT NULL UNIQUE REFERENCES "Item"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 "branchId" uuid NOT NULL REFERENCES "Branch"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 "employeeId" uuid NOT NULL REFERENCES "Employee"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 "reservationId" uuid UNIQUE REFERENCES "Reservation"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 "operationId" uuid NOT NULL UNIQUE REFERENCES "ReservationOperation"(id) ON DELETE RESTRICT ON UPDATE CASCADE DEFERRABLE INITIALLY DEFERRED,
 "catalogPriceKopecks" bigint NOT NULL CHECK ("catalogPriceKopecks">0),
 "originalPriceKopecks" bigint NOT NULL CHECK ("originalPriceKopecks">0 AND "originalPriceKopecks"<="catalogPriceKopecks"),
 "discountKopecks" bigint NOT NULL CHECK ("discountKopecks">=0), "priceKopecks" bigint NOT NULL CHECK ("priceKopecks">0),
 "discountReason" text, "discountLimitSnapshot" integer CHECK ("discountLimitSnapshot" BETWEEN 0 AND 9999),
 currency char(3) NOT NULL DEFAULT 'RUB' CHECK (currency='RUB'), "paymentMethod" "OfflinePaymentMethod" NOT NULL,
 "soldAt" timestamptz(3) NOT NULL DEFAULT now(), snapshot jsonb NOT NULL,
 CHECK ("priceKopecks"="originalPriceKopecks"-"discountKopecks"),
 CHECK ("discountKopecks"=0 OR ("discountReason" IS NOT NULL AND length(btrim("discountReason"))>0)),
 CHECK ("discountLimitSnapshot" IS NULL OR "discountKopecks"::numeric*10000 <= "originalPriceKopecks"::numeric*"discountLimitSnapshot"));
CREATE INDEX "OfflineSale_branchId_soldAt_idx" ON "OfflineSale" ("branchId","soldAt");
-- Check the final transaction state, not the intermediate state during completion.
CREATE FUNCTION guard_sale_consistency() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE i uuid; r uuid; s "OfflineSale"%ROWTYPE; stock "Item"%ROWTYPE; hold "Reservation"%ROWTYPE;
BEGIN
 IF TG_TABLE_NAME='Item' THEN
   IF NEW.status <> 'SOLD' THEN RETURN NULL; END IF;
   IF TG_OP='UPDATE' AND OLD.status='SOLD' THEN RETURN NULL; END IF;
   i:=NEW.id;
 ELSIF TG_TABLE_NAME='Reservation' THEN
   IF NEW.status <> 'COMPLETED' THEN RETURN NULL; END IF;
   i:=NEW."itemId"; r:=NEW.id;
 ELSE i:=NEW."itemId"; END IF;
 SELECT * INTO s FROM "OfflineSale" WHERE "itemId"=i;
 IF NOT FOUND THEN RAISE EXCEPTION 'Missing sale record' USING ERRCODE='23514'; END IF;
 SELECT * INTO stock FROM "Item" WHERE id=i;
 IF stock.status <> 'SOLD' OR stock."branchId" IS DISTINCT FROM s."branchId" OR stock."priceKopecks" IS DISTINCT FROM s."catalogPriceKopecks" OR
    (r IS NOT NULL AND r IS DISTINCT FROM s."reservationId") OR
    EXISTS(SELECT 1 FROM "Reservation" WHERE "itemId"=i AND status='ACTIVE') THEN
   RAISE EXCEPTION 'Inconsistent sale' USING ERRCODE='23514'; END IF;
 IF s."reservationId" IS NOT NULL THEN
   SELECT * INTO hold FROM "Reservation" WHERE id=s."reservationId";
   IF hold.status <> 'COMPLETED' OR hold."itemId" IS DISTINCT FROM i OR hold."branchId" IS DISTINCT FROM s."branchId" OR
      hold."reservedPriceKopecks" IS NULL OR s."originalPriceKopecks" <> LEAST(hold."reservedPriceKopecks",s."catalogPriceKopecks") OR hold."releasedAt" >= hold."expiresAt" THEN
     RAISE EXCEPTION 'Inconsistent sale reservation' USING ERRCODE='23514'; END IF;
 ELSIF s."originalPriceKopecks" <> s."catalogPriceKopecks" THEN RAISE EXCEPTION 'Invalid free sale base' USING ERRCODE='23514';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM "ReservationOperation" o WHERE o.id=s."operationId" AND o."actorId"=s."employeeId" AND o.input->>'action'='SALE' AND o.outcome->'result'->>'id'=s.id::text) THEN
   RAISE EXCEPTION 'Missing matching operation receipt' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER item_sale_consistency AFTER INSERT OR UPDATE ON "Item" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION guard_sale_consistency();
CREATE CONSTRAINT TRIGGER reservation_sale_consistency AFTER UPDATE ON "Reservation" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION guard_sale_consistency();
CREATE CONSTRAINT TRIGGER sale_consistency AFTER INSERT ON "OfflineSale" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION guard_sale_consistency();
CREATE FUNCTION guard_sale_immutable() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Sale is immutable' USING ERRCODE='23514'; END $$;
CREATE TRIGGER offline_sale_immutable BEFORE UPDATE OR DELETE ON "OfflineSale" FOR EACH ROW EXECUTE FUNCTION guard_sale_immutable();
CREATE FUNCTION guard_sold_terminal() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF OLD.status='SOLD' AND (NEW.status IS DISTINCT FROM OLD.status OR NEW."branchId" IS DISTINCT FROM OLD."branchId" OR NEW."productId" IS DISTINCT FROM OLD."productId") THEN
  RAISE EXCEPTION 'Sold stock is terminal' USING ERRCODE='23514'; END IF; RETURN NEW; END $$;
CREATE TRIGGER sold_terminal BEFORE UPDATE OF status,"branchId","productId" ON "Item" FOR EACH ROW EXECUTE FUNCTION guard_sold_terminal();
CREATE FUNCTION guard_reservation_terminal() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF OLD.status <> 'ACTIVE' AND NEW.status IS DISTINCT FROM OLD.status THEN RAISE EXCEPTION 'Closed reservation is terminal' USING ERRCODE='23514'; END IF;
 IF NEW."itemId" IS DISTINCT FROM OLD."itemId" OR NEW."branchId" IS DISTINCT FROM OLD."branchId" OR
    (OLD."reservedPriceKopecks" IS NOT NULL AND NEW."reservedPriceKopecks" IS DISTINCT FROM OLD."reservedPriceKopecks") THEN
   RAISE EXCEPTION 'Reservation identity is immutable' USING ERRCODE='23514'; END IF;
 RETURN NEW; END $$;
CREATE TRIGGER reservation_terminal BEFORE UPDATE ON "Reservation" FOR EACH ROW EXECUTE FUNCTION guard_reservation_terminal();
COMMIT;

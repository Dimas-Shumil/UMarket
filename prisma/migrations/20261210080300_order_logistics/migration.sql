BEGIN;
CREATE TYPE "LogisticsMode" AS ENUM ('PICKUP','SPLIT_SHIPPING','CONSOLIDATED_SHIPPING');
ALTER TABLE "Order" ADD COLUMN "requestedDeliveryMode" "LogisticsMode", ADD CHECK ("requestedDeliveryMode" IS NULL OR ("fulfillmentMethod"='SHIPPING' AND "requestedDeliveryMode" IN ('SPLIT_SHIPPING','CONSOLIDATED_SHIPPING')));
CREATE TABLE "OrderLogistics" (
 id uuid PRIMARY KEY, "orderId" uuid NOT NULL UNIQUE REFERENCES "Order"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 mode "LogisticsMode" NOT NULL, "coordinatorBranchId" uuid NOT NULL REFERENCES "Branch"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 "consolidationBranchId" uuid REFERENCES "Branch"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 "responsibleEmployeeId" uuid NOT NULL REFERENCES "Employee"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 "cancellationRequestedAt" timestamptz(3), "cancellationReason" text, version integer NOT NULL DEFAULT 1 CHECK(version>0),
 "createdAt" timestamptz(3) NOT NULL DEFAULT now(), "updatedAt" timestamptz(3) NOT NULL DEFAULT now(),
 CHECK ((mode='SPLIT_SHIPPING')=("consolidationBranchId" IS NULL)), CHECK (("cancellationRequestedAt" IS NULL)=("cancellationReason" IS NULL)), CHECK ("cancellationReason" IS NULL OR "cancellationReason" IN ('CUSTOMER_CANCELLED','EMPLOYEE_CANCELLED'))
);
CREATE TABLE "OrderHoldRevision" (id uuid PRIMARY KEY, "orderId" uuid NOT NULL REFERENCES "Order"(id) ON DELETE RESTRICT ON UPDATE CASCADE, "employeeId" uuid NOT NULL REFERENCES "Employee"(id) ON DELETE RESTRICT ON UPDATE CASCADE, "orderVersion" integer NOT NULL, "previousUntil" timestamptz(3) NOT NULL, "nextUntil" timestamptz(3) NOT NULL, reason text NOT NULL CHECK(length(btrim(reason))>0), "settingsVersion" integer NOT NULL, "createdAt" timestamptz(3) NOT NULL DEFAULT now(), UNIQUE("orderId","orderVersion"), CHECK("previousUntil"<>"nextUntil"));
ALTER TABLE "Transfer" ADD COLUMN "orderItemId" uuid REFERENCES "OrderItem"(id) ON DELETE RESTRICT ON UPDATE CASCADE, ADD COLUMN "orderLogisticsId" uuid REFERENCES "OrderLogistics"(id) ON DELETE RESTRICT ON UPDATE CASCADE, ADD CHECK (("orderItemId" IS NULL)=("orderLogisticsId" IS NULL));
CREATE INDEX ON "Transfer"("orderItemId"); CREATE INDEX ON "Transfer"("orderLogisticsId");
CREATE TRIGGER order_hold_revision_immutable BEFORE UPDATE OR DELETE ON "OrderHoldRevision" FOR EACH ROW EXECUTE FUNCTION order_history_immutable();
CREATE OR REPLACE FUNCTION guard_order_transfer() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NEW."orderItemId" IS NULL THEN
  IF EXISTS(SELECT 1 FROM "Reservation" WHERE "itemId"=NEW."itemId" AND origin='ORDER' AND status='ACTIVE') THEN RAISE EXCEPTION 'Order blocks ordinary transfer' USING ERRCODE='23514'; END IF;
 ELSE
  IF NOT EXISTS(SELECT 1 FROM "OrderItem" l JOIN "Order" o ON o.id=l."orderId" JOIN "OrderLogistics" g ON g."orderId"=o.id JOIN "Reservation" r ON r.id=l."reservationId" WHERE l.id=NEW."orderItemId" AND g.id=NEW."orderLogisticsId" AND l."itemId"=NEW."itemId" AND r.id=NEW."reservationId" AND r.status='ACTIVE' AND r.phase='CONFIRMED' AND r.origin='ORDER' AND o.status='CONFIRMED' AND g."cancellationRequestedAt" IS NULL AND g."consolidationBranchId"=NEW."destinationBranchId" AND r."paymentState" IN ('NOT_STARTED','CONFIRMED_UNPAID')) THEN RAISE EXCEPTION 'Invalid order transfer' USING ERRCODE='23514'; END IF;
 END IF; RETURN NEW;
END $$;
CREATE FUNCTION guard_order_transfer_update() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NEW."orderItemId" IS NOT NULL AND NEW.status IN ('READY','IN_TRANSIT') AND NEW.status IS DISTINCT FROM OLD.status AND EXISTS(SELECT 1 FROM "OrderLogistics" g JOIN "Order" o ON o.id=g."orderId" WHERE g.id=NEW."orderLogisticsId" AND (g."cancellationRequestedAt" IS NOT NULL OR o.status<>'CONFIRMED' OR o."reserveUntil"<=clock_timestamp())) THEN RAISE EXCEPTION 'Order dispatch blocked' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER zz_order_transfer_update_guard BEFORE UPDATE ON "Transfer" FOR EACH ROW EXECUTE FUNCTION guard_order_transfer_update();
CREATE OR REPLACE FUNCTION guard_order_update() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Order history is immutable' USING ERRCODE='23514'; END IF;
 IF OLD.status IN ('CANCELLED','COMPLETED') OR NEW.version<>OLD.version+1 OR (to_jsonb(NEW)-ARRAY['status','cancelledAt','cancelReason','version','updatedAt','confirmedAt','reserveUntil','agreedItemsKopecks','completedAt','failedAttempts','blockedUntil','firstName','lastName','phone','email']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','cancelledAt','cancelReason','version','updatedAt','confirmedAt','reserveUntil','agreedItemsKopecks','completedAt','failedAttempts','blockedUntil','firstName','lastName','phone','email']) OR NOT (NEW.status=OLD.status OR NEW.status='CANCELLED' OR (OLD.status='PENDING_CONFIRMATION' AND NEW.status='CONFIRMED') OR (OLD.status='CONFIRMED' AND NEW.status='PROCESSING') OR (OLD.status='PROCESSING' AND NEW.status='READY_FOR_PICKUP') OR (OLD.status='READY_FOR_PICKUP' AND NEW.status='COMPLETED')) OR (OLD."confirmedAt" IS NOT NULL AND NEW."confirmedAt" IS DISTINCT FROM OLD."confirmedAt") THEN RAISE EXCEPTION 'Invalid order transition' USING ERRCODE='23514'; END IF;
 IF (NEW."confirmedAt",NEW."reserveUntil") IS DISTINCT FROM (OLD."confirmedAt",OLD."reserveUntil") AND NOT (OLD.status='PENDING_CONFIRMATION' AND NEW.status='CONFIRMED') AND NOT (OLD.status='CONFIRMED' AND NEW.status=OLD.status AND NEW."confirmedAt"=OLD."confirmedAt" AND EXISTS (SELECT 1 FROM "OrderHoldRevision" h WHERE h."orderId"=OLD.id AND h."orderVersion"=NEW.version AND h."previousUntil"=OLD."reserveUntil" AND h."nextUntil"=NEW."reserveUntil")) THEN RAISE EXCEPTION 'Invalid confirmation transition' USING ERRCODE='23514'; END IF;
 IF NEW."agreedItemsKopecks" IS DISTINCT FROM OLD."agreedItemsKopecks" AND (OLD.status='PENDING_CONFIRMATION' OR NEW.status<>OLD.status) THEN RAISE EXCEPTION 'Price adjustment requires active confirmed order' USING ERRCODE='23514'; END IF;
 IF (NEW."firstName",NEW."lastName",NEW.phone,NEW.email) IS DISTINCT FROM (OLD."firstName",OLD."lastName",OLD.phone,OLD.email) AND NEW.status<>OLD.status THEN RAISE EXCEPTION 'Contact update requires separate operation' USING ERRCODE='23514'; END IF;
 IF (NEW."failedAttempts",NEW."blockedUntil") IS DISTINCT FROM (OLD."failedAttempts",OLD."blockedUntil") AND OLD.status<>'READY_FOR_PICKUP' THEN RAISE EXCEPTION 'Code update requires pickup readiness' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION guard_order_hold() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF OLD.origin='ORDER' THEN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Order reservation history' USING ERRCODE='23514'; END IF;
  IF NEW."branchId" IS DISTINCT FROM OLD."branchId" AND NOT EXISTS (SELECT 1 FROM "Transfer" t JOIN "OrderItem" l ON l.id=t."orderItemId" WHERE t."reservationId"=OLD.id AND l."reservationId"=OLD.id AND t.status='RECEIVED' AND t."sourceBranchId"=OLD."branchId" AND t."destinationBranchId"=NEW."branchId") THEN RAISE EXCEPTION 'Invalid order receipt' USING ERRCODE='23514'; END IF;
  IF OLD.phase='CONFIRMED' AND NEW."expiresAt" IS DISTINCT FROM OLD."expiresAt" AND NOT EXISTS (SELECT 1 FROM "OrderItem" l JOIN "Order" o ON o.id=l."orderId" JOIN "OrderHoldRevision" h ON h."orderId"=o.id AND h."orderVersion"=o.version+1 WHERE l."reservationId"=OLD.id AND o.status='CONFIRMED' AND OLD.status='ACTIVE' AND NEW.status='ACTIVE' AND h."previousUntil"=OLD."expiresAt" AND h."nextUntil"=NEW."expiresAt") THEN RAISE EXCEPTION 'Invalid grouped hold revision' USING ERRCODE='23514'; END IF;
  IF (OLD."paymentState" NOT IN ('NOT_STARTED','CONFIRMED_UNPAID') AND NEW."paymentState" IN ('NOT_STARTED','CONFIRMED_UNPAID')) OR (to_jsonb(NEW)-ARRAY['status','releasedAt','paymentState','phase','confirmedAt','confirmedById','expiresAt','policyVersion','branchId']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','releasedAt','paymentState','phase','confirmedAt','confirmedById','expiresAt','policyVersion','branchId']) OR (OLD.phase='CONFIRMED' AND (NEW.phase,NEW."confirmedAt",NEW."confirmedById",NEW."policyVersion") IS DISTINCT FROM (OLD.phase,OLD."confirmedAt",OLD."confirmedById",OLD."policyVersion")) OR (OLD.phase='PENDING_CONFIRMATION' AND NEW.phase='PENDING_CONFIRMATION' AND (NEW."expiresAt",NEW."policyVersion") IS DISTINCT FROM (OLD."expiresAt",OLD."policyVersion")) OR (NEW.phase='CONFIRMED' AND OLD.phase='PENDING_CONFIRMATION' AND (OLD.status<>'ACTIVE' OR NEW.status<>'ACTIVE' OR NEW."confirmedAt">=OLD."expiresAt")) THEN RAISE EXCEPTION 'Order manages reservation' USING ERRCODE='23514'; END IF;
 ELSIF TG_OP='UPDATE' AND NEW.origin IS DISTINCT FROM OLD.origin THEN RAISE EXCEPTION 'Reservation origin immutable' USING ERRCODE='23514'; END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION guard_reservation_terminal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 PERFORM id FROM "Item" WHERE id=OLD."itemId" FOR UPDATE;
 IF OLD.status<>'ACTIVE' AND NEW.status IS DISTINCT FROM OLD.status THEN RAISE EXCEPTION 'Closed reservation is terminal' USING ERRCODE='23514'; END IF;
 IF NEW."itemId" IS DISTINCT FROM OLD."itemId" OR (OLD."reservedPriceKopecks" IS NOT NULL AND NEW."reservedPriceKopecks" IS DISTINCT FROM OLD."reservedPriceKopecks") OR
    (NEW."branchId" IS DISTINCT FROM OLD."branchId" AND NOT (pg_trigger_depth()>1 AND OLD.status='ACTIVE' AND EXISTS(SELECT 1 FROM "Transfer" WHERE "reservationId"=OLD.id AND status='RECEIVED' AND "sourceBranchId"=OLD."branchId" AND "destinationBranchId"=NEW."branchId"))) THEN
 RAISE EXCEPTION 'Reservation identity is immutable' USING ERRCODE='23514'; END IF;
 IF OLD.origin='ORDER' AND open_transfer(OLD."itemId") AND NEW.status<>OLD.status THEN RAISE EXCEPTION 'Order transfer blocks release' USING ERRCODE='23514'; END IF;
 IF pg_trigger_depth()=1 AND open_transfer(OLD."itemId") AND (NEW.status IN ('EXPIRED','COMPLETED') AND NEW.status<>OLD.status OR
   NEW.status='CANCELLED' AND OLD.status='ACTIVE' AND EXISTS(SELECT 1 FROM "Transfer" WHERE "itemId"=OLD."itemId" AND status IN ('REQUESTED','READY')) OR
   (NEW."extensionCount",NEW."codeDigest",NEW."customerName",NEW."customerPhone") IS DISTINCT FROM (OLD."extensionCount",OLD."codeDigest",OLD."customerName",OLD."customerPhone") OR (OLD.origin<>'ORDER' AND NEW."expiresAt" IS DISTINCT FROM OLD."expiresAt")) THEN
 RAISE EXCEPTION 'Transfer manages reservation' USING ERRCODE='23514'; END IF; RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION apply_transfer() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE arrival timestamptz;
BEGIN
 IF NEW."orderItemId" IS NULL AND (TG_OP='INSERT' OR NEW.status IN ('REQUESTED','READY','IN_TRANSIT','RETURNING')) THEN
   IF TG_OP='INSERT' OR NEW."expectedArrivalAt" IS DISTINCT FROM OLD."expectedArrivalAt" THEN
     UPDATE "Reservation" SET "expiresAt"=GREATEST(NEW."originalReservationExpiresAt",NEW."expectedArrivalAt"+make_interval(hours=>NEW."postArrivalHoldHours")) WHERE id=NEW."reservationId" AND status='ACTIVE';
   END IF;
 END IF;
 IF NEW.status='IN_TRANSIT' AND OLD.status='READY' THEN
   UPDATE "Item" SET status='IN_TRANSIT',version=version+1 WHERE id=NEW."itemId";
 ELSIF NEW.status IN ('RECEIVED','RETURNED') THEN
   arrival:=NEW."receivedAt"+make_interval(hours=>NEW."postArrivalHoldHours");
   UPDATE "Reservation" SET "branchId"=CASE WHEN NEW.status='RECEIVED' THEN NEW."destinationBranchId" ELSE NEW."sourceBranchId" END,
     "expiresAt"=CASE WHEN NEW."orderItemId" IS NOT NULL THEN "expiresAt" ELSE GREATEST(NEW."originalReservationExpiresAt",arrival) END WHERE id=NEW."reservationId" AND status='ACTIVE';
   UPDATE "Item" SET status=CASE WHEN NEW.damaged THEN 'INSPECTION'::"ItemStatus" ELSE 'AT_BRANCH'::"ItemStatus" END,
     "branchId"=CASE WHEN NEW.status='RECEIVED' THEN NEW."destinationBranchId" ELSE NEW."sourceBranchId" END, version=version+1 WHERE id=NEW."itemId";
 ELSE
   IF NEW.status='CANCELLED' AND NEW."orderItemId" IS NULL THEN UPDATE "Reservation" SET "expiresAt"=NEW."originalReservationExpiresAt" WHERE id=NEW."reservationId" AND status='ACTIVE'; END IF;
   UPDATE "Item" SET version=version+1 WHERE id=NEW."itemId";
 END IF;
 RETURN NULL;
END $$;
CREATE OR REPLACE FUNCTION check_order_consistency(oid uuid) RETURNS void LANGUAGE plpgsql AS $$ DECLARE o "Order"%ROWTYPE; n integer; amount numeric; agreed numeric; BEGIN
 SELECT * INTO o FROM "Order" WHERE id=oid FOR UPDATE; IF NOT FOUND THEN RETURN; END IF;
 SELECT count(*),sum(l."unitPriceKopecks"),sum(COALESCE(p."newPriceKopecks",l."unitPriceKopecks")) INTO n,amount,agreed FROM "OrderItem" l LEFT JOIN LATERAL (SELECT "newPriceKopecks" FROM "OrderPriceAdjustment" WHERE "orderItemId"=l.id ORDER BY "orderVersion" DESC LIMIT 1) p ON true WHERE l."orderId"=oid;
 IF n<1 OR n>20 OR amount IS DISTINCT FROM o."itemsTotalKopecks"::numeric OR agreed IS DISTINCT FROM COALESCE(o."agreedItemsKopecks",o."itemsTotalKopecks")::numeric OR EXISTS (SELECT 1 FROM "OrderItem" l JOIN "Reservation" r ON r.id=l."reservationId" LEFT JOIN "OrderItemVerification" v ON v."orderItemId"=l.id WHERE l."orderId"=oid AND (r.origin<>'ORDER' OR r."itemId"<>l."itemId" OR r."branchId" IS DISTINCT FROM COALESCE((SELECT t."destinationBranchId" FROM "Transfer" t WHERE t."orderItemId"=l.id AND t.status='RECEIVED' ORDER BY t."receivedAt" DESC,t.id DESC LIMIT 1),l."sourceBranchId") OR r."reservedPriceKopecks" IS DISTINCT FROM l."unitPriceKopecks" OR r."createdAt"<>o."createdAt" OR r.purpose::text<>CASE WHEN o."paymentMethod" IN ('CASH','CARD_PICKUP') THEN 'PICKUP' ELSE 'PURCHASE' END OR (o."confirmedAt" IS NULL AND (r.phase<>'PENDING_CONFIRMATION' OR r."expiresAt"<>o."confirmationDueAt")) OR (o."confirmedAt" IS NOT NULL AND (r.phase<>'CONFIRMED' OR r."expiresAt" IS DISTINCT FROM o."reserveUntil" OR r."confirmedAt" IS DISTINCT FROM o."confirmedAt" OR v.available IS DISTINCT FROM true OR r."confirmedById" IS DISTINCT FROM v."employeeId" OR v."branchId" IS DISTINCT FROM l."sourceBranchId" OR v."createdAt">o."confirmedAt")) OR (o.status IN ('PENDING_CONFIRMATION','CONFIRMED','PROCESSING','READY_FOR_PICKUP') AND r.status<>'ACTIVE') OR (o.status='CANCELLED' AND r.status::text<>CASE WHEN o."cancelReason" IN ('CONFIRMATION_TIMEOUT','RESERVATION_EXPIRED') THEN 'EXPIRED' ELSE 'CANCELLED' END) OR (o.status='COMPLETED' AND r.status<>'COMPLETED'))) THEN RAISE EXCEPTION 'Inconsistent order/reservations' USING ERRCODE='23514'; END IF;
 IF EXISTS (SELECT 1 FROM "OrderItem" l JOIN "Reservation" r ON r.id=l."reservationId" JOIN "Item" i ON i.id=l."itemId" WHERE l."orderId"=oid AND r.status='ACTIVE' AND (r."branchId"<>i."branchId" OR (i.status='IN_TRANSIT' AND NOT EXISTS (SELECT 1 FROM "Transfer" t WHERE t."orderItemId"=l.id AND t.status IN ('IN_TRANSIT','RETURNING'))))) THEN RAISE EXCEPTION 'Inconsistent active order location' USING ERRCODE='23514'; END IF;
 IF EXISTS (SELECT 1 FROM "Transfer" t JOIN "OrderItem" l ON l.id=t."orderItemId" WHERE l."orderId"=oid AND t.status IN ('REQUESTED','READY','IN_TRANSIT','RETURNING') AND o.status<>'CONFIRMED') THEN RAISE EXCEPTION 'Open transfer blocks order transition' USING ERRCODE='23514'; END IF;
 IF o.status IN ('PROCESSING','READY_FOR_PICKUP','COMPLETED') AND EXISTS(SELECT 1 FROM "OrderLogistics" g WHERE g."orderId"=oid AND g."cancellationRequestedAt" IS NOT NULL) THEN RAISE EXCEPTION 'Cancellation blocks pickup' USING ERRCODE='23514'; END IF;
 IF o.status IN ('PROCESSING','READY_FOR_PICKUP') AND EXISTS(SELECT 1 FROM "OrderItem" l JOIN "Item" i ON i.id=l."itemId" WHERE l."orderId"=oid AND i.status<>'AT_BRANCH') THEN RAISE EXCEPTION 'Stock not ready for pickup' USING ERRCODE='23514'; END IF;
 IF o.status IN ('PROCESSING','READY_FOR_PICKUP','COMPLETED') AND (o."fulfillmentMethod"<>'PICKUP' OR o."paymentMethod" NOT IN ('CASH','CARD_PICKUP') OR EXISTS(SELECT 1 FROM "OrderItem" l JOIN "Reservation" r ON r.id=l."reservationId" WHERE l."orderId"=oid AND r."branchId" IS DISTINCT FROM o."pickupBranchId")) THEN RAISE EXCEPTION 'Order not eligible for pickup' USING ERRCODE='23514'; END IF;
 IF o.status='COMPLETED' AND (o."completedAt">=o."reserveUntil" OR o."completedAt"<o."confirmedAt" OR EXISTS (SELECT 1 FROM "OrderItem" l JOIN "Reservation" r ON r.id=l."reservationId" LEFT JOIN "OfflineSale" s ON s."reservationId"=r.id LEFT JOIN "ReservationOperation" ro ON ro.id=s."operationId" LEFT JOIN "OrderOperation" oo ON oo.id::text=(ro.input->>'orderOperationId') LEFT JOIN LATERAL (SELECT "newPriceKopecks" FROM "OrderPriceAdjustment" WHERE "orderItemId"=l.id ORDER BY "orderVersion" DESC LIMIT 1) p ON true WHERE l."orderId"=oid AND (s.id IS NULL OR s."soldAt" IS DISTINCT FROM o."completedAt" OR r."releasedAt" IS DISTINCT FROM o."completedAt" OR oo."orderId" IS DISTINCT FROM oid OR oo.action IS DISTINCT FROM 'COMPLETE' OR oo."resultCode" IS DISTINCT FROM 200 OR (ro.input->>'orderId') IS DISTINCT FROM oid::text OR s."priceKopecks" IS DISTINCT FROM COALESCE(p."newPriceKopecks",l."unitPriceKopecks") OR s."paymentMethod"::text<>CASE WHEN o."paymentMethod"='CASH' THEN 'CASH' ELSE 'CARD' END))) THEN RAISE EXCEPTION 'Inconsistent order sales' USING ERRCODE='23514'; END IF;
 IF EXISTS(SELECT 1 FROM "OrderItem" l WHERE l."orderId"=oid AND (jsonb_typeof(l.snapshot->'photoRefs') IS DISTINCT FROM 'array' OR (SELECT count(*) FROM "OrderItemMedia" m WHERE m."orderItemId"=l.id)<>jsonb_array_length(l.snapshot->'photoRefs'))) THEN RAISE EXCEPTION 'Incomplete order media snapshot' USING ERRCODE='23514'; END IF;
END $$;
CREATE FUNCTION check_logistics_transfer() RETURNS trigger LANGUAGE plpgsql AS $$ DECLARE oid uuid; BEGIN
 IF NEW."orderItemId" IS NOT NULL THEN SELECT "orderId" INTO oid FROM "OrderItem" WHERE id=NEW."orderItemId"; PERFORM check_order_consistency(oid); END IF; RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER logistics_transfer_consistency AFTER INSERT OR UPDATE ON "Transfer" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_logistics_transfer();
CREATE FUNCTION guard_logistics_plan() RETURNS trigger LANGUAGE plpgsql AS $$ DECLARE o "Order"%ROWTYPE; BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Logistics history' USING ERRCODE='23514'; END IF;
 SELECT * INTO o FROM "Order" WHERE id=NEW."orderId" FOR UPDATE;
 IF o.status<>'CONFIRMED' OR (o."requestedDeliveryMode" IS NOT NULL AND NEW.mode<>o."requestedDeliveryMode") OR (o."fulfillmentMethod"='PICKUP' AND (NEW.mode<>'PICKUP' OR NEW."consolidationBranchId" IS DISTINCT FROM o."pickupBranchId" OR NEW."coordinatorBranchId" IS DISTINCT FROM o."pickupBranchId")) OR (o."fulfillmentMethod"='SHIPPING' AND NEW.mode='PICKUP') THEN RAISE EXCEPTION 'Invalid logistics plan' USING ERRCODE='23514'; END IF;
 IF TG_OP='INSERT' AND (NOT EXISTS(SELECT 1 FROM "Branch" b WHERE b.id=NEW."coordinatorBranchId" AND b.active) OR (NEW."consolidationBranchId" IS NOT NULL AND NOT EXISTS(SELECT 1 FROM "Branch" b WHERE b.id=NEW."consolidationBranchId" AND b.active)) OR NOT EXISTS(SELECT 1 FROM "Employee" e JOIN "User" u ON u.id=e."userId" WHERE e.id=NEW."responsibleEmployeeId" AND e.active AND e."deletedAt" IS NULL AND u.status='ACTIVE' AND (e.role='OWNER' OR (e.role='MANAGER' AND NEW.mode='PICKUP' AND EXISTS(SELECT 1 FROM "EmployeeBranch" a WHERE a."employeeId"=e.id AND a."branchId"=NEW."coordinatorBranchId"))))) THEN RAISE EXCEPTION 'Invalid logistics authority' USING ERRCODE='23514'; END IF;
 IF TG_OP='UPDATE' AND (NEW.version<>OLD.version+1 OR (to_jsonb(NEW)-ARRAY['version','updatedAt','cancellationRequestedAt','cancellationReason']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['version','updatedAt','cancellationRequestedAt','cancellationReason']) OR OLD."cancellationRequestedAt" IS NOT NULL) THEN RAISE EXCEPTION 'Logistics plan immutable' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER logistics_plan_guard BEFORE INSERT OR UPDATE OR DELETE ON "OrderLogistics" FOR EACH ROW EXECUTE FUNCTION guard_logistics_plan();
CREATE OR REPLACE FUNCTION guard_order_branch() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF OLD.active AND NOT NEW.active AND EXISTS(SELECT 1 FROM "Order" o WHERE o.status NOT IN ('CANCELLED','COMPLETED') AND (o."pickupBranchId"=OLD.id OR EXISTS(SELECT 1 FROM "OrderItem" l WHERE l."orderId"=o.id AND l."sourceBranchId"=OLD.id) OR EXISTS(SELECT 1 FROM "OrderLogistics" g WHERE g."orderId"=o.id AND OLD.id IN (g."coordinatorBranchId",g."consolidationBranchId")))) THEN RAISE EXCEPTION 'Order blocks branch deactivation' USING ERRCODE='23514'; END IF; RETURN NEW; END $$;
-- New operation receipts use the same immutable ledger as 08.2.
DO $$ DECLARE c record; n int:=0; BEGIN
 FOR c IN SELECT conname FROM pg_constraint WHERE conrelid='"OrderOperation"'::regclass AND contype='c' AND pg_get_constraintdef(oid) LIKE '%action%CREATE%' LOOP EXECUTE format('ALTER TABLE "OrderOperation" DROP CONSTRAINT %I',c.conname); n:=n+1; END LOOP;
 IF n<>1 THEN RAISE EXCEPTION 'Unexpected OrderOperation checks: %',n; END IF;
END $$;
ALTER TABLE "OrderOperation" ADD CHECK ((action='CREATE' AND "resultCode"=201) OR (action='CANCEL' AND "resultCode"=200) OR (action IN ('CONFIRM','REJECT','PROCESS','READY','PRICE','CONTACTS','COMPLETE','ADMIN_CANCEL','LOGISTICS_PLAN','LOGISTICS_EXTEND','DELIVERY_QUOTE','DELIVERY_DECISION','DELIVERY_ADDRESS','ISSUE_RESOLVE') AND "resultCode" IN (200,409) AND result IS NOT NULL AND jsonb_typeof(result)='object' AND (result->>'status') IS NOT DISTINCT FROM "resultCode"::text));
CREATE TABLE "DeliverySettings" (id int PRIMARY KEY DEFAULT 1 CHECK(id=1), carriers text[] NOT NULL DEFAULT ARRAY[]::text[], "quoteValidHours" int NOT NULL DEFAULT 48 CHECK("quoteValidHours" BETWEEN 1 AND 720), "preparationMinDays" int NOT NULL DEFAULT 1 CHECK("preparationMinDays" BETWEEN 1 AND 30), "preparationMaxDays" int NOT NULL DEFAULT 2 CHECK("preparationMaxDays" BETWEEN 1 AND 30 AND "preparationMaxDays">="preparationMinDays"), version int NOT NULL DEFAULT 1 CHECK(version>0), "updatedAt" timestamptz(3) NOT NULL DEFAULT now(), "updatedById" uuid REFERENCES "Employee"(id) ON DELETE RESTRICT ON UPDATE CASCADE);
INSERT INTO "DeliverySettings"(id) VALUES(1);
CREATE TABLE "OrderAddressRevision" (id uuid PRIMARY KEY, "orderId" uuid NOT NULL REFERENCES "Order"(id) ON DELETE RESTRICT ON UPDATE CASCADE, version int NOT NULL CHECK(version>0), address jsonb NOT NULL CHECK(jsonb_typeof(address)='object'), "createdAt" timestamptz(3) NOT NULL DEFAULT now(), UNIQUE("orderId",version));
CREATE TRIGGER order_address_immutable BEFORE UPDATE OR DELETE ON "OrderAddressRevision" FOR EACH ROW EXECUTE FUNCTION order_history_immutable();
CREATE TYPE "ShipmentStatus" AS ENUM ('PLANNED','PREPARING','READY_TO_SHIP','SHIPPED','DELIVERED','CANCELLED');
CREATE TABLE "DeliveryQuote" (id uuid PRIMARY KEY, "logisticsId" uuid NOT NULL REFERENCES "OrderLogistics"(id) ON DELETE RESTRICT ON UPDATE CASCADE, "employeeId" uuid NOT NULL REFERENCES "Employee"(id) ON DELETE RESTRICT ON UPDATE CASCADE, version int NOT NULL CHECK(version>0), "planVersion" int NOT NULL CHECK("planVersion">0), "priceVersion" int NOT NULL CHECK("priceVersion">=0), "addressVersion" int NOT NULL CHECK("addressVersion">=0), "settingsVersion" int NOT NULL CHECK("settingsVersion">0), "originalItemsKopecks" bigint NOT NULL CHECK("originalItemsKopecks">0), "agreedItemsKopecks" bigint NOT NULL CHECK("agreedItemsKopecks">0 AND "agreedItemsKopecks"<="originalItemsKopecks"), "deliveryKopecks" bigint NOT NULL CHECK("deliveryKopecks">=0), "totalKopecks" bigint NOT NULL, "recipientSnapshot" jsonb NOT NULL CHECK(jsonb_typeof("recipientSnapshot")='object'), "createdAt" timestamptz(3) NOT NULL DEFAULT now(), "expiresAt" timestamptz(3) NOT NULL, UNIQUE("logisticsId",version), CHECK("totalKopecks"::numeric="agreedItemsKopecks"::numeric+"deliveryKopecks"::numeric), CHECK("expiresAt">"createdAt"));
CREATE TABLE "DeliveryConsent" (id uuid PRIMARY KEY, "quoteId" uuid NOT NULL UNIQUE REFERENCES "DeliveryQuote"(id) ON DELETE RESTRICT ON UPDATE CASCADE, accepted boolean NOT NULL, "createdAt" timestamptz(3) NOT NULL DEFAULT now());
CREATE TABLE "Shipment" (id uuid PRIMARY KEY, status "ShipmentStatus" NOT NULL DEFAULT 'PLANNED' CHECK(status='PLANNED'), "declaredValueKopecks" bigint NOT NULL CHECK("declaredValueKopecks">0), "trackingNumber" text CHECK("trackingNumber" IS NULL), "shippedAt" timestamptz(3) CHECK("shippedAt" IS NULL), "deliveredAt" timestamptz(3) CHECK("deliveredAt" IS NULL), "quoteId" uuid NOT NULL REFERENCES "DeliveryQuote"(id) ON DELETE RESTRICT ON UPDATE CASCADE, "sourceBranchId" uuid NOT NULL REFERENCES "Branch"(id) ON DELETE RESTRICT ON UPDATE CASCADE, "carrierName" text NOT NULL CHECK(length(btrim("carrierName"))>0), "shippingMethod" text NOT NULL CHECK(length(btrim("shippingMethod"))>0), "deliveryKopecks" bigint NOT NULL CHECK("deliveryKopecks">=0), "insuredValueKopecks" bigint NOT NULL CHECK("insuredValueKopecks">0), "expectedDeliveryFrom" timestamptz(3) NOT NULL, "expectedDeliveryTo" timestamptz(3) NOT NULL, UNIQUE("quoteId","sourceBranchId"), CHECK("expectedDeliveryTo">="expectedDeliveryFrom"), CHECK("declaredValueKopecks"="insuredValueKopecks"));
CREATE TABLE "ShipmentItem" (id uuid PRIMARY KEY, "shipmentId" uuid NOT NULL REFERENCES "Shipment"(id) ON DELETE RESTRICT ON UPDATE CASCADE, "orderItemId" uuid NOT NULL REFERENCES "OrderItem"(id) ON DELETE RESTRICT ON UPDATE CASCADE, UNIQUE("shipmentId","orderItemId"));
CREATE TRIGGER delivery_quote_immutable BEFORE UPDATE OR DELETE ON "DeliveryQuote" FOR EACH ROW EXECUTE FUNCTION order_history_immutable();
CREATE TRIGGER delivery_consent_immutable BEFORE UPDATE OR DELETE ON "DeliveryConsent" FOR EACH ROW EXECUTE FUNCTION order_history_immutable();
CREATE TRIGGER shipment_immutable BEFORE UPDATE OR DELETE ON "Shipment" FOR EACH ROW EXECUTE FUNCTION order_history_immutable();
CREATE TRIGGER shipment_item_immutable BEFORE UPDATE OR DELETE ON "ShipmentItem" FOR EACH ROW EXECUTE FUNCTION order_history_immutable();
CREATE FUNCTION check_delivery_quote(qid uuid) RETURNS void LANGUAGE plpgsql AS $$ DECLARE q "DeliveryQuote"%ROWTYPE; g "OrderLogistics"%ROWTYPE; BEGIN
 SELECT * INTO q FROM "DeliveryQuote" WHERE id=qid; SELECT * INTO g FROM "OrderLogistics" WHERE id=q."logisticsId";
 IF (SELECT count(*) FROM "Shipment" WHERE "quoteId"=qid)<1 OR (SELECT COALESCE(sum("deliveryKopecks"),0) FROM "Shipment" WHERE "quoteId"=qid)<>q."deliveryKopecks" OR (g.mode='CONSOLIDATED_SHIPPING' AND (SELECT count(*) FROM "Shipment" WHERE "quoteId"=qid)<>1) OR EXISTS(SELECT 1 FROM "Shipment" s JOIN "ShipmentItem" si ON si."shipmentId"=s.id JOIN "OrderItem" l ON l.id=si."orderItemId" WHERE s."quoteId"=qid AND l."orderId"<>g."orderId") OR EXISTS(SELECT 1 FROM "OrderItem" l WHERE l."orderId"=g."orderId" AND (SELECT count(*) FROM "ShipmentItem" si JOIN "Shipment" s ON s.id=si."shipmentId" WHERE s."quoteId"=qid AND si."orderItemId"=l.id)<>1) THEN RAISE EXCEPTION 'Invalid delivery composition' USING ERRCODE='23514'; END IF;
END $$;
CREATE FUNCTION delivery_quote_consistency() RETURNS trigger LANGUAGE plpgsql AS $$ DECLARE qid uuid; BEGIN IF TG_TABLE_NAME='DeliveryQuote' THEN qid:=NEW.id; ELSIF TG_TABLE_NAME='Shipment' THEN qid:=NEW."quoteId"; ELSE SELECT "quoteId" INTO qid FROM "Shipment" WHERE id=NEW."shipmentId"; END IF; PERFORM check_delivery_quote(qid); RETURN NULL; END $$;
CREATE CONSTRAINT TRIGGER delivery_quote_check AFTER INSERT ON "DeliveryQuote" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION delivery_quote_consistency();
CREATE CONSTRAINT TRIGGER delivery_shipment_check AFTER INSERT ON "Shipment" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION delivery_quote_consistency();
CREATE CONSTRAINT TRIGGER delivery_shipment_item_check AFTER INSERT ON "ShipmentItem" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION delivery_quote_consistency();
CREATE OR REPLACE FUNCTION guard_order_price_adjustment() RETURNS trigger LANGUAGE plpgsql AS $$ DECLARE rec record; lim integer; previous bigint; BEGIN
 SELECT l."unitPriceKopecks" AS original,i."priceKopecks" AS catalog,o.version AS version,o.status AS status,COALESCE(o."pickupBranchId",(SELECT g."coordinatorBranchId" FROM "OrderLogistics" g WHERE g."orderId"=o.id)) AS pickup,e.role AS role,e.active AS active,e."deletedAt" AS deleted,u.status AS user_status,o."reserveUntil" AS deadline INTO rec
 FROM "OrderItem" l JOIN "Order" o ON o.id=l."orderId" JOIN "Item" i ON i.id=l."itemId" JOIN "Employee" e ON e.id=NEW."employeeId" JOIN "User" u ON u.id=e."userId" WHERE l.id=NEW."orderItemId";
 IF NOT FOUND OR rec.status NOT IN ('CONFIRMED','PROCESSING','READY_FOR_PICKUP') OR NOT rec.active OR rec.deleted IS NOT NULL OR rec.user_status<>'ACTIVE' OR NEW."orderVersion"<>rec.version+1 OR NEW."createdAt">=rec.deadline OR NEW."catalogPriceKopecks" IS DISTINCT FROM rec.catalog OR NEW."baseKopecks" IS DISTINCT FROM LEAST(rec.original,rec.catalog) OR (rec.role<>'OWNER' AND NOT EXISTS(SELECT 1 FROM "EmployeeBranch" a JOIN "Branch" b ON b.id=a."branchId" WHERE a."employeeId"=NEW."employeeId" AND a."branchId"=rec.pickup AND b.active)) THEN RAISE EXCEPTION 'Invalid order price adjustment' USING ERRCODE='23514'; END IF;
 SELECT CASE rec.role WHEN 'STAFF' THEN "staffDiscountLimitBps" WHEN 'MANAGER' THEN "managerDiscountLimitBps" ELSE NULL END INTO lim FROM "SalesSettings" WHERE id=1 AND version=NEW."settingsVersion";
 IF NOT FOUND OR NEW."discountLimitSnapshot" IS DISTINCT FROM lim THEN RAISE EXCEPTION 'Invalid discount policy snapshot' USING ERRCODE='23514'; END IF;
 SELECT "newPriceKopecks" INTO previous FROM "OrderPriceAdjustment" WHERE "orderItemId"=NEW."orderItemId" ORDER BY "orderVersion" DESC LIMIT 1;
 IF NEW."previousPriceKopecks" IS DISTINCT FROM COALESCE(previous,rec.original) THEN RAISE EXCEPTION 'Invalid previous price' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;

-- Historical issues remain immutable; resolution is a separate receipt.
ALTER TABLE "OrderIssue" ADD COLUMN "resolvedAt" timestamptz(3);
ALTER TABLE "OrderIssue" DROP CONSTRAINT "OrderIssue_orderId_code_key";
CREATE INDEX ON "OrderIssue"("orderId",code);
CREATE UNIQUE INDEX "OrderIssue_one_open_code" ON "OrderIssue"("orderId",code) WHERE "resolvedAt" IS NULL;
CREATE TABLE "OrderIssueResolution" (id uuid PRIMARY KEY, "issueId" uuid NOT NULL UNIQUE REFERENCES "OrderIssue"(id) ON DELETE RESTRICT ON UPDATE CASCADE, "employeeId" uuid NOT NULL REFERENCES "Employee"(id) ON DELETE RESTRICT ON UPDATE CASCADE, reason text NOT NULL CHECK(length(btrim(reason))>0), "createdAt" timestamptz(3) NOT NULL DEFAULT now());
DROP TRIGGER order_issue_immutable ON "OrderIssue";
CREATE FUNCTION guard_issue_resolution() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Issue history immutable' USING ERRCODE='23514'; END IF;
 IF TG_OP='INSERT' THEN IF NEW."resolvedAt" IS NOT NULL THEN RAISE EXCEPTION 'Issue must start open' USING ERRCODE='23514'; END IF; RETURN NEW; END IF;
 IF OLD."resolvedAt" IS NOT NULL OR NEW."resolvedAt" IS NULL OR (to_jsonb(NEW)-'resolvedAt') IS DISTINCT FROM (to_jsonb(OLD)-'resolvedAt') OR NOT EXISTS(SELECT 1 FROM "OrderIssueResolution" r WHERE r."issueId"=OLD.id AND r."createdAt"=NEW."resolvedAt") THEN RAISE EXCEPTION 'Invalid issue resolution' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER order_issue_guard BEFORE INSERT OR UPDATE OR DELETE ON "OrderIssue" FOR EACH ROW EXECUTE FUNCTION guard_issue_resolution();
CREATE TRIGGER order_issue_resolution_immutable BEFORE UPDATE OR DELETE ON "OrderIssueResolution" FOR EACH ROW EXECUTE FUNCTION order_history_immutable();
CREATE FUNCTION check_issue_resolution() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM "OrderIssue" i WHERE i.id=NEW."issueId" AND i."resolvedAt"=NEW."createdAt" AND i.code NOT LIKE 'ITEM_%') THEN RAISE EXCEPTION 'Unresolved or unsafe issue' USING ERRCODE='23514'; END IF; RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER order_issue_resolution_check AFTER INSERT ON "OrderIssueResolution" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_issue_resolution();
-- A calculation is a snapshot, not an independently editable total.
CREATE FUNCTION guard_delivery_quote() RETURNS trigger LANGUAGE plpgsql AS $$ DECLARE o "Order"%ROWTYPE; g "OrderLogistics"%ROWTYPE; settings "DeliverySettings"%ROWTYPE; av int; addr jsonb; pv int; BEGIN
 SELECT * INTO g FROM "OrderLogistics" WHERE id=NEW."logisticsId";
 SELECT * INTO o FROM "Order" WHERE id=g."orderId" FOR UPDATE;
 SELECT * INTO settings FROM "DeliverySettings" WHERE id=1 FOR SHARE;
 SELECT version,address INTO av,addr FROM "OrderAddressRevision" WHERE "orderId"=o.id ORDER BY version DESC LIMIT 1;
 SELECT COALESCE(max(p."orderVersion"),0) INTO pv FROM "OrderPriceAdjustment" p JOIN "OrderItem" l ON l.id=p."orderItemId" WHERE l."orderId"=o.id;
 IF o.status<>'CONFIRMED' OR g.mode='PICKUP' OR g."cancellationRequestedAt" IS NOT NULL OR NEW."planVersion"<>g.version OR NEW.version<>(SELECT COALESCE(max(version),0)+1 FROM "DeliveryQuote" WHERE "logisticsId"=g.id) OR NEW."priceVersion"<>pv OR NEW."addressVersion"<>COALESCE(av,0) OR NEW."settingsVersion"<>settings.version OR NEW."originalItemsKopecks"<>o."itemsTotalKopecks" OR NEW."agreedItemsKopecks"<>COALESCE(o."agreedItemsKopecks",o."itemsTotalKopecks") OR NEW."expiresAt">o."reserveUntil" OR NEW."expiresAt">NEW."createdAt"+make_interval(hours=>settings."quoteValidHours") OR NEW."recipientSnapshot" IS DISTINCT FROM jsonb_build_object('address',COALESCE(addr,o."deliveryAddress"),'firstName',o."firstName",'lastName',o."lastName",'phone',o.phone,'email',o.email) OR NOT EXISTS(SELECT 1 FROM "Employee" e JOIN "User" u ON u.id=e."userId" WHERE e.id=NEW."employeeId" AND e.active AND e."deletedAt" IS NULL AND u.status='ACTIVE' AND (e.role='OWNER' OR (e.role='MANAGER' AND EXISTS(SELECT 1 FROM "EmployeeBranch" a WHERE a."employeeId"=e.id AND a."branchId"=g."coordinatorBranchId")))) THEN RAISE EXCEPTION 'Invalid delivery quote' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER delivery_quote_guard BEFORE INSERT ON "DeliveryQuote" FOR EACH ROW EXECUTE FUNCTION guard_delivery_quote();
CREATE FUNCTION guard_shipment_composition() RETURNS trigger LANGUAGE plpgsql AS $$ DECLARE qid uuid; BEGIN
 IF TG_TABLE_NAME='Shipment' THEN qid:=NEW."quoteId"; IF NOT EXISTS(SELECT 1 FROM "DeliverySettings" WHERE id=1 AND NEW."carrierName"=ANY(carriers)) THEN RAISE EXCEPTION 'Unapproved carrier' USING ERRCODE='23514'; END IF;
 ELSE SELECT "quoteId" INTO qid FROM "Shipment" WHERE id=NEW."shipmentId"; END IF;
 IF EXISTS(SELECT 1 FROM "AuditEvent" a WHERE a."objectType"='Order' AND a.action='ORDER_DELIVERY_QUOTE' AND a.changes->>'quoteId'=qid::text) THEN RAISE EXCEPTION 'Quote composition sealed' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER shipment_composition_guard BEFORE INSERT ON "Shipment" FOR EACH ROW EXECUTE FUNCTION guard_shipment_composition();
CREATE TRIGGER shipment_item_composition_guard BEFORE INSERT ON "ShipmentItem" FOR EACH ROW EXECUTE FUNCTION guard_shipment_composition();
CREATE FUNCTION check_quote_seal() RETURNS trigger LANGUAGE plpgsql AS $$ DECLARE oid uuid; BEGIN
 SELECT "orderId" INTO oid FROM "OrderLogistics" WHERE id=NEW."logisticsId";
 IF NOT EXISTS(SELECT 1 FROM "AuditEvent" a WHERE a."objectType"='Order' AND a."objectId"=oid::text AND a.action='ORDER_DELIVERY_QUOTE' AND a."actorId"=NEW."employeeId" AND a.changes->>'quoteId'=NEW.id::text) THEN RAISE EXCEPTION 'Missing quote audit' USING ERRCODE='23514'; END IF;
 IF EXISTS(SELECT 1 FROM "Shipment" s WHERE s."quoteId"=NEW.id AND (NOT EXISTS(SELECT 1 FROM "ShipmentItem" si WHERE si."shipmentId"=s.id) OR s."insuredValueKopecks" IS DISTINCT FROM (SELECT sum(COALESCE(p."newPriceKopecks",l."unitPriceKopecks"))::bigint FROM "ShipmentItem" si JOIN "OrderItem" l ON l.id=si."orderItemId" LEFT JOIN LATERAL (SELECT "newPriceKopecks" FROM "OrderPriceAdjustment" WHERE "orderItemId"=l.id AND "orderVersion"<=NEW."priceVersion" ORDER BY "orderVersion" DESC LIMIT 1) p ON true WHERE si."shipmentId"=s.id))) THEN RAISE EXCEPTION 'Incorrect declared shipment value' USING ERRCODE='23514'; END IF;
 IF EXISTS(SELECT 1 FROM "Shipment" s JOIN "ShipmentItem" si ON si."shipmentId"=s.id JOIN "OrderItem" l ON l.id=si."orderItemId" JOIN "Reservation" r ON r.id=l."reservationId" JOIN "OrderLogistics" g ON g.id=NEW."logisticsId" WHERE s."quoteId"=NEW.id AND s."sourceBranchId" IS DISTINCT FROM COALESCE(g."consolidationBranchId",r."branchId")) THEN RAISE EXCEPTION 'Wrong shipment branch' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER delivery_quote_seal AFTER INSERT ON "DeliveryQuote" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_quote_seal();
CREATE FUNCTION guard_delivery_consent() RETURNS trigger LANGUAGE plpgsql AS $$ DECLARE q "DeliveryQuote"%ROWTYPE; g "OrderLogistics"%ROWTYPE; o "Order"%ROWTYPE; pv int; av int; addr jsonb; BEGIN
 SELECT * INTO q FROM "DeliveryQuote" WHERE id=NEW."quoteId";
 SELECT * INTO g FROM "OrderLogistics" WHERE id=q."logisticsId";
 SELECT * INTO o FROM "Order" WHERE id=g."orderId" FOR UPDATE;
 SELECT COALESCE(max(p."orderVersion"),0) INTO pv FROM "OrderPriceAdjustment" p JOIN "OrderItem" l ON l.id=p."orderItemId" WHERE l."orderId"=o.id;
 SELECT version,address INTO av,addr FROM "OrderAddressRevision" WHERE "orderId"=o.id ORDER BY version DESC LIMIT 1;
 IF o.status<>'CONFIRMED' OR g."cancellationRequestedAt" IS NOT NULL OR q."planVersion"<>g.version OR q."priceVersion"<>pv OR q."addressVersion"<>COALESCE(av,0) OR q.version<>(SELECT max(version) FROM "DeliveryQuote" WHERE "logisticsId"=g.id) OR q."expiresAt"<=clock_timestamp() OR o."reserveUntil"<=clock_timestamp() OR q."agreedItemsKopecks"<>COALESCE(o."agreedItemsKopecks",o."itemsTotalKopecks") OR q."recipientSnapshot" IS DISTINCT FROM jsonb_build_object('address',COALESCE(addr,o."deliveryAddress"),'firstName',o."firstName",'lastName',o."lastName",'phone',o.phone,'email',o.email) THEN RAISE EXCEPTION 'Stale delivery consent' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER delivery_consent_guard BEFORE INSERT ON "DeliveryConsent" FOR EACH ROW EXECUTE FUNCTION guard_delivery_consent();
CREATE FUNCTION check_delivery_consent_receipt() RETURNS trigger LANGUAGE plpgsql AS $$ DECLARE oid uuid; BEGIN
 SELECT g."orderId" INTO oid FROM "DeliveryQuote" q JOIN "OrderLogistics" g ON g.id=q."logisticsId" WHERE q.id=NEW."quoteId";
 IF NOT EXISTS(SELECT 1 FROM "OrderOperation" op WHERE op."orderId"=oid AND op.action='DELIVERY_DECISION' AND op."resultCode"=200 AND op.result->'result'->>'quoteId'=NEW."quoteId"::text AND op.result->'result'->>'accepted'=NEW.accepted::text) THEN RAISE EXCEPTION 'Missing customer decision receipt' USING ERRCODE='23514'; END IF; RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER delivery_consent_receipt AFTER INSERT ON "DeliveryConsent" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_delivery_consent_receipt();
CREATE FUNCTION guard_order_address() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM "Order" o WHERE o.id=NEW."orderId" AND o."fulfillmentMethod"='SHIPPING' AND o.status IN ('PENDING_CONFIRMATION','CONFIRMED') AND NOT EXISTS(SELECT 1 FROM "OrderLogistics" g WHERE g."orderId"=o.id AND g."cancellationRequestedAt" IS NOT NULL)) OR NEW.version<>(SELECT COALESCE(max(version),0)+1 FROM "OrderAddressRevision" WHERE "orderId"=NEW."orderId") THEN RAISE EXCEPTION 'Invalid address revision' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER order_address_guard BEFORE INSERT ON "OrderAddressRevision" FOR EACH ROW EXECUTE FUNCTION guard_order_address();
CREATE FUNCTION check_order_address_receipt() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM "OrderOperation" op WHERE op."orderId"=NEW."orderId" AND op.action='DELIVERY_ADDRESS' AND op."resultCode"=200 AND op.result->'result'->>'addressRevisionId'=NEW.id::text) THEN RAISE EXCEPTION 'Missing address receipt' USING ERRCODE='23514'; END IF; RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER order_address_receipt AFTER INSERT ON "OrderAddressRevision" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_order_address_receipt();
COMMIT;

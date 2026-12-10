BEGIN;
CREATE TYPE "ReservationOrigin" AS ENUM ('EMPLOYEE','ORDER');
CREATE TYPE "ReservationPhase" AS ENUM ('PENDING_CONFIRMATION','CONFIRMED');
CREATE TYPE "OrderStatus" AS ENUM ('PENDING_CONFIRMATION','CANCELLED');
CREATE TYPE "OrderFulfillment" AS ENUM ('PICKUP','SHIPPING');
CREATE TYPE "OrderPaymentMethod" AS ENUM ('CARD_ONLINE','SBP','CASH','CARD_PICKUP');
CREATE TYPE "OrderCancelReason" AS ENUM ('CUSTOMER_CANCELLED','CONFIRMATION_TIMEOUT','RESERVATION_EXPIRED');
ALTER TABLE "Reservation" ALTER COLUMN "createdById" DROP NOT NULL,
 ADD COLUMN origin "ReservationOrigin" NOT NULL DEFAULT 'EMPLOYEE', ADD COLUMN phase "ReservationPhase" NOT NULL DEFAULT 'CONFIRMED',
 ADD COLUMN "confirmedAt" timestamptz(3), ADD COLUMN "confirmedById" uuid REFERENCES "Employee"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 ADD CHECK ((origin='EMPLOYEE' AND "createdById" IS NOT NULL AND phase='CONFIRMED') OR (origin='ORDER' AND "createdById" IS NULL AND phase='PENDING_CONFIRMATION' AND "confirmedAt" IS NULL AND "confirmedById" IS NULL));
ALTER TABLE "ReservationSettings" ADD COLUMN "confirmationMinutes" integer NOT NULL DEFAULT 30 CHECK ("confirmationMinutes" BETWEEN 1 AND 720);
CREATE SEQUENCE order_number_seq;
CREATE FUNCTION next_order_number() RETURNS text LANGUAGE plpgsql VOLATILE AS $$ DECLARE n text; BEGIN n:=nextval('order_number_seq')::text; RETURN 'JM-'||lpad(n,greatest(6,length(n)),'0'); END $$;
CREATE TABLE "Order" (
 id uuid PRIMARY KEY, number text NOT NULL UNIQUE DEFAULT next_order_number(),
 "customerId" uuid REFERENCES "CustomerProfile"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 "guestSessionId" uuid REFERENCES "Session"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 "guestAccessDigest" text, "guestAccessExpiresAt" timestamptz(3), status "OrderStatus" NOT NULL DEFAULT 'PENDING_CONFIRMATION',
 "firstName" text NOT NULL, "lastName" text, phone text NOT NULL, email text NOT NULL,
 "fulfillmentMethod" "OrderFulfillment" NOT NULL, "paymentMethod" "OrderPaymentMethod" NOT NULL,
 "pickupBranchId" uuid REFERENCES "Branch"(id) ON DELETE RESTRICT ON UPDATE CASCADE, "deliveryAddress" jsonb, comment text,
 "itemsTotalKopecks" bigint NOT NULL CHECK ("itemsTotalKopecks">0), "deliveryKopecks" bigint, "totalKopecks" bigint, currency char(3) NOT NULL DEFAULT 'RUB' CHECK (currency='RUB'),
 "confirmationDueAt" timestamptz(3) NOT NULL, "confirmedAt" timestamptz(3), "cancelledAt" timestamptz(3), "cancelReason" "OrderCancelReason", version integer NOT NULL DEFAULT 1 CHECK(version>0),
 "createdAt" timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "consentId" uuid NOT NULL UNIQUE REFERENCES "ConsentEvent"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 CHECK (("customerId" IS NOT NULL AND "guestSessionId" IS NULL AND "guestAccessDigest" IS NULL AND "guestAccessExpiresAt" IS NULL) OR ("customerId" IS NULL AND "guestSessionId" IS NOT NULL AND "guestAccessDigest" IS NOT NULL AND "guestAccessExpiresAt" IS NOT NULL)),
 CHECK (("fulfillmentMethod"='PICKUP' AND "pickupBranchId" IS NOT NULL AND "deliveryAddress" IS NULL AND "deliveryKopecks" IS NOT DISTINCT FROM 0 AND "totalKopecks" IS NOT DISTINCT FROM "itemsTotalKopecks") OR ("fulfillmentMethod"='SHIPPING' AND "pickupBranchId" IS NULL AND "deliveryAddress" IS NOT NULL AND "paymentMethod" IN ('CARD_ONLINE','SBP') AND "deliveryKopecks" IS NULL AND "totalKopecks" IS NULL)),
 CHECK ("confirmationDueAt">"createdAt" AND "confirmedAt" IS NULL),
 CHECK ((status='PENDING_CONFIRMATION' AND "cancelledAt" IS NULL AND "cancelReason" IS NULL) OR (status='CANCELLED' AND "cancelledAt" IS NOT NULL AND "cancelReason" IS NOT NULL AND "cancelledAt">="createdAt"))
);
CREATE TABLE "OrderItem" (
 id uuid PRIMARY KEY, "orderId" uuid NOT NULL REFERENCES "Order"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 "itemId" uuid NOT NULL REFERENCES "Item"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 "productId" uuid NOT NULL REFERENCES "Product"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 "reservationId" uuid NOT NULL UNIQUE REFERENCES "Reservation"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 "sourceBranchId" uuid NOT NULL REFERENCES "Branch"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 "unitPriceKopecks" bigint NOT NULL CHECK("unitPriceKopecks">0), currency char(3) NOT NULL DEFAULT 'RUB' CHECK(currency='RUB'), snapshot jsonb NOT NULL CHECK(jsonb_typeof(snapshot)='object'), "snapshotVersion" integer NOT NULL DEFAULT 1 CHECK("snapshotVersion">0), UNIQUE("orderId","itemId")
);
CREATE TABLE "OrderItemMedia" (id uuid PRIMARY KEY, "orderItemId" uuid NOT NULL REFERENCES "OrderItem"(id) ON DELETE RESTRICT ON UPDATE CASCADE, "assetId" uuid NOT NULL REFERENCES "Asset"(id) ON DELETE RESTRICT ON UPDATE CASCADE, checksum text NOT NULL, UNIQUE("orderItemId","assetId"));
CREATE TABLE "OrderOperation" (id uuid PRIMARY KEY, "ownerKey" text NOT NULL, action text NOT NULL CHECK(action IN ('CREATE','CANCEL')), fingerprint text NOT NULL, "resultCode" integer NOT NULL CHECK ((action='CREATE' AND "resultCode"=201) OR (action='CANCEL' AND "resultCode"=200)), "orderId" uuid NOT NULL REFERENCES "Order"(id) ON DELETE RESTRICT ON UPDATE CASCADE, "createdAt" timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX ON "Order"("customerId",status); CREATE INDEX ON "Order"("guestSessionId",status); CREATE INDEX ON "Order"(status,"confirmationDueAt"); CREATE INDEX ON "Order"("pickupBranchId",status);
CREATE INDEX ON "OrderItem"("itemId"); CREATE INDEX ON "OrderItem"("productId"); CREATE INDEX ON "OrderItem"("sourceBranchId"); CREATE INDEX ON "OrderItemMedia"("assetId"); CREATE INDEX ON "OrderOperation"("ownerKey","createdAt"); CREATE INDEX ON "OrderOperation"("orderId");
-- Immutable historical rows. 08.2 must explicitly extend the state machine.
CREATE FUNCTION order_history_immutable() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Order history is immutable' USING ERRCODE='23514'; END $$;
CREATE TRIGGER order_item_immutable BEFORE UPDATE OR DELETE ON "OrderItem" FOR EACH ROW EXECUTE FUNCTION order_history_immutable();
CREATE TRIGGER order_media_immutable BEFORE UPDATE OR DELETE ON "OrderItemMedia" FOR EACH ROW EXECUTE FUNCTION order_history_immutable();
CREATE TRIGGER order_operation_immutable BEFORE UPDATE OR DELETE ON "OrderOperation" FOR EACH ROW EXECUTE FUNCTION order_history_immutable();
CREATE FUNCTION guard_order_update() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Order history is immutable' USING ERRCODE='23514'; END IF;
 IF OLD.status<>'PENDING_CONFIRMATION' OR NEW.status<>'CANCELLED' OR NEW.version<>OLD.version+1 OR (to_jsonb(NEW)-ARRAY['status','cancelledAt','cancelReason','version','updatedAt']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','cancelledAt','cancelReason','version','updatedAt']) THEN RAISE EXCEPTION 'Invalid order transition' USING ERRCODE='23514'; END IF; RETURN NEW;
END $$;
CREATE TRIGGER order_update_guard BEFORE UPDATE OR DELETE ON "Order" FOR EACH ROW EXECUTE FUNCTION guard_order_update();
CREATE FUNCTION guard_order_hold() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF OLD.origin='ORDER' THEN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Order reservation history' USING ERRCODE='23514'; END IF;
  IF (OLD."paymentState" NOT IN ('NOT_STARTED','CONFIRMED_UNPAID') AND NEW."paymentState" IN ('NOT_STARTED','CONFIRMED_UNPAID')) OR NEW.status='COMPLETED' OR (to_jsonb(NEW)-ARRAY['status','releasedAt','paymentState']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','releasedAt','paymentState']) THEN RAISE EXCEPTION 'Order manages reservation' USING ERRCODE='23514'; END IF;
 ELSIF TG_OP='UPDATE' AND NEW.origin IS DISTINCT FROM OLD.origin THEN RAISE EXCEPTION 'Reservation origin immutable' USING ERRCODE='23514'; END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
END $$;
CREATE TRIGGER order_hold_guard BEFORE UPDATE OR DELETE ON "Reservation" FOR EACH ROW EXECUTE FUNCTION guard_order_hold();
CREATE FUNCTION check_order_consistency(oid uuid) RETURNS void LANGUAGE plpgsql AS $$ DECLARE o "Order"%ROWTYPE; n integer; amount numeric; BEGIN
 SELECT * INTO o FROM "Order" WHERE id=oid FOR UPDATE; IF NOT FOUND THEN RETURN; END IF;
 SELECT count(*),sum("unitPriceKopecks") INTO n,amount FROM "OrderItem" WHERE "orderId"=oid;
 IF n<1 OR n>20 OR amount IS DISTINCT FROM o."itemsTotalKopecks"::numeric OR EXISTS (SELECT 1 FROM "OrderItem" l JOIN "Reservation" r ON r.id=l."reservationId" WHERE l."orderId"=oid AND (r.origin<>'ORDER' OR r."itemId"<>l."itemId" OR r."branchId"<>l."sourceBranchId" OR r."reservedPriceKopecks" IS DISTINCT FROM l."unitPriceKopecks" OR r."createdAt"<>o."createdAt" OR r.purpose::text<>CASE WHEN o."paymentMethod" IN ('CASH','CARD_PICKUP') THEN 'PICKUP' ELSE 'PURCHASE' END OR r."expiresAt"<>o."confirmationDueAt" OR (o.status='PENDING_CONFIRMATION' AND r.status<>'ACTIVE') OR (o.status='CANCELLED' AND r.status NOT IN ('CANCELLED','EXPIRED')))) THEN RAISE EXCEPTION 'Inconsistent order/reservations' USING ERRCODE='23514'; END IF;
 IF EXISTS(SELECT 1 FROM "OrderItem" l WHERE l."orderId"=oid AND (jsonb_typeof(l.snapshot->'photoRefs') IS DISTINCT FROM 'array' OR (SELECT count(*) FROM "OrderItemMedia" m WHERE m."orderItemId"=l.id)<>jsonb_array_length(l.snapshot->'photoRefs'))) THEN RAISE EXCEPTION 'Incomplete order media snapshot' USING ERRCODE='23514'; END IF;
END $$;
CREATE FUNCTION order_consistency_trigger() RETURNS trigger LANGUAGE plpgsql AS $$ DECLARE oid uuid; BEGIN
 IF TG_TABLE_NAME='Order' THEN oid:=NEW.id;
 ELSIF TG_TABLE_NAME='OrderItem' THEN oid:=NEW."orderId";
 ELSE SELECT "orderId" INTO oid FROM "OrderItem" WHERE "reservationId"=NEW.id; IF NEW.origin='ORDER' AND oid IS NULL THEN RAISE EXCEPTION 'Order reservation must be linked' USING ERRCODE='23514'; END IF; END IF;
 IF oid IS NOT NULL THEN PERFORM check_order_consistency(oid); END IF; RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER order_consistency AFTER INSERT OR UPDATE ON "Order" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION order_consistency_trigger();
CREATE CONSTRAINT TRIGGER order_item_consistency AFTER INSERT ON "OrderItem" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION order_consistency_trigger();
CREATE CONSTRAINT TRIGGER order_reservation_consistency AFTER INSERT OR UPDATE ON "Reservation" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION order_consistency_trigger();
CREATE FUNCTION guard_order_transfer() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF EXISTS(SELECT 1 FROM "Reservation" WHERE "itemId"=NEW."itemId" AND origin='ORDER' AND status='ACTIVE') THEN RAISE EXCEPTION 'Order blocks transfer' USING ERRCODE='23514'; END IF; RETURN NEW; END $$;
CREATE TRIGGER zz_order_transfer_guard BEFORE INSERT ON "Transfer" FOR EACH ROW EXECUTE FUNCTION guard_order_transfer();
CREATE FUNCTION guard_order_branch() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF OLD.active AND NOT NEW.active AND EXISTS(SELECT 1 FROM "Order" o WHERE o.status='PENDING_CONFIRMATION' AND (o."pickupBranchId"=OLD.id OR EXISTS(SELECT 1 FROM "OrderItem" l WHERE l."orderId"=o.id AND l."sourceBranchId"=OLD.id))) THEN RAISE EXCEPTION 'Order blocks branch deactivation' USING ERRCODE='23514'; END IF; RETURN NEW; END $$;
CREATE TRIGGER order_branch_guard BEFORE UPDATE ON "Branch" FOR EACH ROW EXECUTE FUNCTION guard_order_branch();
CREATE FUNCTION guard_order_product() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.status='ARCHIVED' AND OLD.status<>NEW.status AND EXISTS(SELECT 1 FROM "OrderItem" l JOIN "Order" o ON o.id=l."orderId" WHERE l."productId"=OLD.id AND o.status='PENDING_CONFIRMATION') THEN RAISE EXCEPTION 'Order blocks product archive' USING ERRCODE='23514'; END IF; RETURN NEW; END $$;
CREATE TRIGGER order_product_guard BEFORE UPDATE ON "Product" FOR EACH ROW EXECUTE FUNCTION guard_order_product();
-- A historical photograph may be detached from a product, but not destroyed or replaced.
CREATE FUNCTION guard_order_asset() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF EXISTS(SELECT 1 FROM "OrderItemMedia" WHERE "assetId"=OLD.id) AND (NEW.state<>'READY' OR NEW.checksum<>OLD.checksum OR NEW."objectKey"<>OLD."objectKey" OR NEW."storageKind"<>OLD."storageKind" OR NEW."mimeType"<>OLD."mimeType") THEN RAISE EXCEPTION 'Order preserves historical asset' USING ERRCODE='23514'; END IF; RETURN NEW;
END $$;
CREATE TRIGGER order_asset_guard BEFORE UPDATE ON "Asset" FOR EACH ROW EXECUTE FUNCTION guard_order_asset();
CREATE FUNCTION guard_order_media_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 PERFORM id FROM "Asset" WHERE id=NEW."assetId" AND checksum=NEW.checksum AND state='READY' FOR SHARE;
 IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM "OrderItem" l WHERE l.id=NEW."orderItemId" AND l.snapshot->'photoRefs' @> jsonb_build_array(jsonb_build_object('assetId',NEW."assetId"::text,'checksum',NEW.checksum))) THEN RAISE EXCEPTION 'Invalid historical photo' USING ERRCODE='23514'; END IF; RETURN NEW;
END $$;
CREATE TRIGGER order_media_insert_guard BEFORE INSERT ON "OrderItemMedia" FOR EACH ROW EXECUTE FUNCTION guard_order_media_insert();
CREATE FUNCTION guard_order_line_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 PERFORM id FROM "Item" WHERE id=NEW."itemId" AND "productId"=NEW."productId" AND "branchId"=NEW."sourceBranchId" AND "priceKopecks"=NEW."unitPriceKopecks" AND status='AT_BRANCH' FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Invalid order stock snapshot' USING ERRCODE='23514'; END IF;
 PERFORM p.id FROM "Product" p JOIN "Category" c ON c.id=p."categoryId" WHERE p.id=NEW."productId" AND p.status='PUBLISHED' AND c.status='PUBLISHED' FOR SHARE OF p,c;
 IF NOT FOUND THEN RAISE EXCEPTION 'Order product unavailable' USING ERRCODE='23514'; END IF;
 PERFORM id FROM "Branch" WHERE id=NEW."sourceBranchId" AND active FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Order branch unavailable' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER order_line_insert_guard BEFORE INSERT ON "OrderItem" FOR EACH ROW EXECUTE FUNCTION guard_order_line_insert();
CREATE FUNCTION guard_order_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NEW.status<>'PENDING_CONFIRMATION' THEN RAISE EXCEPTION 'Order must start pending' USING ERRCODE='23514'; END IF;
 IF NEW."pickupBranchId" IS NOT NULL THEN
  PERFORM b.id FROM "Branch" b WHERE b.id=NEW."pickupBranchId" AND b.active AND EXISTS(SELECT 1 FROM "BranchService" s WHERE s."branchId"=b.id AND s.code='PICKUP') FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Pickup branch unavailable' USING ERRCODE='23514'; END IF;
 END IF;
 IF NOT EXISTS(SELECT 1 FROM "ConsentEvent" c JOIN "LegalVersion" v ON v.id=c."versionId" JOIN "LegalDocument" d ON d.id=v."documentId" WHERE c.id=NEW."consentId" AND c."customerId" IS NOT DISTINCT FROM NEW."customerId" AND c."guestSessionId" IS NOT DISTINCT FROM NEW."guestSessionId" AND c.action='ACCEPT' AND c.purpose='personal-data-consent' AND d.code=c.purpose AND v.status='PUBLISHED') THEN RAISE EXCEPTION 'Order consent missing' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER order_insert_guard BEFORE INSERT ON "Order" FOR EACH ROW EXECUTE FUNCTION guard_order_insert();
COMMIT;

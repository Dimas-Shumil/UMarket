BEGIN;
-- 09.5: sale is a stock realization, not a second payment.
ALTER TYPE "OfflinePaymentMethod" ADD VALUE 'PREPAID';
-- Retain all original release rules, only completed paid order holds may retain SUCCEEDED.
ALTER TABLE "Reservation" DROP CONSTRAINT "Reservation_release_check",
 ADD CONSTRAINT "Reservation_release_check" CHECK (
 (status='ACTIVE' AND "releasedAt" IS NULL) OR
 (status<>'ACTIVE' AND "releasedAt" IS NOT NULL AND ("paymentState" IN ('NOT_STARTED','CONFIRMED_UNPAID')
  OR (origin='ORDER' AND status='COMPLETED' AND "paymentState"='SUCCEEDED')))
 );
CREATE TABLE "FulfillmentEvent" (
 id uuid PRIMARY KEY,
 "orderId" uuid NOT NULL REFERENCES "Order"(id) ON DELETE RESTRICT,
 "paymentId" uuid NOT NULL REFERENCES "Payment"(id) ON DELETE RESTRICT,
 "paymentEventId" uuid NOT NULL REFERENCES "PaymentEvent"(id) ON DELETE RESTRICT,
 "shipmentId" uuid REFERENCES "Shipment"(id) ON DELETE RESTRICT,
 "employeeId" uuid NOT NULL REFERENCES "Employee"(id) ON DELETE RESTRICT,
 "branchId" uuid NOT NULL REFERENCES "Branch"(id) ON DELETE RESTRICT,
 "orderVersion" integer NOT NULL CHECK ("orderVersion">1),
 action text NOT NULL CHECK (action IN ('PICKUP_PROCESS','PICKUP_READY','PICKUP_CODE_REJECTED','PICKUP_HANDED_OVER','SHIPMENT_PREPARING','SHIPMENT_READY','SHIPMENT_DISPATCHED','SHIPMENT_DELIVERED')),
 fingerprint text NOT NULL CHECK(fingerprint ~ '^[a-f0-9]{64}$'),
 "trackingNumber" text,
 evidence text,
 "createdAt" timestamptz(3) NOT NULL,
 UNIQUE("orderId","orderVersion"),
 CHECK ((action LIKE 'SHIPMENT_%')=("shipmentId" IS NOT NULL)),
 CHECK ((action='SHIPMENT_DISPATCHED')=("trackingNumber" IS NOT NULL)),
 CHECK ((action='SHIPMENT_DELIVERED')=(evidence IS NOT NULL)),
 CHECK ("trackingNumber" IS NULL OR length(btrim("trackingNumber")) BETWEEN 1 AND 120),
 CHECK (evidence IS NULL OR length(btrim(evidence)) BETWEEN 1 AND 300)
);
CREATE INDEX ON "FulfillmentEvent"("shipmentId","orderVersion");
CREATE TABLE "FulfillmentItem" (
 "paymentItemId" uuid PRIMARY KEY REFERENCES "PaymentItem"(id) ON DELETE RESTRICT,
 "orderItemId" uuid NOT NULL UNIQUE REFERENCES "OrderItem"(id) ON DELETE RESTRICT,
 "saleId" uuid NOT NULL UNIQUE REFERENCES "OfflineSale"(id) ON DELETE RESTRICT,
 "eventId" uuid NOT NULL REFERENCES "FulfillmentEvent"(id) ON DELETE RESTRICT
);
CREATE INDEX ON "FulfillmentItem"("eventId");
CREATE TRIGGER fulfillment_event_immutable BEFORE UPDATE OR DELETE ON "FulfillmentEvent" FOR EACH ROW EXECUTE FUNCTION order_history_immutable();
CREATE TRIGGER fulfillment_item_immutable BEFORE UPDATE OR DELETE ON "FulfillmentItem" FOR EACH ROW EXECUTE FUNCTION order_history_immutable();

-- No real fulfillment is possible even through a direct write using the application database role.
CREATE FUNCTION fulfillment_qa_target() RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT current_database()='jewelry_market_test' AND COALESCE(host(inet_server_addr()) IN ('127.0.0.1','::1'),false)
$$;
CREATE FUNCTION fulfillment_covers(e "FulfillmentEvent", line uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT (e).action='PICKUP_HANDED_OVER' OR ((e).action='SHIPMENT_DELIVERED' AND EXISTS(
 SELECT 1 FROM "ShipmentItem" WHERE "shipmentId"=(e)."shipmentId" AND "orderItemId"=line))
$$;
CREATE FUNCTION guard_fulfillment_event() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE o "Order"%ROWTYPE; p "Payment"%ROWTYPE; g "OrderLogistics"%ROWTYPE; sh "Shipment"%ROWTYPE; prev text; bid uuid;
BEGIN
 SELECT * INTO o FROM "Order" WHERE id=NEW."orderId" FOR UPDATE;
 SELECT * INTO p FROM "Payment" WHERE id=NEW."paymentId" AND "orderId"=o.id;
 SELECT * INTO g FROM "OrderLogistics" WHERE id=p."logisticsId";
 IF NOT fulfillment_qa_target() OR p.id IS NULL OR p.status<>'SUCCEEDED'
 OR NOT (p.provider='FAKE' OR (p.provider='YOOKASSA' AND p."providerTest" IS TRUE))
 OR NOT EXISTS(SELECT 1 FROM "PaymentEvent" e WHERE e.id=NEW."paymentEventId" AND e."paymentId"=p.id AND e.version=p.version AND e.status='SUCCEEDED' AND e.source='PROVIDER' AND e.reason='PROVIDER_RESULT' AND e."createdAt"<=NEW."createdAt")
 OR g.id IS NULL OR g."orderId"<>o.id OR g."cancellationRequestedAt" IS NOT NULL OR o.status IN ('COMPLETED','CANCELLED','PENDING_CONFIRMATION')
 OR NEW."orderVersion"<>o.version+1 OR NEW."createdAt">clock_timestamp()+interval '1 second'
 OR EXISTS(SELECT 1 FROM "OrderIssue" WHERE "orderId"=o.id AND "resolvedAt" IS NULL)
 THEN RAISE EXCEPTION 'Paid fulfillment unavailable' USING ERRCODE='23514'; END IF;
 IF NEW."shipmentId" IS NULL THEN
  bid:=o."pickupBranchId";
  IF o."fulfillmentMethod"<>'PICKUP' OR NOT (
   (NEW.action='PICKUP_PROCESS' AND o.status='CONFIRMED') OR
   (NEW.action='PICKUP_READY' AND o.status='PROCESSING') OR
   (NEW.action IN ('PICKUP_CODE_REJECTED','PICKUP_HANDED_OVER') AND o.status='READY_FOR_PICKUP' AND (o."blockedUntil" IS NULL OR o."blockedUntil"<=NEW."createdAt"))
  ) THEN RAISE EXCEPTION 'Invalid paid pickup transition' USING ERRCODE='23514'; END IF;
 ELSE
  SELECT * INTO sh FROM "Shipment" WHERE id=NEW."shipmentId" AND "quoteId"=p."deliveryQuoteId";
  bid:=sh."sourceBranchId";
  SELECT action INTO prev FROM "FulfillmentEvent" WHERE "shipmentId"=sh.id ORDER BY "orderVersion" DESC LIMIT 1;
  IF o."fulfillmentMethod"<>'SHIPPING' OR sh.id IS NULL OR o.status NOT IN ('CONFIRMED','PROCESSING') OR NOT (
   (NEW.action='SHIPMENT_PREPARING' AND prev IS NULL) OR
   (NEW.action='SHIPMENT_READY' AND prev IS NOT DISTINCT FROM 'SHIPMENT_PREPARING') OR
   (NEW.action='SHIPMENT_DISPATCHED' AND prev IS NOT DISTINCT FROM 'SHIPMENT_READY') OR
   (NEW.action='SHIPMENT_DELIVERED' AND prev IS NOT DISTINCT FROM 'SHIPMENT_DISPATCHED')
  ) THEN RAISE EXCEPTION 'Invalid paid shipment transition' USING ERRCODE='23514'; END IF;
 END IF;
 IF bid IS NULL OR NEW."branchId" IS DISTINCT FROM bid OR NOT EXISTS(
  SELECT 1 FROM "Employee" e JOIN "User" u ON u.id=e."userId" JOIN "Branch" b ON b.id=bid AND b.active
  WHERE e.id=NEW."employeeId" AND e.active AND e."deletedAt" IS NULL AND u.status='ACTIVE' AND
  (e.role='OWNER' OR (e.role='MANAGER' AND EXISTS(SELECT 1 FROM "EmployeeBranch" a WHERE a."employeeId"=e.id AND a."branchId"=bid)))
 ) THEN RAISE EXCEPTION 'Invalid fulfillment authority' USING ERRCODE='23514'; END IF;
 IF EXISTS(SELECT 1 FROM "PaymentItem" pi JOIN "OrderItem" l ON l.id=pi."orderItemId" JOIN "Reservation" r ON r.id=pi."reservationId" JOIN "Item" i ON i.id=pi."itemId" JOIN "Product" pr ON pr.id=i."productId"
 WHERE pi."paymentId"=p.id AND (NEW."shipmentId" IS NULL OR EXISTS(SELECT 1 FROM "ShipmentItem" si WHERE si."shipmentId"=sh.id AND si."orderItemId"=l.id)) AND
 (r.status<>'ACTIVE' OR r."paymentState"<>'SUCCEEDED' OR r."branchId"<>bid OR i."branchId"<>bid OR i.status<>'AT_BRANCH' OR i."isDemo" OR pr."isDemo" OR pr.status='ARCHIVED' OR open_transfer(i.id)
 OR EXISTS(SELECT 1 FROM "FulfillmentItem" f WHERE f."paymentItemId"=pi.id))) THEN RAISE EXCEPTION 'Paid stock not available' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER fulfillment_event_guard BEFORE INSERT ON "FulfillmentEvent" FOR EACH ROW EXECUTE FUNCTION guard_fulfillment_event();

CREATE FUNCTION guard_fulfillment_item() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE e "FulfillmentEvent"%ROWTYPE; pi "PaymentItem"%ROWTYPE; s "OfflineSale"%ROWTYPE;
BEGIN
 SELECT * INTO e FROM "FulfillmentEvent" WHERE id=NEW."eventId";
 SELECT * INTO pi FROM "PaymentItem" WHERE id=NEW."paymentItemId";
 SELECT * INTO s FROM "OfflineSale" WHERE id=NEW."saleId";
 IF NOT fulfillment_qa_target() OR e.id IS NULL OR pi.id IS NULL OR s.id IS NULL
 OR pi."paymentId"<>e."paymentId" OR NEW."orderItemId"<>pi."orderItemId" OR NOT fulfillment_covers(e,pi."orderItemId")
 OR s."itemId"<>pi."itemId" OR s."reservationId" IS DISTINCT FROM pi."reservationId" OR s."branchId"<>pi."branchId" OR s."branchId"<>e."branchId"
 OR s."employeeId"<>e."employeeId" OR s."priceKopecks"<>pi."amountKopecks" OR s."catalogPriceKopecks"<>pi."catalogKopecks"
 OR s."paymentMethod"::text<>'PREPAID' OR s."soldAt"<>e."createdAt" OR NOT s.snapshot @> pi.snapshot
 OR NOT EXISTS(SELECT 1 FROM "ReservationOperation" ro WHERE ro.id=s."operationId" AND ro."actorId"=e."employeeId" AND ro.input->>'fulfillmentEventId'=e.id::text AND ro.input->>'orderId'=e."orderId"::text)
 OR NOT EXISTS(SELECT 1 FROM "Order" o WHERE o.id=e."orderId" AND o.version+1=e."orderVersion")
 THEN RAISE EXCEPTION 'Invalid fulfilled item' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER fulfillment_item_guard BEFORE INSERT ON "FulfillmentItem" FOR EACH ROW EXECUTE FUNCTION guard_fulfillment_item();

-- Prove the final transaction, including all items in the immutable paid shipment.
CREATE FUNCTION check_fulfillment_event() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE e "FulfillmentEvent"%ROWTYPE; o "Order"%ROWTYPE; n integer; expected integer; all_done boolean; target text;
BEGIN
 IF TG_TABLE_NAME='FulfillmentEvent' THEN e:=NEW; ELSE SELECT * INTO e FROM "FulfillmentEvent" WHERE id=NEW."eventId"; END IF;
 SELECT * INTO o FROM "Order" WHERE id=e."orderId" FOR UPDATE;
 SELECT count(*) INTO n FROM "FulfillmentItem" WHERE "eventId"=e.id;
 SELECT count(*) INTO expected FROM "PaymentItem" pi WHERE pi."paymentId"=e."paymentId" AND fulfillment_covers(e,pi."orderItemId");
 SELECT NOT EXISTS(SELECT 1 FROM "PaymentItem" pi WHERE pi."paymentId"=e."paymentId" AND NOT EXISTS(SELECT 1 FROM "FulfillmentItem" f WHERE f."paymentItemId"=pi.id)) INTO all_done;
 target:=CASE WHEN all_done THEN 'COMPLETED' WHEN e.action IN ('PICKUP_READY','PICKUP_CODE_REJECTED') THEN 'READY_FOR_PICKUP' ELSE 'PROCESSING' END;
 IF n<>expected OR o.version<>e."orderVersion" OR o.status::text<>target OR
 (all_done AND o."completedAt" IS DISTINCT FROM e."createdAt") OR
 NOT EXISTS(SELECT 1 FROM "AuditEvent" a WHERE a."objectId"=o.id::text AND a."objectType"='Order' AND a."actorId"=e."employeeId" AND a.action='ORDER_'||e.action AND a.changes->>'fulfillmentEventId'=e.id::text)
 THEN RAISE EXCEPTION 'Incomplete fulfillment transaction' USING ERRCODE='23514'; END IF;
 PERFORM check_order_consistency(o.id);
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER fulfillment_event_consistency AFTER INSERT ON "FulfillmentEvent" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_fulfillment_event();
CREATE CONSTRAINT TRIGGER fulfillment_item_consistency AFTER INSERT ON "FulfillmentItem" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_fulfillment_event();
CREATE OR REPLACE FUNCTION guard_payment_reservation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p "Payment"%ROWTYPE;
BEGIN
 IF OLD.origin<>'ORDER' THEN RETURN NEW; END IF;
 SELECT pay.* INTO p FROM "Payment" pay JOIN "OrderItem" l ON l."orderId"=pay."orderId" WHERE l."reservationId"=OLD.id ORDER BY pay.attempt DESC LIMIT 1;
 IF p.id IS NULL THEN
  IF NEW."paymentState"='SUCCEEDED' AND OLD."paymentState" IS DISTINCT FROM NEW."paymentState" THEN RAISE EXCEPTION 'Payment success requires ledger' USING ERRCODE='23514'; END IF;
  RETURN NEW;
 END IF;
 IF NEW."paymentState" IS DISTINCT FROM payment_hold_state(p.status) OR (NEW."paymentState" IS DISTINCT FROM OLD."paymentState" AND pg_trigger_depth()<=1) OR
    (p.status<>'CANCELLED' AND (NEW."expiresAt" IS DISTINCT FROM OLD."expiresAt" OR (NEW.status<>'ACTIVE' AND NOT (
 p.status='SUCCEEDED' AND NEW.status='COMPLETED' AND OLD.status='ACTIVE' AND EXISTS(
 SELECT 1 FROM "FulfillmentEvent" e JOIN "Order" o ON o.id=e."orderId" JOIN "OrderItem" l ON l."orderId"=o.id
 WHERE e."paymentId"=p.id AND l."reservationId"=OLD.id AND e."orderVersion"=o.version+1 AND fulfillment_covers(e,l.id) AND NEW."releasedAt"=e."createdAt"))))) THEN RAISE EXCEPTION 'Payment protects order reservation' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION guard_payment_order_edit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF payment_protected(OLD.id) AND ((to_jsonb(NEW)-ARRAY['version','updatedAt']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['version','updatedAt']) OR EXISTS(SELECT 1 FROM "FulfillmentEvent" e WHERE e."orderId"=OLD.id AND e."orderVersion"=NEW.version)) AND NOT ( (to_jsonb(NEW)-ARRAY['version','updatedAt','status','completedAt','failedAttempts','blockedUntil']) IS NOT DISTINCT FROM (to_jsonb(OLD)-ARRAY['version','updatedAt','status','completedAt','failedAttempts','blockedUntil'])
 AND EXISTS(SELECT 1 FROM "FulfillmentEvent" e JOIN "Payment" p ON p.id=e."paymentId" WHERE e."orderId"=OLD.id AND e."orderVersion"=NEW.version AND p.status='SUCCEEDED' AND (
 (e.action='PICKUP_CODE_REJECTED' AND NEW.status=OLD.status AND NEW."completedAt" IS NOT DISTINCT FROM OLD."completedAt" AND NEW."failedAttempts"=CASE WHEN OLD."blockedUntil" IS NOT NULL THEN 1 ELSE least(5,OLD."failedAttempts"+1) END AND NEW."blockedUntil" IS NOT DISTINCT FROM CASE WHEN NEW."failedAttempts"=5 THEN e."createdAt"+interval '15 minutes' ELSE NULL END)
 OR (e.action='PICKUP_READY' AND NEW.status='READY_FOR_PICKUP' AND (NEW."failedAttempts",NEW."blockedUntil") IS NOT DISTINCT FROM (OLD."failedAttempts",OLD."blockedUntil"))
 OR (e.action='PICKUP_HANDED_OVER' AND NEW.status='COMPLETED' AND NEW."failedAttempts"=0 AND NEW."blockedUntil" IS NULL)
 OR (e.action IN ('PICKUP_PROCESS','SHIPMENT_PREPARING','SHIPMENT_READY','SHIPMENT_DISPATCHED','SHIPMENT_DELIVERED') AND (NEW.status='PROCESSING' OR (e.action='SHIPMENT_DELIVERED' AND NEW.status='COMPLETED')) AND (NEW."failedAttempts",NEW."blockedUntil") IS NOT DISTINCT FROM (OLD."failedAttempts",OLD."blockedUntil"))
 ))) THEN RAISE EXCEPTION 'Payment freezes financial order terms' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION guard_order_update() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Order history is immutable' USING ERRCODE='23514'; END IF;
 IF OLD.status IN ('CANCELLED','COMPLETED') OR NEW.version<>OLD.version+1 OR (to_jsonb(NEW)-ARRAY['status','cancelledAt','cancelReason','version','updatedAt','confirmedAt','reserveUntil','agreedItemsKopecks','completedAt','failedAttempts','blockedUntil','firstName','lastName','phone','email']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','cancelledAt','cancelReason','version','updatedAt','confirmedAt','reserveUntil','agreedItemsKopecks','completedAt','failedAttempts','blockedUntil','firstName','lastName','phone','email']) OR NOT (NEW.status=OLD.status OR NEW.status='CANCELLED' OR (OLD.status='PENDING_CONFIRMATION' AND NEW.status='CONFIRMED') OR (OLD.status='CONFIRMED' AND NEW.status='PROCESSING') OR (OLD.status='PROCESSING' AND NEW.status='READY_FOR_PICKUP') OR (OLD.status='READY_FOR_PICKUP' AND NEW.status='COMPLETED') OR (OLD.status='PROCESSING' AND NEW.status='COMPLETED' AND OLD."fulfillmentMethod"='SHIPPING' AND EXISTS(SELECT 1 FROM "FulfillmentEvent" e WHERE e."orderId"=OLD.id AND e."orderVersion"=NEW.version AND e.action='SHIPMENT_DELIVERED'))) OR (OLD."confirmedAt" IS NOT NULL AND NEW."confirmedAt" IS DISTINCT FROM OLD."confirmedAt") THEN RAISE EXCEPTION 'Invalid order transition' USING ERRCODE='23514'; END IF;
 IF (NEW."confirmedAt",NEW."reserveUntil") IS DISTINCT FROM (OLD."confirmedAt",OLD."reserveUntil") AND NOT (OLD.status='PENDING_CONFIRMATION' AND NEW.status='CONFIRMED') AND NOT (OLD.status='CONFIRMED' AND NEW.status=OLD.status AND NEW."confirmedAt"=OLD."confirmedAt" AND EXISTS (SELECT 1 FROM "OrderHoldRevision" h WHERE h."orderId"=OLD.id AND h."orderVersion"=NEW.version AND h."previousUntil"=OLD."reserveUntil" AND h."nextUntil"=NEW."reserveUntil")) THEN RAISE EXCEPTION 'Invalid confirmation transition' USING ERRCODE='23514'; END IF;
 IF NEW."agreedItemsKopecks" IS DISTINCT FROM OLD."agreedItemsKopecks" AND (OLD.status='PENDING_CONFIRMATION' OR NEW.status<>OLD.status) THEN RAISE EXCEPTION 'Price adjustment requires active confirmed order' USING ERRCODE='23514'; END IF;
 IF (NEW."firstName",NEW."lastName",NEW.phone,NEW.email) IS DISTINCT FROM (OLD."firstName",OLD."lastName",OLD.phone,OLD.email) AND NEW.status<>OLD.status THEN RAISE EXCEPTION 'Contact update requires separate operation' USING ERRCODE='23514'; END IF;
 IF (NEW."failedAttempts",NEW."blockedUntil") IS DISTINCT FROM (OLD."failedAttempts",OLD."blockedUntil") AND OLD.status<>'READY_FOR_PICKUP' THEN RAISE EXCEPTION 'Code update requires pickup readiness' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION guard_sale_consistency() RETURNS trigger LANGUAGE plpgsql AS $$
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
      hold."reservedPriceKopecks" IS NULL OR s."originalPriceKopecks" <> LEAST(hold."reservedPriceKopecks",s."catalogPriceKopecks") OR (hold."releasedAt" >= hold."expiresAt" AND s."paymentMethod"::text<>'PREPAID') THEN
     RAISE EXCEPTION 'Inconsistent sale reservation' USING ERRCODE='23514'; END IF;
 ELSIF s."originalPriceKopecks" <> s."catalogPriceKopecks" THEN RAISE EXCEPTION 'Invalid free sale base' USING ERRCODE='23514';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM "ReservationOperation" o WHERE o.id=s."operationId" AND o."actorId"=s."employeeId" AND o.input->>'action'='SALE' AND o.outcome->'result'->>'id'=s.id::text) THEN
   RAISE EXCEPTION 'Missing matching operation receipt' USING ERRCODE='23514'; END IF;
 IF s."paymentMethod"::text='PREPAID' THEN
  IF NOT EXISTS(SELECT 1 FROM "FulfillmentItem" fi JOIN "FulfillmentEvent" e ON e.id=fi."eventId" JOIN "PaymentItem" pi ON pi.id=fi."paymentItemId" WHERE fi."saleId"=s.id AND pi."reservationId"=s."reservationId" AND hold."paymentState"='SUCCEEDED' AND hold."releasedAt"=e."createdAt") THEN RAISE EXCEPTION 'Prepaid sale requires fulfillment proof' USING ERRCODE='23514'; END IF;
 ELSIF s."reservationId" IS NOT NULL AND hold."paymentState"='SUCCEEDED' THEN RAISE EXCEPTION 'Paid sale cannot accept payment again' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
CREATE OR REPLACE FUNCTION check_payment_order(oid uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE p "Payment"%ROWTYPE; o "Order"%ROWTYPE;
BEGIN
 SELECT * INTO o FROM "Order" WHERE id=oid FOR UPDATE;
 IF NOT FOUND THEN RETURN; END IF;
 FOR p IN SELECT * FROM "Payment" WHERE "orderId"=oid LOOP
  IF (SELECT count(*) FROM "PaymentItem" WHERE "paymentId"=p.id)<>(SELECT count(*) FROM "OrderItem" WHERE "orderId"=oid) OR
     (SELECT sum("amountKopecks") FROM "PaymentItem" WHERE "paymentId"=p.id) IS DISTINCT FROM p."itemsKopecks"::numeric OR
     (SELECT count(*) FROM "PaymentEvent" WHERE "paymentId"=p.id)<>p.version OR
     NOT EXISTS(SELECT 1 FROM "PaymentEvent" e WHERE e."paymentId"=p.id AND e.version=p.version AND e.status=p.status) OR
     EXISTS(SELECT 1 FROM "PaymentCommand" c WHERE c."paymentId"=p.id AND ((c.action NOT IN ('SUBMIT_NOOP','OBSERVE_NOOP','RETRY_SUBMIT') AND NOT EXISTS(SELECT 1 FROM "PaymentEvent" e WHERE e."commandId"=c.id)) OR (c.action IN ('SUBMIT_NOOP','OBSERVE_NOOP','RETRY_SUBMIT') AND NOT EXISTS(SELECT 1 FROM "PaymentEvent" e WHERE e."paymentId"=p.id AND e.version=c."resultVersion" AND e.status=c."resultStatus")))) THEN
   RAISE EXCEPTION 'Incomplete financial ledger' USING ERRCODE='23514';
  END IF;
  IF p.status<>'CANCELLED' AND ((o.status<>'CONFIRMED' AND NOT (p.status='SUCCEEDED' AND EXISTS(SELECT 1 FROM "FulfillmentEvent" e WHERE e."paymentId"=p.id) AND o.status IN ('PROCESSING','READY_FOR_PICKUP','COMPLETED'))) OR o."reserveUntil" IS DISTINCT FROM p."reserveUntil" OR o."paymentMethod"<>p.method OR COALESCE(o."agreedItemsKopecks",o."itemsTotalKopecks")<>p."itemsKopecks" OR
     EXISTS(SELECT 1 FROM "OrderItem" l JOIN "Reservation" r ON r.id=l."reservationId" JOIN "Item" i ON i.id=l."itemId" WHERE l."orderId"=oid AND (r."paymentState" IS DISTINCT FROM payment_hold_state(p.status) OR open_transfer(i.id) OR NOT (
 (r.status='ACTIVE' AND i.status='AT_BRANCH' AND NOT EXISTS(SELECT 1 FROM "FulfillmentItem" fi WHERE fi."orderItemId"=l.id))
 OR (p.status='SUCCEEDED' AND r.status='COMPLETED' AND i.status='SOLD' AND EXISTS(SELECT 1 FROM "FulfillmentItem" fi JOIN "PaymentItem" pi ON pi.id=fi."paymentItemId" WHERE fi."orderItemId"=l.id AND pi."paymentId"=p.id))
 )))) THEN
   RAISE EXCEPTION 'Financial ledger and reservations disagree' USING ERRCODE='23514';
  END IF;
 END LOOP;
END $$;
CREATE OR REPLACE FUNCTION check_order_consistency(oid uuid) RETURNS void LANGUAGE plpgsql AS $$ DECLARE o "Order"%ROWTYPE; n integer; amount numeric; agreed numeric; paid boolean; BEGIN
 SELECT * INTO o FROM "Order" WHERE id=oid FOR UPDATE; IF NOT FOUND THEN RETURN; END IF;
 SELECT EXISTS(SELECT 1 FROM "FulfillmentEvent" e JOIN "Payment" p ON p.id=e."paymentId" WHERE e."orderId"=oid AND p.status='SUCCEEDED') INTO paid;
 SELECT count(*),sum(l."unitPriceKopecks"),sum(COALESCE(p."newPriceKopecks",l."unitPriceKopecks")) INTO n,amount,agreed FROM "OrderItem" l LEFT JOIN LATERAL (SELECT "newPriceKopecks" FROM "OrderPriceAdjustment" WHERE "orderItemId"=l.id ORDER BY "orderVersion" DESC LIMIT 1) p ON true WHERE l."orderId"=oid;
 IF n<1 OR n>20 OR amount IS DISTINCT FROM o."itemsTotalKopecks"::numeric OR agreed IS DISTINCT FROM COALESCE(o."agreedItemsKopecks",o."itemsTotalKopecks")::numeric OR EXISTS (SELECT 1 FROM "OrderItem" l JOIN "Reservation" r ON r.id=l."reservationId" LEFT JOIN "OrderItemVerification" v ON v."orderItemId"=l.id WHERE l."orderId"=oid AND (r.origin<>'ORDER' OR r."itemId"<>l."itemId" OR r."branchId" IS DISTINCT FROM COALESCE((SELECT t."destinationBranchId" FROM "Transfer" t WHERE t."orderItemId"=l.id AND t.status='RECEIVED' ORDER BY t."receivedAt" DESC,t.id DESC LIMIT 1),l."sourceBranchId") OR r."reservedPriceKopecks" IS DISTINCT FROM l."unitPriceKopecks" OR r."createdAt"<>o."createdAt" OR r.purpose::text<>CASE WHEN o."paymentMethod" IN ('CASH','CARD_PICKUP') THEN 'PICKUP' ELSE 'PURCHASE' END OR (o."confirmedAt" IS NULL AND (r.phase<>'PENDING_CONFIRMATION' OR r."expiresAt"<>o."confirmationDueAt")) OR (o."confirmedAt" IS NOT NULL AND (r.phase<>'CONFIRMED' OR r."expiresAt" IS DISTINCT FROM o."reserveUntil" OR r."confirmedAt" IS DISTINCT FROM o."confirmedAt" OR v.available IS DISTINCT FROM true OR r."confirmedById" IS DISTINCT FROM v."employeeId" OR v."branchId" IS DISTINCT FROM l."sourceBranchId" OR v."createdAt">o."confirmedAt")) OR (o.status IN ('PENDING_CONFIRMATION','CONFIRMED','PROCESSING','READY_FOR_PICKUP') AND r.status<>'ACTIVE' AND NOT (paid AND o.status='PROCESSING' AND r.status='COMPLETED' AND EXISTS(SELECT 1 FROM "FulfillmentItem" fi WHERE fi."orderItemId"=l.id))) OR (o.status='CANCELLED' AND r.status::text<>CASE WHEN o."cancelReason" IN ('CONFIRMATION_TIMEOUT','RESERVATION_EXPIRED') THEN 'EXPIRED' ELSE 'CANCELLED' END) OR (o.status='COMPLETED' AND r.status<>'COMPLETED'))) THEN RAISE EXCEPTION 'Inconsistent order/reservations' USING ERRCODE='23514'; END IF;
 IF EXISTS (SELECT 1 FROM "OrderItem" l JOIN "Reservation" r ON r.id=l."reservationId" JOIN "Item" i ON i.id=l."itemId" WHERE l."orderId"=oid AND r.status='ACTIVE' AND (r."branchId"<>i."branchId" OR (i.status='IN_TRANSIT' AND NOT EXISTS (SELECT 1 FROM "Transfer" t WHERE t."orderItemId"=l.id AND t.status IN ('IN_TRANSIT','RETURNING'))))) THEN RAISE EXCEPTION 'Inconsistent active order location' USING ERRCODE='23514'; END IF;
 IF EXISTS (SELECT 1 FROM "Transfer" t JOIN "OrderItem" l ON l.id=t."orderItemId" WHERE l."orderId"=oid AND t.status IN ('REQUESTED','READY','IN_TRANSIT','RETURNING') AND o.status<>'CONFIRMED') THEN RAISE EXCEPTION 'Open transfer blocks order transition' USING ERRCODE='23514'; END IF;
 IF o.status IN ('PROCESSING','READY_FOR_PICKUP','COMPLETED') AND EXISTS(SELECT 1 FROM "OrderLogistics" g WHERE g."orderId"=oid AND g."cancellationRequestedAt" IS NOT NULL) THEN RAISE EXCEPTION 'Cancellation blocks pickup' USING ERRCODE='23514'; END IF;
 IF NOT paid AND o.status IN ('PROCESSING','READY_FOR_PICKUP') AND EXISTS(SELECT 1 FROM "OrderItem" l JOIN "Item" i ON i.id=l."itemId" WHERE l."orderId"=oid AND i.status<>'AT_BRANCH') THEN RAISE EXCEPTION 'Stock not ready for pickup' USING ERRCODE='23514'; END IF;
 IF NOT paid AND o.status IN ('PROCESSING','READY_FOR_PICKUP','COMPLETED') AND (o."fulfillmentMethod"<>'PICKUP' OR o."paymentMethod" NOT IN ('CASH','CARD_PICKUP') OR EXISTS(SELECT 1 FROM "OrderItem" l JOIN "Reservation" r ON r.id=l."reservationId" WHERE l."orderId"=oid AND r."branchId" IS DISTINCT FROM o."pickupBranchId")) THEN RAISE EXCEPTION 'Order not eligible for pickup' USING ERRCODE='23514'; END IF;
 IF NOT paid AND o.status='COMPLETED' AND (o."completedAt">=o."reserveUntil" OR o."completedAt"<o."confirmedAt" OR EXISTS (SELECT 1 FROM "OrderItem" l JOIN "Reservation" r ON r.id=l."reservationId" LEFT JOIN "OfflineSale" s ON s."reservationId"=r.id LEFT JOIN "ReservationOperation" ro ON ro.id=s."operationId" LEFT JOIN "OrderOperation" oo ON oo.id::text=(ro.input->>'orderOperationId') LEFT JOIN LATERAL (SELECT "newPriceKopecks" FROM "OrderPriceAdjustment" WHERE "orderItemId"=l.id ORDER BY "orderVersion" DESC LIMIT 1) p ON true WHERE l."orderId"=oid AND (s.id IS NULL OR s."soldAt" IS DISTINCT FROM o."completedAt" OR r."releasedAt" IS DISTINCT FROM o."completedAt" OR oo."orderId" IS DISTINCT FROM oid OR oo.action IS DISTINCT FROM 'COMPLETE' OR oo."resultCode" IS DISTINCT FROM 200 OR (ro.input->>'orderId') IS DISTINCT FROM oid::text OR s."priceKopecks" IS DISTINCT FROM COALESCE(p."newPriceKopecks",l."unitPriceKopecks") OR s."paymentMethod"::text<>CASE WHEN o."paymentMethod"='CASH' THEN 'CASH' ELSE 'CARD' END))) THEN RAISE EXCEPTION 'Inconsistent order sales' USING ERRCODE='23514'; END IF;
 IF EXISTS(SELECT 1 FROM "OrderItem" l WHERE l."orderId"=oid AND (jsonb_typeof(l.snapshot->'photoRefs') IS DISTINCT FROM 'array' OR (SELECT count(*) FROM "OrderItemMedia" m WHERE m."orderItemId"=l.id)<>jsonb_array_length(l.snapshot->'photoRefs'))) THEN RAISE EXCEPTION 'Incomplete order media snapshot' USING ERRCODE='23514'; END IF;
 PERFORM check_payment_order(oid);
END $$;
COMMIT;

BEGIN;
CREATE TABLE "Refund" (
 id uuid PRIMARY KEY,
 "paymentId" uuid NOT NULL REFERENCES "Payment"(id) ON DELETE RESTRICT,
 "employeeId" uuid NOT NULL REFERENCES "Employee"(id) ON DELETE RESTRICT,
 "amountKopecks" bigint NOT NULL CHECK ("amountKopecks">0),
 currency char(3) NOT NULL CHECK(currency='RUB'),
 reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 1 AND 300),
 fingerprint text NOT NULL CHECK(fingerprint ~ '^[0-9a-f]{64}$'),
 "providerRequest" jsonb NOT NULL,
 "createdAt" timestamptz(3) NOT NULL DEFAULT now()
);
CREATE INDEX ON "Refund"("paymentId");
CREATE TABLE "RefundItem" (
 id uuid PRIMARY KEY, "refundId" uuid NOT NULL REFERENCES "Refund"(id) ON DELETE RESTRICT,
 "paymentItemId" uuid REFERENCES "PaymentItem"(id) ON DELETE RESTRICT,
 "lineKey" text NOT NULL, "amountKopecks" bigint NOT NULL CHECK("amountKopecks">0),
 UNIQUE("refundId","lineKey"),
 CHECK ("lineKey"=COALESCE("paymentItemId"::text,'DELIVERY'))
);
CREATE TABLE "RefundCommand" (
 id uuid PRIMARY KEY, "refundId" uuid NOT NULL REFERENCES "Refund"(id) ON DELETE RESTRICT,
 action text NOT NULL CHECK(action IN ('CREATE','SUBMIT','OBSERVE')),
 fingerprint text NOT NULL CHECK(fingerprint ~ '^[0-9a-f]{64}$'),
 "createdAt" timestamptz(3) NOT NULL DEFAULT now()
);
CREATE INDEX ON "RefundCommand"("refundId");
CREATE TABLE "RefundEvent" (
 id uuid PRIMARY KEY, "refundId" uuid NOT NULL REFERENCES "Refund"(id) ON DELETE RESTRICT,
 "commandId" uuid NOT NULL UNIQUE REFERENCES "RefundCommand"(id) ON DELETE RESTRICT,
 version int NOT NULL CHECK(version>0),
 status text NOT NULL CHECK(status IN ('CREATED','SUBMITTING','PENDING','UNKNOWN','SUCCEEDED','CANCELLED')),
 "providerRefundId" text, reason text NOT NULL, observation jsonb,
 "createdAt" timestamptz(3) NOT NULL DEFAULT now(),
 UNIQUE("refundId",version)
);
CREATE TABLE "RefundProviderIdentity" (
 provider text NOT NULL, "shopId" text NOT NULL, "providerRefundId" text NOT NULL,
 "refundId" uuid NOT NULL UNIQUE REFERENCES "Refund"(id) ON DELETE RESTRICT,
 PRIMARY KEY(provider,"shopId","providerRefundId")
);
CREATE TABLE "RefundSyncJob" (
 "refundId" uuid PRIMARY KEY REFERENCES "Refund"(id) ON DELETE RESTRICT,
 "nextAttemptAt" timestamptz(3) NOT NULL DEFAULT now(),
 attempts int NOT NULL DEFAULT 0 CHECK(attempts>=0),
 "leaseToken" uuid, "leaseUntil" timestamptz(3),
 "reviewRequired" boolean NOT NULL DEFAULT false,
 CHECK (("leaseToken" IS NULL)=("leaseUntil" IS NULL))
);
CREATE INDEX ON "RefundSyncJob"("reviewRequired","nextAttemptAt");
CREATE TABLE "RefundWebhookInbox" (
 provider text NOT NULL, "shopId" text NOT NULL, "providerRefundId" text NOT NULL,
 "eventType" text NOT NULL CHECK("eventType" IN ('refund.succeeded','refund.canceled')),
 "receivedAt" timestamptz(3) NOT NULL DEFAULT now(),
 PRIMARY KEY(provider,"shopId","providerRefundId","eventType")
);
CREATE TRIGGER refund_immutable BEFORE UPDATE OR DELETE ON "Refund" FOR EACH ROW EXECUTE FUNCTION order_history_immutable();
CREATE TRIGGER refund_item_immutable BEFORE UPDATE OR DELETE ON "RefundItem" FOR EACH ROW EXECUTE FUNCTION order_history_immutable();
CREATE TRIGGER refund_command_immutable BEFORE UPDATE OR DELETE ON "RefundCommand" FOR EACH ROW EXECUTE FUNCTION order_history_immutable();
CREATE TRIGGER refund_event_immutable BEFORE UPDATE OR DELETE ON "RefundEvent" FOR EACH ROW EXECUTE FUNCTION order_history_immutable();
CREATE TRIGGER refund_identity_immutable BEFORE UPDATE OR DELETE ON "RefundProviderIdentity" FOR EACH ROW EXECUTE FUNCTION order_history_immutable();
CREATE TRIGGER refund_inbox_immutable BEFORE UPDATE OR DELETE ON "RefundWebhookInbox" FOR EACH ROW EXECUTE FUNCTION order_history_immutable();

-- Refund and fulfillment serialize on the same Order row. READ COMMITTED is
-- required so a waiter cannot validate against an old transaction snapshot.
CREATE FUNCTION refund_lock(p uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 IF NOT fulfillment_qa_target() OR current_setting('transaction_isolation') <> 'read committed'
 THEN RAISE EXCEPTION 'Refund QA unavailable' USING ERRCODE='23514'; END IF;
 PERFORM o.id FROM "Order" o JOIN "Payment" x ON x."orderId"=o.id WHERE x.id=p FOR UPDATE OF o;
END $$;
CREATE FUNCTION refund_status(r uuid) RETURNS text LANGUAGE sql STABLE AS $$
 SELECT status FROM "RefundEvent" WHERE "refundId"=r ORDER BY version DESC LIMIT 1
$$;
CREATE FUNCTION refund_header_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p "Payment"%ROWTYPE;
BEGIN
 PERFORM refund_lock(NEW."paymentId");
 SELECT * INTO p FROM "Payment" WHERE id=NEW."paymentId";
 IF p.status IS DISTINCT FROM 'SUCCEEDED' OR p."providerPaymentId" IS NULL OR p.currency<>NEW.currency
 OR NOT (p.provider='FAKE' OR (p.provider='YOOKASSA' AND p."providerTest" IS TRUE))
 OR NOT EXISTS(SELECT 1 FROM "PaymentEvent" e WHERE e."paymentId"=p.id AND e.version=p.version AND e.status='SUCCEEDED' AND e.source='PROVIDER' AND e.reason='PROVIDER_RESULT')
 OR NOT EXISTS(SELECT 1 FROM "Employee" e JOIN "User" u ON u.id=e."userId" WHERE e.id=NEW."employeeId" AND e.role='OWNER' AND e.active AND e."deletedAt" IS NULL AND u.status='ACTIVE')
 OR NEW."providerRequest" IS DISTINCT FROM jsonb_build_object('payment_id',p."providerPaymentId",'amount',jsonb_build_object('currency','RUB','value',(NEW."amountKopecks"/100)::text||'.'||lpad((NEW."amountKopecks"%100)::text,2,'0')))
 THEN RAISE EXCEPTION 'Invalid refund source' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER refund_header_guard BEFORE INSERT ON "Refund" FOR EACH ROW EXECUTE FUNCTION refund_header_guard();
CREATE FUNCTION refund_item_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r "Refund"%ROWTYPE;
BEGIN
 SELECT * INTO r FROM "Refund" WHERE id=NEW."refundId";
 PERFORM refund_lock(r."paymentId");
 IF refund_status(r.id) IS NOT NULL OR (NEW."paymentItemId" IS NOT NULL AND NOT EXISTS(
 SELECT 1 FROM "PaymentItem" pi WHERE pi.id=NEW."paymentItemId" AND pi."paymentId"=r."paymentId"))
 THEN RAISE EXCEPTION 'Invalid refund allocation' USING ERRCODE='23514'; END IF;
 -- A dispatched but not delivered item needs a separately agreed logistics process.
 IF EXISTS(SELECT 1 FROM "FulfillmentEvent" e JOIN "ShipmentItem" si ON si."shipmentId"=e."shipmentId"
 JOIN "PaymentItem" pi ON pi."orderItemId"=si."orderItemId" AND pi."paymentId"=r."paymentId"
 WHERE e."paymentId"=r."paymentId" AND e.action='SHIPMENT_DISPATCHED'
 AND (NEW."paymentItemId" IS NULL OR pi.id=NEW."paymentItemId")
 AND NOT EXISTS(SELECT 1 FROM "FulfillmentItem" fi WHERE fi."paymentItemId"=pi.id))
 THEN RAISE EXCEPTION 'Dispatched refund requires review' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER refund_item_guard BEFORE INSERT ON "RefundItem" FOR EACH ROW EXECUTE FUNCTION refund_item_guard();
CREATE FUNCTION refund_event_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r "Refund"%ROWTYPE; p "Payment"%ROWTYPE; c "RefundCommand"%ROWTYPE; prev "RefundEvent"%ROWTYPE; bound text;
BEGIN
 SELECT * INTO r FROM "Refund" WHERE id=NEW."refundId";
 PERFORM refund_lock(r."paymentId");
 SELECT * INTO p FROM "Payment" WHERE id=r."paymentId";
 SELECT * INTO c FROM "RefundCommand" WHERE id=NEW."commandId";
 SELECT * INTO prev FROM "RefundEvent" WHERE "refundId"=r.id ORDER BY version DESC LIMIT 1;
 IF c."refundId" IS DISTINCT FROM r.id OR NEW.version<>COALESCE(prev.version,0)+1 OR NOT COALESCE(
 (prev.id IS NULL AND NEW.status='CREATED' AND c.action='CREATE' AND c.id=r.id AND c.fingerprint=r.fingerprint)
 OR (prev.status='CREATED' AND NEW.status='SUBMITTING' AND c.action='SUBMIT')
 OR (prev.status IN ('SUBMITTING','PENDING','UNKNOWN') AND NEW.status IN ('PENDING','UNKNOWN','SUCCEEDED','CANCELLED') AND c.action='OBSERVE'),false)
 THEN RAISE EXCEPTION 'Invalid refund transition' USING ERRCODE='23514'; END IF;
 SELECT "providerRefundId" INTO bound FROM "RefundProviderIdentity" WHERE "refundId"=r.id;
 IF NEW.status IN ('PENDING','SUCCEEDED','CANCELLED') THEN
  IF NEW."providerRefundId" IS NULL OR NEW.observation IS NULL OR
   NEW.observation IS DISTINCT FROM jsonb_build_object('id',NEW."providerRefundId",'paymentId',p."providerPaymentId",'shopId',p."shopId",'status',NEW.status,'currency',r.currency::text,'amountKopecks',r."amountKopecks"::text)
   OR (p.provider='FAKE' AND NEW."providerRefundId"<>'fake-refund:'||r.id::text)
   OR (p.provider='YOOKASSA' AND NEW."providerRefundId" !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$')
   OR (bound IS NOT NULL AND bound<>NEW."providerRefundId")
  THEN RAISE EXCEPTION 'Invalid refund evidence' USING ERRCODE='23514'; END IF;
  IF bound IS NULL THEN INSERT INTO "RefundProviderIdentity" VALUES(p.provider,p."shopId",NEW."providerRefundId",r.id); END IF;
 ELSE
  IF NEW."providerRefundId" IS NOT NULL OR NEW.observation IS NOT NULL THEN RAISE EXCEPTION 'Unexpected evidence' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER refund_event_guard BEFORE INSERT ON "RefundEvent" FOR EACH ROW EXECUTE FUNCTION refund_event_guard();

-- Check the complete allocation at commit, including direct writes and races.
CREATE FUNCTION refund_consistency() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r "Refund"%ROWTYPE; p "Payment"%ROWTYPE; rid uuid;
BEGIN
 IF TG_TABLE_NAME='Refund' THEN rid:=NEW.id; ELSE rid:=NEW."refundId"; END IF;
 SELECT * INTO r FROM "Refund" WHERE id=rid;
 PERFORM refund_lock(r."paymentId");
 SELECT * INTO p FROM "Payment" WHERE id=r."paymentId";
 IF refund_status(r.id) IS NULL
 OR ((refund_status(r.id) NOT IN ('SUCCEEDED','CANCELLED')) IS DISTINCT FROM (EXISTS(SELECT 1 FROM "RefundSyncJob" j WHERE j."refundId"=r.id)))
 OR (SELECT COALESCE(sum("amountKopecks"),0) FROM "RefundItem" WHERE "refundId"=rid)<>r."amountKopecks"
 OR EXISTS(SELECT 1 FROM "RefundCommand" c WHERE c."refundId"=rid AND NOT EXISTS(SELECT 1 FROM "RefundEvent" e WHERE e."commandId"=c.id))
 OR (SELECT COALESCE(sum(x."amountKopecks"),0) FROM "Refund" x WHERE x."paymentId"=p.id AND refund_status(x.id) IS DISTINCT FROM 'CANCELLED')>p."amountKopecks"
 OR EXISTS(SELECT 1 FROM "RefundItem" i JOIN "Refund" x ON x.id=i."refundId"
 LEFT JOIN "PaymentItem" pi ON pi.id=i."paymentItemId"
 WHERE x."paymentId"=p.id AND refund_status(x.id) IS DISTINCT FROM 'CANCELLED'
 GROUP BY i."lineKey",pi."amountKopecks",i."paymentItemId"
 HAVING sum(i."amountKopecks")>CASE WHEN i."paymentItemId" IS NULL THEN p."deliveryKopecks" ELSE pi."amountKopecks" END)
 THEN RAISE EXCEPTION 'Refund financial invariant' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER refund_consistency AFTER INSERT ON "Refund" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION refund_consistency();
CREATE CONSTRAINT TRIGGER refund_line_consistency AFTER INSERT ON "RefundItem" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION refund_consistency();
CREATE CONSTRAINT TRIGGER refund_event_consistency AFTER INSERT ON "RefundEvent" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION refund_consistency();
CREATE CONSTRAINT TRIGGER refund_command_consistency AFTER INSERT ON "RefundCommand" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION refund_consistency();

CREATE FUNCTION refund_fulfillment_block(p uuid, sh uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT EXISTS(SELECT 1 FROM "Refund" r JOIN "RefundItem" i ON i."refundId"=r.id
 LEFT JOIN "PaymentItem" pi ON pi.id=i."paymentItemId"
 WHERE r."paymentId"=p AND refund_status(r.id) IS DISTINCT FROM 'CANCELLED'
 AND (i."paymentItemId" IS NULL OR NOT EXISTS(SELECT 1 FROM "FulfillmentItem" f WHERE f."paymentItemId"=pi.id))
 AND (sh IS NULL OR i."paymentItemId" IS NULL OR EXISTS(SELECT 1 FROM "ShipmentItem" si WHERE si."shipmentId"=sh AND si."orderItemId"=pi."orderItemId")))
$$;
CREATE FUNCTION refund_guard_fulfillment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 PERFORM refund_lock(NEW."paymentId");
 IF refund_fulfillment_block(NEW."paymentId",NEW."shipmentId") THEN
 RAISE EXCEPTION 'Refund blocks fulfillment' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER aa_refund_fulfillment BEFORE INSERT ON "FulfillmentEvent" FOR EACH ROW EXECUTE FUNCTION refund_guard_fulfillment();
CREATE FUNCTION refund_identity_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p "Payment"%ROWTYPE;
BEGIN
 SELECT x.* INTO p FROM "Payment" x JOIN "Refund" r ON r."paymentId"=x.id WHERE r.id=NEW."refundId";
 PERFORM refund_lock(p.id);
 IF NEW.provider IS DISTINCT FROM p.provider OR NEW."shopId" IS DISTINCT FROM p."shopId" OR NOT EXISTS(
 SELECT 1 FROM "RefundEvent" e WHERE e."refundId"=NEW."refundId" AND e."providerRefundId"=NEW."providerRefundId")
 THEN RAISE EXCEPTION 'Invalid refund identity' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER refund_identity_guard AFTER INSERT ON "RefundProviderIdentity" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION refund_identity_guard();
CREATE FUNCTION refund_qa_write_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT fulfillment_qa_target() THEN RAISE EXCEPTION 'Refund QA unavailable' USING ERRCODE='23514'; END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 IF TG_TABLE_NAME='RefundSyncJob' THEN
  IF TG_OP='UPDATE' THEN
   IF NEW."refundId"<>OLD."refundId" THEN RAISE EXCEPTION 'Job identity immutable' USING ERRCODE='23514'; END IF;
  END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER refund_job_qa BEFORE INSERT OR UPDATE OR DELETE ON "RefundSyncJob" FOR EACH ROW EXECUTE FUNCTION refund_qa_write_guard();
CREATE FUNCTION refund_job_consistency() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE rid uuid; pid uuid;
BEGIN
 IF TG_OP='DELETE' THEN rid:=OLD."refundId"; ELSE rid:=NEW."refundId"; END IF;
 SELECT "paymentId" INTO pid FROM "Refund" WHERE id=rid;
 PERFORM refund_lock(pid);
 IF ((refund_status(rid) NOT IN ('SUCCEEDED','CANCELLED')) IS DISTINCT FROM (EXISTS(SELECT 1 FROM "RefundSyncJob" WHERE "refundId"=rid)))
 THEN RAISE EXCEPTION 'Refund sync job invariant' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER refund_job_consistency AFTER INSERT OR UPDATE OR DELETE ON "RefundSyncJob" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION refund_job_consistency();
CREATE TRIGGER refund_inbox_qa BEFORE INSERT ON "RefundWebhookInbox" FOR EACH ROW EXECUTE FUNCTION refund_qa_write_guard();
COMMIT;

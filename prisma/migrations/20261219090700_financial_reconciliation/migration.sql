-- An append-only diagnostic ledger, never a second money ledger.
CREATE TABLE "FinancialReconciliationRun" (
 id uuid PRIMARY KEY, "paymentId" uuid NOT NULL REFERENCES "Payment"(id) ON DELETE RESTRICT,
 "employeeId" uuid NOT NULL REFERENCES "Employee"(id) ON DELETE RESTRICT,
 "createdAt" timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
 "sourceVersion" integer NOT NULL CHECK ("sourceVersion">0),
 "inputFingerprint" text NOT NULL CHECK("inputFingerprint" ~ '^[a-f0-9]{64}$'),
 "sourceVersions" jsonb NOT NULL CHECK(jsonb_typeof("sourceVersions")='object')
);
CREATE TABLE "FinancialReconciliationEvent" (
 id uuid PRIMARY KEY, "runId" uuid NOT NULL UNIQUE REFERENCES "FinancialReconciliationRun"(id) ON DELETE RESTRICT,
 "observationKind" text NOT NULL CHECK("observationKind" IN ('LOCAL_HISTORY_ONLY','QA_FAKE_READ','QA_OFFLINE_SNAPSHOT')),
 "checkedCodes" text[] NOT NULL, "foundCodes" text[] NOT NULL,
 "createdAt" timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
 CHECK ("foundCodes" <@ "checkedCodes")
);
CREATE TABLE "FinancialDiscrepancy" (
 id uuid PRIMARY KEY, "paymentId" uuid NOT NULL REFERENCES "Payment"(id) ON DELETE RESTRICT,
 code text NOT NULL CHECK (code ~ '^[A-Z_]{3,64}$'),
 "createdAt" timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
 UNIQUE ("paymentId",code)
);
CREATE TABLE "FinancialDiscrepancyEvent" (
 id uuid PRIMARY KEY, "discrepancyId" uuid NOT NULL REFERENCES "FinancialDiscrepancy"(id) ON DELETE RESTRICT,
 version integer NOT NULL CHECK(version>0), status text NOT NULL CHECK(status IN ('OPEN','ACKNOWLEDGED','REVIEW_REQUIRED','RESOLVED')),
 "employeeId" uuid NOT NULL REFERENCES "Employee"(id) ON DELETE RESTRICT,
 "runId" uuid REFERENCES "FinancialReconciliationRun"(id) ON DELETE RESTRICT,
 "comment" text CHECK(length("comment") BETWEEN 1 AND 300),
 "createdAt" timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
 UNIQUE ("discrepancyId",version), UNIQUE ("discrepancyId","runId")
);
CREATE INDEX "FinancialReconciliationRun_paymentId_createdAt_idx" ON "FinancialReconciliationRun"("paymentId","createdAt");
CREATE INDEX "FinancialDiscrepancyEvent_createdAt_idx" ON "FinancialDiscrepancyEvent"("createdAt");
CREATE FUNCTION financial_owner_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT fulfillment_qa_target() OR NOT EXISTS(
 SELECT 1 FROM "Employee" e JOIN "User" u ON u.id=e."userId"
 WHERE e.id=NEW."employeeId" AND e.role='OWNER' AND e.active AND e."deletedAt" IS NULL AND u.status='ACTIVE')
 THEN RAISE EXCEPTION 'Financial audit unavailable' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
-- Check all financial source versions, including refunds that appeared after a run.
CREATE FUNCTION financial_source_versions(p uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$
 SELECT jsonb_build_object(
  'refunds',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',r.id,'version',COALESCE((SELECT max(e.version) FROM "RefundEvent" e WHERE e."refundId"=r.id),0)) ORDER BY r.id) FROM "Refund" r WHERE r."paymentId"=p),'[]'::jsonb),
  'fiscal',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',f.id,'version',f.version) ORDER BY f.id) FROM "FiscalOperation" f WHERE f."paymentId"=p),'[]'::jsonb)
 )
$$;
CREATE FUNCTION financial_run_target() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM "Payment" p WHERE p.id=NEW."paymentId" AND p.version=NEW."sourceVersion" AND NEW."sourceVersions"=financial_source_versions(p.id) AND (p.provider='FAKE' OR p.provider='YOOKASSA' AND p."providerTest" IS TRUE))
 THEN RAISE EXCEPTION 'Invalid financial run target' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER financial_run_target BEFORE INSERT ON "FinancialReconciliationRun" FOR EACH ROW EXECUTE FUNCTION financial_run_target();
CREATE TRIGGER financial_run_owner BEFORE INSERT ON "FinancialReconciliationRun" FOR EACH ROW EXECUTE FUNCTION financial_owner_guard();
CREATE TRIGGER financial_event_owner BEFORE INSERT ON "FinancialDiscrepancyEvent" FOR EACH ROW EXECUTE FUNCTION financial_owner_guard();
CREATE FUNCTION financial_discrepancy_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE d "FinancialDiscrepancy"%ROWTYPE; prev "FinancialDiscrepancyEvent"%ROWTYPE; r "FinancialReconciliationRun"%ROWTYPE; ev "FinancialReconciliationEvent"%ROWTYPE;
BEGIN
 SELECT * INTO d FROM "FinancialDiscrepancy" WHERE id=NEW."discrepancyId" FOR UPDATE;
 SELECT * INTO prev FROM "FinancialDiscrepancyEvent" WHERE "discrepancyId"=d.id ORDER BY version DESC LIMIT 1;
 IF NEW.version<>COALESCE(prev.version,0)+1 THEN RAISE EXCEPTION 'Financial audit version' USING ERRCODE='23514'; END IF;
 IF NEW."runId" IS NOT NULL THEN
  SELECT * INTO r FROM "FinancialReconciliationRun" WHERE id=NEW."runId";
  SELECT * INTO ev FROM "FinancialReconciliationEvent" WHERE "runId"=r.id;
  IF r."paymentId" IS DISTINCT FROM d."paymentId" OR r."employeeId" IS DISTINCT FROM NEW."employeeId"
   OR ev.id IS NULL OR NOT COALESCE(d.code=ANY(ev."checkedCodes"),false)
   OR NEW.status IS DISTINCT FROM (CASE WHEN d.code=ANY(ev."foundCodes") THEN 'OPEN' ELSE 'RESOLVED' END)
   OR (prev.id IS NULL AND NEW.status<>'OPEN')
   OR (prev."createdAt" IS NOT NULL AND r."createdAt"<prev."createdAt")
   OR r."sourceVersion" IS DISTINCT FROM (SELECT version FROM "Payment" WHERE id=d."paymentId")
   OR r."sourceVersions" IS DISTINCT FROM financial_source_versions(d."paymentId")
   THEN RAISE EXCEPTION 'Invalid financial observation' USING ERRCODE='23514'; END IF;
 ELSE
  IF prev.id IS NULL OR prev.status='RESOLVED' OR NEW.status NOT IN ('ACKNOWLEDGED','REVIEW_REQUIRED')
  THEN RAISE EXCEPTION 'Invalid financial review' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER financial_discrepancy_transition BEFORE INSERT ON "FinancialDiscrepancyEvent" FOR EACH ROW EXECUTE FUNCTION financial_discrepancy_guard();
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['FinancialReconciliationRun','FinancialReconciliationEvent','FinancialDiscrepancy','FinancialDiscrepancyEvent'] LOOP
 EXECUTE format('CREATE TRIGGER financial_immutable BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION order_history_immutable()',t);
 EXECUTE format('CREATE TRIGGER financial_no_truncate BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION order_history_immutable()',t);
 END LOOP;
END $$;

-- Current money state, one row per allocation, deliberately excluding sales.
CREATE VIEW "FinancialLedgerLine" AS
WITH pay AS (
 SELECT p.*, e."createdAt" AS confirmed_at,
 COALESCE(p.status='SUCCEEDED' AND e.status='SUCCEEDED' AND e.source='PROVIDER' AND e.reason='PROVIDER_RESULT'
 AND e."observedProviderId"=p."providerPaymentId" AND e."observedShopId"=p."shopId"
 AND e."observedAmountKopecks"=p."amountKopecks" AND e."observedCurrency"=p.currency AND e."observedStatus"='SUCCEEDED' AND (p.provider<>'YOOKASSA' OR (e."observedTest"=p."providerTest" AND e."observedPaid" IS TRUE AND e."observedOrderId"=p."orderId"::text AND e."observedLocalPaymentId"=p.id::text)),false) AS confirmed
 FROM "Payment" p LEFT JOIN "PaymentEvent" e ON e."paymentId"=p.id AND e.version=p.version
), refund AS (
 SELECT r.*,e.status,e."createdAt" AS event_at,
 COALESCE(e.status='SUCCEEDED' AND p.confirmed AND i."providerRefundId"=e."providerRefundId"
 AND i.provider=p.provider AND i."shopId"=p."shopId" AND e.observation=jsonb_build_object('id',i."providerRefundId",'paymentId',p."providerPaymentId",'shopId',p."shopId",'status','SUCCEEDED','currency',r.currency::text,'amountKopecks',r."amountKopecks"::text),false) AS confirmed
 FROM "Refund" r JOIN pay p ON p.id=r."paymentId"
 LEFT JOIN LATERAL (SELECT * FROM "RefundEvent" WHERE "refundId"=r.id ORDER BY version DESC LIMIT 1) e ON true
 LEFT JOIN "RefundProviderIdentity" i ON i."refundId"=r.id
), lines AS (
 SELECT p.id,p.id AS "paymentId",p."orderId",p.provider,p."shopId",CASE WHEN p.provider='FAKE' THEN 'TEST' WHEN p."providerTest" IS TRUE THEN 'TEST' WHEN p."providerTest" IS FALSE THEN 'LIVE' ELSE 'UNKNOWN' END AS mode,
 'PAYMENT'::text AS kind,p.status::text AS status,p.currency::text AS currency,p.confirmed,
 CASE WHEN p.confirmed THEN p.confirmed_at ELSE p."createdAt" END AS time,
 pi."branchId",pi."amountKopecks", (fi."paymentItemId" IS NOT NULL) AS fulfilled
 FROM pay p JOIN "PaymentItem" pi ON pi."paymentId"=p.id LEFT JOIN "FulfillmentItem" fi ON fi."paymentItemId"=pi.id
 UNION ALL
 SELECT p.id,p.id,p."orderId",p.provider,p."shopId",CASE WHEN p.provider='FAKE' OR p."providerTest" IS TRUE THEN 'TEST' WHEN p."providerTest" IS FALSE THEN 'LIVE' ELSE 'UNKNOWN' END,
 'PAYMENT',p.status::text,p.currency::text,p.confirmed,CASE WHEN p.confirmed THEN p.confirmed_at ELSE p."createdAt" END,
 NULL::uuid,p."deliveryKopecks",false FROM pay p WHERE p."deliveryKopecks">0
 UNION ALL
 SELECT r.id,p.id,p."orderId",p.provider,p."shopId",CASE WHEN p.provider='FAKE' OR p."providerTest" IS TRUE THEN 'TEST' WHEN p."providerTest" IS FALSE THEN 'LIVE' ELSE 'UNKNOWN' END,
 'REFUND',COALESCE(r.status,'UNKNOWN'),r.currency::text,r.confirmed,CASE WHEN r.confirmed THEN r.event_at ELSE r."createdAt" END,
 pi."branchId",ri."amountKopecks",false
 FROM refund r JOIN pay p ON p.id=r."paymentId" JOIN "RefundItem" ri ON ri."refundId"=r.id LEFT JOIN "PaymentItem" pi ON pi.id=ri."paymentItemId"
)
SELECT * FROM lines;

-- Diagnostic writes cannot bypass the isolated target, even using direct SQL.
CREATE FUNCTION financial_qa_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT fulfillment_qa_target() THEN RAISE EXCEPTION 'Financial audit unavailable' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER financial_check_qa BEFORE INSERT ON "FinancialReconciliationEvent" FOR EACH ROW EXECUTE FUNCTION financial_qa_guard();
CREATE TRIGGER financial_issue_qa BEFORE INSERT ON "FinancialDiscrepancy" FOR EACH ROW EXECUTE FUNCTION financial_qa_guard();
CREATE FUNCTION financial_complete_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_TABLE_NAME='FinancialReconciliationRun' THEN
  IF NOT EXISTS(SELECT 1 FROM "FinancialReconciliationEvent" WHERE "runId"=NEW.id) THEN RAISE EXCEPTION 'Incomplete financial run' USING ERRCODE='23514'; END IF;
 ELSE
  IF NOT EXISTS(SELECT 1 FROM "FinancialDiscrepancyEvent" WHERE "discrepancyId"=NEW.id) THEN RAISE EXCEPTION 'Incomplete financial issue' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER financial_run_complete AFTER INSERT ON "FinancialReconciliationRun" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION financial_complete_guard();
CREATE CONSTRAINT TRIGGER financial_issue_complete AFTER INSERT ON "FinancialDiscrepancy" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION financial_complete_guard();

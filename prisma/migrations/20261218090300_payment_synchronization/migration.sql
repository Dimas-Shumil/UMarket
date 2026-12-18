BEGIN;
CREATE TABLE "PaymentWebhookInbox" (
 id uuid PRIMARY KEY, provider text NOT NULL CHECK(provider='YOOKASSA'),
 "shopId" text NOT NULL CHECK("shopId" ~ '^[0-9]{1,32}$'),
 "providerPaymentId" text NOT NULL CHECK("providerPaymentId" ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
 "eventType" text NOT NULL CHECK("eventType" IN ('payment.succeeded','payment.canceled','payment.waiting_for_capture','manual.reconcile')),
 status text NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','PROCESSING','DONE','MANUAL_REVIEW')),
 "receivedAt" timestamptz(3) NOT NULL DEFAULT now(), "lastReceivedAt" timestamptz(3) NOT NULL DEFAULT now(),
 "receivedCount" integer NOT NULL DEFAULT 1 CHECK("receivedCount">0), attempts integer NOT NULL DEFAULT 0 CHECK(attempts>=0),
 "nextAttemptAt" timestamptz(3) NOT NULL DEFAULT now(), "leaseUntil" timestamptz(3), "leaseToken" uuid,
 "lastErrorCode" text, "paymentId" uuid REFERENCES "Payment"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 UNIQUE(provider,"shopId","providerPaymentId","eventType"),
 CHECK(("leaseUntil" IS NOT NULL)= (status='PROCESSING') AND ("leaseToken" IS NOT NULL)=(status='PROCESSING')),
 CHECK("lastReceivedAt">="receivedAt")
);
CREATE INDEX "PaymentWebhookInbox_shopId_status_nextAttemptAt_idx" ON "PaymentWebhookInbox"("shopId",status,"nextAttemptAt");
CREATE TABLE "PaymentSyncJob" (
 "paymentId" uuid PRIMARY KEY REFERENCES "Payment"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 status text NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','PROCESSING','DONE','MANUAL_REVIEW')),
 attempts integer NOT NULL DEFAULT 0 CHECK(attempts>=0), "consecutiveFailures" integer NOT NULL DEFAULT 0 CHECK("consecutiveFailures">=0),
 revision integer NOT NULL DEFAULT 1 CHECK(revision>0), "nextAttemptAt" timestamptz(3) NOT NULL DEFAULT now(),
 "leaseToken" uuid, "leaseUntil" timestamptz(3), "lastCheckedAt" timestamptz(3), "lastErrorCode" text,
 "manualReviewRequired" boolean NOT NULL DEFAULT false, "reviewReason" text, "createdAt" timestamptz(3) NOT NULL DEFAULT now(),
 CHECK(("leaseUntil" IS NOT NULL)=(status='PROCESSING') AND ("leaseToken" IS NOT NULL)=(status='PROCESSING')),
 CHECK("manualReviewRequired"=(status='MANUAL_REVIEW'))
);
CREATE INDEX "PaymentSyncJob_status_nextAttemptAt_idx" ON "PaymentSyncJob"(status,"nextAttemptAt");
CREATE TABLE "PaymentSyncSlot" (
 id integer PRIMARY KEY CHECK(id BETWEEN 0 AND 10), "blockedUntil" timestamptz(3), "blockReason" text, "leaseToken" uuid UNIQUE, "leaseUntil" timestamptz(3),
 CHECK(("leaseToken" IS NULL)=("leaseUntil" IS NULL)),
 CHECK(id<>0 OR "leaseToken" IS NULL), CHECK(id=0 OR ("blockedUntil" IS NULL AND "blockReason" IS NULL))
);
INSERT INTO "PaymentSyncSlot"(id) SELECT generate_series(0,10);
-- The new technical tables cannot be used to circumvent the isolated payment boundary.
CREATE FUNCTION guard_payment_sync_qa() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 PERFORM assert_yookassa_qa_database();
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Payment sync history is retained' USING ERRCODE='23514'; END IF;
 IF TG_TABLE_NAME='PaymentSyncJob' THEN
 IF NOT EXISTS(SELECT 1 FROM "Payment" WHERE id=NEW."paymentId" AND provider='YOOKASSA' AND "providerTest" IS TRUE) THEN
  RAISE EXCEPTION 'Invalid synchronization target' USING ERRCODE='23514';
 END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER payment_inbox_qa BEFORE INSERT OR UPDATE OR DELETE ON "PaymentWebhookInbox" FOR EACH ROW EXECUTE FUNCTION guard_payment_sync_qa();
CREATE TRIGGER payment_sync_qa BEFORE INSERT OR UPDATE OR DELETE ON "PaymentSyncJob" FOR EACH ROW EXECUTE FUNCTION guard_payment_sync_qa();
CREATE TRIGGER payment_slot_qa BEFORE INSERT OR UPDATE OR DELETE ON "PaymentSyncSlot" FOR EACH ROW EXECUTE FUNCTION guard_payment_sync_qa();
COMMIT;

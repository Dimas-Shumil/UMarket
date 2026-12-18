BEGIN;
CREATE TABLE "FiscalOperation" (
 id uuid PRIMARY KEY, "paymentId" uuid NOT NULL REFERENCES "Payment"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 "sourceEventId" uuid NOT NULL REFERENCES "PaymentEvent"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 purpose text NOT NULL CHECK(purpose='MOCK_PAYMENT'), scope text NOT NULL CHECK(scope='ORDER'),
 provider text NOT NULL CHECK(provider='MOCK'), test boolean NOT NULL CHECK(test),
 "configVersion" int NOT NULL CHECK("configVersion"=1),
 scenario text NOT NULL CHECK(scenario IN ('success','lost_response','pending','rate_limit','server_error','invalid_response','reject','unknown')),
 currency char(3) NOT NULL CHECK(currency='RUB'), "amountKopecks" bigint NOT NULL CHECK("amountKopecks">0),
 request jsonb NOT NULL CHECK(jsonb_typeof(request)='object'), fingerprint text NOT NULL CHECK(fingerprint ~ '^[0-9a-f]{64}$'),
 status text NOT NULL DEFAULT 'CREATED' CHECK(status IN ('CREATED','SUBMITTING','PENDING','UNKNOWN','SUCCEEDED','FAILED')),
 version int NOT NULL DEFAULT 1 CHECK(version>0), "createdAt" timestamptz(3) NOT NULL DEFAULT now(),
 UNIQUE("paymentId",purpose,scope)
);
CREATE TABLE "FiscalItem" (
 id uuid PRIMARY KEY, "operationId" uuid NOT NULL REFERENCES "FiscalOperation"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 "paymentItemId" uuid REFERENCES "PaymentItem"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 "lineKey" text NOT NULL, kind text NOT NULL CHECK(kind IN ('ITEM','DELIVERY')),
 "amountKopecks" bigint NOT NULL CHECK("amountKopecks">0), snapshot jsonb NOT NULL CHECK(jsonb_typeof(snapshot)='object'),
 UNIQUE("operationId","lineKey"),
 CHECK((kind='ITEM' AND "paymentItemId" IS NOT NULL AND "lineKey"='item:'||"paymentItemId"::text) OR (kind='DELIVERY' AND "paymentItemId" IS NULL AND "lineKey"='delivery'))
);
CREATE TABLE "FiscalCommand" (
 id uuid PRIMARY KEY, "operationId" uuid NOT NULL REFERENCES "FiscalOperation"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 action text NOT NULL CHECK(action IN ('SUBMIT','MOCK_RESULT')), fingerprint text NOT NULL CHECK(fingerprint ~ '^[0-9a-f]{64}$'),
 result jsonb, "createdAt" timestamptz(3) NOT NULL DEFAULT now(), UNIQUE("operationId",action),
 CHECK((action='SUBMIT' AND result IS NULL) OR (action='MOCK_RESULT' AND result IS NOT NULL AND jsonb_typeof(result)='object'))
);
CREATE TABLE "FiscalEvent" (
 id uuid PRIMARY KEY, "operationId" uuid NOT NULL REFERENCES "FiscalOperation"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 version int NOT NULL CHECK(version>0), "previousStatus" text, status text NOT NULL,
 reason text NOT NULL CHECK(reason IN ('CREATED','SUBMIT','MOCK_RESULT','INVALID_RESPONSE','LOST_RESPONSE','RATE_LIMIT','PROVIDER_ERROR','UNKNOWN_RESULT')),
 "createdAt" timestamptz(3) NOT NULL DEFAULT now(), UNIQUE("operationId",version)
);
CREATE TABLE "FiscalSyncJob" (
 "operationId" uuid PRIMARY KEY REFERENCES "FiscalOperation"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 status text NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','PROCESSING','DONE','MANUAL_REVIEW')),
 attempts int NOT NULL DEFAULT 0 CHECK(attempts>=0), "nextAttemptAt" timestamptz(3) NOT NULL DEFAULT now(),
 "leaseToken" uuid, "leaseUntil" timestamptz(3), "lastErrorCode" text,
 CHECK(("leaseToken" IS NOT NULL)=(status='PROCESSING') AND ("leaseUntil" IS NOT NULL)=(status='PROCESSING'))
);
CREATE INDEX "FiscalSyncJob_status_nextAttemptAt_idx" ON "FiscalSyncJob"(status,"nextAttemptAt");
CREATE TABLE "FiscalSyncSlot" (
 id int PRIMARY KEY CHECK(id BETWEEN 1 AND 10), "leaseToken" uuid UNIQUE, "leaseUntil" timestamptz(3),
 CHECK(("leaseToken" IS NULL)=("leaseUntil" IS NULL))
);
INSERT INTO "FiscalSyncSlot"(id) SELECT generate_series(1,10);
CREATE FUNCTION assert_fiscal_qa() RETURNS void LANGUAGE plpgsql AS $$ BEGIN
 IF current_database() !~ '^[a-zA-Z0-9_]+_test$' OR host(inet_server_addr()) IS NULL OR host(inet_server_addr()) NOT IN ('127.0.0.1','::1') THEN
  RAISE EXCEPTION 'Fiscal mock requires isolated local test database' USING ERRCODE='23514';
 END IF;
END $$;
CREATE FUNCTION fiscal_qa_guard() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 PERFORM assert_fiscal_qa();
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Fiscal history is retained' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE FUNCTION fiscal_operation_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p "Payment"%ROWTYPE; e "PaymentEvent"%ROWTYPE;
BEGIN
 PERFORM assert_fiscal_qa();
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Fiscal history is retained' USING ERRCODE='23514'; END IF;
 IF TG_OP='INSERT' THEN
  SELECT * INTO p FROM "Payment" WHERE id=NEW."paymentId" FOR UPDATE;
  SELECT * INTO e FROM "PaymentEvent" WHERE id=NEW."sourceEventId";
  IF p.id IS NULL OR p.status<>'SUCCEEDED' OR NOT (p.provider='FAKE' OR (p.provider='YOOKASSA' AND p."providerTest" IS TRUE))
   OR e.id IS NULL OR e."paymentId"<>p.id OR e.status<>'SUCCEEDED' OR e.version<>p.version OR e.source<>'PROVIDER' OR e.reason<>'PROVIDER_RESULT'
   OR NEW."amountKopecks"<>p."amountKopecks" OR NEW.currency<>p.currency OR NEW.status<>'CREATED' OR NEW.version<>1 THEN
   RAISE EXCEPTION 'Invalid fiscal payment evidence' USING ERRCODE='23514';
  END IF;
  NEW."createdAt":=clock_timestamp();
 ELSE
  IF OLD.status IN ('SUCCEEDED','FAILED') OR NEW.version<>OLD.version+1 OR
    (to_jsonb(NEW)-ARRAY['status','version']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','version'])
    OR NOT EXISTS(SELECT 1 FROM "FiscalEvent" WHERE "operationId"=OLD.id AND version=NEW.version AND "previousStatus"=OLD.status AND status=NEW.status) THEN
   RAISE EXCEPTION 'Invalid fiscal mutation' USING ERRCODE='23514';
  END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER fiscal_operation_guard BEFORE INSERT OR UPDATE OR DELETE ON "FiscalOperation" FOR EACH ROW EXECUTE FUNCTION fiscal_operation_guard();
CREATE FUNCTION fiscal_history_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE o "FiscalOperation"%ROWTYPE; p "PaymentItem"%ROWTYPE; c jsonb;
BEGIN
 PERFORM assert_fiscal_qa();
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Fiscal history is immutable' USING ERRCODE='23514'; END IF;
 SELECT * INTO o FROM "FiscalOperation" WHERE id=NEW."operationId" FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Missing fiscal operation' USING ERRCODE='23514'; END IF;
 IF TG_TABLE_NAME='FiscalItem' THEN
  IF o.status<>'CREATED' OR EXISTS(SELECT 1 FROM "FiscalEvent" WHERE "operationId"=o.id) THEN RAISE EXCEPTION 'Fiscal snapshot sealed' USING ERRCODE='23514'; END IF;
  IF NEW.kind='ITEM' THEN
   SELECT * INTO p FROM "PaymentItem" WHERE id=NEW."paymentItemId";
   IF p.id IS NULL OR p."paymentId"<>o."paymentId" OR p."amountKopecks"<>NEW."amountKopecks" OR
      NEW.snapshot IS DISTINCT FROM jsonb_build_object('name',p.snapshot->'name','sku',p.snapshot->'sku','uin',p.snapshot->'uin','condition',p.snapshot->'condition','itemId',p."itemId",'branchId',p."branchId") THEN
    RAISE EXCEPTION 'Fiscal item mismatch' USING ERRCODE='23514';
   END IF;
  ELSIF NEW."amountKopecks" IS DISTINCT FROM (SELECT "deliveryKopecks" FROM "Payment" WHERE id=o."paymentId") OR NEW.snapshot<>'{"name":"Доставка"}'::jsonb THEN
   RAISE EXCEPTION 'Fiscal delivery mismatch' USING ERRCODE='23514';
  END IF;
 ELSIF TG_TABLE_NAME='FiscalCommand' THEN
  IF NEW.fingerprint<>o.fingerprint OR (NEW.action='SUBMIT' AND o.status<>'CREATED') OR
    (NEW.action='MOCK_RESULT' AND (o.status NOT IN ('SUBMITTING','UNKNOWN','PENDING') OR NOT EXISTS(SELECT 1 FROM "FiscalCommand" WHERE "operationId"=o.id AND action='SUBMIT')
      OR NEW.result IS DISTINCT FROM jsonb_build_object('test',true,'operationId',o.id,'fingerprint',o.fingerprint,'amountKopecks',o."amountKopecks"::text,'currency',o.currency,'status',CASE WHEN o.scenario='reject' THEN 'FAILED' ELSE 'SUCCEEDED' END))) THEN
    RAISE EXCEPTION 'Invalid fiscal command' USING ERRCODE='23514';
  END IF;
  NEW."createdAt":=clock_timestamp();
 ELSE
  IF NEW.version=1 THEN
   IF o.version<>1 OR NEW."previousStatus" IS NOT NULL OR NEW.status<>'CREATED' OR NEW.reason<>'CREATED' THEN RAISE EXCEPTION 'Invalid fiscal creation event' USING ERRCODE='23514'; END IF;
  ELSE
   IF NEW.version<>o.version+1 OR NEW."previousStatus" IS DISTINCT FROM o.status OR o.status IN ('SUCCEEDED','FAILED') OR
    NOT ((o.status='CREATED' AND NEW.status='SUBMITTING' AND NEW.reason='SUBMIT' AND EXISTS(SELECT 1 FROM "FiscalCommand" WHERE "operationId"=o.id AND action='SUBMIT'))
      OR (o.status IN ('SUBMITTING','UNKNOWN','PENDING') AND NEW.status IN ('PENDING','UNKNOWN') AND NEW.reason IN ('MOCK_RESULT','INVALID_RESPONSE','LOST_RESPONSE','RATE_LIMIT','PROVIDER_ERROR','UNKNOWN_RESULT'))
      OR (o.status IN ('SUBMITTING','UNKNOWN','PENDING') AND NEW.status IN ('SUCCEEDED','FAILED') AND NEW.reason='MOCK_RESULT' AND EXISTS(SELECT 1 FROM "FiscalCommand" WHERE "operationId"=o.id AND action='MOCK_RESULT' AND result->>'status'=NEW.status))) THEN
     RAISE EXCEPTION 'Invalid fiscal event' USING ERRCODE='23514';
   END IF;
  END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER fiscal_item_guard BEFORE INSERT OR UPDATE OR DELETE ON "FiscalItem" FOR EACH ROW EXECUTE FUNCTION fiscal_history_guard();
CREATE TRIGGER fiscal_command_guard BEFORE INSERT OR UPDATE OR DELETE ON "FiscalCommand" FOR EACH ROW EXECUTE FUNCTION fiscal_history_guard();
CREATE TRIGGER fiscal_event_guard BEFORE INSERT OR UPDATE OR DELETE ON "FiscalEvent" FOR EACH ROW EXECUTE FUNCTION fiscal_history_guard();
CREATE TRIGGER fiscal_job_guard BEFORE INSERT OR UPDATE OR DELETE ON "FiscalSyncJob" FOR EACH ROW EXECUTE FUNCTION fiscal_qa_guard();
CREATE TRIGGER fiscal_slot_guard BEFORE INSERT OR UPDATE OR DELETE ON "FiscalSyncSlot" FOR EACH ROW EXECUTE FUNCTION fiscal_qa_guard();
CREATE FUNCTION fiscal_consistency() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE oid uuid; o "FiscalOperation"%ROWTYPE; p "Payment"%ROWTYPE; lines jsonb;
BEGIN
 IF TG_TABLE_NAME='FiscalOperation' THEN oid:=NEW.id; ELSE oid:=NEW."operationId"; END IF;
 SELECT * INTO o FROM "FiscalOperation" WHERE id=oid;
 SELECT * INTO p FROM "Payment" WHERE id=o."paymentId";
 SELECT jsonb_agg(jsonb_build_object('paymentItemId',"paymentItemId",'lineKey',"lineKey",'kind',kind,'amountKopecks',"amountKopecks"::text,'snapshot',snapshot) ORDER BY CASE WHEN kind='DELIVERY' THEN 1 ELSE 0 END,"lineKey" COLLATE "C") INTO lines FROM "FiscalItem" WHERE "operationId"=oid;
 IF (SELECT count(*) FROM "FiscalItem" WHERE "operationId"=oid AND kind='ITEM')<>(SELECT count(*) FROM "PaymentItem" WHERE "paymentId"=p.id)
 OR (SELECT sum("amountKopecks") FROM "FiscalItem" WHERE "operationId"=oid) IS DISTINCT FROM o."amountKopecks"::numeric
 OR o.request IS DISTINCT FROM jsonb_build_object('test',true,'configVersion',1,'purpose',o.purpose,'scope',o.scope,'paymentId',p.id,'currency',o.currency,'amountKopecks',o."amountKopecks"::text,'items',lines)
 OR (SELECT count(*) FROM "FiscalEvent" WHERE "operationId"=oid)<>o.version
 OR NOT EXISTS(SELECT 1 FROM "FiscalEvent" WHERE "operationId"=oid AND version=o.version AND status=o.status)
 OR NOT EXISTS(SELECT 1 FROM "FiscalSyncJob" WHERE "operationId"=oid AND (status='DONE')=(o.status IN ('SUCCEEDED','FAILED'))) THEN
  RAISE EXCEPTION 'Incomplete fiscal ledger' USING ERRCODE='23514';
 END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER fiscal_op_consistency AFTER INSERT OR UPDATE ON "FiscalOperation" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fiscal_consistency();
CREATE CONSTRAINT TRIGGER fiscal_item_consistency AFTER INSERT ON "FiscalItem" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fiscal_consistency();
CREATE CONSTRAINT TRIGGER fiscal_event_consistency AFTER INSERT ON "FiscalEvent" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fiscal_consistency();
CREATE CONSTRAINT TRIGGER fiscal_job_consistency AFTER INSERT OR UPDATE ON "FiscalSyncJob" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fiscal_consistency();
COMMIT;

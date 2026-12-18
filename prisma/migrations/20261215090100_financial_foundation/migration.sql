BEGIN;
-- Persist the identity of showcase stock, even if its display name/SKU is later edited.
ALTER TABLE "Product" ADD COLUMN "isDemo" boolean NOT NULL DEFAULT false;
ALTER TABLE "Item" ADD COLUMN "isDemo" boolean NOT NULL DEFAULT false;
UPDATE "Product" p SET "isDemo"=true WHERE p.slug ~* '^demo-showcase-' OR p.description LIKE 'Демонстрационное изделие.%' OR EXISTS(SELECT 1 FROM "Item" i WHERE i."productId"=p.id AND i.sku ~* '^(SHOWCASE-|DEMO-)');
UPDATE "Item" i SET "isDemo"=true WHERE i.sku ~* '^(SHOWCASE-|DEMO-)' OR EXISTS(SELECT 1 FROM "Product" p WHERE p.id=i."productId" AND p."isDemo");
CREATE FUNCTION demo_product_identity() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF TG_OP='UPDATE' AND OLD."isDemo" THEN NEW."isDemo":=true; END IF;
 NEW."isDemo":=NEW."isDemo" OR NEW.slug ~* '^demo-showcase-' OR COALESCE(NEW.description LIKE 'Демонстрационное изделие.%',false);
 RETURN NEW;
END $$;
CREATE TRIGGER aa_demo_product_identity BEFORE INSERT OR UPDATE ON "Product" FOR EACH ROW EXECUTE FUNCTION demo_product_identity();
CREATE FUNCTION demo_item_identity() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF TG_OP='UPDATE' AND OLD."isDemo" THEN NEW."isDemo":=true; END IF;
 NEW."isDemo":=NEW."isDemo" OR NEW.sku ~* '^(SHOWCASE-|DEMO-)' OR EXISTS(SELECT 1 FROM "Product" p WHERE p.id=NEW."productId" AND p."isDemo");
 RETURN NEW;
END $$;
CREATE TRIGGER aa_demo_item_identity BEFORE INSERT OR UPDATE ON "Item" FOR EACH ROW EXECUTE FUNCTION demo_item_identity();
CREATE FUNCTION reject_demo_trade() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 PERFORM id FROM "Item" WHERE id=NEW."itemId" FOR UPDATE;
 IF EXISTS(SELECT 1 FROM "Item" i JOIN "Product" p ON p.id=i."productId" WHERE i.id=NEW."itemId" AND (i."isDemo" OR p."isDemo")) THEN
  RAISE EXCEPTION 'Showcase stock is not tradable' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER aa_demo_reservation BEFORE INSERT ON "Reservation" FOR EACH ROW EXECUTE FUNCTION reject_demo_trade();
CREATE TRIGGER aa_demo_sale BEFORE INSERT ON "OfflineSale" FOR EACH ROW EXECUTE FUNCTION reject_demo_trade();

CREATE TYPE "PaymentStatus" AS ENUM ('CREATED','SUBMITTING','PENDING','UNKNOWN','SUCCEEDED','CANCELLED');
CREATE TABLE "Payment" (
 id uuid PRIMARY KEY, "orderId" uuid NOT NULL REFERENCES "Order"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 attempt int NOT NULL CHECK(attempt>0), provider text NOT NULL CHECK(provider='FAKE'), "shopId" text NOT NULL CHECK("shopId"='fake-qa'),
 "providerPaymentId" text NOT NULL CHECK("providerPaymentId"='fake:'||id::text), "idempotencyKey" uuid NOT NULL UNIQUE,
 scenario text NOT NULL CHECK(scenario IN ('success','decline','delayed','lost_response','unknown','duplicate','amount_mismatch')),
 method "OrderPaymentMethod" NOT NULL CHECK(method IN ('CARD_ONLINE','SBP')), currency char(3) NOT NULL DEFAULT 'RUB' CHECK(currency='RUB'),
 "itemsKopecks" bigint NOT NULL CHECK("itemsKopecks">0), "deliveryKopecks" bigint NOT NULL CHECK("deliveryKopecks">=0),
 "amountKopecks" bigint NOT NULL CHECK("amountKopecks"::numeric="itemsKopecks"::numeric+"deliveryKopecks"::numeric),
 "orderVersion" int NOT NULL CHECK("orderVersion">0), "priceVersion" int NOT NULL CHECK("priceVersion">=0), "addressVersion" int NOT NULL CHECK("addressVersion">=0), "planVersion" int NOT NULL CHECK("planVersion">0),
 "logisticsId" uuid NOT NULL REFERENCES "OrderLogistics"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 "deliveryQuoteId" uuid REFERENCES "DeliveryQuote"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 "recipientSnapshot" jsonb NOT NULL CHECK(jsonb_typeof("recipientSnapshot")='object'), "reserveUntil" timestamptz(3) NOT NULL,
 status "PaymentStatus" NOT NULL DEFAULT 'CREATED', version int NOT NULL DEFAULT 1 CHECK(version>0),
 "createdAt" timestamptz(3) NOT NULL DEFAULT now(), "updatedAt" timestamptz(3) NOT NULL DEFAULT now(),
 UNIQUE("orderId",attempt), UNIQUE(provider,"shopId","providerPaymentId"), CHECK("reserveUntil">"createdAt"), CHECK("updatedAt">="createdAt")
);
-- A successful attempt remains protected too: only confirmed cancellation permits retry.
CREATE UNIQUE INDEX "Payment_one_protected_order" ON "Payment"("orderId") WHERE status<>'CANCELLED';
CREATE INDEX "Payment_status_updatedAt_idx" ON "Payment"(status,"updatedAt");
CREATE TABLE "PaymentItem" (
 id uuid PRIMARY KEY, "paymentId" uuid NOT NULL REFERENCES "Payment"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 "orderItemId" uuid NOT NULL REFERENCES "OrderItem"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 "itemId" uuid NOT NULL, "reservationId" uuid NOT NULL, "branchId" uuid NOT NULL, "itemVersion" int NOT NULL CHECK("itemVersion">0),
 "catalogKopecks" bigint NOT NULL CHECK("catalogKopecks">0), "amountKopecks" bigint NOT NULL CHECK("amountKopecks">0 AND "amountKopecks"<="catalogKopecks"),
 snapshot jsonb NOT NULL CHECK(jsonb_typeof(snapshot)='object'), UNIQUE("paymentId","orderItemId")
);
CREATE TABLE "PaymentCommand" (
 id uuid PRIMARY KEY, "paymentId" uuid NOT NULL REFERENCES "Payment"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 action text NOT NULL CHECK(action IN ('CREATE','SUBMIT','ABANDON','OBSERVE','SUBMIT_NOOP','OBSERVE_NOOP')),
 fingerprint text NOT NULL CHECK(fingerprint ~ '^[0-9a-f]{64}$'),
 "resultVersion" int NOT NULL CHECK("resultVersion">0), "resultStatus" "PaymentStatus" NOT NULL,
 "createdAt" timestamptz(3) NOT NULL DEFAULT now()
);
CREATE INDEX "PaymentCommand_paymentId_idx" ON "PaymentCommand"("paymentId");
CREATE TABLE "PaymentEvent" (
 id uuid PRIMARY KEY, "paymentId" uuid NOT NULL REFERENCES "Payment"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 "commandId" uuid NOT NULL UNIQUE REFERENCES "PaymentCommand"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 version int NOT NULL CHECK(version>0), "previousStatus" "PaymentStatus", status "PaymentStatus" NOT NULL,
 source text NOT NULL CHECK(source IN ('LOCAL','PROVIDER','TRANSPORT')),
 "providerEventId" text, "observedProviderId" text, "observedShopId" text, "observedStatus" "PaymentStatus", "observedAmountKopecks" bigint, "observedCurrency" text,
 reason text NOT NULL CHECK(reason IN ('CREATED','SUBMITTING','NOT_SUBMITTED','PROVIDER_RESULT','MISMATCH','TRANSPORT_ERROR')),
 "createdAt" timestamptz(3) NOT NULL DEFAULT now(), UNIQUE("paymentId",version), UNIQUE("paymentId","providerEventId"),
 CHECK((source='PROVIDER' AND "providerEventId" IS NOT NULL AND "observedProviderId" IS NOT NULL AND "observedShopId" IS NOT NULL AND "observedStatus" IN ('PENDING','UNKNOWN','SUCCEEDED','CANCELLED') AND "observedStatus" IS NOT NULL AND "observedAmountKopecks" IS NOT NULL AND "observedCurrency" IS NOT NULL) OR
       (source<>'PROVIDER' AND "providerEventId" IS NULL AND "observedProviderId" IS NULL AND "observedShopId" IS NULL AND "observedStatus" IS NULL AND "observedAmountKopecks" IS NULL AND "observedCurrency" IS NULL))
);
CREATE TRIGGER payment_item_immutable BEFORE UPDATE OR DELETE ON "PaymentItem" FOR EACH ROW EXECUTE FUNCTION order_history_immutable();
CREATE TRIGGER payment_command_immutable BEFORE UPDATE OR DELETE ON "PaymentCommand" FOR EACH ROW EXECUTE FUNCTION order_history_immutable();
CREATE TRIGGER payment_event_immutable BEFORE UPDATE OR DELETE ON "PaymentEvent" FOR EACH ROW EXECUTE FUNCTION order_history_immutable();

CREATE FUNCTION payment_protected(oid uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT EXISTS(SELECT 1 FROM "Payment" p WHERE p."orderId"=oid AND p.status<>'CANCELLED') $$;
CREATE FUNCTION payment_hold_state(s "PaymentStatus") RETURNS "ReservationPaymentState" LANGUAGE sql IMMUTABLE STRICT AS $$
 SELECT CASE s WHEN 'CANCELLED' THEN 'CONFIRMED_UNPAID' WHEN 'SUCCEEDED' THEN 'SUCCEEDED' WHEN 'UNKNOWN' THEN 'UNKNOWN' ELSE 'PENDING' END::"ReservationPaymentState" $$;

-- Locks follow existing inventory order: sorted Items, Order, then payment ledger.
CREATE FUNCTION assert_fake_payment_database() RETURNS void LANGUAGE plpgsql AS $$ BEGIN
 IF current_database() !~ '^(?:[a-zA-Z0-9_]+_test|jewelry_market_acceptance|jewelry_market_manual)$' OR host(inet_server_addr()) IS NULL OR host(inet_server_addr()) NOT IN ('127.0.0.1','::1') THEN
  RAISE EXCEPTION 'Fake payments require a local isolated QA database' USING ERRCODE='23514';
 END IF;
END $$;
CREATE FUNCTION guard_payment_create() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE o "Order"%ROWTYPE; g "OrderLogistics"%ROWTYPE; q "DeliveryQuote"%ROWTYPE; av int; pv int; recipient jsonb; addr jsonb; moment timestamptz;
BEGIN
 PERFORM assert_fake_payment_database();
 PERFORM i.id FROM "Item" i JOIN "OrderItem" l ON l."itemId"=i.id WHERE l."orderId"=NEW."orderId" ORDER BY i.id FOR UPDATE OF i;
 SELECT * INTO o FROM "Order" WHERE id=NEW."orderId" FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Missing payment order' USING ERRCODE='23514'; END IF;
 SELECT * INTO g FROM "OrderLogistics" WHERE "orderId"=o.id;
 moment:=clock_timestamp();
 IF o.status<>'CONFIRMED' OR o."reserveUntil" IS NULL OR o."reserveUntil"<=moment OR o."paymentMethod" NOT IN ('CARD_ONLINE','SBP') OR
    NEW.status<>'CREATED' OR NEW.version<>1 OR NEW."orderVersion"<>o.version OR NEW.method<>o."paymentMethod" OR NEW.currency<>o.currency OR
    NEW."reserveUntil" IS DISTINCT FROM o."reserveUntil" OR g.id IS NULL OR NEW."logisticsId"<>g.id OR NEW."planVersion"<>g.version OR g."cancellationRequestedAt" IS NOT NULL OR
    NEW.attempt<>(SELECT COALESCE(max(attempt),0)+1 FROM "Payment" WHERE "orderId"=o.id) OR payment_protected(o.id) OR
    EXISTS(SELECT 1 FROM "OrderIssue" WHERE "orderId"=o.id AND "resolvedAt" IS NULL) OR
    NOT EXISTS(SELECT 1 FROM "OrderItem" WHERE "orderId"=o.id) THEN
  RAISE EXCEPTION 'Order not ready for payment' USING ERRCODE='23514';
 END IF;
 IF EXISTS(SELECT 1 FROM "OrderItem" l JOIN "Reservation" r ON r.id=l."reservationId" JOIN "Item" i ON i.id=l."itemId" JOIN "Product" pr ON pr.id=i."productId" LEFT JOIN "Branch" b ON b.id=i."branchId"
  LEFT JOIN LATERAL (SELECT a.* FROM "OrderPriceAdjustment" a WHERE a."orderItemId"=l.id ORDER BY a."orderVersion" DESC LIMIT 1) a ON true
  WHERE l."orderId"=o.id AND (r.status<>'ACTIVE' OR r.phase<>'CONFIRMED' OR r.origin<>'ORDER' OR r.purpose<>'PURCHASE' OR r."paymentState" NOT IN ('NOT_STARTED','CONFIRMED_UNPAID') OR r."expiresAt"<=moment OR
    i.status<>'AT_BRANCH' OR i."isDemo" OR pr."isDemo" OR pr.status='ARCHIVED' OR b.active IS DISTINCT FROM true OR i.currency<>'RUB' OR i."priceKopecks" IS NULL OR i."priceKopecks"<=0 OR
    i."branchId" IS DISTINCT FROM r."branchId" OR (g."consolidationBranchId" IS NOT NULL AND i."branchId"<>g."consolidationBranchId") OR open_transfer(i.id) OR
    (a.id IS NULL AND LEAST(i."priceKopecks",l."unitPriceKopecks")<>l."unitPriceKopecks") OR
    (a.id IS NOT NULL AND (a."catalogPriceKopecks"<>i."priceKopecks" OR a."baseKopecks"<>LEAST(i."priceKopecks",l."unitPriceKopecks"))))) THEN
  RAISE EXCEPTION 'Unsafe payment stock/price' USING ERRCODE='23514';
 END IF;
 SELECT COALESCE(max(a."orderVersion"),0) INTO pv FROM "OrderPriceAdjustment" a JOIN "OrderItem" l ON l.id=a."orderItemId" WHERE l."orderId"=o.id;
 SELECT version,address INTO av,addr FROM "OrderAddressRevision" WHERE "orderId"=o.id ORDER BY version DESC LIMIT 1;
 av:=COALESCE(av,0); addr:=COALESCE(addr,o."deliveryAddress");
 recipient:=jsonb_build_object('address',addr,'firstName',o."firstName",'lastName',o."lastName",'phone',o.phone,'email',o.email);
 IF NEW."itemsKopecks" IS DISTINCT FROM COALESCE(o."agreedItemsKopecks",o."itemsTotalKopecks") OR NEW."priceVersion"<>pv OR NEW."addressVersion"<>av OR NEW."recipientSnapshot" IS DISTINCT FROM recipient THEN
  RAISE EXCEPTION 'Payment snapshot mismatch' USING ERRCODE='23514';
 END IF;
 IF o."fulfillmentMethod"='PICKUP' THEN
  IF g.mode<>'PICKUP' OR g."consolidationBranchId" IS DISTINCT FROM o."pickupBranchId" OR NEW."deliveryQuoteId" IS NOT NULL OR NEW."deliveryKopecks"<>0 THEN RAISE EXCEPTION 'Invalid pickup payment' USING ERRCODE='23514'; END IF;
 ELSE
  SELECT * INTO q FROM "DeliveryQuote" WHERE "logisticsId"=g.id ORDER BY version DESC LIMIT 1;
  IF g.mode='PICKUP' OR q.id IS NULL OR NEW."deliveryQuoteId" IS DISTINCT FROM q.id OR q."planVersion"<>g.version OR q."priceVersion"<>pv OR q."addressVersion"<>av OR q."expiresAt"<=moment OR
     q."recipientSnapshot" IS DISTINCT FROM recipient OR q."agreedItemsKopecks"<>NEW."itemsKopecks" OR q."deliveryKopecks"<>NEW."deliveryKopecks" OR q."totalKopecks"<>NEW."amountKopecks" OR
     NOT EXISTS(SELECT 1 FROM "DeliveryConsent" WHERE "quoteId"=q.id AND accepted) THEN RAISE EXCEPTION 'Current accepted delivery quote required' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER payment_create_guard BEFORE INSERT ON "Payment" FOR EACH ROW EXECUTE FUNCTION guard_payment_create();

-- Commands that do not change state retain a receipt bound to an existing event.
CREATE FUNCTION guard_payment_command() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p "Payment"%ROWTYPE;
BEGIN
 PERFORM assert_fake_payment_database();
 SELECT * INTO p FROM "Payment" WHERE id=NEW."paymentId" FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Missing payment command target' USING ERRCODE='23514'; END IF;
 IF NEW.action IN ('SUBMIT_NOOP','OBSERVE_NOOP') THEN
  IF p.status='CREATED' OR NEW."resultVersion"<>p.version OR NEW."resultStatus"<>p.status OR NOT EXISTS(SELECT 1 FROM "PaymentEvent" e WHERE e."paymentId"=p.id AND e.version=p.version AND e.status=p.status) THEN RAISE EXCEPTION 'Invalid financial replay receipt' USING ERRCODE='23514'; END IF;
 ELSIF NEW.action='CREATE' THEN
  IF p.status<>'CREATED' OR p.version<>1 OR NEW.id<>p."idempotencyKey" OR NEW."resultVersion"<>1 OR NEW."resultStatus"<>'CREATED' THEN RAISE EXCEPTION 'Invalid payment creation receipt' USING ERRCODE='23514'; END IF;
 ELSIF NEW."resultVersion"<>p.version+1 THEN RAISE EXCEPTION 'Stale payment command' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER payment_command_guard BEFORE INSERT ON "PaymentCommand" FOR EACH ROW EXECUTE FUNCTION guard_payment_command();

-- Every changed payment state requires a matching immutable command + event.
CREATE FUNCTION guard_payment_event() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p "Payment"%ROWTYPE; c "PaymentCommand"%ROWTYPE; matched boolean;
BEGIN
 SELECT * INTO p FROM "Payment" WHERE id=NEW."paymentId" FOR UPDATE;
 SELECT * INTO c FROM "PaymentCommand" WHERE id=NEW."commandId";
 IF p.id IS NULL OR c.id IS NULL OR c."paymentId"<>p.id OR c."resultVersion"<>NEW.version OR c."resultStatus"<>NEW.status THEN RAISE EXCEPTION 'Unbound financial event' USING ERRCODE='23514'; END IF;
 IF NEW.version=1 THEN
  IF p.version<>1 OR p.status<>'CREATED' OR c.action<>'CREATE' OR c.id<>p."idempotencyKey" OR NEW."previousStatus" IS NOT NULL OR NEW.status<>'CREATED' OR NEW.source<>'LOCAL' OR NEW.reason<>'CREATED' THEN RAISE EXCEPTION 'Invalid creation event' USING ERRCODE='23514'; END IF;
  RETURN NEW;
 END IF;
 IF NEW.version<>p.version+1 OR NEW."previousStatus" IS DISTINCT FROM p.status OR p.status IN ('SUCCEEDED','CANCELLED') THEN RAISE EXCEPTION 'Stale or terminal payment event' USING ERRCODE='23514'; END IF;
 IF c.action='SUBMIT' AND p.status='CREATED' AND NEW.status='SUBMITTING' AND NEW.source='LOCAL' AND NEW.reason='SUBMITTING' THEN RETURN NEW; END IF;
 IF c.action='ABANDON' AND p.status='CREATED' AND NEW.status='CANCELLED' AND NEW.source='LOCAL' AND NEW.reason='NOT_SUBMITTED' THEN RETURN NEW; END IF;
 IF c.action<>'OBSERVE' OR p.status NOT IN ('SUBMITTING','PENDING','UNKNOWN') THEN RAISE EXCEPTION 'Invalid payment transition' USING ERRCODE='23514'; END IF;
 IF NEW.source='TRANSPORT' AND NEW.status='UNKNOWN' AND NEW.reason='TRANSPORT_ERROR' THEN RETURN NEW; END IF;
 matched:=NEW."observedProviderId"=p."providerPaymentId" AND NEW."observedShopId"=p."shopId" AND NEW."observedCurrency"=p.currency AND NEW."observedAmountKopecks"=p."amountKopecks";
 IF NEW.source='PROVIDER' AND ((matched IS TRUE AND NEW.status=NEW."observedStatus" AND NEW.reason='PROVIDER_RESULT') OR (matched IS FALSE AND NEW.status='UNKNOWN' AND NEW.reason='MISMATCH')) THEN RETURN NEW; END IF;
 RAISE EXCEPTION 'Unverified payment outcome' USING ERRCODE='23514';
END $$;
CREATE TRIGGER payment_event_guard BEFORE INSERT ON "PaymentEvent" FOR EACH ROW EXECUTE FUNCTION guard_payment_event();
CREATE FUNCTION guard_payment_update() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Financial history is immutable' USING ERRCODE='23514'; END IF;
 IF OLD.status IN ('SUCCEEDED','CANCELLED') OR NEW.version<>OLD.version+1 OR NEW."updatedAt"<OLD."updatedAt" OR
    (to_jsonb(NEW)-ARRAY['version','status','updatedAt']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['version','status','updatedAt']) OR
    NOT EXISTS(SELECT 1 FROM "PaymentEvent" e WHERE e."paymentId"=OLD.id AND e.version=NEW.version AND e."previousStatus"=OLD.status AND e.status=NEW.status) THEN
  RAISE EXCEPTION 'Invalid payment mutation' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER payment_update_guard BEFORE UPDATE OR DELETE ON "Payment" FOR EACH ROW EXECUTE FUNCTION guard_payment_update();
CREATE FUNCTION guard_payment_item_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF pg_trigger_depth()<>2 THEN RAISE EXCEPTION 'Financial item snapshots are generated by payment creation' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER payment_item_insert_guard BEFORE INSERT ON "PaymentItem" FOR EACH ROW EXECUTE FUNCTION guard_payment_item_insert();
CREATE FUNCTION apply_payment_hold() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='INSERT' THEN
  INSERT INTO "PaymentItem"(id,"paymentId","orderItemId","itemId","reservationId","branchId","itemVersion","catalogKopecks","amountKopecks",snapshot)
  SELECT gen_random_uuid(),NEW.id,l.id,i.id,r.id,r."branchId",i.version,i."priceKopecks",COALESCE(a."newPriceKopecks",l."unitPriceKopecks"),l.snapshot
  FROM "OrderItem" l JOIN "Item" i ON i.id=l."itemId" JOIN "Reservation" r ON r.id=l."reservationId"
  LEFT JOIN LATERAL (SELECT "newPriceKopecks" FROM "OrderPriceAdjustment" WHERE "orderItemId"=l.id ORDER BY "orderVersion" DESC LIMIT 1) a ON true WHERE l."orderId"=NEW."orderId";
 END IF;
 UPDATE "Reservation" r SET "paymentState"=payment_hold_state(NEW.status) FROM "OrderItem" l WHERE l."orderId"=NEW."orderId" AND l."reservationId"=r.id AND r."paymentState" IS DISTINCT FROM payment_hold_state(NEW.status);
 RETURN NULL;
END $$;
CREATE TRIGGER payment_apply_hold AFTER INSERT OR UPDATE ON "Payment" FOR EACH ROW EXECUTE FUNCTION apply_payment_hold();

-- Restrict the reservation state to the latest ledger attempt; legacy UNKNOWN without a ledger remains quarantined.
CREATE FUNCTION guard_payment_reservation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p "Payment"%ROWTYPE;
BEGIN
 IF OLD.origin<>'ORDER' THEN RETURN NEW; END IF;
 SELECT pay.* INTO p FROM "Payment" pay JOIN "OrderItem" l ON l."orderId"=pay."orderId" WHERE l."reservationId"=OLD.id ORDER BY pay.attempt DESC LIMIT 1;
 IF p.id IS NULL THEN
  IF NEW."paymentState"='SUCCEEDED' AND OLD."paymentState" IS DISTINCT FROM NEW."paymentState" THEN RAISE EXCEPTION 'Payment success requires ledger' USING ERRCODE='23514'; END IF;
  RETURN NEW;
 END IF;
 IF NEW."paymentState" IS DISTINCT FROM payment_hold_state(p.status) OR (NEW."paymentState" IS DISTINCT FROM OLD."paymentState" AND pg_trigger_depth()<=1) OR
    (p.status<>'CANCELLED' AND (NEW.status<>'ACTIVE' OR NEW."expiresAt" IS DISTINCT FROM OLD."expiresAt")) THEN RAISE EXCEPTION 'Payment protects order reservation' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER aa_payment_reservation_guard BEFORE UPDATE ON "Reservation" FOR EACH ROW EXECUTE FUNCTION guard_payment_reservation();

-- Keep all previous invariants. No order/price/address/logistics edits while the result is uncertain or paid.
CREATE FUNCTION guard_payment_order_edit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF payment_protected(OLD.id) AND (to_jsonb(NEW)-ARRAY['version','updatedAt']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['version','updatedAt']) THEN RAISE EXCEPTION 'Payment freezes financial order terms' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER aa_payment_order_edit BEFORE UPDATE ON "Order" FOR EACH ROW EXECUTE FUNCTION guard_payment_order_edit();
CREATE FUNCTION guard_payment_terms() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE oid uuid;
BEGIN
 IF TG_TABLE_NAME='OrderPriceAdjustment' THEN SELECT "orderId" INTO oid FROM "OrderItem" WHERE id=NEW."orderItemId";
 ELSIF TG_TABLE_NAME='DeliveryQuote' THEN SELECT "orderId" INTO oid FROM "OrderLogistics" WHERE id=NEW."logisticsId";
 ELSIF TG_TABLE_NAME='DeliveryConsent' THEN SELECT g."orderId" INTO oid FROM "OrderLogistics" g JOIN "DeliveryQuote" q ON q."logisticsId"=g.id WHERE q.id=NEW."quoteId";
 ELSE oid:=NEW."orderId"; END IF;
 PERFORM id FROM "Order" WHERE id=oid FOR UPDATE;
 IF payment_protected(oid) THEN RAISE EXCEPTION 'Payment freezes financial terms' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER aa_payment_price_guard BEFORE INSERT ON "OrderPriceAdjustment" FOR EACH ROW EXECUTE FUNCTION guard_payment_terms();
CREATE TRIGGER aa_payment_address_guard BEFORE INSERT ON "OrderAddressRevision" FOR EACH ROW EXECUTE FUNCTION guard_payment_terms();
CREATE TRIGGER aa_payment_logistics_guard BEFORE INSERT OR UPDATE ON "OrderLogistics" FOR EACH ROW EXECUTE FUNCTION guard_payment_terms();
CREATE TRIGGER aa_payment_quote_guard BEFORE INSERT ON "DeliveryQuote" FOR EACH ROW EXECUTE FUNCTION guard_payment_terms();
CREATE TRIGGER aa_payment_consent_guard BEFORE INSERT ON "DeliveryConsent" FOR EACH ROW EXECUTE FUNCTION guard_payment_terms();
CREATE TRIGGER aa_payment_hold_revision_guard BEFORE INSERT ON "OrderHoldRevision" FOR EACH ROW EXECUTE FUNCTION guard_payment_terms();
CREATE FUNCTION guard_payment_stock() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF (NEW."priceKopecks",NEW.currency,NEW."isDemo") IS DISTINCT FROM (OLD."priceKopecks",OLD.currency,OLD."isDemo") AND EXISTS(SELECT 1 FROM "OrderItem" l JOIN "Payment" p ON p."orderId"=l."orderId" WHERE l."itemId"=OLD.id AND p.status<>'CANCELLED') THEN RAISE EXCEPTION 'Payment freezes stock price' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER ab_payment_stock_guard BEFORE UPDATE ON "Item" FOR EACH ROW EXECUTE FUNCTION guard_payment_stock();
CREATE FUNCTION check_payment_order(oid uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE p "Payment"%ROWTYPE; o "Order"%ROWTYPE;
BEGIN
 SELECT * INTO o FROM "Order" WHERE id=oid FOR UPDATE;
 IF NOT FOUND THEN RETURN; END IF;
 FOR p IN SELECT * FROM "Payment" WHERE "orderId"=oid LOOP
  IF (SELECT count(*) FROM "PaymentItem" WHERE "paymentId"=p.id)<>(SELECT count(*) FROM "OrderItem" WHERE "orderId"=oid) OR
     (SELECT sum("amountKopecks") FROM "PaymentItem" WHERE "paymentId"=p.id) IS DISTINCT FROM p."itemsKopecks"::numeric OR
     (SELECT count(*) FROM "PaymentEvent" WHERE "paymentId"=p.id)<>p.version OR
     NOT EXISTS(SELECT 1 FROM "PaymentEvent" e WHERE e."paymentId"=p.id AND e.version=p.version AND e.status=p.status) OR
     EXISTS(SELECT 1 FROM "PaymentCommand" c WHERE c."paymentId"=p.id AND ((c.action NOT IN ('SUBMIT_NOOP','OBSERVE_NOOP') AND NOT EXISTS(SELECT 1 FROM "PaymentEvent" e WHERE e."commandId"=c.id)) OR (c.action IN ('SUBMIT_NOOP','OBSERVE_NOOP') AND NOT EXISTS(SELECT 1 FROM "PaymentEvent" e WHERE e."paymentId"=p.id AND e.version=c."resultVersion" AND e.status=c."resultStatus")))) THEN
   RAISE EXCEPTION 'Incomplete financial ledger' USING ERRCODE='23514';
  END IF;
  IF p.status<>'CANCELLED' AND (o.status<>'CONFIRMED' OR o."reserveUntil" IS DISTINCT FROM p."reserveUntil" OR o."paymentMethod"<>p.method OR COALESCE(o."agreedItemsKopecks",o."itemsTotalKopecks")<>p."itemsKopecks" OR
     EXISTS(SELECT 1 FROM "OrderItem" l JOIN "Reservation" r ON r.id=l."reservationId" JOIN "Item" i ON i.id=l."itemId" WHERE l."orderId"=oid AND (r.status<>'ACTIVE' OR r."paymentState" IS DISTINCT FROM payment_hold_state(p.status) OR i.status<>'AT_BRANCH' OR open_transfer(i.id)))) THEN
   RAISE EXCEPTION 'Financial ledger and reservations disagree' USING ERRCODE='23514';
  END IF;
 END LOOP;
END $$;
CREATE FUNCTION payment_consistency_trigger() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE oid uuid;
BEGIN
 IF TG_TABLE_NAME='Payment' THEN oid:=NEW."orderId"; ELSE SELECT "orderId" INTO oid FROM "Payment" WHERE id=NEW."paymentId"; END IF;
 PERFORM check_payment_order(oid); RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER payment_consistency AFTER INSERT OR UPDATE ON "Payment" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION payment_consistency_trigger();
CREATE CONSTRAINT TRIGGER payment_event_consistency AFTER INSERT ON "PaymentEvent" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION payment_consistency_trigger();
CREATE CONSTRAINT TRIGGER payment_command_consistency AFTER INSERT ON "PaymentCommand" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION payment_consistency_trigger();

-- Sole narrow exception: nested projection of the latest proven cancelled payment.
CREATE OR REPLACE FUNCTION guard_order_hold() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF OLD.origin='ORDER' THEN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Order reservation history' USING ERRCODE='23514'; END IF;
  IF NEW."branchId" IS DISTINCT FROM OLD."branchId" AND NOT EXISTS (SELECT 1 FROM "Transfer" t JOIN "OrderItem" l ON l.id=t."orderItemId" WHERE t."reservationId"=OLD.id AND l."reservationId"=OLD.id AND t.status='RECEIVED' AND t."sourceBranchId"=OLD."branchId" AND t."destinationBranchId"=NEW."branchId") THEN RAISE EXCEPTION 'Invalid order receipt' USING ERRCODE='23514'; END IF;
  IF OLD.phase='CONFIRMED' AND NEW."expiresAt" IS DISTINCT FROM OLD."expiresAt" AND NOT EXISTS (SELECT 1 FROM "OrderItem" l JOIN "Order" o ON o.id=l."orderId" JOIN "OrderHoldRevision" h ON h."orderId"=o.id AND h."orderVersion"=o.version+1 WHERE l."reservationId"=OLD.id AND o.status='CONFIRMED' AND OLD.status='ACTIVE' AND NEW.status='ACTIVE' AND h."previousUntil"=OLD."expiresAt" AND h."nextUntil"=NEW."expiresAt") THEN RAISE EXCEPTION 'Invalid grouped hold revision' USING ERRCODE='23514'; END IF;
  IF (OLD."paymentState" NOT IN ('NOT_STARTED','CONFIRMED_UNPAID') AND NEW."paymentState" IN ('NOT_STARTED','CONFIRMED_UNPAID') AND NOT (
     pg_trigger_depth()=2 AND NEW."paymentState"='CONFIRMED_UNPAID' AND OLD.status='ACTIVE' AND NEW.status='ACTIVE' AND EXISTS(
       SELECT 1 FROM "OrderItem" l JOIN "Payment" p ON p."orderId"=l."orderId" WHERE l."reservationId"=OLD.id AND p.status='CANCELLED' AND p.attempt=(SELECT max(x.attempt) FROM "Payment" x WHERE x."orderId"=p."orderId")
     ))) OR (to_jsonb(NEW)-ARRAY['status','releasedAt','paymentState','phase','confirmedAt','confirmedById','expiresAt','policyVersion','branchId']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','releasedAt','paymentState','phase','confirmedAt','confirmedById','expiresAt','policyVersion','branchId']) OR (OLD.phase='CONFIRMED' AND (NEW.phase,NEW."confirmedAt",NEW."confirmedById",NEW."policyVersion") IS DISTINCT FROM (OLD.phase,OLD."confirmedAt",OLD."confirmedById",OLD."policyVersion")) OR (OLD.phase='PENDING_CONFIRMATION' AND NEW.phase='PENDING_CONFIRMATION' AND (NEW."expiresAt",NEW."policyVersion") IS DISTINCT FROM (OLD."expiresAt",OLD."policyVersion")) OR (NEW.phase='CONFIRMED' AND OLD.phase='PENDING_CONFIRMATION' AND (OLD.status<>'ACTIVE' OR NEW.status<>'ACTIVE' OR NEW."confirmedAt">=OLD."expiresAt")) THEN RAISE EXCEPTION 'Order manages reservation' USING ERRCODE='23514'; END IF;
 ELSIF TG_OP='UPDATE' AND NEW.origin IS DISTINCT FROM OLD.origin THEN RAISE EXCEPTION 'Reservation origin immutable' USING ERRCODE='23514'; END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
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
 PERFORM check_payment_order(oid);
END $$;

COMMIT;

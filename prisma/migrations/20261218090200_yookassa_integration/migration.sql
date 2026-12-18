BEGIN;
-- Retain all previously applied migrations. This stage is still isolated QA only.
ALTER TABLE "Payment" DROP CONSTRAINT "Payment_provider_check",
 DROP CONSTRAINT "Payment_shopId_check", DROP CONSTRAINT "Payment_check",
 DROP CONSTRAINT "Payment_scenario_check",
 ALTER COLUMN "providerPaymentId" DROP NOT NULL, ALTER COLUMN scenario DROP NOT NULL,
 ADD COLUMN "providerTest" boolean, ADD COLUMN "providerRequest" jsonb, ADD COLUMN "confirmationUrl" text;
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_provider_identity_check" CHECK (
 (provider='FAKE' AND "shopId"='fake-qa' AND "providerPaymentId" IS NOT NULL AND "providerPaymentId"='fake:'||id::text AND
  scenario IS NOT NULL AND scenario IN ('success','decline','delayed','lost_response','unknown','duplicate','amount_mismatch') AND
  "providerTest" IS NULL AND "providerRequest" IS NULL AND "confirmationUrl" IS NULL)
 OR (provider='YOOKASSA' AND "shopId" ~ '^[0-9]{1,32}$' AND scenario IS NULL AND "providerTest" IS TRUE AND
  "providerRequest" IS NOT NULL AND jsonb_typeof("providerRequest")='object' AND
  ("providerPaymentId" IS NULL OR "providerPaymentId" ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') AND
  ("confirmationUrl" IS NULL OR ("providerPaymentId" IS NOT NULL AND length("confirmationUrl")<=2048 AND "confirmationUrl" ~ '^https://(yookassa[.]ru|yoomoney[.]ru|checkout[.]yookassa[.]ru|checkout[.]yoomoney[.]ru)/'))));
ALTER TABLE "PaymentEvent" ADD COLUMN "observedLocalPaymentId" text, ADD COLUMN "observedOrderId" text,
 ADD COLUMN "observedProviderStatus" text, ADD COLUMN "observedTest" boolean, ADD COLUMN "observedPaid" boolean,
 ADD COLUMN "observedMethod" text, ADD COLUMN "confirmationUrlHash" text;
ALTER TABLE "PaymentCommand" DROP CONSTRAINT "PaymentCommand_action_check",
 ADD CONSTRAINT "PaymentCommand_action_check" CHECK(action IN ('CREATE','SUBMIT','ABANDON','OBSERVE','SUBMIT_NOOP','OBSERVE_NOOP','RETRY_SUBMIT'));
ALTER TABLE "PaymentEvent" DROP CONSTRAINT "PaymentEvent_reason_check",
 ADD CONSTRAINT "PaymentEvent_reason_check" CHECK(reason IN ('CREATED','SUBMITTING','NOT_SUBMITTED','PROVIDER_RESULT','MISMATCH','TRANSPORT_ERROR',
  'AUTH_ERROR','REQUEST_REJECTED','NOT_FOUND','RATE_LIMIT','PROVIDER_ERROR','TIMEOUT','NETWORK_ERROR','INVALID_RESPONSE','IDENTITY_CONFLICT'));

-- A test-key integration cannot become a production payment writer by changing configuration.
CREATE FUNCTION assert_yookassa_qa_database() RETURNS void LANGUAGE plpgsql AS $$ BEGIN
 IF current_database() !~ '^(?:[a-zA-Z0-9_]+_test|jewelry_market_acceptance|jewelry_market_manual)$' OR
    host(inet_server_addr()) IS NULL OR host(inet_server_addr()) NOT IN ('127.0.0.1','::1') THEN
  RAISE EXCEPTION 'YooKassa 09.2 requires local isolated QA database' USING ERRCODE='23514';
 END IF;
END $$;

CREATE OR REPLACE FUNCTION guard_payment_create() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE o "Order"%ROWTYPE; g "OrderLogistics"%ROWTYPE; q "DeliveryQuote"%ROWTYPE; av int; pv int; recipient jsonb; addr jsonb; moment timestamptz;
BEGIN
 IF NEW.provider='FAKE' THEN PERFORM assert_fake_payment_database();
 ELSE
  PERFORM assert_yookassa_qa_database();
  IF NEW."providerPaymentId" IS NOT NULL OR NEW."confirmationUrl" IS NOT NULL OR NEW."amountKopecks"<100 OR
     NEW."amountKopecks">(CASE NEW.method WHEN 'CARD_ONLINE' THEN 35000000 WHEN 'SBP' THEN 70000000 ELSE 0 END) OR
     NEW."providerRequest" IS DISTINCT FROM jsonb_build_object(
       'amount',jsonb_build_object('value',(NEW."amountKopecks"/100)::text||'.'||lpad((NEW."amountKopecks"%100)::text,2,'0'),'currency','RUB'),
       'capture',true,'confirmation',jsonb_build_object('type','redirect','return_url',NEW."providerRequest" #>> '{confirmation,return_url}'),
       'payment_method_data',jsonb_build_object('type',CASE NEW.method WHEN 'CARD_ONLINE' THEN 'bank_card' WHEN 'SBP' THEN 'sbp' ELSE NULL END),
       'description','Оплата заказа UMarket','metadata',jsonb_build_object('payment_id',NEW.id::text,'order_id',NEW."orderId"::text)) OR
     (NEW."providerRequest" #>> '{confirmation,return_url}') IS NULL OR
     (NEW."providerRequest" #>> '{confirmation,return_url}') !~ ('^https://(localhost|127[.]0[.]0[.]1|\[::1\])(:[0-9]{1,5})?/payment/return[?]payment='||NEW.id::text||'$') THEN
    RAISE EXCEPTION 'Invalid frozen YooKassa request' USING ERRCODE='23514';
  END IF;
 END IF;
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

CREATE OR REPLACE FUNCTION guard_payment_command() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p "Payment"%ROWTYPE;
BEGIN
 SELECT * INTO p FROM "Payment" WHERE id=NEW."paymentId" FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Missing payment command target' USING ERRCODE='23514'; END IF;
 IF p.provider='FAKE' THEN PERFORM assert_fake_payment_database();
 ELSE
  PERFORM assert_yookassa_qa_database();
  -- Retry age is measured from the database clock, not a caller-supplied timestamp.
  NEW."createdAt":=clock_timestamp()::timestamptz(3);
 END IF;
 IF NEW.action='RETRY_SUBMIT' AND (p.provider<>'YOOKASSA' OR p."providerPaymentId" IS NOT NULL OR p.status NOT IN ('SUBMITTING','UNKNOWN') OR
    p."reserveUntil"<=clock_timestamp() OR EXISTS(SELECT 1 FROM "DeliveryQuote" WHERE id=p."deliveryQuoteId" AND "expiresAt"<=clock_timestamp()) OR
    EXISTS(SELECT 1 FROM "OrderIssue" WHERE "orderId"=p."orderId" AND "resolvedAt" IS NULL) OR
    (SELECT count(*) FROM "PaymentCommand" WHERE "paymentId"=p.id AND action='RETRY_SUBMIT')>=2 OR
    NOT EXISTS(SELECT 1 FROM "PaymentCommand" WHERE "paymentId"=p.id AND action='SUBMIT' AND
       "createdAt">clock_timestamp()-interval '23 hours')) THEN
  RAISE EXCEPTION 'Unsafe YooKassa retry' USING ERRCODE='23514';
 END IF;
 IF NEW.action IN ('SUBMIT_NOOP','OBSERVE_NOOP','RETRY_SUBMIT') THEN
  IF p.status='CREATED' OR NEW."resultVersion"<>p.version OR NEW."resultStatus"<>p.status OR NOT EXISTS(SELECT 1 FROM "PaymentEvent" e WHERE e."paymentId"=p.id AND e.version=p.version AND e.status=p.status) THEN RAISE EXCEPTION 'Invalid financial replay receipt' USING ERRCODE='23514'; END IF;
 ELSIF NEW.action='CREATE' THEN
  IF p.status<>'CREATED' OR p.version<>1 OR NEW.id<>p."idempotencyKey" OR NEW."resultVersion"<>1 OR NEW."resultStatus"<>'CREATED' THEN RAISE EXCEPTION 'Invalid payment creation receipt' USING ERRCODE='23514'; END IF;
 ELSIF NEW."resultVersion"<>p.version+1 THEN RAISE EXCEPTION 'Stale payment command' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION guard_payment_event() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p "Payment"%ROWTYPE; c "PaymentCommand"%ROWTYPE; matched boolean; expected "PaymentStatus";
BEGIN
 SELECT * INTO p FROM "Payment" WHERE id=NEW."paymentId" FOR UPDATE;
 SELECT * INTO c FROM "PaymentCommand" WHERE id=NEW."commandId";
 IF p.id IS NULL OR c.id IS NULL OR c."paymentId"<>p.id OR c."resultVersion"<>NEW.version OR c."resultStatus"<>NEW.status THEN RAISE EXCEPTION 'Unbound financial event' USING ERRCODE='23514'; END IF;
 IF (p.provider='FAKE' OR NEW.source<>'PROVIDER') AND
    num_nonnulls(NEW."observedLocalPaymentId",NEW."observedOrderId",NEW."observedProviderStatus",NEW."observedTest",NEW."observedPaid",NEW."observedMethod",NEW."confirmationUrlHash")<>0 THEN
  RAISE EXCEPTION 'Unexpected YooKassa evidence' USING ERRCODE='23514';
 END IF;
 IF NEW.version=1 THEN
  IF p.version<>1 OR p.status<>'CREATED' OR c.action<>'CREATE' OR c.id<>p."idempotencyKey" OR NEW."previousStatus" IS NOT NULL OR NEW.status<>'CREATED' OR NEW.source<>'LOCAL' OR NEW.reason<>'CREATED' THEN RAISE EXCEPTION 'Invalid creation event' USING ERRCODE='23514'; END IF;
  RETURN NEW;
 END IF;
 IF NEW.version<>p.version+1 OR NEW."previousStatus" IS DISTINCT FROM p.status OR p.status IN ('SUCCEEDED','CANCELLED') THEN RAISE EXCEPTION 'Stale or terminal payment event' USING ERRCODE='23514'; END IF;
 IF c.action='SUBMIT' AND p.status='CREATED' AND NEW.status='SUBMITTING' AND NEW.source='LOCAL' AND NEW.reason='SUBMITTING' THEN RETURN NEW; END IF;
 IF c.action='ABANDON' AND p.status='CREATED' AND NEW.status='CANCELLED' AND NEW.source='LOCAL' AND NEW.reason='NOT_SUBMITTED' THEN RETURN NEW; END IF;
 IF c.action<>'OBSERVE' OR p.status NOT IN ('SUBMITTING','PENDING','UNKNOWN') THEN RAISE EXCEPTION 'Invalid payment transition' USING ERRCODE='23514'; END IF;
 IF NEW.source='TRANSPORT' AND NEW.status='UNKNOWN' AND (NEW.reason='TRANSPORT_ERROR' OR (p.provider='YOOKASSA' AND NEW.reason IN ('AUTH_ERROR','REQUEST_REJECTED','NOT_FOUND','RATE_LIMIT','PROVIDER_ERROR','TIMEOUT','NETWORK_ERROR','INVALID_RESPONSE','IDENTITY_CONFLICT'))) THEN RETURN NEW; END IF;
 IF p.provider='YOOKASSA' AND NEW.source='PROVIDER' THEN
  IF NEW."observedProviderId" !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' OR
     NEW."observedShopId" !~ '^[0-9]{1,32}$' OR NEW."observedCurrency" !~ '^[A-Z]{3}$' OR
     NEW."observedAmountKopecks"<=0 OR NEW."observedLocalPaymentId" IS NULL OR NEW."observedOrderId" IS NULL OR
     NEW."observedLocalPaymentId" !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' OR
     NEW."observedOrderId" !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' OR
     NEW."observedProviderStatus" IS NULL OR NEW."observedTest" IS NULL OR NEW."observedPaid" IS NULL OR
     (NEW."observedMethod" IS NOT NULL AND NEW."observedMethod" !~ '^[a-z0-9_]{1,32}$') OR
     NEW."observedPaid" IS DISTINCT FROM (NEW."observedProviderStatus" IN ('succeeded','waiting_for_capture')) THEN
    RAISE EXCEPTION 'Invalid YooKassa evidence' USING ERRCODE='23514';
  END IF;
  expected:=CASE NEW."observedProviderStatus" WHEN 'pending' THEN 'PENDING' WHEN 'succeeded' THEN 'SUCCEEDED'
      WHEN 'canceled' THEN 'CANCELLED' WHEN 'waiting_for_capture' THEN 'UNKNOWN' ELSE NULL END;
  IF expected IS NULL OR NEW."observedStatus" IS DISTINCT FROM expected THEN RAISE EXCEPTION 'Unrecognized provider status' USING ERRCODE='23514'; END IF;
  matched:=(p."providerPaymentId" IS NULL OR NEW."observedProviderId"=p."providerPaymentId") AND NEW."observedShopId"=p."shopId" AND
    NEW."observedCurrency"=p.currency AND NEW."observedAmountKopecks"=p."amountKopecks" AND NEW."observedLocalPaymentId"=p.id::text AND
    NEW."observedOrderId"=p."orderId"::text AND NEW."observedTest"=p."providerTest" AND
    (NEW."observedMethod" IS NULL OR NEW."observedMethod"=p."providerRequest" #>> '{payment_method_data,type}');
  IF NEW."confirmationUrlHash" IS NOT NULL AND (matched IS NOT TRUE OR expected<>'PENDING' OR p."confirmationUrl" IS NOT NULL OR NEW."confirmationUrlHash" !~ '^[0-9a-f]{64}$') THEN
    RAISE EXCEPTION 'Invalid confirmation URL evidence' USING ERRCODE='23514';
  END IF;
  IF (matched IS TRUE AND NEW.status=expected AND NEW.reason='PROVIDER_RESULT') OR
     (matched IS FALSE AND NEW.status='UNKNOWN' AND NEW.reason='MISMATCH') THEN RETURN NEW; END IF;
  RAISE EXCEPTION 'Unverified YooKassa outcome' USING ERRCODE='23514';
 END IF;
 matched:=NEW."observedProviderId"=p."providerPaymentId" AND NEW."observedShopId"=p."shopId" AND NEW."observedCurrency"=p.currency AND NEW."observedAmountKopecks"=p."amountKopecks";
 IF NEW.source='PROVIDER' AND ((matched IS TRUE AND NEW.status=NEW."observedStatus" AND NEW.reason='PROVIDER_RESULT') OR (matched IS FALSE AND NEW.status='UNKNOWN' AND NEW.reason='MISMATCH')) THEN RETURN NEW; END IF;
 RAISE EXCEPTION 'Unverified payment outcome' USING ERRCODE='23514';
END $$;

CREATE OR REPLACE FUNCTION guard_payment_update() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE e "PaymentEvent"%ROWTYPE; expected_id text;
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Financial history is immutable' USING ERRCODE='23514'; END IF;
 SELECT * INTO e FROM "PaymentEvent" WHERE "paymentId"=OLD.id AND version=NEW.version AND "previousStatus"=OLD.status AND status=NEW.status;
 IF OLD.status IN ('SUCCEEDED','CANCELLED') OR NEW.version<>OLD.version+1 OR NEW."updatedAt"<OLD."updatedAt" OR
    (to_jsonb(NEW)-ARRAY['version','status','updatedAt','providerPaymentId','confirmationUrl']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['version','status','updatedAt','providerPaymentId','confirmationUrl']) OR e.id IS NULL THEN
  RAISE EXCEPTION 'Invalid payment mutation' USING ERRCODE='23514';
 END IF;
 expected_id:=OLD."providerPaymentId";
 IF OLD.provider='YOOKASSA' AND expected_id IS NULL AND e.source='PROVIDER' AND e.reason='PROVIDER_RESULT' THEN
  expected_id:=e."observedProviderId";
 END IF;
 IF NEW."providerPaymentId" IS DISTINCT FROM expected_id THEN RAISE EXCEPTION 'Invalid external payment identity mutation' USING ERRCODE='23514'; END IF;
 IF OLD.provider='YOOKASSA' AND OLD."confirmationUrl" IS NULL AND e."confirmationUrlHash" IS NOT NULL THEN
  IF NEW."confirmationUrl" IS NULL OR encode(sha256(convert_to(NEW."confirmationUrl",'UTF8')),'hex')<>e."confirmationUrlHash" THEN
   RAISE EXCEPTION 'Unbound confirmation URL' USING ERRCODE='23514';
  END IF;
 ELSIF NEW."confirmationUrl" IS DISTINCT FROM OLD."confirmationUrl" THEN
  RAISE EXCEPTION 'Invalid confirmation URL mutation' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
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
  IF p.status<>'CANCELLED' AND (o.status<>'CONFIRMED' OR o."reserveUntil" IS DISTINCT FROM p."reserveUntil" OR o."paymentMethod"<>p.method OR COALESCE(o."agreedItemsKopecks",o."itemsTotalKopecks")<>p."itemsKopecks" OR
     EXISTS(SELECT 1 FROM "OrderItem" l JOIN "Reservation" r ON r.id=l."reservationId" JOIN "Item" i ON i.id=l."itemId" WHERE l."orderId"=oid AND (r.status<>'ACTIVE' OR r."paymentState" IS DISTINCT FROM payment_hold_state(p.status) OR i.status<>'AT_BRANCH' OR open_transfer(i.id)))) THEN
   RAISE EXCEPTION 'Financial ledger and reservations disagree' USING ERRCODE='23514';
  END IF;
 END LOOP;
END $$;

COMMIT;

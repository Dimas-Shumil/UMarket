BEGIN;
CREATE TABLE "OrderAccountLink" (id uuid PRIMARY KEY, "orderId" uuid NOT NULL UNIQUE REFERENCES "Order"(id) ON DELETE RESTRICT ON UPDATE CASCADE, "customerId" uuid NOT NULL REFERENCES "CustomerProfile"(id) ON DELETE RESTRICT ON UPDATE CASCADE, "linkedAt" timestamptz(3) NOT NULL DEFAULT now(), "proofMethod" text NOT NULL CHECK ("proofMethod" IN ('COOKIE_EMAIL','EMAIL_TOKEN')));
CREATE INDEX ON "OrderAccountLink"("customerId");
CREATE TRIGGER orderaccountlink_immutable BEFORE UPDATE OR DELETE ON "OrderAccountLink" FOR EACH ROW EXECUTE FUNCTION order_history_immutable();
CREATE TABLE "OrderClaimChallenge" (id uuid PRIMARY KEY, "orderId" uuid NOT NULL REFERENCES "Order"(id) ON DELETE RESTRICT ON UPDATE CASCADE, "customerId" uuid NOT NULL REFERENCES "CustomerProfile"(id) ON DELETE RESTRICT ON UPDATE CASCADE, "secretDigest" text NOT NULL, "createdAt" timestamptz(3) NOT NULL DEFAULT now(), "expiresAt" timestamptz(3) NOT NULL, "consumedAt" timestamptz(3), "attempts" integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5));
CREATE INDEX ON "OrderClaimChallenge"("orderId");
CREATE INDEX ON "OrderClaimChallenge"("customerId");
CREATE UNIQUE INDEX order_claim_one_pending ON "OrderClaimChallenge"("orderId") WHERE "consumedAt" IS NULL;
CREATE FUNCTION check_order_account_link() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM "Order" WHERE id=NEW."orderId" AND "guestSessionId" IS NOT NULL AND "customerId" IS NULL) THEN RAISE EXCEPTION 'Not a guest order' USING ERRCODE='23514'; END IF; RETURN NEW; END $$;
CREATE TRIGGER order_link_guard BEFORE INSERT ON "OrderAccountLink" FOR EACH ROW EXECUTE FUNCTION check_order_account_link();
COMMIT;

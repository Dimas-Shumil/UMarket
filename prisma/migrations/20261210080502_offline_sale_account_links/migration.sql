BEGIN;
CREATE TABLE "OfflineSaleAccountLink" (id uuid PRIMARY KEY, "saleId" uuid NOT NULL UNIQUE REFERENCES "OfflineSale"(id) ON DELETE RESTRICT ON UPDATE CASCADE, "customerId" uuid NOT NULL REFERENCES "CustomerProfile"(id) ON DELETE RESTRICT ON UPDATE CASCADE, "linkedAt" timestamptz(3) NOT NULL DEFAULT now());
CREATE INDEX ON "OfflineSaleAccountLink"("customerId");
CREATE TRIGGER offlinesaleaccountlink_immutable BEFORE UPDATE OR DELETE ON "OfflineSaleAccountLink" FOR EACH ROW EXECUTE FUNCTION order_history_immutable();
CREATE TABLE "OfflineSaleClaim" (id uuid PRIMARY KEY, "saleId" uuid NOT NULL REFERENCES "OfflineSale"(id) ON DELETE RESTRICT ON UPDATE CASCADE, "secretDigest" text NOT NULL UNIQUE, "issuedById" uuid NOT NULL REFERENCES "Employee"(id) ON DELETE RESTRICT ON UPDATE CASCADE, "createdAt" timestamptz(3) NOT NULL DEFAULT now(), "expiresAt" timestamptz(3) NOT NULL, "consumedAt" timestamptz(3));
CREATE INDEX ON "OfflineSaleClaim"("saleId");
CREATE UNIQUE INDEX sale_claim_one_pending ON "OfflineSaleClaim"("saleId") WHERE "consumedAt" IS NULL;
CREATE FUNCTION check_sale_account_link() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM "OfflineSale" s LEFT JOIN "Reservation" r ON r.id=s."reservationId" WHERE s.id=NEW."saleId" AND (r.id IS NULL OR r.origin='EMPLOYEE')) THEN RAISE EXCEPTION 'Sale already managed by order or fitting' USING ERRCODE='23514'; END IF; RETURN NEW; END $$;
CREATE TRIGGER sale_link_guard BEFORE INSERT ON "OfflineSaleAccountLink" FOR EACH ROW EXECUTE FUNCTION check_sale_account_link();
COMMIT;

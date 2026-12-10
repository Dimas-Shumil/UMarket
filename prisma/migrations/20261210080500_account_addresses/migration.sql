BEGIN;
ALTER TABLE "Address" ADD COLUMN "isDefault" boolean NOT NULL DEFAULT false;
UPDATE "Address" SET "isDefault"=true WHERE id IN (SELECT DISTINCT ON ("customerId") id FROM "Address" ORDER BY "customerId", id);
CREATE UNIQUE INDEX address_one_default ON "Address"("customerId") WHERE "isDefault";
ALTER TABLE "Order" ADD COLUMN "originalClaimEmail" text;
CREATE FUNCTION guard_order_claim_email() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF TG_OP='INSERT' THEN IF NEW."guestSessionId" IS NOT NULL THEN NEW."originalClaimEmail":=lower(btrim(NEW.email)); ELSE NEW."originalClaimEmail":=NULL; END IF;
 ELSIF NEW."originalClaimEmail" IS DISTINCT FROM OLD."originalClaimEmail" THEN RAISE EXCEPTION 'Immutable original claim email' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER order_claim_email_guard BEFORE INSERT OR UPDATE ON "Order" FOR EACH ROW EXECUTE FUNCTION guard_order_claim_email();
COMMIT;

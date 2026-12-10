BEGIN;
CREATE TABLE "OfflineSaleMedia" (id uuid PRIMARY KEY, "saleId" uuid NOT NULL REFERENCES "OfflineSale"(id) ON DELETE RESTRICT ON UPDATE CASCADE, "assetId" uuid NOT NULL REFERENCES "Asset"(id) ON DELETE RESTRICT ON UPDATE CASCADE, "checksum" text NOT NULL, "position" integer NOT NULL CHECK (position >= 0), "source" text NOT NULL, UNIQUE("saleId","assetId"));
CREATE INDEX ON "OfflineSaleMedia"("saleId");
CREATE INDEX ON "OfflineSaleMedia"("assetId");
CREATE TRIGGER offlinesalemedia_immutable BEFORE UPDATE OR DELETE ON "OfflineSaleMedia" FOR EACH ROW EXECUTE FUNCTION order_history_immutable();

COMMIT;

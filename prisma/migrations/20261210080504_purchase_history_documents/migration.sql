BEGIN;
CREATE TABLE "OrderItemDocument" (id uuid PRIMARY KEY, "orderItemId" uuid NOT NULL REFERENCES "OrderItem"(id) ON DELETE RESTRICT ON UPDATE CASCADE, "assetId" uuid NOT NULL REFERENCES "Asset"(id) ON DELETE RESTRICT ON UPDATE CASCADE, "checksum" text NOT NULL, "position" integer NOT NULL, "kind" text NOT NULL, "caption" text, UNIQUE("orderItemId","assetId"));
CREATE INDEX ON "OrderItemDocument"("orderItemId");
CREATE INDEX ON "OrderItemDocument"("assetId");
CREATE TRIGGER orderitemdocument_immutable BEFORE UPDATE OR DELETE ON "OrderItemDocument" FOR EACH ROW EXECUTE FUNCTION order_history_immutable();
CREATE TABLE "OfflineSaleDocument" (id uuid PRIMARY KEY, "saleId" uuid NOT NULL REFERENCES "OfflineSale"(id) ON DELETE RESTRICT ON UPDATE CASCADE, "assetId" uuid NOT NULL REFERENCES "Asset"(id) ON DELETE RESTRICT ON UPDATE CASCADE, "checksum" text NOT NULL, "position" integer NOT NULL, "kind" text NOT NULL, "caption" text, UNIQUE("saleId","assetId"));
CREATE INDEX ON "OfflineSaleDocument"("saleId");
CREATE INDEX ON "OfflineSaleDocument"("assetId");
CREATE TRIGGER offlinesaledocument_immutable BEFORE UPDATE OR DELETE ON "OfflineSaleDocument" FOR EACH ROW EXECUTE FUNCTION order_history_immutable();
CREATE FUNCTION guard_purchase_history_asset_insert() RETURNS trigger LANGUAGE plpgsql AS $$ DECLARE refs jsonb; entry jsonb; BEGIN
 IF TG_TABLE_NAME='OrderItemDocument' THEN SELECT snapshot->'documentRefs' INTO refs FROM "OrderItem" WHERE id=NEW."orderItemId";
 ELSE SELECT snapshot->(CASE WHEN TG_TABLE_NAME='OfflineSaleMedia' THEN 'salePhotoRefs' ELSE 'saleDocumentRefs' END) INTO refs FROM "OfflineSale" WHERE id=NEW."saleId"; END IF;
 IF TG_TABLE_NAME='OfflineSaleMedia' THEN entry=jsonb_build_object('assetId',NEW."assetId"::text,'checksum',NEW.checksum,'position',NEW.position,'source',NEW.source); ELSE entry=jsonb_build_object('assetId',NEW."assetId"::text,'checksum',NEW.checksum,'position',NEW.position,'kind',NEW.kind,'caption',NEW.caption); END IF;
 IF refs IS NULL OR NOT refs @> jsonb_build_array(entry) THEN RAISE EXCEPTION 'Asset not in immutable purchase manifest' USING ERRCODE='23514'; END IF;
 PERFORM id FROM "Asset" WHERE id=NEW."assetId" AND checksum=NEW.checksum AND state='READY' AND access='PUBLIC' FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Invalid historical asset' USING ERRCODE='23514'; END IF; RETURN NEW; END $$;
CREATE TRIGGER sale_media_insert_guard BEFORE INSERT ON "OfflineSaleMedia" FOR EACH ROW EXECUTE FUNCTION guard_purchase_history_asset_insert();
CREATE TRIGGER order_document_insert_guard BEFORE INSERT ON "OrderItemDocument" FOR EACH ROW EXECUTE FUNCTION guard_purchase_history_asset_insert();
CREATE TRIGGER sale_document_insert_guard BEFORE INSERT ON "OfflineSaleDocument" FOR EACH ROW EXECUTE FUNCTION guard_purchase_history_asset_insert();
CREATE FUNCTION guard_purchase_history_asset() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF (EXISTS(SELECT 1 FROM "OfflineSaleMedia" WHERE "assetId"=OLD.id) OR EXISTS(SELECT 1 FROM "OrderItemDocument" WHERE "assetId"=OLD.id) OR EXISTS(SELECT 1 FROM "OfflineSaleDocument" WHERE "assetId"=OLD.id)) AND (NEW.state<>'READY' OR NEW.checksum<>OLD.checksum OR NEW."objectKey"<>OLD."objectKey" OR NEW."storageKind"<>OLD."storageKind" OR NEW."mimeType"<>OLD."mimeType" OR NEW.variants IS DISTINCT FROM OLD.variants) THEN RAISE EXCEPTION 'Purchase preserves historical asset' USING ERRCODE='23514'; END IF; RETURN NEW; END $$;
CREATE TRIGGER purchase_history_asset_guard BEFORE UPDATE ON "Asset" FOR EACH ROW EXECUTE FUNCTION guard_purchase_history_asset();
COMMIT;

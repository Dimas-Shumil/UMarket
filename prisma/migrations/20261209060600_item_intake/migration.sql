ALTER TYPE "ItemStatus" ADD VALUE 'ARCHIVED';

ALTER TABLE "Item"
  ADD COLUMN "receivedAt" TIMESTAMPTZ(3),
  ADD COLUMN "receivedById" UUID,
  ADD CONSTRAINT "Item_receivedById_fkey" FOREIGN KEY ("receivedById")
    REFERENCES "Employee"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "Item_receipt_complete" CHECK (("receivedAt" IS NULL) = ("receivedById" IS NULL));

CREATE UNIQUE INDEX "AuditEvent_item_operation_key"
  ON "AuditEvent" (("changes" #> '{operationId}'))
  WHERE "objectType" = 'Item' AND action IN (
    'ITEM_CREATED', 'ITEM_EDIT', 'ITEM_PRICE', 'ITEM_RECEIVE',
    'ITEM_INSPECT', 'ITEM_ARCHIVE', 'ITEM_RESTORE', 'ITEM_DELETE'
  );

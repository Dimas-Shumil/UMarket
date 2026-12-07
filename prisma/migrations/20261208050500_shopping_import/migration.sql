CREATE TABLE "ShoppingImport" (
  "id" UUID PRIMARY KEY,
  "listId" UUID NOT NULL REFERENCES "ShoppingList"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "result" JSONB NOT NULL
);
CREATE INDEX "ShoppingImport_listId_idx" ON "ShoppingImport"("listId");

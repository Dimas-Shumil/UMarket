CREATE TABLE "infrastructure_markers" (
    "key" VARCHAR(64) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "infrastructure_markers_pkey" PRIMARY KEY ("key")
);

-- Proxy traffic per browser window (owner, 12 Dec: the IPRoyal plan ran out and the container's logs, the only record,
-- were lost with each rebuild). Counts only: which site, whose window (a user id or a reader name), bytes up and down.
-- Additive.
CREATE TABLE "ProxyWindow" (
    "id" TEXT NOT NULL,
    "site" TEXT NOT NULL,
    "owner" TEXT NOT NULL,
    "upBytes" INTEGER NOT NULL,
    "downBytes" INTEGER NOT NULL,
    "lean" BOOLEAN NOT NULL DEFAULT false,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProxyWindow_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ProxyWindow_at_idx" ON "ProxyWindow"("at");

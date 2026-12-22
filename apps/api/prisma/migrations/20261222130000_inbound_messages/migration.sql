-- Inbound SMS messages for rented numbers
CREATE TABLE "InboundMessage" (
    "id" UUID NOT NULL,
    "phoneNumberId" UUID NOT NULL,
    "direction" VARCHAR(10) NOT NULL,
    "fromE164" VARCHAR,
    "toE164" VARCHAR NOT NULL,
    "body" TEXT NOT NULL,
    "providerRef" VARCHAR,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "readAt" TIMESTAMP(3),

    CONSTRAINT "InboundMessage_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "InboundMessage_phoneNumberId_receivedAt_idx" ON "InboundMessage"("phoneNumberId", "receivedAt");
CREATE INDEX "InboundMessage_toE164_receivedAt_idx" ON "InboundMessage"("toE164", "receivedAt");

ALTER TABLE "InboundMessage"
    ADD CONSTRAINT "InboundMessage_phoneNumberId_fkey"
    FOREIGN KEY ("phoneNumberId") REFERENCES "PhoneNumber"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

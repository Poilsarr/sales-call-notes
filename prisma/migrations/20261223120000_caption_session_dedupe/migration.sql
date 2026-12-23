-- Caption-session dedupe (ROCKSOLID 1.2): retry identity for the extension
-- captions path is `${userId}:${sessionId}` stored in Call.captionSessionKey.
-- Nullable unique column: Postgres unique indexes allow many NULLs, so
-- sessionless rows (captionSessionKey IS NULL) are unaffected and coexist.
ALTER TABLE "Call" ADD COLUMN "captionSessionKey" TEXT;
CREATE UNIQUE INDEX "Call_captionSessionKey_key" ON "Call"("captionSessionKey");

-- Recall bot-session dedupe (ROCKSOLID R3): webhook import identity is the
-- Recall BotSession id (`recall-bot:<sessionId>` tag doubles as legacy link).
-- Nullable unique column: Postgres unique indexes allow many NULLs, so
-- non-Recall rows (recallBotSessionId IS NULL) are unaffected and coexist.
ALTER TABLE "Call" ADD COLUMN "recallBotSessionId" TEXT;
CREATE UNIQUE INDEX "Call_recallBotSessionId_key" ON "Call"("recallBotSessionId");

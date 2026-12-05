-- Speed up /v2/usage/query range scans, collectedSince lookup, and incremental updatedSince polling
CREATE INDEX `UsageReport_accountId_createdAt_idx` ON `UsageReport`(`accountId`, `createdAt`);
CREATE INDEX `UsageReport_accountId_updatedAt_idx` ON `UsageReport`(`accountId`, `updatedAt`);

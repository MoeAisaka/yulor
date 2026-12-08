-- Speed up team-wide /v2/usage/query (scope=team) and /v2/usage/team-breakdown range scans and keyset pagination (InnoDB implicitly appends clustered PK id).
CREATE INDEX `UsageReport_createdAt_idx` ON `UsageReport`(`createdAt`);

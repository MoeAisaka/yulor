CREATE TABLE `LmcMemoryMcpToken` (
    `id` VARCHAR(64) NOT NULL,
    `name` VARCHAR(120) NOT NULL,
    `tokenKind` VARCHAR(24) NOT NULL,
    `tokenPrefix` VARCHAR(24) NOT NULL,
    `tokenHash` CHAR(64) NOT NULL,
    `accountId` VARCHAR(191) NULL,
    `ownSpaceId` VARCHAR(128) NULL,
    `readOnlySpaceIdsJson` TEXT NOT NULL DEFAULT ('[]'),
    `allowedToolsJson` TEXT NULL,
    `createdByAccountId` VARCHAR(191) NOT NULL,
    `lastUsedAt` DATETIME(3) NULL,
    `expiresAt` DATETIME(3) NULL,
    `revokedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `LmcMemoryMcpToken_tokenHash_key` (`tokenHash`),
    INDEX `LmcMemoryMcpToken_accountId_revokedAt_idx` (`accountId`, `revokedAt`),
    INDEX `LmcMemoryMcpToken_tokenKind_revokedAt_idx` (`tokenKind`, `revokedAt`),
    PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;

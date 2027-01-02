-- CreateTable
CREATE TABLE `LmcMemorySpace` (
    `id` VARCHAR(128) NOT NULL,
    `kind` VARCHAR(32) NOT NULL,
    `name` VARCHAR(160) NOT NULL,
    `description` TEXT NULL,
    `ownerAccountId` VARCHAR(191) NULL,
    `deptId` VARCHAR(128) NULL,
    `specialistId` VARCHAR(128) NULL,
    `isolationMode` VARCHAR(24) NOT NULL DEFAULT 'strict',
    `readPolicy` VARCHAR(32) NOT NULL DEFAULT 'owner',
    `writePolicy` VARCHAR(32) NOT NULL DEFAULT 'owner',
    `distillEnabled` BOOLEAN NOT NULL DEFAULT true,
    `archivedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `LmcMemorySpace_kind_ownerAccountId_idx`(`kind`, `ownerAccountId`),
    INDEX `LmcMemorySpace_deptId_idx`(`deptId`),
    INDEX `LmcMemorySpace_specialistId_idx`(`specialistId`),
    PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;

-- CreateTable
CREATE TABLE `LmcMemoryUnit` (
    `id` VARCHAR(64) NOT NULL,
    `spaceId` VARCHAR(128) NOT NULL,
    `authorAccountId` VARCHAR(191) NULL,
    `title` VARCHAR(240) COLLATE utf8mb4_unicode_ci NOT NULL,
    `content` MEDIUMTEXT COLLATE utf8mb4_unicode_ci NOT NULL,
    `unitType` VARCHAR(32) NOT NULL DEFAULT 'fact',
    `labelsJson` TEXT NOT NULL DEFAULT ('[]'),
    `labelsText` VARCHAR(512) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
    `importance` DOUBLE NOT NULL DEFAULT 0.5,
    `claimStatus` VARCHAR(24) NOT NULL DEFAULT 'asserted',
    `lifecycleState` VARCHAR(24) NOT NULL DEFAULT 'active',
    `evolvesFromId` VARCHAR(64) NULL,
    `evolvesRelation` VARCHAR(24) NULL,
    `sourceKind` VARCHAR(32) NOT NULL DEFAULT 'manual',
    `sourceRef` VARCHAR(255) NULL,
    `contentHash` CHAR(64) NOT NULL,
    `eventStart` VARCHAR(32) NULL,
    `eventEnd` VARCHAR(32) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `LmcMemoryUnit_spaceId_lifecycleState_updatedAt_idx`(`spaceId`, `lifecycleState`, `updatedAt`),
    INDEX `LmcMemoryUnit_spaceId_unitType_lifecycleState_idx`(`spaceId`, `unitType`, `lifecycleState`),
    INDEX `LmcMemoryUnit_spaceId_contentHash_idx`(`spaceId`, `contentHash`),
    INDEX `LmcMemoryUnit_evolvesFromId_idx`(`evolvesFromId`),
    UNIQUE INDEX `LmcMemoryUnit_spaceId_sourceKind_sourceRef_key`(`spaceId`, `sourceKind`, `sourceRef`),
    PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;

-- CreateTable
CREATE TABLE `LmcMemoryEmbedding` (
    `memoryId` VARCHAR(64) NOT NULL,
    `spaceId` VARCHAR(128) NOT NULL,
    `modelId` VARCHAR(128) NOT NULL,
    `dims` INTEGER NOT NULL,
    `scale` DOUBLE NOT NULL,
    `norm` DOUBLE NOT NULL,
    `vectorInt8` BLOB NOT NULL,
    `contentHash` CHAR(64) NOT NULL,
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `LmcMemoryEmbedding_spaceId_modelId_idx`(`spaceId`, `modelId`),
    PRIMARY KEY (`memoryId`)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;

-- CreateTable
CREATE TABLE `LmcMemoryWorkingSnapshot` (
    `spaceId` VARCHAR(128) NOT NULL,
    `summary` MEDIUMTEXT NOT NULL,
    `highlightsJson` MEDIUMTEXT NOT NULL DEFAULT ('[]'),
    `sourceMemoryCount` INTEGER NOT NULL DEFAULT 0,
    `compiledBy` VARCHAR(64) NOT NULL DEFAULT 'system',
    `compiledAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`spaceId`)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;

-- CreateTable
CREATE TABLE `LmcMemoryDistillRun` (
    `id` VARCHAR(64) NOT NULL,
    `jobKind` VARCHAR(32) NOT NULL,
    `status` VARCHAR(24) NOT NULL,
    `targetSpaceId` VARCHAR(128) NULL,
    `watermarkJson` MEDIUMTEXT NULL,
    `statsJson` MEDIUMTEXT NOT NULL DEFAULT ('{}'),
    `errorMessage` TEXT NULL,
    `startedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `finishedAt` DATETIME(3) NULL,

    INDEX `LmcMemoryDistillRun_jobKind_targetSpaceId_startedAt_idx`(`jobKind`, `targetSpaceId`, `startedAt`),
    PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;

-- AddForeignKey
ALTER TABLE `LmcMemoryUnit` ADD CONSTRAINT `LmcMemoryUnit_spaceId_fkey` FOREIGN KEY (`spaceId`) REFERENCES `LmcMemorySpace`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `LmcMemoryUnit` ADD CONSTRAINT `LmcMemoryUnit_evolvesFromId_fkey` FOREIGN KEY (`evolvesFromId`) REFERENCES `LmcMemoryUnit`(`id`) ON DELETE SET NULL ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE `LmcMemoryEmbedding` ADD CONSTRAINT `LmcMemoryEmbedding_memoryId_fkey` FOREIGN KEY (`memoryId`) REFERENCES `LmcMemoryUnit`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `LmcMemoryWorkingSnapshot` ADD CONSTRAINT `LmcMemoryWorkingSnapshot_spaceId_fkey` FOREIGN KEY (`spaceId`) REFERENCES `LmcMemorySpace`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- Keep protocol IDs binary and the indexed prose case-insensitive.
-- Use the schema owner session only. The index retains this setting for later connections.
SET SESSION innodb_ft_enable_stopword = OFF;
CREATE FULLTEXT INDEX idx_lmc_memory_unit_ft ON LmcMemoryUnit (title, content, labelsText) WITH PARSER ngram;

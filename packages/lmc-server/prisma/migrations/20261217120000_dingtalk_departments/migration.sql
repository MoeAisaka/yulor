-- AlterTable
ALTER TABLE `LmcDingtalkBinding`
    ADD COLUMN `deptIds` JSON NULL,
    ADD COLUMN `primaryDeptId` VARCHAR(64) NULL,
    ADD COLUMN `topDeptId` VARCHAR(64) NULL,
    ADD COLUMN `topDeptName` VARCHAR(128) NULL,
    ADD COLUMN `leafDeptId` VARCHAR(64) NULL,
    ADD COLUMN `leafDeptName` VARCHAR(128) NULL,
    ADD COLUMN `deptPath` VARCHAR(512) NULL,
    ADD COLUMN `deptAncestorIds` JSON NULL,
    ADD COLUMN `deptSyncedAt` DATETIME(3) NULL;

-- CreateTable
CREATE TABLE `LmcDingtalkDepartment` (
    `corpId` VARCHAR(64) NOT NULL,
    `deptId` VARCHAR(64) NOT NULL,
    `name` VARCHAR(128) NOT NULL,
    `parentId` VARCHAR(64) NULL,
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `LmcDingtalkDepartment_corpId_parentId_idx`(`corpId`, `parentId`),
    PRIMARY KEY (`corpId`, `deptId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;

-- Instant metadata-only ENUM append in MySQL 8.4 (new value appended at the end)
ALTER TABLE `Account`
    MODIFY COLUMN `role` ENUM('admin', 'member', 'co_admin', 'executive') NOT NULL DEFAULT 'member';

-- Existing local edits cannot be inferred from the current content hash.
-- InnoDB can rebuild the ngram index during ALTER. Keep short tokens searchable.
SET SESSION innodb_ft_enable_stopword = OFF;
ALTER TABLE LmcMemoryUnit ADD COLUMN lastImportHash CHAR(64) NULL;

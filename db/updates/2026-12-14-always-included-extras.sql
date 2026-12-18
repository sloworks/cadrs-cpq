-- Run once on a database made before always-included extras.
ALTER TABLE commercial_options ADD COLUMN always_included SMALLINT NOT NULL DEFAULT 0;

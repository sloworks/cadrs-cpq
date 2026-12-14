-- Run once on a database made before labels per language.
ALTER TABLE price_lines ADD COLUMN labels_json TEXT NULL;
ALTER TABLE discounts ADD COLUMN labels_json TEXT NULL;
ALTER TABLE commercial_options ADD COLUMN labels_json TEXT NULL;

-- Run once on a database made before price lines per product.
ALTER TABLE price_lines ADD COLUMN product_id VARCHAR(64) NOT NULL DEFAULT '' AFTER price_list_id;
ALTER TABLE price_lines DROP PRIMARY KEY, ADD PRIMARY KEY (price_list_id, product_id, code);

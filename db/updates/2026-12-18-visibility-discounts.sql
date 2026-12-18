-- Unpublished products, hidden extras, discounts per product or category. MariaDB; safe to run again.
ALTER TABLE products ADD COLUMN IF NOT EXISTS hidden SMALLINT NOT NULL DEFAULT 0;
ALTER TABLE commercial_options ADD COLUMN IF NOT EXISTS hidden SMALLINT NOT NULL DEFAULT 0;
ALTER TABLE discounts ADD COLUMN IF NOT EXISTS product_id VARCHAR(64) NOT NULL DEFAULT '' AFTER price_list_id;
ALTER TABLE discounts ADD COLUMN IF NOT EXISTS category_id VARCHAR(32) NOT NULL DEFAULT '' AFTER product_id;

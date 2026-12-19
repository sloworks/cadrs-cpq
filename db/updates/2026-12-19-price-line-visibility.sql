-- Price lines shown or hidden per product (Products > Price lines). MariaDB; safe to run again.
ALTER TABLE products ADD COLUMN IF NOT EXISTS price_lines SMALLINT NOT NULL DEFAULT 1;

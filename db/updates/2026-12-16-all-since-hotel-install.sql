-- Every database update since the hotel install (2026-12-14), in order. MariaDB; safe to run again.

-- 1. Several admin users and product owners.
ALTER TABLE admin_users ADD COLUMN IF NOT EXISTS is_super SMALLINT NOT NULL DEFAULT 0;
ALTER TABLE admin_users ADD COLUMN IF NOT EXISTS active SMALLINT NOT NULL DEFAULT 1;
UPDATE admin_users SET is_super = 1 WHERE NOT EXISTS (SELECT 1 FROM (SELECT is_super FROM admin_users WHERE is_super = 1) s);
CREATE TABLE IF NOT EXISTS product_owners (
  product_id VARCHAR(64)  NOT NULL,
  email      VARCHAR(255) NOT NULL,
  PRIMARY KEY (product_id, email)
);
INSERT IGNORE INTO product_owners (product_id, email)
  SELECT p.id, u.email FROM products p CROSS JOIN admin_users u
  WHERE NOT EXISTS (SELECT 1 FROM product_owners o WHERE o.product_id = p.id);

-- 2. Always-included extras.
ALTER TABLE commercial_options ADD COLUMN IF NOT EXISTS always_included SMALLINT NOT NULL DEFAULT 0;

-- 3. Labels per language.
ALTER TABLE price_lines ADD COLUMN IF NOT EXISTS labels_json TEXT NULL;
ALTER TABLE discounts ADD COLUMN IF NOT EXISTS labels_json TEXT NULL;
ALTER TABLE commercial_options ADD COLUMN IF NOT EXISTS labels_json TEXT NULL;

-- 4. Price lines per product.
ALTER TABLE price_lines ADD COLUMN IF NOT EXISTS product_id VARCHAR(64) NOT NULL DEFAULT '' AFTER price_list_id;
ALTER TABLE price_lines DROP PRIMARY KEY, ADD PRIMARY KEY (price_list_id, product_id, code);

-- 5. Categories: every product without one goes into "Products".
CREATE TABLE IF NOT EXISTS categories (
  id          VARCHAR(32)  NOT NULL PRIMARY KEY,
  label       VARCHAR(255) NOT NULL,
  labels_json TEXT         NULL,
  sort        INT          NOT NULL
);
CREATE TABLE IF NOT EXISTS product_categories (
  product_id  VARCHAR(64) NOT NULL,
  category_id VARCHAR(32) NOT NULL,
  PRIMARY KEY (product_id, category_id)
);
INSERT IGNORE INTO categories (id, label, labels_json, sort) VALUES ('products', 'Products', '{"en":"Products","fi":"Tuotteet"}', 0);
INSERT IGNORE INTO product_categories (product_id, category_id)
  SELECT p.id, 'products' FROM products p WHERE NOT EXISTS (SELECT 1 FROM product_categories c WHERE c.product_id = p.id);

-- 6. Quotes wait for the order handler by default (2026-12-17).
DELETE FROM settings WHERE name = 'autoSendQuotes';

-- 7. Unpublished products, hidden extras, discounts per product or category (2026-12-18).
ALTER TABLE products ADD COLUMN IF NOT EXISTS hidden SMALLINT NOT NULL DEFAULT 0;
ALTER TABLE commercial_options ADD COLUMN IF NOT EXISTS hidden SMALLINT NOT NULL DEFAULT 0;
ALTER TABLE discounts ADD COLUMN IF NOT EXISTS product_id VARCHAR(64) NOT NULL DEFAULT '' AFTER price_list_id;
ALTER TABLE discounts ADD COLUMN IF NOT EXISTS category_id VARCHAR(32) NOT NULL DEFAULT '' AFTER product_id;

-- 8. Sign-out after no activity (2026-12-18, Settings > Sign-in).
ALTER TABLE admin_sessions ADD COLUMN IF NOT EXISTS last_seen_at VARCHAR(25) NULL;

-- 9. Room quotes: the layout on the quote and its products (2026-12-18e, docs/room.md).
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS room_json TEXT NULL;
CREATE TABLE IF NOT EXISTS quote_items (
  quote_id         VARCHAR(32)  NOT NULL,
  position         INT          NOT NULL,
  product_id       VARCHAR(64)  NOT NULL,
  version          VARCHAR(64)  NOT NULL,
  combination_key  VARCHAR(255) NOT NULL,
  values_json      TEXT         NOT NULL,
  extras_json      TEXT         NOT NULL,
  quantity         INT          NOT NULL,
  product_name     VARCHAR(255) NOT NULL,
  part_number      VARCHAR(255) NULL,
  price_json       TEXT         NOT NULL,
  PRIMARY KEY (quote_id, position)
);

-- 10. Price lines shown or hidden per product (2026-12-19, Products > Price lines).
ALTER TABLE products ADD COLUMN IF NOT EXISTS price_lines SMALLINT NOT NULL DEFAULT 1;

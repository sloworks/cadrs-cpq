-- Run once on a database made before several admin users and product owners.
ALTER TABLE admin_users ADD COLUMN is_super SMALLINT NOT NULL DEFAULT 0;
ALTER TABLE admin_users ADD COLUMN active SMALLINT NOT NULL DEFAULT 1;
-- The admins that exist now (the one made with the setup token) become super admins.
UPDATE admin_users SET is_super = 1;
CREATE TABLE product_owners (
  product_id VARCHAR(64)  NOT NULL,
  email      VARCHAR(255) NOT NULL,
  PRIMARY KEY (product_id, email)
);
-- Existing products are owned by the existing admins.
INSERT INTO product_owners (product_id, email) SELECT p.id, u.email FROM products p CROSS JOIN admin_users u;

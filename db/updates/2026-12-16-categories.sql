-- Run once on a database made before categories: every product goes into "Products".
CREATE TABLE categories (
  id          VARCHAR(32)  NOT NULL PRIMARY KEY,
  label       VARCHAR(255) NOT NULL,
  labels_json TEXT         NULL,
  sort        INT          NOT NULL
);
CREATE TABLE product_categories (
  product_id  VARCHAR(64) NOT NULL,
  category_id VARCHAR(32) NOT NULL,
  PRIMARY KEY (product_id, category_id)
);
INSERT INTO categories (id, label, labels_json, sort) VALUES ('products', 'Products', '{"en":"Products","fi":"Tuotteet"}', 0);
INSERT INTO product_categories (product_id, category_id) SELECT id, 'products' FROM products;

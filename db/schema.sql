-- CADrs CPQ schema. Written to run on MySQL 5.7+/MariaDB (the web hotel) and on SQLite (tests).
-- Ids are natural keys or random hex strings, so no AUTO_INCREMENT is needed.

CREATE TABLE products (
  id                VARCHAR(64)  NOT NULL PRIMARY KEY,
  name              VARCHAR(255) NOT NULL,
  published_version VARCHAR(64)  NULL,
  created_at        VARCHAR(25)  NOT NULL,
  hidden            SMALLINT     NOT NULL DEFAULT 0, -- 1: unpublished, kept but not on the customer page
  price_lines       SMALLINT     NOT NULL DEFAULT 1  -- 0: customers see totals only, on the page and in the quote PDF
);

-- One row per uploaded package. A package is immutable once it is ready.
CREATE TABLE package_versions (
  product_id    VARCHAR(64) NOT NULL,
  version       VARCHAR(64) NOT NULL,
  status        VARCHAR(16) NOT NULL,          -- uploading, ready
  manifest_json MEDIUMTEXT  NOT NULL,
  manifest_sha  CHAR(64)    NOT NULL,
  created_at    VARCHAR(25) NOT NULL,
  PRIMARY KEY (product_id, version)
);

-- Files stored once by content hash, shared between package versions.
CREATE TABLE blobs (
  sha256     CHAR(64)    NOT NULL PRIMARY KEY,
  size       BIGINT      NOT NULL,
  created_at VARCHAR(25) NOT NULL
);

CREATE TABLE package_files (
  product_id VARCHAR(64)  NOT NULL,
  version    VARCHAR(64)  NOT NULL,
  path       VARCHAR(255) NOT NULL,
  sha256     CHAR(64)     NOT NULL,
  size       BIGINT       NOT NULL,
  PRIMARY KEY (product_id, version, path)
);

-- Admin edits to labels from the package. An edit here wins over the package's label.
-- target: "input:<id>" or "row:<input id>:<row id>"
CREATE TABLE label_overrides (
  product_id VARCHAR(64)  NOT NULL,
  target     VARCHAR(160) NOT NULL,
  language   VARCHAR(8)   NOT NULL,
  text       VARCHAR(255) NOT NULL,
  PRIMARY KEY (product_id, target, language)
);

CREATE TABLE price_lists (
  id          VARCHAR(32) NOT NULL PRIMARY KEY,
  name        VARCHAR(255) NOT NULL,
  currency    CHAR(3)     NOT NULL,
  valid_from  VARCHAR(10) NULL,
  valid_to    VARCHAR(10) NULL
);

-- amount in minor units (cents); unit: each, m2, m, fixed
-- product_id '' prices every product; a product's own line wins over it for that product.
-- label: in the default language; labels_json: {"en": ..., "fi": ...}, every language's (here and below).
CREATE TABLE price_lines (
  price_list_id VARCHAR(32)  NOT NULL,
  product_id    VARCHAR(64)  NOT NULL DEFAULT '',
  code          VARCHAR(64)  NOT NULL,
  label         VARCHAR(255) NULL,
  labels_json   TEXT         NULL,
  amount        BIGINT       NOT NULL,
  unit          VARCHAR(8)   NOT NULL,
  vat_percent   DECIMAL(5,2) NOT NULL,
  PRIMARY KEY (price_list_id, product_id, code)
);

-- product_id or category_id limits a discount to that product or category; both '' is every product.
CREATE TABLE discounts (
  id            VARCHAR(32)  NOT NULL PRIMARY KEY,
  price_list_id VARCHAR(32)  NOT NULL,
  product_id    VARCHAR(64)  NOT NULL DEFAULT '',
  category_id   VARCHAR(32)  NOT NULL DEFAULT '',
  label         VARCHAR(255) NULL,
  labels_json   TEXT         NULL,
  percent       DECIMAL(5,2) NULL,
  amount        BIGINT       NULL,
  min_net       BIGINT       NOT NULL
);

-- Categories on the customer page; every product is in at least one (CategoryRepository).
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

-- Options the customer can add that are not in the CADrs model (delivery, assembly).
-- Priced by the price line with the same code; product_id NULL offers it on every product.
-- always_included 1: added to every quote of the product, the customer cannot leave it out.
-- hidden 1: kept for the admin, but not offered to customers nor added to their quotes.
CREATE TABLE commercial_options (
  code            VARCHAR(64)  NOT NULL PRIMARY KEY,
  label           VARCHAR(255) NOT NULL,
  labels_json     TEXT         NULL,
  product_id      VARCHAR(64)  NULL,
  always_included SMALLINT     NOT NULL DEFAULT 0,
  hidden          SMALLINT     NOT NULL DEFAULT 0,
  sort            INT          NOT NULL
);

CREATE TABLE quotes (
  id               VARCHAR(32)  NOT NULL PRIMARY KEY,
  product_id       VARCHAR(64)  NOT NULL,
  version          VARCHAR(64)  NOT NULL,
  combination_key  VARCHAR(255) NOT NULL,
  values_json      TEXT         NOT NULL,
  extras_json      TEXT         NOT NULL,
  quantity         INT          NOT NULL,
  customer_name    VARCHAR(255) NOT NULL,
  customer_email   VARCHAR(255) NOT NULL,
  customer_note    TEXT         NULL,
  language         VARCHAR(8)   NOT NULL,
  price_list_id    VARCHAR(32)  NOT NULL,
  price_json       TEXT         NOT NULL,
  product_name     VARCHAR(255) NOT NULL,
  part_number      VARCHAR(255) NULL,
  options_json     TEXT         NOT NULL,       -- [label, value] pairs printed on the PDF
  image_sha        CHAR(64)     NULL,           -- the customer's 3D view (JPEG), kept to print the PDF again after an edit
  message          TEXT         NULL,           -- from the order handler to the customer
  pdf_sha          CHAR(64)     NOT NULL,       -- the quote PDF as it stands, in the file store
  token            CHAR(32)     NOT NULL,       -- the secret in the customer's accept link
  status           VARCHAR(16)  NOT NULL,       -- requested, sent, accepted
  valid_until      VARCHAR(10)  NOT NULL,
  created_at       VARCHAR(25)  NOT NULL,
  sent_at          VARCHAR(25)  NULL,
  accepted_at      VARCHAR(25)  NULL,
  edited_at        VARCHAR(25)  NULL,
  edited_by        VARCHAR(255) NULL,
  room_json        TEXT         NULL            -- a room quote's layout (docs/room.md); NULL for one product
);

-- The products of a room quote, in order; position 0 is also in the quote's own product columns.
CREATE TABLE quote_items (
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

-- Seller details, order handler email and quote defaults, edited on the admin settings page.
CREATE TABLE settings (
  name  VARCHAR(64) NOT NULL PRIMARY KEY,
  value TEXT        NOT NULL
);

-- is_super 1: manages users, settings, discounts and shared prices and extras, and edits every product.
-- active 0: cannot sign in; kept so the products and quote edits that name the user still read.
CREATE TABLE admin_users (
  email         VARCHAR(255) NOT NULL PRIMARY KEY,
  password_hash VARCHAR(255) NOT NULL,
  failed_logins INT          NOT NULL,
  locked_until  VARCHAR(25)  NULL,
  created_at    VARCHAR(25)  NOT NULL,
  is_super      SMALLINT     NOT NULL DEFAULT 0,
  active        SMALLINT     NOT NULL DEFAULT 1
);

-- Users who may change a product (docs/admin-users.md); everyone else only sees it.
CREATE TABLE product_owners (
  product_id VARCHAR(64)  NOT NULL,
  email      VARCHAR(255) NOT NULL,
  PRIMARY KEY (product_id, email)
);

-- token_sha: sha256 of the session cookie's value.
-- last_seen_at: the session's last request, for the idle sign-out (setting adminIdleMinutes).
CREATE TABLE admin_sessions (
  token_sha    CHAR(64)     NOT NULL PRIMARY KEY,
  email        VARCHAR(255) NOT NULL,
  expires_at   VARCHAR(25)  NOT NULL,
  last_seen_at VARCHAR(25)  NULL
);

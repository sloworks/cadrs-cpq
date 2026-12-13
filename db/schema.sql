-- CADrs CPQ schema. Written to run on MySQL 5.7+/MariaDB (the web hotel) and on SQLite (tests).
-- Ids are natural keys or random hex strings, so no AUTO_INCREMENT is needed.

CREATE TABLE products (
  id                VARCHAR(64)  NOT NULL PRIMARY KEY,
  name              VARCHAR(255) NOT NULL,
  published_version VARCHAR(64)  NULL,
  created_at        VARCHAR(25)  NOT NULL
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

-- amount in minor units (cents); unit: each, m2, fixed
CREATE TABLE price_lines (
  price_list_id VARCHAR(32)  NOT NULL,
  code          VARCHAR(64)  NOT NULL,
  label         VARCHAR(255) NULL,
  amount        BIGINT       NOT NULL,
  unit          VARCHAR(8)   NOT NULL,
  vat_percent   DECIMAL(5,2) NOT NULL,
  PRIMARY KEY (price_list_id, code)
);

CREATE TABLE discounts (
  id            VARCHAR(32)  NOT NULL PRIMARY KEY,
  price_list_id VARCHAR(32)  NOT NULL,
  label         VARCHAR(255) NULL,
  percent       DECIMAL(5,2) NULL,
  amount        BIGINT       NULL,
  min_net       BIGINT       NOT NULL
);

CREATE TABLE quotes (
  id               VARCHAR(32)  NOT NULL PRIMARY KEY,
  product_id       VARCHAR(64)  NOT NULL,
  version          VARCHAR(64)  NOT NULL,
  combination_key  VARCHAR(255) NOT NULL,
  values_json      TEXT         NOT NULL,
  quantity         INT          NOT NULL,
  customer_name    VARCHAR(255) NOT NULL,
  customer_email   VARCHAR(255) NOT NULL,
  language         VARCHAR(8)   NOT NULL,
  price_list_id    VARCHAR(32)  NOT NULL,
  price_json       TEXT         NOT NULL,
  status           VARCHAR(16)  NOT NULL,      -- requested, sent, accepted
  created_at       VARCHAR(25)  NOT NULL
);

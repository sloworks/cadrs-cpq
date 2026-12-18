-- Room quotes (docs/room.md): the layout on the quote and its products. MariaDB; safe to run again.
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

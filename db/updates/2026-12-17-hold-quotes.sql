-- Quotes wait for the order handler unless the admin turns sendQuotesAtOnce on in Settings.
-- The old autoSendQuotes setting defaulted to sending at once and is dropped. Safe to run again.
DELETE FROM settings WHERE name = 'autoSendQuotes';

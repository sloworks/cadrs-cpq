-- Sign-out after no activity (Settings > Sign-in): each session's last request. MariaDB; safe to run again.
ALTER TABLE admin_sessions ADD COLUMN IF NOT EXISTS last_seen_at VARCHAR(25) NULL;

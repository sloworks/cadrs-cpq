<?php
declare(strict_types=1);

namespace Cpq\Infra;

/** Admin accounts and their sessions. The session secret travels in an HttpOnly cookie. */
final class AdminAuth
{
    public const COOKIE = 'cpq_admin';
    private const SESSION_SECONDS = 8 * 3600;
    private const MAX_FAILED = 5;
    private const LOCK_SECONDS = 15 * 60;

    public function __construct(private readonly \PDO $db)
    {
    }

    public function hasUsers(): bool
    {
        return $this->db->query('SELECT COUNT(*) FROM admin_users')->fetchColumn() > 0;
    }

    public function addUser(string $email, string $password): void
    {
        $email = strtolower(trim($email));
        if (!filter_var($email, FILTER_VALIDATE_EMAIL)) {
            throw new \InvalidArgumentException('Enter a valid email address.');
        }
        if (strlen($password) < 12) {
            throw new \InvalidArgumentException('Use a password of at least 12 characters.');
        }
        $this->db->prepare('DELETE FROM admin_users WHERE email = ?')->execute([$email]);
        $this->db->prepare('INSERT INTO admin_users (email, password_hash, failed_logins, locked_until, created_at) VALUES (?, ?, 0, NULL, ?)')
            ->execute([$email, password_hash($password, PASSWORD_DEFAULT), Db::now()]);
    }

    /** A new session secret, or null when the email and password do not match or the account is locked. */
    public function login(string $email, string $password): ?string
    {
        $email = strtolower(trim($email));
        $q = $this->db->prepare('SELECT password_hash, failed_logins, locked_until FROM admin_users WHERE email = ?');
        $q->execute([$email]);
        $u = $q->fetch();
        if ($u === false) {
            password_verify($password, '$2y$10$DW376.YN.OtzCnebIQDKreJa67K4HUbY/BolLKkxQDo01TGyhkPAu'); // same time as a real check
            return null;
        }
        if ($u['locked_until'] !== null && $u['locked_until'] > Db::now()) {
            return null;
        }
        if (!password_verify($password, $u['password_hash'])) {
            $failed = (int) $u['failed_logins'] + 1;
            $lock = $failed >= self::MAX_FAILED ? gmdate('Y-m-d\TH:i:s\Z', time() + self::LOCK_SECONDS) : null;
            $this->db->prepare('UPDATE admin_users SET failed_logins = ?, locked_until = ? WHERE email = ?')
                ->execute([$lock === null ? $failed : 0, $lock, $email]);
            return null;
        }
        $this->db->prepare('UPDATE admin_users SET failed_logins = 0, locked_until = NULL WHERE email = ?')->execute([$email]);
        if (password_needs_rehash($u['password_hash'], PASSWORD_DEFAULT)) {
            $this->db->prepare('UPDATE admin_users SET password_hash = ? WHERE email = ?')->execute([password_hash($password, PASSWORD_DEFAULT), $email]);
        }
        $this->db->prepare('DELETE FROM admin_sessions WHERE expires_at < ?')->execute([Db::now()]);
        $token = bin2hex(random_bytes(32));
        $this->db->prepare('INSERT INTO admin_sessions (token_sha, email, expires_at) VALUES (?, ?, ?)')
            ->execute([hash('sha256', $token), $email, gmdate('Y-m-d\TH:i:s\Z', time() + self::SESSION_SECONDS)]);
        return $token;
    }

    /** The signed-in admin's email for a session secret, or null. */
    public function session(string $token): ?string
    {
        if ($token === '') {
            return null;
        }
        $q = $this->db->prepare('SELECT email FROM admin_sessions WHERE token_sha = ? AND expires_at > ?');
        $q->execute([hash('sha256', $token), Db::now()]);
        $email = $q->fetchColumn();
        return $email === false ? null : (string) $email;
    }

    public function logout(string $token): void
    {
        $this->db->prepare('DELETE FROM admin_sessions WHERE token_sha = ?')->execute([hash('sha256', $token)]);
    }

    public static function sessionSeconds(): int
    {
        return self::SESSION_SECONDS;
    }
}

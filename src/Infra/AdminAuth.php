<?php
declare(strict_types=1);

namespace Cpq\Infra;

use Cpq\Core\UserError;

/**
 * Admin accounts and their sessions. The session secret travels in an HttpOnly cookie.
 * A super admin manages the other accounts; an inactive account cannot sign in (docs/admin-users.md).
 */
final class AdminAuth
{
    public const COOKIE = 'cpq_admin';
    private const SESSION_SECONDS = 8 * 3600;
    private const MAX_FAILED = 5;
    private const LOCK_SECONDS = 15 * 60;

    /** @param \Closure():int|null $idleSeconds seconds without a request that end a session, 0 for never */
    public function __construct(private readonly \PDO $db, private readonly ?\Closure $idleSeconds = null)
    {
    }

    public function hasUsers(): bool
    {
        return $this->db->query('SELECT COUNT(*) FROM admin_users')->fetchColumn() > 0;
    }

    public function addUser(string $email, string $password, bool $super = false): void
    {
        $email = self::normalEmail($email);
        if (!filter_var($email, FILTER_VALIDATE_EMAIL)) {
            throw new UserError('err.adminEmail');
        }
        self::checkPassword($password);
        if ($this->user($email) !== null) {
            throw new UserError('err.userExists', ['email' => $email]);
        }
        $this->db->prepare('INSERT INTO admin_users (email, password_hash, failed_logins, locked_until, created_at, is_super, active) VALUES (?, ?, 0, NULL, ?, ?, 1)')
            ->execute([$email, password_hash($password, PASSWORD_DEFAULT), Db::now(), $super ? 1 : 0]);
    }

    /** @return array{email:string,super:bool,active:bool,createdAt:string}|null */
    public function user(string $email): ?array
    {
        $q = $this->db->prepare('SELECT email, is_super, active, created_at FROM admin_users WHERE email = ?');
        $q->execute([self::normalEmail($email)]);
        $r = $q->fetch();
        return $r === false ? null : self::row($r);
    }

    /** @return list<array{email:string,super:bool,active:bool,createdAt:string}> */
    public function users(): array
    {
        return array_map(self::row(...), $this->db->query('SELECT email, is_super, active, created_at FROM admin_users ORDER BY email')->fetchAll());
    }

    /** Deactivating also ends the user's sessions. */
    public function setActive(string $email, bool $active): void
    {
        $email = self::normalEmail($email);
        $this->db->prepare('UPDATE admin_users SET active = ? WHERE email = ?')->execute([$active ? 1 : 0, $email]);
        if (!$active) {
            $this->db->prepare('DELETE FROM admin_sessions WHERE email = ?')->execute([$email]);
        }
    }

    public function setSuper(string $email, bool $super): void
    {
        $this->db->prepare('UPDATE admin_users SET is_super = ? WHERE email = ?')->execute([$super ? 1 : 0, self::normalEmail($email)]);
    }

    /** Sets a new password, unlocks the account and ends its sessions except the one whose secret is $keepToken. */
    public function setPassword(string $email, string $password, string $keepToken = ''): void
    {
        self::checkPassword($password);
        $email = self::normalEmail($email);
        $this->db->prepare('UPDATE admin_users SET password_hash = ?, failed_logins = 0, locked_until = NULL WHERE email = ?')
            ->execute([password_hash($password, PASSWORD_DEFAULT), $email]);
        $this->db->prepare('DELETE FROM admin_sessions WHERE email = ? AND token_sha <> ?')->execute([$email, hash('sha256', $keepToken)]);
    }

    public function passwordMatches(string $email, string $password): bool
    {
        $q = $this->db->prepare('SELECT password_hash FROM admin_users WHERE email = ?');
        $q->execute([self::normalEmail($email)]);
        $hash = $q->fetchColumn();
        return $hash !== false && password_verify($password, (string) $hash);
    }

    private static function checkPassword(string $password): void
    {
        if (strlen($password) < 12) {
            throw new UserError('err.password');
        }
    }

    private static function normalEmail(string $email): string
    {
        return strtolower(trim($email));
    }

    /** @param array<string,mixed> $r @return array{email:string,super:bool,active:bool,createdAt:string} */
    private static function row(array $r): array
    {
        return ['email' => (string) $r['email'], 'super' => (int) $r['is_super'] === 1, 'active' => (int) $r['active'] === 1, 'createdAt' => (string) $r['created_at']];
    }

    /** A new session secret, or null when the email and password do not match or the account is locked. */
    public function login(string $email, string $password): ?string
    {
        $email = strtolower(trim($email));
        $q = $this->db->prepare('SELECT password_hash, failed_logins, locked_until FROM admin_users WHERE email = ? AND active = 1');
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
        $this->db->prepare('INSERT INTO admin_sessions (token_sha, email, expires_at, last_seen_at) VALUES (?, ?, ?, ?)')
            ->execute([hash('sha256', $token), $email, gmdate('Y-m-d\TH:i:s\Z', time() + self::SESSION_SECONDS), Db::now()]);
        return $token;
    }

    /**
     * The signed-in admin's email for a session secret, or null.
     * Each call counts as activity; a session idle longer than the idle limit is ended.
     */
    public function session(string $token): ?string
    {
        if ($token === '') {
            return null;
        }
        $sha = hash('sha256', $token);
        $q = $this->db->prepare('SELECT s.email, s.last_seen_at FROM admin_sessions s JOIN admin_users u ON u.email = s.email WHERE s.token_sha = ? AND s.expires_at > ? AND u.active = 1');
        $q->execute([$sha, Db::now()]);
        $r = $q->fetch();
        if ($r === false) {
            return null;
        }
        $idle = $this->idleSeconds === null ? 0 : ($this->idleSeconds)();
        // A session from before the last_seen_at column has none and counts as seen now.
        $ago = $r['last_seen_at'] === null ? null : time() - (int) strtotime((string) $r['last_seen_at']);
        if ($idle > 0 && $ago !== null && $ago > $idle) {
            $this->logout($token);
            return null;
        }
        // Written at most every tenth of the limit (60 s at most), not on every request.
        if ($ago === null || $ago >= ($idle > 0 ? max(1, min(60, intdiv($idle, 10))) : 60)) {
            $this->db->prepare('UPDATE admin_sessions SET last_seen_at = ? WHERE token_sha = ?')->execute([Db::now(), $sha]);
        }
        return (string) $r['email'];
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

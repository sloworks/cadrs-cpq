<?php
declare(strict_types=1);

namespace Cpq\Infra;

final class Db
{
    /** @param array{dsn:string,user?:string,password?:string} $config */
    public static function connect(array $config): \PDO
    {
        $pdo = new \PDO($config['dsn'], $config['user'] ?? null, $config['password'] ?? null, [
            \PDO::ATTR_ERRMODE => \PDO::ERRMODE_EXCEPTION,
            \PDO::ATTR_DEFAULT_FETCH_MODE => \PDO::FETCH_ASSOC,
        ]);
        return $pdo;
    }

    public static function now(): string
    {
        return gmdate('Y-m-d\TH:i:s\Z');
    }

    /** Runs db/schema.sql, statement by statement. */
    public static function install(\PDO $pdo, string $schemaFile): void
    {
        $sql = preg_replace('/--[^\n]*/', '', (string) file_get_contents($schemaFile));
        foreach (array_filter(array_map('trim', explode(';', (string) $sql))) as $stmt) {
            $pdo->exec($stmt);
        }
    }
}

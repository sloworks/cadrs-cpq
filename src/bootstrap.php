<?php
declare(strict_types=1);

// Plain autoloader so the app runs on a web hotel without Composer.
spl_autoload_register(static function (string $class): void {
    $prefix = 'Cpq\\';
    if (!str_starts_with($class, $prefix)) {
        return;
    }
    $path = __DIR__ . '/' . str_replace('\\', '/', substr($class, strlen($prefix))) . '.php';
    if (is_file($path)) {
        require $path;
    }
});

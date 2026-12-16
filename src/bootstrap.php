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

if (PHP_SAPI !== 'cli') {
    // A warning or fatal error printed into the reply makes it non-JSON (the page then says "unexpected reply (HTTP 200)"): log them and answer JSON 500 instead.
    ini_set('display_errors', '0');
    ini_set('log_errors', '1');
    set_exception_handler(static function (\Throwable $e): void {
        error_log('CPQ: ' . $e);
        if (!headers_sent()) {
            http_response_code(500);
            header('Content-Type: application/json; charset=utf-8');
        }
        echo json_encode(['error' => 'Server error: ' . $e->getMessage() . ' (' . basename($e->getFile()) . ':' . $e->getLine() . ')'], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    });
}

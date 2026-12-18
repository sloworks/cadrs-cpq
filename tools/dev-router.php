<?php
// For local development: php -S localhost:8000 -t public tools/dev-router.php
$path = (string) parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH);
if (str_starts_with($path, '/api/')) {
    $_SERVER['PATH_INFO'] = substr($path, 4);
    require __DIR__ . '/../public/api.php';
    return true;
}
return false;

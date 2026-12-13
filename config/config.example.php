<?php
// Copy to config/config.php (not committed) and fill in.
return [
    'db' => [
        'dsn' => 'mysql:host=localhost;dbname=cpq;charset=utf8mb4',
        'user' => 'cpq',
        'password' => 'change-me',
    ],
    // Outside the web root. Package files are stored here by sha256.
    'storageDir' => __DIR__ . '/../storage',
    'defaultLanguage' => 'en',
    'defaultVatPercent' => 25.5,
    'priceList' => 'default',
    // Until the admin login page exists: sha256 of a long random token.
    // php -r 'echo hash("sha256", "your-token"), PHP_EOL;'
    'adminTokenSha256' => '',
];

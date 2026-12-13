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
    // sha256 of a long random token: creates the first admin on admin.html, and lets
    // tools/upload-package.php upload packages.
    // php -r 'echo hash("sha256", "your-token"), PHP_EOL;'
    'adminTokenSha256' => '',
    // The site's address, for links in emails and quote PDFs.
    'baseUrl' => 'https://example.com',
    'mail' => [
        // "mail": PHP's mail(), as web hotels provide; "file": write .eml files to dir instead, for local runs.
        'transport' => 'mail',
        'from' => 'Quotes <quotes@example.com>',
        'dir' => __DIR__ . '/../storage/mail',
    ],
];

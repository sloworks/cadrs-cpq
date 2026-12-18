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
    // The 64-hex sha256 of a long random token, not the command; admin.html and
    // tools/upload-package.php take the token itself (docs/deploy.md has the commands).
    // php -r 'echo hash("sha256", "your-token"), PHP_EOL;'
    'adminTokenSha256' => '',
    // The site's address, for links in emails and quote PDFs.
    'baseUrl' => 'https://example.com',
    'mail' => [
        // "mail": PHP's mail(), as web hotels provide; "file": write .eml files to dir instead, for local runs.
        'transport' => 'mail',
        // 'Name <address>', with an address on the hotel's own domain.
        'from' => 'Quotes <quotes@example.com>',
        'dir' => __DIR__ . '/../storage/mail',
    ],
];

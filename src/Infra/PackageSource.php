<?php
declare(strict_types=1);

namespace Cpq\Infra;

/**
 * A product package on the admin's side: CADrs's `.cadrs-product` file (a ZIP) or a folder
 * holding `product.json` and the files beside it.
 */
final class PackageSource
{
    /** @var \Closure(string):(string|false) */
    private \Closure $read;
    /** @var list<string> */
    private array $paths = [];

    public function __construct(string $source)
    {
        if (is_file($source)) {
            $zip = new \ZipArchive();
            if ($zip->open($source) !== true) {
                throw new \InvalidArgumentException("$source is not a .cadrs-product file.");
            }
            $this->read = fn (string $path) => $zip->getFromName($path);
            for ($i = 0; $i < $zip->numFiles; $i++) {
                $this->paths[] = (string) $zip->getNameIndex($i);
            }
        } elseif (is_dir($source)) {
            $root = rtrim(str_replace('\\', '/', $source), '/');
            $this->read = fn (string $path) => @file_get_contents("$root/$path");
            $it = new \RecursiveIteratorIterator(new \RecursiveDirectoryIterator($root, \FilesystemIterator::SKIP_DOTS));
            foreach ($it as $f) {
                $this->paths[] = substr(str_replace('\\', '/', $f->getPathname()), strlen($root) + 1);
            }
        } else {
            throw new \InvalidArgumentException("No package at $source.");
        }
        $this->paths = array_values(array_filter($this->paths, fn ($p) => $p !== 'product.json' && !str_ends_with($p, '/')));
        sort($this->paths);
    }

    public function read(string $path): string
    {
        $bytes = ($this->read)($path);
        if ($bytes === false) {
            throw new \InvalidArgumentException("The package has no $path.");
        }
        return $bytes;
    }

    /** `product.json` with the size and sha256 of every other file added as `files`. */
    public function manifest(): string
    {
        $data = json_decode($this->read('product.json'), true, 64, JSON_THROW_ON_ERROR);
        $data['files'] = [];
        foreach ($this->paths as $path) {
            $bytes = $this->read($path);
            $data['files'][] = ['path' => $path, 'size' => strlen($bytes), 'sha256' => hash('sha256', $bytes)];
        }
        return json_encode($data, JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRESERVE_ZERO_FRACTION);
    }
}

<?php
declare(strict_types=1);

namespace Cpq\Infra;

/** Stores package files by SHA-256 under a directory outside the web root. */
final class FileStore
{
    public function __construct(private readonly string $dir)
    {
    }

    public function path(string $sha256): string
    {
        if (!preg_match('/^[0-9a-f]{64}$/', $sha256)) {
            throw new \InvalidArgumentException('Bad hash');
        }
        return $this->dir . '/' . substr($sha256, 0, 2) . '/' . $sha256;
    }

    public function has(string $sha256): bool
    {
        return is_file($this->path($sha256));
    }

    /** Removes a stored file and the .gz copy App::gzipped() writes beside it; true if the file was there. */
    public function delete(string $sha256): bool
    {
        $path = $this->path($sha256);
        @unlink($path . '.gz');
        return is_file($path) && unlink($path);
    }

    /** Moves $tmpFile into the store if its size and hash match. */
    public function put(string $tmpFile, string $expectedSha, int $expectedSize): void
    {
        $size = filesize($tmpFile);
        if ($size !== $expectedSize) {
            throw new UploadError("The file is $size bytes; the manifest says $expectedSize.");
        }
        $sha = hash_file('sha256', $tmpFile);
        if ($sha !== $expectedSha) {
            throw new UploadError('The file does not match its sha256 in the manifest.');
        }
        $target = $this->path($sha);
        if (is_file($target)) {
            return;
        }
        if (!is_dir(dirname($target)) && !mkdir(dirname($target), 0775, true) && !is_dir(dirname($target))) {
            throw new \RuntimeException('Cannot create storage folder.');
        }
        $partial = $target . '.part' . bin2hex(random_bytes(4));
        if (!copy($tmpFile, $partial) || !rename($partial, $target)) {
            @unlink($partial);
            throw new \RuntimeException('Cannot write the file to storage.');
        }
    }

    /** Stores bytes made here (a quote PDF) and returns their hash. */
    public function putBytes(string $bytes): string
    {
        $tmp = tempnam(sys_get_temp_dir(), 'cpq');
        try {
            file_put_contents($tmp, $bytes);
            $sha = hash('sha256', $bytes);
            $this->put($tmp, $sha, strlen($bytes));
            return $sha;
        } finally {
            @unlink($tmp);
        }
    }
}

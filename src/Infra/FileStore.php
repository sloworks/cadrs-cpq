<?php
declare(strict_types=1);

namespace Cpq\Infra;

/** Stores package files by SHA-256 under a directory outside the web root. */
final class FileStore
{
    /** The largest file sent in chunks: far above any package file, so a runaway upload stops. */
    public const MAX_STAGED = 1 << 30;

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
            throw new UploadError('upload.size', ['size' => (int) $size, 'expected' => $expectedSize]);
        }
        $sha = hash_file('sha256', $tmpFile);
        if ($sha !== $expectedSha) {
            throw new UploadError('upload.sha');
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

    /**
     * Writes one chunk of a file sent in pieces (the hotel refuses request bodies over 1 MiB) at
     * $offset of the upload $id. Offset 0 starts it afresh, so it must arrive first; the others may
     * arrive in any order, and the size and sha256 check when the file is used catches a gap.
     * Returns the size of the upload so far.
     */
    public function appendChunk(string $id, int $offset, string $chunkFile): int
    {
        $path = $this->stagedPath($id);
        if ($offset === 0) {
            $this->sweepStaged();
            if (!is_dir(dirname($path)) && !mkdir(dirname($path), 0775, true) && !is_dir(dirname($path))) {
                throw new \RuntimeException('Cannot create storage folder.');
            }
            file_put_contents($path, '');
        }
        clearstatcache(true, $path);
        if ($offset < 0 || !is_file($path)) {
            throw new UploadError('upload.offset', ['offset' => $offset]);
        }
        $chunk = (int) filesize($chunkFile);
        if ($offset + $chunk > self::MAX_STAGED) {
            @unlink($path);
            throw new UploadError('upload.tooBig', ['mb' => self::MAX_STAGED >> 20]);
        }
        $in = fopen($chunkFile, 'rb');
        $out = fopen($path, 'c+b');
        flock($out, LOCK_EX);
        fseek($out, $offset);
        stream_copy_to_stream($in, $out);
        fflush($out);
        flock($out, LOCK_UN);
        fclose($in);
        fclose($out);
        clearstatcache(true, $path);
        return (int) filesize($path);
    }

    /** The file the chunks of upload $id were put together in, refused if there is none. */
    public function staged(string $id): string
    {
        $path = $this->stagedPath($id);
        if (!is_file($path)) {
            throw new UploadError('upload.noStaged');
        }
        return $path;
    }

    public function dropStaged(string $id): void
    {
        @unlink($this->stagedPath($id));
    }

    private function stagedPath(string $id): string
    {
        if (!preg_match('/^[0-9a-f]{16,64}$/', $id)) {
            throw new UploadError('upload.badId');
        }
        return $this->dir . '/uploads/' . $id . '.part';
    }

    /** Removes uploads left unfinished for a day (a closed tab, a lost connection). */
    private function sweepStaged(): void
    {
        foreach (glob($this->dir . '/uploads/*.part') ?: [] as $old) {
            if (filemtime($old) < time() - 86400) {
                @unlink($old);
            }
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

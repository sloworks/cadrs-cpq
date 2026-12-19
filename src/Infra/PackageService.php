<?php
declare(strict_types=1);

namespace Cpq\Infra;

use Cpq\Core\Bom;
use Cpq\Core\Labels;
use Cpq\Core\Manifest;

/**
 * Package upload in three steps (docs/package-format.md, "Upload"):
 * 1. startUpload(manifest) creates the version and answers with the files still needed;
 * 2. putFile() for each needed file, checked against its size and sha256;
 * 3. when every file is stored the version becomes ready, and publish() can make it live.
 * delete() removes an unpublished version that no quote uses, and the files only it used.
 */
final class PackageService
{
    public function __construct(private readonly \PDO $db, private readonly FileStore $files)
    {
    }

    /** @return array{product:string,version:string,status:string,needed:list<string>} */
    public function startUpload(string $manifestJson): array
    {
        $manifestJson = Manifest::canonical($manifestJson);
        $m = Manifest::fromJson($manifestJson);
        $sha = hash('sha256', $manifestJson);
        $existing = $this->versionRow($m->id(), $m->version());

        if ($existing !== null) {
            if ($existing['manifest_sha'] !== $sha) {
                throw new UploadError('upload.versionExists', ['version' => $m->version(), 'product' => $m->id()]);
            }
        } else {
            $this->db->beginTransaction();
            try {
                $p = $this->db->prepare('SELECT id FROM products WHERE id = ?');
                $p->execute([$m->id()]);
                if ($p->fetch() === false) {
                    $name = Labels::pick($m->product['name'] ?? null, 'en') ?? $m->id();
                    $this->db->prepare('INSERT INTO products (id, name, published_version, created_at) VALUES (?, ?, NULL, ?)')
                        ->execute([$m->id(), $name, Db::now()]);
                }
                $this->db->prepare('INSERT INTO package_versions (product_id, version, status, manifest_json, manifest_sha, created_at) VALUES (?, ?, ?, ?, ?, ?)')
                    ->execute([$m->id(), $m->version(), 'uploading', $manifestJson, $sha, Db::now()]);
                $ins = $this->db->prepare('INSERT INTO package_files (product_id, version, path, sha256, size) VALUES (?, ?, ?, ?, ?)');
                foreach ($m->files as $path => $f) {
                    $ins->execute([$m->id(), $m->version(), $path, $f['sha256'], $f['size']]);
                }
                $this->db->commit();
            } catch (\Throwable $e) {
                $this->db->rollBack();
                throw $e;
            }
        }

        $status = $this->refreshStatus($m->id(), $m->version());
        return ['product' => $m->id(), 'version' => $m->version(), 'status' => $status, 'needed' => $this->neededPaths($m->id(), $m->version())];
    }

    /** @return array{status:string,remaining:int} */
    public function putFile(string $product, string $version, string $path, string $tmpFile): array
    {
        $q = $this->db->prepare('SELECT sha256, size FROM package_files WHERE product_id = ? AND version = ? AND path = ?');
        $q->execute([$product, $version, $path]);
        $row = $q->fetch();
        if ($row === false) {
            throw new UploadError('upload.notInManifest', ['path' => $path, 'product' => $product, 'version' => $version]);
        }
        $this->files->put($tmpFile, $row['sha256'], (int) $row['size']);
        $this->db->prepare('INSERT INTO blobs (sha256, size, created_at) SELECT ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM blobs WHERE sha256 = ?)')
            ->execute([$row['sha256'], (int) $row['size'], Db::now(), $row['sha256']]);
        $status = $this->refreshStatus($product, $version);
        return ['status' => $status, 'remaining' => count($this->neededPaths($product, $version))];
    }

    public function publish(string $product, string $version): void
    {
        $row = $this->versionRow($product, $version);
        if ($row === null || $row['status'] !== 'ready') {
            throw new UploadError('upload.notComplete', ['product' => $product, 'version' => $version]);
        }
        // Conditional so a version deleted since the check above is not published.
        $this->db->prepare("UPDATE products SET published_version = ? WHERE id = ? AND EXISTS (SELECT 1 FROM package_versions WHERE product_id = ? AND version = ? AND status = 'ready')")
            ->execute([$version, $product, $product, $version]);
    }

    /**
     * Deletes a version that is not published and that no quote refers to, then removes its stored
     * files (and their .gz copies) that no other version and no quote uses.
     *
     * @return int the number of files removed from storage
     */
    public function delete(string $product, string $version): int
    {
        if ($this->versionRow($product, $version) === null) {
            throw new \OutOfBoundsException("$product has no version $version.");
        }
        $q = $this->db->prepare('SELECT DISTINCT sha256 FROM package_files WHERE product_id = ? AND version = ?');
        $q->execute([$product, $version]);
        $shas = $q->fetchAll(\PDO::FETCH_COLUMN);

        $this->db->beginTransaction();
        try {
            // One conditional delete, so a publish or quote that lands after a separate check still blocks it.
            $del = $this->db->prepare('DELETE FROM package_versions WHERE product_id = ? AND version = ?
                AND NOT EXISTS (SELECT 1 FROM products WHERE id = ? AND published_version = ?)
                AND NOT EXISTS (SELECT 1 FROM quotes WHERE product_id = ? AND version = ?)
                AND NOT EXISTS (SELECT 1 FROM quote_items WHERE product_id = ? AND version = ?)');
            $del->execute([$product, $version, $product, $version, $product, $version, $product, $version]);
            if ($del->rowCount() === 0) {
                throw $this->whyKept($product, $version);
            }
            $this->db->prepare('DELETE FROM package_files WHERE product_id = ? AND version = ?')->execute([$product, $version]);
            $this->db->commit();
        } catch (\Throwable $e) {
            $this->db->rollBack();
            throw $e;
        }

        return $this->removeUnused($shas);
    }

    /**
     * Removes a product with all its versions, quotes, labels, own price lines and extras, categories and owners,
     * and the stored files nothing else uses.
     * @return array{quotes:int,removedFiles:int}
     */
    public function deleteProduct(string $product): array
    {
        $q = $this->db->prepare('SELECT 1 FROM products WHERE id = ?');
        $q->execute([$product]);
        if ($q->fetchColumn() === false) {
            throw new \OutOfBoundsException("No product $product.");
        }
        $q = $this->db->prepare('SELECT sha256 FROM package_files WHERE product_id = ? UNION SELECT image_sha FROM quotes WHERE product_id = ? AND image_sha IS NOT NULL UNION SELECT pdf_sha FROM quotes WHERE product_id = ?');
        $q->execute([$product, $product, $product]);
        $shas = $q->fetchAll(\PDO::FETCH_COLUMN);
        $this->db->beginTransaction();
        try {
            $this->db->prepare('DELETE FROM quote_items WHERE quote_id IN (SELECT id FROM quotes WHERE product_id = ?)')->execute([$product]);
            $del = $this->db->prepare('DELETE FROM quotes WHERE product_id = ?');
            $del->execute([$product]);
            $quotes = $del->rowCount();
            foreach (['package_files', 'package_versions', 'label_overrides', 'price_lines', 'commercial_options', 'product_categories', 'product_owners'] as $table) {
                $this->db->prepare("DELETE FROM $table WHERE product_id = ?")->execute([$product]);
            }
            $this->db->prepare('DELETE FROM products WHERE id = ?')->execute([$product]);
            $this->db->commit();
        } catch (\Throwable $e) {
            $this->db->rollBack();
            throw $e;
        }
        return ['quotes' => $quotes, 'removedFiles' => $this->removeUnused($shas)];
    }

    /** Deletes the files of $shas that no package file or quote uses any more; returns how many. @param list<string> $shas */
    private function removeUnused(array $shas): int
    {
        $removed = 0;
        $used = $this->db->prepare('SELECT 1 FROM package_files WHERE sha256 = ? UNION ALL SELECT 1 FROM quotes WHERE image_sha = ? OR pdf_sha = ?');
        foreach ($shas as $sha) {
            $used->execute([$sha, $sha, $sha]);
            $inUse = $used->fetchColumn() !== false;
            $used->closeCursor();
            if ($inUse) {
                continue;
            }
            $this->db->prepare('DELETE FROM blobs WHERE sha256 = ?')->execute([$sha]);
            if ($this->files->delete($sha)) {
                $removed++;
            }
            // An upload that started meanwhile may have counted this file as stored: make it ask again.
            $this->db->prepare("UPDATE package_versions SET status = 'uploading' WHERE status = 'ready'
                AND EXISTS (SELECT 1 FROM package_files f WHERE f.product_id = package_versions.product_id AND f.version = package_versions.version AND f.sha256 = ?)")
                ->execute([$sha]);
        }
        return $removed;
    }

    private function whyKept(string $product, string $version): UploadError
    {
        // Room quotes count where the product is not their first (position 0 is in quotes).
        $q = $this->db->prepare('SELECT (SELECT COUNT(*) FROM quotes WHERE product_id = ? AND version = ?)
            + (SELECT COUNT(DISTINCT quote_id) FROM quote_items WHERE product_id = ? AND version = ? AND position > 0)');
        $q->execute([$product, $version, $product, $version]);
        $quotes = (int) $q->fetchColumn();
        if ($quotes > 0) {
            return new UploadError($quotes === 1 ? 'upload.quoteRefers' : 'upload.quotesRefer', ['product' => $product, 'version' => $version, 'count' => $quotes]);
        }
        return new UploadError('upload.published', ['product' => $product, 'version' => $version]);
    }

    /** The version in use; with $forCustomers, null for an unpublished product too. */
    public function publishedManifest(string $product, bool $forCustomers = false): ?Manifest
    {
        $q = $this->db->prepare('SELECT v.manifest_json, v.version FROM products p JOIN package_versions v ON v.product_id = p.id AND v.version = p.published_version WHERE p.id = ?'
            . ($forCustomers ? ' AND p.hidden = 0' : ''));
        $q->execute([$product]);
        $row = $q->fetch();
        return $row === false ? null : Manifest::stored((string) $row['manifest_json'], (string) $row['version']);
    }

    public function manifest(string $product, string $version): ?Manifest
    {
        $row = $this->versionRow($product, $version);
        return $row === null ? null : Manifest::stored($row['manifest_json'], $row['version']);
    }

    /** Unpublishes ($hidden) or publishes the product again; its versions are kept either way. */
    public function setHidden(string $product, bool $hidden): void
    {
        $this->db->prepare('UPDATE products SET hidden = ? WHERE id = ?')->execute([$hidden ? 1 : 0, $product]);
    }

    /** Published version, else the newest ready one, else null. */
    public function currentManifest(string $product): ?Manifest
    {
        $m = $this->publishedManifest($product);
        if ($m !== null) {
            return $m;
        }
        $q = $this->db->prepare("SELECT manifest_json, version FROM package_versions WHERE product_id = ? AND status = 'ready' ORDER BY created_at DESC, version LIMIT 1");
        $q->execute([$product]);
        $row = $q->fetch();
        return $row === false ? null : Manifest::stored((string) $row['manifest_json'], (string) $row['version']);
    }

    /** Price codes of the BOM rows of every combination of the product's current version. @return list<string> */
    public function priceCodes(string $product): array
    {
        $m = $this->currentManifest($product);
        $codes = [];
        foreach ($m === null ? [] : $m->builtKeys() as $key) {
            $file = $this->filePath($m->id(), $m->version(), $m->bomPath($key));
            if ($file === null || !is_file($file)) {
                continue;
            }
            foreach (Bom::fromCadrs((array) json_decode((string) file_get_contents($file), true, 64, JSON_THROW_ON_ERROR))['bom'] as $row) {
                $code = (string) ($row['priceCode'] ?? $row['partNumber'] ?? '');
                if ($code !== '') {
                    $codes[$code] = true;
                }
            }
        }
        return array_map('strval', array_keys($codes));
    }

    /** Stored file for a path of a ready version, or null. */
    public function filePath(string $product, string $version, string $path): ?string
    {
        $q = $this->db->prepare('SELECT f.sha256 FROM package_files f JOIN package_versions v ON v.product_id = f.product_id AND v.version = f.version WHERE f.product_id = ? AND f.version = ? AND f.path = ? AND v.status = ?');
        $q->execute([$product, $version, $path, 'ready']);
        $sha = $q->fetchColumn();
        return $sha === false ? null : $this->files->path((string) $sha);
    }

    /** Shows ($shown) or hides the product's price lines from customers. */
    public function setPriceLines(string $product, bool $shown): void
    {
        $this->db->prepare('UPDATE products SET price_lines = ? WHERE id = ?')->execute([$shown ? 1 : 0, $product]);
    }

    /** Whether customers see the product's price lines; true for an unknown product. */
    public function priceLinesShown(string $product): bool
    {
        $q = $this->db->prepare('SELECT price_lines FROM products WHERE id = ?');
        $q->execute([$product]);
        return (string) $q->fetchColumn() !== '0';
    }

    /** published: the version in use; hidden: unpublished; priceLines: customers see the price lines. @return list<array{id:string,name:string,published:?string,hidden:bool,priceLines:bool,versions:list<array<string,mixed>>}> */
    public function products(): array
    {
        $out = [];
        foreach ($this->db->query('SELECT id, name, published_version, hidden, price_lines FROM products ORDER BY name, id')->fetchAll() as $p) {
            $q = $this->db->prepare('SELECT v.version, v.status, v.created_at, COUNT(f.path) AS files, COALESCE(SUM(f.size), 0) AS bytes,
                (SELECT COUNT(*) FROM quotes q WHERE q.product_id = v.product_id AND q.version = v.version)
                + (SELECT COUNT(DISTINCT i.quote_id) FROM quote_items i WHERE i.product_id = v.product_id AND i.version = v.version AND i.position > 0) AS quotes
                FROM package_versions v LEFT JOIN package_files f ON f.product_id = v.product_id AND f.version = v.version WHERE v.product_id = ? GROUP BY v.product_id, v.version, v.status, v.created_at ORDER BY v.created_at DESC, v.version');
            $q->execute([$p['id']]);
            $out[] = ['id' => $p['id'], 'name' => $p['name'], 'published' => $p['published_version'], 'hidden' => (bool) $p['hidden'], 'priceLines' => (bool) $p['price_lines'], 'versions' => array_map(fn ($v) => [
                'version' => $v['version'], 'status' => $v['status'], 'createdAt' => $v['created_at'], 'files' => (int) $v['files'], 'bytes' => (int) $v['bytes'], 'quotes' => (int) $v['quotes'],
            ], $q->fetchAll())];
        }
        return $out;
    }

    /** @return list<string> */
    private function neededPaths(string $product, string $version): array
    {
        $q = $this->db->prepare('SELECT path, sha256 FROM package_files WHERE product_id = ? AND version = ? ORDER BY path');
        $q->execute([$product, $version]);
        $needed = [];
        foreach ($q->fetchAll() as $r) {
            if (!$this->files->has($r['sha256'])) {
                $needed[] = $r['path'];
            }
        }
        return $needed;
    }

    private function refreshStatus(string $product, string $version): string
    {
        $status = $this->neededPaths($product, $version) === [] ? 'ready' : 'uploading';
        $this->db->prepare('UPDATE package_versions SET status = ? WHERE product_id = ? AND version = ?')->execute([$status, $product, $version]);
        return $status;
    }

    /** @return array<string,string>|null */
    private function versionRow(string $product, string $version): ?array
    {
        $q = $this->db->prepare('SELECT * FROM package_versions WHERE product_id = ? AND version = ?');
        $q->execute([$product, $version]);
        $r = $q->fetch();
        return $r === false ? null : $r;
    }
}

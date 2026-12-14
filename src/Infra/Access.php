<?php
declare(strict_types=1);

namespace Cpq\Infra;

/**
 * What the signed-in admin may change (docs/admin-users.md). A super admin may change everything;
 * another user the products they own and what belongs only to those products.
 */
final class Access
{
    /** @var array<string,list<string>>|null price code => product ids, built on first use */
    private ?array $codeUse = null;

    public function __construct(
        public readonly string $email,
        public readonly bool $super,
        private readonly ProductOwners $owners,
        private readonly PackageService $packages,
        private readonly OptionRepository $options,
        private readonly string $baseCode = 'BASE',
    ) {
    }

    public function canEditProduct(string $productId): bool
    {
        return $this->super || $this->owners->isOwner($productId, $this->email);
    }

    /** @throws Forbidden */
    public function product(string $productId): void
    {
        if (!$this->canEditProduct($productId)) {
            throw new Forbidden("Only the owners of $productId or a super admin can change it.");
        }
    }

    /** @throws Forbidden */
    public function super(string $what): void
    {
        if (!$this->super) {
            throw new Forbidden("Only a super admin can change $what.");
        }
    }

    /** An extra offered on every product is shared; one offered on a product belongs to it. */
    public function canEditExtra(?string $productId): bool
    {
        return $productId === null ? $this->super : $this->canEditProduct($productId);
    }

    /**
     * A price line may be changed unless its code prices a product the user does not own: BASE and
     * shared extras price every product.
     */
    public function canEditPriceCode(string $code): bool
    {
        if ($this->super) {
            return true;
        }
        foreach ($this->productsUsing($code) as $productId) {
            if (!$this->canEditProduct($productId)) {
                return false;
            }
        }
        return true;
    }

    /** @return list<string> product ids, or every product for a code that prices them all */
    private function productsUsing(string $code): array
    {
        if ($this->codeUse === null) {
            $this->codeUse = [];
            $all = array_column($this->packages->products(), 'id');
            foreach ($all as $id) {
                foreach ($this->packages->priceCodes($id) as $c) {
                    $this->codeUse[$c][] = $id;
                }
            }
            foreach ($this->options->all() as $o) {
                if ($o['productId'] === null) {
                    $this->codeUse[$o['code']] = $all;
                } else {
                    $this->codeUse[$o['code']][] = $o['productId'];
                }
            }
            $this->codeUse[$this->baseCode] = $all;
        }
        return $this->codeUse[$code] ?? [];
    }
}

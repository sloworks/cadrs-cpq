<?php
declare(strict_types=1);

namespace Cpq\Core;

/**
 * Minimal PDF 1.4 writer: text in Helvetica, lines, filled boxes, JPEG pictures and links on A4.
 * Coordinates are points from the top-left corner. Text is converted to Windows-1252, which the
 * two standard fonts cover without embedding.
 */
final class Pdf
{
    public const WIDTH = 595.28;
    public const HEIGHT = 841.89;

    /** @var list<string> */
    private array $pages = [];
    /** @var list<list<array{0:float,1:float,2:float,3:float,4:string}>> */
    private array $links = [];
    /** @var list<array{data:string,w:int,h:int,channels:int}> */
    private array $images = [];

    public function addPage(): void
    {
        $this->pages[] = '';
        $this->links[] = [];
    }

    public function text(float $x, float $y, string $text, float $size = 10, bool $bold = false, float $gray = 0): void
    {
        $this->draw(sprintf("BT /F%d %.2F Tf %.3F g %.2F %.2F Td (%s) Tj ET\n", $bold ? 2 : 1, $size, $gray, $x, self::HEIGHT - $y, self::escape(self::encode($text))));
    }

    public function textRight(float $right, float $y, string $text, float $size = 10, bool $bold = false, float $gray = 0): void
    {
        $this->text($right - $this->width($text, $size, $bold), $y, $text, $size, $bold, $gray);
    }

    public function width(string $text, float $size = 10, bool $bold = false): float
    {
        $w = 0;
        $table = self::WIDTHS[$bold ? 'Helvetica-Bold' : 'Helvetica'];
        foreach (str_split(self::encode($text)) as $c) {
            $w += $table[ord($c)];
        }
        return $w * $size / 1000;
    }

    /**
     * Breaks text into lines no wider than $width, at spaces where possible.
     * @return list<string>
     */
    public function wrap(string $text, float $width, float $size = 10, bool $bold = false): array
    {
        $out = [];
        foreach (preg_split('/\R/u', $text) ?: [] as $para) {
            $line = '';
            foreach (preg_split('/ +/u', $para) ?: [] as $word) {
                $try = $line === '' ? $word : "$line $word";
                if ($line !== '' && $this->width($try, $size, $bold) > $width) {
                    $out[] = $line;
                    $line = $word;
                } else {
                    $line = $try;
                }
                while ($this->width($line, $size, $bold) > $width && mb_strlen($line) > 1) {
                    $cut = mb_strlen($line) - 1;
                    while ($cut > 1 && $this->width(mb_substr($line, 0, $cut), $size, $bold) > $width) {
                        $cut--;
                    }
                    $out[] = mb_substr($line, 0, $cut);
                    $line = mb_substr($line, $cut);
                }
            }
            $out[] = $line;
        }
        return $out;
    }

    public function line(float $x1, float $y1, float $x2, float $y2, float $width = 0.5, float $gray = 0.7): void
    {
        $this->draw(sprintf("%.3F G %.2F w %.2F %.2F m %.2F %.2F l S\n", $gray, $width, $x1, self::HEIGHT - $y1, $x2, self::HEIGHT - $y2));
    }

    public function box(float $x, float $y, float $w, float $h, float $gray): void
    {
        $this->draw(sprintf("%.3F g %.2F %.2F %.2F %.2F re f\n", $gray, $x, self::HEIGHT - $y - $h, $w, $h));
    }

    /** Places a baseline JPEG, scaled to fit inside the box with its aspect kept; returns the height used. */
    public function jpeg(string $bytes, float $x, float $y, float $maxW, float $maxH): float
    {
        $info = getimagesizefromstring($bytes);
        if ($info === false || $info[2] !== IMAGETYPE_JPEG) {
            throw new \InvalidArgumentException('Not a JPEG picture.');
        }
        [$pw, $ph] = $info;
        $scale = min($maxW / $pw, $maxH / $ph);
        $w = $pw * $scale;
        $h = $ph * $scale;
        $this->images[] = ['data' => $bytes, 'w' => $pw, 'h' => $ph, 'channels' => (int) ($info['channels'] ?? 3)];
        $this->draw(sprintf("q %.2F 0 0 %.2F %.2F %.2F cm /Im%d Do Q\n", $w, $h, $x, self::HEIGHT - $y - $h, count($this->images)));
        return $h;
    }

    public function link(float $x, float $y, float $w, float $h, string $url): void
    {
        $this->links[count($this->links) - 1][] = [$x, self::HEIGHT - $y - $h, $x + $w, self::HEIGHT - $y, $url];
    }

    public function output(): string
    {
        if ($this->pages === []) {
            $this->addPage();
        }
        $objects = [];
        $objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
        $objects[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
        $objects[4] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>';
        $n = 5;
        $xobjects = '';
        foreach ($this->images as $i => $img) {
            $cs = match ($img['channels']) { 1 => '/DeviceGray', 4 => '/DeviceCMYK /Decode [1 0 1 0 1 0 1 0]', default => '/DeviceRGB' };
            $objects[$n] = sprintf("<< /Type /XObject /Subtype /Image /Width %d /Height %d /ColorSpace %s /BitsPerComponent 8 /Filter /DCTDecode /Length %d >>\nstream\n%s\nendstream", $img['w'], $img['h'], $cs, strlen($img['data']), $img['data']);
            $xobjects .= sprintf('/Im%d %d 0 R ', $i + 1, $n);
            $n++;
        }
        $resources = "<< /Font << /F1 3 0 R /F2 4 0 R >> /XObject << $xobjects>> >>";
        $kids = [];
        foreach ($this->pages as $p => $content) {
            $data = gzcompress($content);
            $objects[$n + 1] = sprintf("<< /Length %d /Filter /FlateDecode >>\nstream\n%s\nendstream", strlen($data), $data);
            $annots = [];
            $a = $n + 2;
            foreach ($this->links[$p] as [$x1, $y1, $x2, $y2, $url]) {
                $objects[$a] = sprintf('<< /Type /Annot /Subtype /Link /Rect [%.2F %.2F %.2F %.2F] /Border [0 0 0] /A << /S /URI /URI (%s) >> >>', $x1, $y1, $x2, $y2, self::escape($url));
                $annots[] = "$a 0 R";
                $a++;
            }
            $objects[$n] = sprintf('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 %.2F %.2F] /Resources %s /Contents %d 0 R%s >>', self::WIDTH, self::HEIGHT, $resources, $n + 1, $annots ? ' /Annots [' . implode(' ', $annots) . ']' : '');
            $kids[] = "$n 0 R";
            $n = $a;
        }
        $objects[2] = sprintf('<< /Type /Pages /Kids [%s] /Count %d >>', implode(' ', $kids), count($kids));
        ksort($objects);

        $out = "%PDF-1.4\n%\xE2\xE3\xCF\xD3\n";
        $offsets = [];
        foreach ($objects as $id => $body) {
            $offsets[$id] = strlen($out);
            $out .= "$id 0 obj\n$body\nendobj\n";
        }
        $xref = strlen($out);
        $out .= sprintf("xref\n0 %d\n0000000000 65535 f \n", count($objects) + 1);
        foreach ($offsets as $off) {
            $out .= sprintf("%010d 00000 n \n", $off);
        }
        return $out . sprintf("trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n", count($objects) + 1, $xref);
    }

    private function draw(string $ops): void
    {
        if ($this->pages === []) {
            $this->addPage();
        }
        $this->pages[count($this->pages) - 1] .= $ops;
    }

    private static function encode(string $utf8): string
    {
        $s = @iconv('UTF-8', 'Windows-1252//TRANSLIT//IGNORE', $utf8);
        return $s === false ? preg_replace('/[^\x20-\x7E]/', '?', $utf8) ?? '' : $s;
    }

    private static function escape(string $s): string
    {
        return strtr($s, ['\\' => '\\\\', '(' => '\\(', ')' => '\\)', "\r" => '', "\n" => ' ']);
    }

    /** Glyph widths per Windows-1252 byte, in 1/1000 of the font size (from the fonts' AFM files). */
    private const WIDTHS = [
        'Helvetica' => [
            0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
            0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
            278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
            556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
            1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
            667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
            333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556,
            556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584, 761,
            556, 0, 222, 556, 333, 1000, 556, 556, 333, 1000, 667, 333, 1000, 0, 611, 0,
            0, 222, 222, 333, 333, 350, 556, 1000, 333, 1000, 500, 333, 944, 0, 500, 667,
            278, 333, 556, 556, 556, 556, 260, 556, 333, 737, 370, 556, 584, 333, 737, 333,
            400, 584, 333, 333, 333, 556, 537, 278, 333, 333, 365, 556, 834, 834, 834, 611,
            667, 667, 667, 667, 667, 667, 1000, 722, 667, 667, 667, 667, 278, 278, 278, 278,
            722, 722, 778, 778, 778, 778, 778, 584, 778, 722, 722, 722, 722, 667, 667, 611,
            556, 556, 556, 556, 556, 556, 889, 500, 556, 556, 556, 556, 278, 278, 278, 278,
            556, 556, 556, 556, 556, 556, 556, 584, 611, 556, 556, 556, 556, 500, 556, 500,
        ],
        'Helvetica-Bold' => [
            0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
            0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
            278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278,
            556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611,
            975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778,
            667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556,
            333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611,
            611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584, 761,
            556, 0, 278, 556, 500, 1000, 556, 556, 333, 1000, 667, 333, 1000, 0, 611, 0,
            0, 278, 278, 500, 500, 350, 556, 1000, 333, 1000, 556, 333, 944, 0, 500, 667,
            278, 333, 556, 556, 556, 556, 280, 556, 333, 737, 370, 556, 584, 333, 737, 333,
            400, 584, 333, 333, 333, 611, 556, 278, 333, 333, 365, 556, 834, 834, 834, 611,
            722, 722, 722, 722, 722, 722, 1000, 722, 667, 667, 667, 667, 278, 278, 278, 278,
            722, 722, 778, 778, 778, 778, 778, 584, 778, 722, 722, 722, 722, 667, 667, 611,
            556, 556, 556, 556, 556, 556, 889, 556, 556, 556, 556, 556, 278, 278, 278, 278,
            611, 611, 611, 611, 611, 611, 611, 584, 611, 611, 611, 611, 611, 556, 611, 556,
        ],
    ];
}

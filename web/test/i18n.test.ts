import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FILES } from '../src/i18n';
import { en } from '../src/i18n/en';

const placeholders = (s: string) => [...new Set(s.match(/\{\w+\}/g) ?? [])].sort();

test('every language has en\'s keys, no others, and the same placeholders', () => {
  for (const [lang, messages] of Object.entries(FILES)) {
    assert.deepEqual(Object.keys(messages).sort(), Object.keys(en).sort(), `${lang} keys`);
    for (const [key, text] of Object.entries(messages)) {
      assert.ok(text.trim() !== '', `${lang} ${key} is empty`);
      assert.deepEqual(placeholders(text), placeholders(en[key as keyof typeof en]), `${lang} ${key} placeholders`);
    }
  }
});

test('the pages and the server speak the same languages', () => {
  const php = readFileSync(new URL('../../src/Core/I18n.php', import.meta.url), 'utf8');
  const list = /const LANGUAGES = \[([^\]]*)\]/.exec(php)?.[1].match(/'(\w+)'/g)?.map((s) => s.slice(1, -1));
  assert.deepEqual(list, Object.keys(FILES));
  for (const lang of Object.keys(FILES)) assert.ok(en[`lang.${lang}` as keyof typeof en], `en names ${lang}`);
});

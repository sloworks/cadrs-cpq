import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FILES, setLanguage, t, columnName } from '../src/i18n';
import { en } from '../src/i18n/en';

const placeholders = (s: string) => [...new Set(s.match(/\{\w+\}/g) ?? [])].sort();

test('every viewer language has en\'s keys, no others, and the same placeholders', () => {
  for (const [lang, messages] of Object.entries(FILES)) {
    assert.deepEqual(Object.keys(messages).sort(), Object.keys(en).sort(), `${lang} keys`);
    for (const [key, text] of Object.entries(messages)) {
      assert.ok(text.trim() !== '', `${lang} ${key} is empty`);
      assert.deepEqual(placeholders(text), placeholders(en[key as keyof typeof en]), `${lang} ${key} placeholders`);
    }
  }
});

test('the language is set by code, unknown codes give English', () => {
  setLanguage('fi-FI');
  assert.equal(t('d.sheet', { n: 2, count: 3 }), 'Arkki 2/3');
  assert.equal(columnName('Part number'), 'Osanumero');
  assert.equal(columnName('Finish'), 'Finish');
  setLanguage('sv');
  assert.equal(t('fit'), 'Fit');
});

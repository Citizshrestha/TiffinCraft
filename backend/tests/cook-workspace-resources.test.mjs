import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';

test('English and Nepali workspace resources cover the same keys', async () => {
    const read = folder => readFile(new URL(`../../frontend/app/src/main/res/${folder}/cook_workspace_strings.xml`, import.meta.url), 'utf8');
    const english = await read('values');
    const nepali = await read('values-ne');
    const keys = xml => [...xml.matchAll(/name="(cw_[a-f0-9]+)"/g)].map(match => match[1]).sort();
    assert.deepEqual(keys(english), keys(nepali));
    assert.equal(new Set(keys(english)).size, keys(english).length, 'No duplicate hash keys');
    assert.ok(keys(english).length > 100);
    assert.match(nepali, /अन्तिम समय/);
    assert.match(nepali, /सम्झाउने सेटिङ/);
});

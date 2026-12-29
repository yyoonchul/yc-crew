import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PAGE, render } from '../docs/sync-diagram.mjs';

test('구조도에 들어 있는 규칙과 프롬프트가 실제 파일과 같다', () => {
  const page = readFileSync(new URL(encodeURI(`../${PAGE}`), import.meta.url), 'utf8');
  assert.ok(render(page) === page, '`npm run diagram`을 돌려야 한다');
});

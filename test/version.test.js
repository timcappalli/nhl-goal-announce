import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = f => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

test('Dockerfile ARG VERSION matches package.json (run `mise run bump` to sync)', () => {
  const pkgVersion = JSON.parse(read('package.json')).version;
  const lockVersion = JSON.parse(read('package-lock.json')).version;
  const dockerVersion = read('Dockerfile').match(/^ARG VERSION=(.*)$/m)?.[1];
  assert.equal(dockerVersion, pkgVersion, 'Dockerfile');
  assert.equal(lockVersion, pkgVersion, 'package-lock.json');
});

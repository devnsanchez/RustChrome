import assert from 'node:assert/strict';
import test from 'node:test';
import check from '../tools/check-release-paths.cjs';

test('Release check rejects private build paths, including unaligned Windows strings', () => {
  for (const path of ['C:/Users/Example/Work', 'D:\\Users\\Example\\.cargo\\registry\\x', process.cwd()]) {
    for (const encoding of ['utf8', 'utf16le']) {
      for (const offset of [0, 1]) {
        const bytes = Buffer.concat([Buffer.alloc(offset), Buffer.from(path, encoding)]);
        assert.throws(() => check(bytes), /Local build path/);
      }
    }
  }
  check(Buffer.from('/build/cargo/registry/src/package.rs'));
  check(Buffer.from('/build/source/src/main.rs', 'utf16le'));
});

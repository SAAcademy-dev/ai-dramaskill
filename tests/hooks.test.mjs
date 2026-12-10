import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { tempDir } from './helpers.mjs';

const root = join(import.meta.dirname, '..');
const hook = input => spawnSync(process.execPath, [join(root, 'hooks/stop.mjs')], { input: JSON.stringify(input), encoding: 'utf8' }).stdout;

function transcript(t, text, extra = 'node scripts/next.mjs output/작품') {
  const file = join(tempDir(t), 't.jsonl');
  writeFileSync(file, [{ type: 'user', message: { content: extra } }, { type: 'assistant', message: { content: [{ type: 'text', text }] } }].map(JSON.stringify).join('\n'));
  return file;
}

test('Stop 훅은 마지막 줄 형식만 한 번 안내한다', t => {
  const ok = transcript(t, '사진 3장을 만들었습니다.\n\n**다음에 할 일** · 사진을 확인하세요.');
  assert.equal(hook({ transcript_path: ok }), '');
  const bad = transcript(t, '사진 3장을 만들었습니다.');
  assert.match(JSON.parse(hook({ transcript_path: bad })).reason, /다음에 할 일/);
  assert.equal(hook({ transcript_path: bad, stop_hook_active: true }), '');
  assert.equal(hook({ transcript_path: transcript(t, '안녕하세요', '일반 대화') }), '');
  assert.equal(hook({}), '');
});

test('hooks.json에는 Stop 훅 하나만 있다', () => {
  const hooks = JSON.parse(readFileSync(join(root, 'hooks/hooks.json'), 'utf8')).hooks;
  assert.deepEqual(Object.keys(hooks), ['Stop']);
});

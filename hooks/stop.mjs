// Stop 훅: 제작 세션의 답변 마지막 줄이 `**다음에 할 일** · 행동` 형식인지 한 번만 안내한다.
// 이미 한 번 안내했으면(stop_hook_active) 그대로 끝낸다. 하위 에이전트(SubagentStop)는 건드리지 않는다.
import { closeSync, existsSync, openSync, readSync, statSync } from 'node:fs';

export const LAST_LINE = /^\*\*다음에 할 일\*\* · \S/;
const TAIL = 2 * 1024 * 1024;

function chunk(fd, position, length) {
  const buffer = Buffer.alloc(length);
  readSync(fd, buffer, 0, length, position);
  return buffer.toString('utf8');
}

// 대화 기록의 앞부분(스킬 호출 확인)과 뒷부분(마지막 답변)만 읽는다.
function read(file) {
  if (!file || !existsSync(file)) return { head: '', tail: '' };
  const size = statSync(file).size;
  const fd = openSync(file, 'r');
  try {
    return { head: chunk(fd, 0, Math.min(size, TAIL)), tail: chunk(fd, Math.max(0, size - TAIL), Math.min(size, TAIL)) };
  } finally { closeSync(fd); }
}

// 이 플러그인의 제작 스킬을 실제로 부른 세션에서만 안내한다(개발 세션 등에서 next.mjs 이름만 나온 경우는 제외).
const SKILL_USED = /"name":"Skill","input":\{"skill":"ai-drama-lite:drama-lite"|<command-name>\/?ai-drama-lite:drama-lite<\/command-name>/;

// 대화 기록(JSONL)에서 마지막 어시스턴트 글을 찾는다.
function lastAssistantText(lines) {
  for (const line of lines.split('\n').reverse()) {
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    if (entry.type !== 'assistant') continue;
    const content = entry.message?.content;
    const text = typeof content === 'string' ? content : (content ?? []).filter(c => c.type === 'text').map(c => c.text).join('\n');
    if (text.trim()) return text;
  }
  return '';
}

export function decide(input) {
  if (input.stop_hook_active) return null;
  const { head, tail: log } = read(input.transcript_path);
  if (!SKILL_USED.test(head) && !SKILL_USED.test(log)) return null; // 제작 세션이 아니다.
  const text = input.last_assistant_message ?? lastAssistantText(log);
  const last = text.trim().split('\n').at(-1)?.trim() ?? '';
  if (!text.trim() || LAST_LINE.test(last)) return null;
  return { decision: 'block', reason: '답변 마지막 줄에 `**다음에 할 일** · 행동 한 가지`(한국어)를 한 줄만 덧붙이고 끝내세요. 다른 내용은 다시 쓰지 마세요.' };
}

let raw = '';
process.stdin.on('data', d => { raw += d; });
process.stdin.on('end', () => {
  try {
    const out = decide(JSON.parse(raw || '{}'));
    if (out) process.stdout.write(JSON.stringify(out));
  } catch { /* 훅 오류로 세션을 막지 않는다. */ }
});

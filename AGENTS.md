# AGENTS.md (Codex)

이 저장소는 Claude Code 플러그인이 기본입니다. Codex에서도 같은 흐름을 씁니다.

- 제작 요청을 받으면 [skills/drama-lite/SKILL.md](skills/drama-lite/SKILL.md)를 읽고 그대로 따릅니다. 사용자 단계와 문장도 같습니다.
- 대본만 써 달라고 하거나 소재 없이 드라마를 만들어 달라고 하면 [skills/drama-script/SKILL.md](skills/drama-script/SKILL.md)로 대본부터 씁니다.
- 담당 에이전트(작가·감독·구현·이미지)는 `agents/<이름>.md`의 본문을 하위 에이전트 지시로 넘겨 한 번씩 호출합니다. 하위 에이전트를 쓸 수 없으면 그 문서를 읽고 해당 단계를 직접 처리합니다.
- Higgsfield는 `.mcp.json`의 서버를 `codex mcp add` 등으로 등록해 씁니다. 로그인은 `codex mcp login higgsfield`.
- 매 행동 뒤 `node scripts/next.mjs "<작품 폴더>"`를 실행하고, 답변 마지막 줄은 `**다음에 할 일** · 행동 한 가지`로 끝냅니다.

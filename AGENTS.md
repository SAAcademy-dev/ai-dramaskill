# AGENTS.md (Codex)

이 저장소는 Claude Code와 Codex(GPT)에서 같은 흐름으로 쓰는 플러그인입니다.

- 제작 요청을 받으면 [skills/drama-lite/SKILL.md](skills/drama-lite/SKILL.md)를, 대본·소재·제목 요청이면 [skills/drama-script/SKILL.md](skills/drama-script/SKILL.md)를 읽고 그대로 따릅니다.
- 담당 호출, 검수 화면, 로그인처럼 Claude Code와 다른 부분은 [skills/drama-lite/references/codex.md](skills/drama-lite/references/codex.md)를 따릅니다.
- 플러그인 정보는 `.claude-plugin/`과 `.codex-plugin/`에 있습니다. 버전을 올릴 때 두 `plugin.json`을 함께 바꿉니다.

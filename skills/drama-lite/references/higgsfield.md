# Higgsfield MCP 컷 제출·수신

플러그인 `.mcp.json`의 `higgsfield` 서버 도구를 쓴다. 도구가 없거나 인증 오류면 사용자에게 `/mcp`에서 `plugin:ai-drama-lite:higgsfield` 로그인을 안내하고 기다린다. 브라우저로 Higgsfield 화면을 조작하지 않는다.

## 확인된 사실 (2026-12, kling_4_0_flash)
- 독립 컷: mode `reference-to-video`, 참조 사진 role `image_references`(10장까지).
- 이어받기 컷: mode `image-to-video`, `images/이어받기/NN.png`를 role `start_image`로. 참조 사진은 쓰지 않는다.
- 화질 720p만, 길이 3~20초, 약 1.5크레딧/초(4초=6). 기준 사진은 model `auto`(gpt_image_2_6) 장당 0.75.

## 견적 (3단계)
- 다른 모델일 때만 한 번 `models_explore`(action `get`, `model_id`: `진행.json` 설정의 영상모델, 기본 `kling_4_0_flash`)로 확인한다: 참조 사진 역할 이름, 화질 인자, 길이 범위.
- 승인받을 컷마다 `estimate_video_cost`(`params`: model, prompt, duration=컷 초, aspect_ratio `9:16`, 화질 720p). 업로드 전이라 medias 없이 견적해도 된다. 컷별 금액·합계와 `balance`를 함께 보여 준다.

## 컷 제출 (next.mjs가 `컷 N 제출`을 안내할 때)
독립 컷은 아래를 컷마다 하되 한꺼번에 진행한다. 이어받기 컷은 앞 컷 수신과 `lastframe` 뒤에 한다.
1. 참조 업로드: `컷입력.json` 컷의 `참조` id마다 `images/영상참조/<id>.png`. 먼저 `record.mjs 미디어 <파일>`로 기존 media_id를 찾고, 없으면 `media_upload` → `higgsfield-media.mjs put <파일> <upload_url>` → `media_confirm`(type image) → `record.mjs 미디어 <파일> <media_id>`. 이어받기 컷은 `images/이어받기/<NN>.png`를 `start_image`로 올린다.
2. 견적: `estimate_video_cost`에 model, prompt(컷입력.json의 `프롬프트` **그대로**), medias(`[{value: media_id, role: <모델의 참조 역할>}]`, 참조 순서 유지), duration, aspect_ratio, 화질. `quote_ref`와 크레딧을 받는다.
3. 선점: `record.mjs 접수 컷:N <견적 크레딧>`. 거부되면 제출하지 않고 사용자에게 알린다(한도 초과면 추가 승인).
4. 제출: `generate_video`를 `params: {ref: <quote_ref>}`로 한 번. `unlim_choice`가 오면 무료/크레딧 중 사용자에게 묻는다. 크레딧 부족이면 `show_plans_and_credits`를 보여 주고 `record.mjs 실패 컷:N 크레딧 부족`.
5. 기록: 작업 ID를 바로 `record.mjs 작업 컷:N <job_id>`.

## 수신
- `jobs_wait`(jobs 12개까지, timeout_seconds 15 이하). `all_terminal`이 false면 `poll_after_seconds` 뒤 다시.
- 완료: `record.mjs 완료 컷:N <결과 URL>`(clips/NN.mp4로 저장).
- failed·nsfw·ip_detected: `record.mjs 실패 컷:N <상태>`. 같은 컷은 새 견적으로 1번부터.
- 응답이 끊겨 제출 여부를 모르면 `show_generations`(type video, only_completed false)로 같은 프롬프트를 찾아 `작업` 또는 `실패`로 적는다. 확인 전에는 다시 제출하지 않는다.

## 기준 사진 (이미지 담당)
`estimate_image_cost` → `record.mjs 접수 사진:<id>` → `generate_image`(9:16, 프롬프트 그대로) → `record.mjs 작업` → `jobs_wait` → `record.mjs 완료 사진:<id> <URL>`(PNG로 저장) → `reference-image.mjs <작품 폴더> panel images/기준/<id>.png`.

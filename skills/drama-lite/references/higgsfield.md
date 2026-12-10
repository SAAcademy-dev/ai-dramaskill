# Higgsfield MCP 견적·제출·수신

플러그인 `.mcp.json`의 `higgsfield` 서버 도구를 쓴다. 도구가 없거나 인증 오류면 사용자에게 `/mcp`에서 `plugin:ai-drama-lite:higgsfield` 로그인을 안내하고 기다린다. 브라우저로 Higgsfield 화면을 조작하지 않는다.

## 확인된 사실 (2026-12, seedance_2_5_flash)
- 인자: `mode`(t2v · omni_reference · video_edit · video_extension), `duration` 4~30초 정수, `resolution` 480p · 720p, `generate_audio`(기본 true, 대사 음성이 영상과 함께 나온다), `aspect_ratio` `9:16`.
- 참조 사진이 있는 컷: mode `omni_reference`, 사진 role `image_references`(10장까지).
- 이어받기 컷: `images/이어받기/NN.png`를 role `start_image`로 넣는다(mode `omni_reference`).
- 그 밖의 role: `end_image`(omni_reference 전용), `video_references`·`audio_references`(각 5개까지).
- 견적: 5초·480p·9:16 약 10크레딧(720p 약 25). 기준 사진은 model `auto`(gpt_image_2_6) 장당 약 0.75.

## 견적 (2단계, 한 번)
- 사용자가 다른 모델을 골랐으면 먼저 `models_explore`(action `get`, `model_id`: `진행.json` 설정의 영상모델)로 참조 role·화질·길이 범위를 확인한다.
- 사진: `estimate_image_cost` 한 번(9:16)으로 받은 장당 금액 × 장수.
- 영상: 컷(숏 여러 개를 담은 긴 클립)마다 `estimate_video_cost`(`params`: model, prompt, mode, duration=컷 초, resolution, aspect_ratio, generate_audio true). 업로드 전이라 medias 없이 견적해도 된다.
- 사진+영상 합계와 `balance`를 한 번에 보여 주고 승인 문장 `<합계>크레딧 승인, 끝까지 만들어 줘`를 안내한다. 컷별 금액은 제출 때 그대로 쓴다.

## 컷 제출 (next.mjs가 `컷 생성`을 안내할 때)
앞 컷 클립이 필요 없는 컷은 모두 한꺼번에 낸다. 한 컷이 끝나기를 기다렸다가 다음 컷을 내지 않는다.
1. 참조 업로드: 컷마다 `컷입력.json`의 `참조` id별 `images/영상참조/<id>.png`. 먼저 `record.mjs 미디어 <파일>`로 기존 media_id를 찾고, 없으면 `media_upload` → `higgsfield-media.mjs put <파일> <upload_url>` → `media_confirm`(type image) → `record.mjs 미디어 <파일> <media_id>`. 이어받기 컷은 `images/이어받기/<NN>.png`도 올린다.
2. 선점: `record.mjs 접수 컷:1=<견적> 컷:2=<견적> …`을 **한 번**. 견적은 2단계 금액을 쓴다(모델·길이를 바꿨으면 다시 `estimate_video_cost`). 거부되면 제출하지 않는다.
3. 제출: `generate_video_batch`(12개까지, `index`=컷 번호)를 한 번. 각 params는 model, prompt(`컷입력.json`의 `프롬프트` **그대로**), mode, medias(`[{value: media_id, role}]`, 참조 순서 유지), duration, resolution, aspect_ratio, generate_audio true. 12개를 넘으면 나눠 낸다. 배치를 쓸 수 없으면 `generate_video`를 컷마다 연달아 부른다.
4. 기록: 응답이 오면 바로 `record.mjs 작업 컷:1=<job_id> 컷:2=<job_id> …`. 거부된 컷은 `record.mjs 실패 컷:N <사유>`.
- `unlim_choice`가 오면 무료/크레딧 중 사용자에게 한 번 묻는다. 크레딧 부족이면 `show_plans_and_credits`를 보여 주고 해당 컷을 `실패`로 적는다.

## 수신
- 제출한 컷을 모두 `jobs_wait`(jobs 12개까지, timeout_seconds 15 이하)로 함께 기다린다. `all_terminal`이 false면 `poll_after_seconds` 뒤 다시.
- 완료: `record.mjs 완료 컷:N <결과 URL>`(clips/NN.mp4로 저장).
- failed·nsfw·ip_detected: `record.mjs 실패 컷:N <상태>`. 남은 한도 안에서 다시 제출한다.
- 응답이 끊겨 제출 여부를 모르면 `show_generations`(type video, only_completed false)로 같은 프롬프트를 찾아 `작업` 또는 `실패`로 적는다. 확인 전에는 다시 제출하지 않는다.

기준 사진은 이미지 담당(`agents/drama-image.md`)이 같은 방식(접수 한 번 → 배치 제출 → 작업 기록 → 수신)으로 만든다.

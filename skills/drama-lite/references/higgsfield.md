# Higgsfield MCP 견적·제출·수신

플러그인 `.mcp.json`의 `higgsfield` 서버 도구를 쓴다. 도구가 없거나 인증 오류면 사용자에게 `/mcp`에서 `plugin:ai-drama-kit:higgsfield` 로그인을 안내하고 기다린다. 브라우저로 Higgsfield 화면을 조작하지 않는다.

## 확인된 사실 (2026-12)
- 기본 모델 `seedance_2_6_flash`: 720p · 1080p(480p 없음), 4~30초, 음성 포함, 참조 사진 10장까지. 공식 페이지로 확인했고 MCP 인자는 아직 확인 전이다. 첫 견적 전에 `models_explore`(action `get`)로 mode와 참조 role을 확인한다. 이 모델을 찾을 수 없으면 제출하지 말고 `seedance_2_5_flash` 480p로 바꿀지 사용자에게 묻는다.
- 웹 표시 견적: 5초·720p 정가 15크레딧, 할인가 7.5크레딧(2027-01-03까지 안내). MCP에는 할인이 적용되지 않을 수 있으니 `estimate_video_cost` 값만 쓴다.

아래는 seedance_2_5_flash로 확인한 내용이다.
- 인자: `mode`(t2v · omni_reference · video_edit · video_extension), `duration` 4~30초 정수, `resolution` 480p · 720p, `generate_audio`(기본 true, 대사 음성이 영상과 함께 나온다), `aspect_ratio` `9:16`.
- 참조 사진이 있는 컷: mode `omni_reference`, 사진 role `image_references`(10장까지).
- 이어받기 컷: `images/이어받기/NN.png`를 role `start_image`로 넣는다(mode `omni_reference`).
- 그 밖의 role: `end_image`(omni_reference 전용), `video_references`·`audio_references`(각 5개까지).
- 견적: 5초·480p·9:16 약 10크레딧(720p 약 25). 기준 사진은 model `auto`(gpt_image_2_6) 장당 약 0.75.

## 승인에 표시할 비용
- 사용자가 다른 모델을 골랐으면 먼저 `models_explore`(action `get`, `model_id`: `진행.json` 설정의 영상모델)로 참조 role·화질·길이 범위를 확인한다.
- 제작 자료가 준비되면 에이전트가 이어서 비용을 계산합니다. 이미 준비된 사진·수신한 영상·접수된 작업을 제외하고 실제로 새로 만들 항목만 셉니다.
- 기준 사진의 `estimate_image_cost`는 이미지 담당과 같은 기본 모델(`auto`)과 비율(9:16)로 호출해 장당 비용에 필요한 장수를 곱합니다.
- 영상: 컷(숏 여러 개를 담은 긴 클립)마다 `estimate_video_cost`(`params`: model, prompt, mode, duration=컷 초, resolution, aspect_ratio, generate_audio true). 업로드 전이라 medias 없이 견적해도 된다.
- 사진 승인: 사진 비용, 영상 예상 비용(참고용), `balance`를 나눠 보여 주고 사진 금액만 넣은 `<사진 금액>크레딧 사진 승인`을 다음 행동으로 안내합니다.
- 영상 승인: 사진이 끝난 뒤 컷 비용을 다시 견적하고 이미 쓴 사진 크레딧, `balance`와 함께 보여 줍니다. 다음 행동은 `<영상 금액>크레딧 영상 승인`입니다.
- 승인 한도를 넘거나 잔액이 부족하면 그 금액과 필요한 조치를 안내합니다.

## 컷 제출 (next.mjs가 `컷 생성`을 안내할 때)
앞 컷 클립이 필요 없는 컷은 모두 한꺼번에 낸다. 한 컷이 끝나기를 기다렸다가 다음 컷을 내지 않는다.
1. 참조 업로드: 컷마다 `컷입력.json`의 `참조` id별 `images/영상참조/<id>.png`. 먼저 `record.mjs 미디어 <파일>`로 기존 media_id를 찾고, 없으면 `media_upload` → `higgsfield-media.mjs put <파일> <upload_url>` → `media_confirm`(type image) → `record.mjs 미디어 <파일> <media_id>`. 이어받기 컷은 `images/이어받기/<NN>.png`도 올린다.
2. 선점: `record.mjs 접수 컷:1=<견적> 컷:2=<견적> …`을 **한 번**. 승인 전에 확인한 컷별 비용을 사용한다(모델이나 생성 설정이 달라졌으면 다시 `estimate_video_cost`). 거부되면 제출하지 않는다.
3. 제출: `generate_video_batch`(12개까지, `index`=컷 번호)를 한 번. 각 params는 model, prompt(`컷입력.json`의 `프롬프트` **그대로**), mode, medias(`[{value: media_id, role}]`, 참조 순서 유지), duration, resolution, aspect_ratio, generate_audio true. 12개를 넘으면 나눠 낸다. 배치를 쓸 수 없으면 `generate_video`를 컷마다 연달아 부른다.
4. 기록: 응답이 오면 바로 `record.mjs 작업 컷:1=<job_id> 컷:2=<job_id> …`. 거부된 컷은 `record.mjs 실패 컷:N <사유>`.
- `unlim_choice`로 제출이 아직 접수되지 않았다면 같은 설정으로 생성할 수 있는 무료 옵션을 우선 사용한다. 크레딧 옵션은 이미 승인한 남은 한도 안에서 진행한다. 크레딧 부족이면 `show_plans_and_credits`를 보여 주고 해당 컷을 `실패`로 적는다.

## 수신
- 제출한 컷을 모두 `jobs_wait`(jobs 12개까지, timeout_seconds 15 이하)로 함께 기다린다. `all_terminal`이 false면 `poll_after_seconds` 뒤 다시.
- 완료: `record.mjs 완료 컷:N <결과 URL>`(clips/NN.mp4로 저장).
- failed·nsfw·ip_detected: `record.mjs 실패 컷:N <상태>`. 남은 한도 안에서 다시 제출한다.
- 응답이 끊겨 제출 여부를 모르면 `show_generations`(type video, only_completed false)로 같은 프롬프트를 찾아 `작업` 또는 `실패`로 적는다. 확인 전에는 다시 제출하지 않는다.

기준 사진은 이미지 담당(`agents/drama-image.md`)이 같은 방식(접수 한 번 → 배치 제출 → 작업 기록 → 수신)으로 만든다.

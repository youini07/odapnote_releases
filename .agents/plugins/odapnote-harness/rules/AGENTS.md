# OdapNote 프로젝트 개발 및 하네스 엔지니어링 불변 규칙

1. **AI 모델 정책 (기본값)**
   - 일반 페이지 분석·추출: `gemini-4-hydrogen` (폴백: `gemini-3.8-flash`, `gemini-3.5-flash-lite`)
   - 심층 분석(상위 Blueprint, 레이아웃 정밀 분석, 공통 보기 검증, 이상치 재분석, 빠른정답, 누락 복구): `gemini-4-neon` (폴백: `gemini-4-hydrogen`, `gemini-3.1-pro-preview`, `gemini-2.5-pro`)

2. **좌표 및 크롭 무결성 가드레일**
   - Gemini 프롬프트는 네이티브 `box_2d: [ymin, xmin, ymax, xmax]` (0~1000 정수)를 최우선 표준으로 사용하며, `{x, y, width, height}`는 하위 호환 파싱 시 `y + height > 1.02` 오류를 자동 보정해야 한다.
   - 단 정규화 시 소수점 10배 오타(`0.08 → 0.80`)로 가짜 3단이 생성되어 인접 단이 잘리지 않도록 반드시 방어해야 한다.
   - 크롭 직전 픽셀 잉크 경계 확장(`expandBboxToWhitespace`)과 중앙 수직 구분선 회피를 적용하고, 비손실 선명화(`.sharpen`)로 화질을 보존한다.
   - 이중 접두사 파일명(`P020_P020_04.png`)을 절대 생성하지 않는다.

3. **공통 보기 & 그래프 출력 품질**
   - `[N~M]`, `<보기>` 등 연속 문제 공유 지문은 `sharedContextImagePath` / `sharedGroupId`로 연결하고, 오답노트 PDF 출력 시 상단에 자동 결합 렌더링한다.
   - 그래프/도형 또는 세로 종횡비(`height/width > 0.68`)가 큰 문제는 셀 높이 제한을 55%에 묶지 말고 최대 76%까지 동적 확장한다.

4. **하네스 검증 및 데이터 안전성**
   - 테스트/평가 하네스는 반드시 `harness/runs/` 격리 디렉토리만 사용하며, 사용자의 실데이터(`문제집이미지/`, `체크/`)를 절대 덮어쓰거나 삭제하지 않는다.
   - `electron/` 또는 `src/` 수정 후에는 반드시 `npm run build` 및 `npm run harness:eval -- --offline` 통과를 확인한다.

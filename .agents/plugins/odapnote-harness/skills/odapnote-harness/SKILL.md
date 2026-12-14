---
name: odapnote-harness
description: 오답노트 PDF 분석·크롭·출력 품질을 특화 에이전트 3종(workbook-architect, crop-verifier, missing-number-auditor)과 평가 하네스(harness:audit, harness:eval)로 반복 진단·수정·검증하는 하네스 엔지니어링 워크플로우 스킬
---

# OdapNote Harness Engineering Workflow

오답노트 프로그램의 분석 정확도, 크롭 품질, 오답노트 PDF 출력을 **추측이 아닌 정량 지표와 시각 검수 기반**으로 개선할 때 이 절차를 따릅니다.

## 하네스 엔지니어링 5단계 루프

### Step 1. 기준선(Baseline) 감사 실행
기존 데이터 또는 직전 실행 결과에 대해 감사 하네스를 실행합니다.
```powershell
npm run harness:audit
```
- 특정 폴더 지정 시: `node harness/audit-existing.mjs --dir "체크"` 또는 `--dir "문제집이미지"`
- 출력물: `harness/runs/audit_<timestamp>/audit_report.json` 및 시각 검수 시트 `contact_sheet.png`

### Step 2. 3대 특화 에이전트 병렬 진단
- **`workbook-architect`**: 문제집 PDF/원본 페이지 구조를 분석해 단 구조, 번호 규칙, A단계 4열, 공통 보기 패턴 Blueprint 작성
- **`missing-number-auditor`**: `audit_report.json`과 `questions_*.json`을 검토해 누락 번호·겹침·폭 붕괴·Y역전 목록 확정
- **`crop-verifier`**: `contact_sheet.png` 및 결함 의심 PNG/출력 PDF를 직접 시각 검수해 잘림·화질·그래프 축소·공통 보기 누락 판정

### Step 3. 표적 코드 개선
에이전트 진단 결과에 따라 해당 모듈을 수정합니다:
- 모델/폴백/토큰 계측: `electron/aiModels.ts`
- 좌표 파싱(`box_2d`)·단 정규화·이상치 감지·잉크 경계 확장: `electron/pdfGeometry.ts`
- PDF 렌더링·프롬프트·Blueprint·공통 보기·Phase 2 누락 복구: `electron/pdfAnalyzer.ts`
- 그래프 자동 확대·공통 보기 상단 결합 출력: `electron/exporter.ts`

### Step 4. 빌드 및 격리 평가 하네스 실행
```powershell
npm run build
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
npm run harness:eval -- --offline
```
- 실제 Gemini API로 샘플 PDF 2~3페이지 실전 검증 시:
  ```powershell
  npm run harness:eval -- --live --pdf "문제집\우공비Q발전 1-1 본교재.pdf" --pages 9-10
  ```
- **주의**: `harness:eval`은 항상 격리된 `harness/runs/eval_<timestamp>/`에만 출력하며 사용자 실데이터(`문제집이미지/`)를 절대 수정하지 않습니다.

### Step 5. 사후 검수 및 반복 (Exit Criteria)
`crop-verifier`와 `missing-number-auditor`가 `harness/runs/eval_<timestamp>/`의 `report.json`, `contact_sheet.png`, `sample_odapnote.pdf`를 재검수하여 아래 합격 기준을 충족할 때까지 Step 3~5를 반복합니다:
- `npm run build` 오류 0건
- 폭 붕괴(`width < 0.25`, 4열 제외) 0건, `y+height > 1.02` 0건, 박스 겹침(>25%) 0건, Y순서 역전 0건
- 샘플 오답노트 PDF에서 그래프 문제 가로폭 확보 및 공통 보기 상단 결합 정상 렌더링 확인

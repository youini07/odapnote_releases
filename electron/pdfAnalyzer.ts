// ================================================================
// pdfAnalyzer.ts - Gemini 4 Hydrogen / Neon 기반 고품질 PDF 분석기
//
// 핵심 개선 사항:
// 1. 모델 개편: 일반 추출 gemini-4-hydrogen / 심층 분석 gemini-4-neon
// 2. 화질 개선: scale 4.5(324 DPI) 렌더링 + AI 전송용 경량 리사이즈 + 크롭 비손실 샤프닝
// 3. 잘림 차단: Gemini 네이티브 box_2d(0~1000) + 소수점 오타 가짜3단 방어 +
//               픽셀 잉크 경계 자동 확장 + 중앙 구분선 회피 + 이상치 Neon 자동 재분석
// 4. 공통 보기: [N~M], <보기>, A단계 공통 지시문(sharedContexts) 추출·크롭·문제 연결
// 5. 누락 복구: 갭 허용치 35 + 영문접두사/P접두사 버그 수정 + Neon 정밀 복구
// ================================================================

import { Path2D } from 'path2d';
import { DOMMatrix } from 'canvas';

if (typeof global !== 'undefined') {
  if (!(global as any).Path2D) {
    (global as any).Path2D = Path2D;
  }
  if (!(global as any).DOMMatrix) {
    (global as any).DOMMatrix = DOMMatrix;
  }
}

import { GoogleGenAI } from '@google/genai';
import * as fs from 'fs';
import * as path from 'path';
import { Question, WorkbookBlueprint, AppSettings } from './types.js';
import {
  getQuestionImagePath,
  getQuestionsImageDir,
  saveQuestions,
  getQuestions,
  getAppSettings,
  getDataDirectory,
  getWorkbooks,
  saveWorkbook,
} from './database.js';
import { callGeminiGeneral, callGeminiDeep } from './aiModels.js';
import {
  ColumnLayout,
  NormalizedQuestionItem,
  parseRawBbox,
  loadPageGreyscale,
  detectVerticalDividerX,
  normalizeColumnWidths,
  detectPageAnomalies,
  expandPixelBoxToWhitespace,
} from './pdfGeometry.js';

// 취소 토큰 관리용
export const activeAnalyses: Record<string, { abort: boolean; workbookId?: string }> = {};

// 빈 이미지 판정 임계값 (채널 표준편차 평균)
const BLANK_IMAGE_THRESHOLD = 5;

let sharpModule: any = null;
async function getSharp() {
  if (!sharpModule) {
    sharpModule = (await import('sharp')).default;
    // 대용량 scale 4.5 렌더링 시 메모리 누적 방지
    sharpModule.cache(false);
  }
  return sharpModule;
}

const delay = (ms: number) => new Promise(res => setTimeout(res, ms));

/**
 * AI 전송용 경량 JPEG Base64 생성
 * 왜? 원본은 324 DPI 초고해상도(수 MB)로 크롭 화질을 보존하되,
 * AI 좌표 인식에는 1600px 폭이면 충분하며 API 속도·안정성이 크게 향상됨
 */
async function buildAiInputImage(pageImgPath: string): Promise<{ mimeType: string; data: string }> {
  const sharp = await getSharp();
  const buf = await sharp(pageImgPath)
    .resize({ width: 1600, withoutEnlargement: true })
    .jpeg({ quality: 90 })
    .toBuffer();
  return { mimeType: 'image/jpeg', data: buf.toString('base64') };
}

/**
 * crop된 이미지가 빈 공간(거의 균일한 색상)인지 검사
 */
async function isBlankImage(imagePath: string): Promise<boolean> {
  try {
    const sharp = await getSharp();
    const stats = await sharp(imagePath).stats();
    const avgStdDev =
      stats.channels.reduce((sum: number, ch: { stdev: number }) => sum + ch.stdev, 0) /
      stats.channels.length;
    return avgStdDev < BLANK_IMAGE_THRESHOLD;
  } catch (e) {
    console.error(`[BlankCheck] 이미지 검사 실패:`, e);
    return false;
  }
}

/**
 * 문제 번호 문자열에서 접두사와 숫자를 분리 (이중 접두사 P020_P020_도 안전 제거)
 */
function parseNumberFormat(numStr: string) {
  const coreNumber = String(numStr || '')
    .replace(/^(?:P\d+[_ \-])+/i, '')
    .replace(/번$/g, '')
    .trim();
  const match = coreNumber.match(/^(.*?)(\d+)$/);
  if (!match) return null;
  return {
    prefix: match[1],
    num: parseInt(match[2], 10),
    padLength: match[2].length,
    core: coreNumber,
    original: numStr,
  };
}

function normalizeCoreNumber(raw: string): string {
  let cleaned = String(raw || '')
    .replace(/^(?:P\d+[_ \-])+/i, '')
    .replace(/번$/g, '')
    .trim();
  if (/^\d+$/.test(cleaned)) {
    cleaned = cleaned.padStart(4, '0');
  }
  return cleaned;
}

/**
 * 숫자형 및 영문혼합 문제 번호(A01, I10 등)의 연속성을 검사하여 누락된 번호와 의심 페이지를 반환
 * [수정] 기존 gap<=10 제한을 35로 상향하여 통페이지 누락(15~25문항)도 정확히 탐지
 */
function findMissingNumbers(questions: Question[]): {
  missing: Array<{ label: string; prefix: string; num: number }>;
  pages: number[];
} {
  const groups: Record<string, Array<{ num: number; padLength: number; page: number }>> = {};

  for (const q of questions) {
    const parsed = parseNumberFormat(q.number);
    if (!parsed) continue;
    // 우공비Q 같은 페이지별 리셋 서브번호(01-1 등)는 과도한 오탐을 막기 위해 같은 접두사 내에서만 체크
    if (!groups[parsed.prefix]) groups[parsed.prefix] = [];
    groups[parsed.prefix].push({
      num: parsed.num,
      padLength: parsed.padLength,
      page: q.page,
    });
  }

  const missing: Array<{ label: string; prefix: string; num: number }> = [];
  const pages: Set<number> = new Set();

  for (const prefix of Object.keys(groups)) {
    const sorted = groups[prefix].sort((a, b) => a.num - b.num);
    const list = sorted.filter((v, idx) => idx === 0 || v.num !== sorted[idx - 1].num);
    if (list.length < 2) continue;

    for (let i = 0; i < list.length - 1; i++) {
      const curr = list[i];
      const next = list[i + 1];
      const gap = next.num - curr.num;

      if (gap > 1 && gap <= 35) {
        for (let n = curr.num + 1; n < next.num; n++) {
          const label = prefix + String(n).padStart(curr.padLength, '0');
          missing.push({ label, prefix, num: n });
        }
        const pStart = Math.min(curr.page, next.page);
        const pEnd = Math.max(curr.page, next.page);
        // 페이지 간격이 비정상적으로 크지 않을 때만 범위 추가 (최대 5페이지)
        if (pEnd - pStart <= 5) {
          for (let p = pStart; p <= pEnd; p++) pages.add(p);
        } else {
          pages.add(curr.page);
          pages.add(next.page);
        }
      }
    }
  }

  return { missing, pages: Array.from(pages).sort((a, b) => a - b) };
}

/**
 * [Stage 0] 상위 교재 구조(Blueprint) 심층 분석 (Gemini 4 Neon 1회 호출)
 * 교재의 단 구조, 번호 체계, 공통 보기 패턴, 제외 영역을 파악해 전 페이지에 주입
 */
async function analyzeWorkbookBlueprint(
  ai: GoogleGenAI,
  pageImgPath: string,
  pageNumber: number,
  typeLabel: string,
  settings: AppSettings
): Promise<WorkbookBlueprint | null> {
  try {
    const imgInput = await buildAiInputImage(pageImgPath);
    const prompt = `
이 이미지는 한국 학습 교재(${typeLabel})의 ${pageNumber}페이지 샘플입니다.
문제 추출 전에 이 문제집의 전체 편집 레이아웃 구조(Blueprint)를 심층 분석해 순수 JSON으로 반환하세요.

[분석 항목]
1. columnCount: 주 단 개수 (1 또는 2)
2. columns: 각 주 단의 x 시작(left)과 x 끝(right) 비율 (0~1)
3. dividerX: 2단 사이에 중앙 수직 구분선(점선/실선)이 있으면 그 x좌표 (0~1), 없으면 null
4. hasFourColumnSection: 기초연산(쎈/RPM A단계 등)처럼 2단 안에 2소열(총 4열)이 존재하는 스타일인지 여부 (true/false)
5. numberingStyle: "sequential" | "prefix_alpha" | "sub_hyphen" | "page_reset" | "mixed"
6. numberingExamples: 화면에 보이는 실제 문제 번호 예시 3~5개 (예: ["0001", "0002"] 또는 ["A01", "A02"] 또는 ["01", "01-1"])
7. sharedContextPatterns: 이어지는 문제들이 공유하는 보기/지시문 스타일 (예: ["[0001~0008] 다음을 구하시오", "[12~14] 다음 그림을 보고"])
8. excludeHints: 추출에서 제외해야 할 영역 특징 (예: ["유형 대표 박스", "개념 정리 박스", "상단 단원 헤더"])

반드시 마크다운 태그 없이 아래 순수 JSON 객체만 반환하세요:
{
  "columnCount": 2,
  "columns": [{ "left": 0.04, "right": 0.48 }, { "left": 0.52, "right": 0.96 }],
  "dividerX": 0.50,
  "hasFourColumnSection": false,
  "numberingStyle": "sequential",
  "numberingExamples": ["0001", "0002"],
  "sharedContextPatterns": ["[0001~0004] 공통 지시문"],
  "excludeHints": ["개념 정리 박스"]
}
`;

    const res = await callGeminiDeep(ai, [{ inlineData: imgInput }, prompt], settings.deepModel);
    const clean = res.text.replace(/```json/gi, '').replace(/```/g, '').trim();
    const match = clean.match(/\{[\s\S]*\}/);
    const parsed = JSON.parse(match ? match[0] : clean);

    if (parsed && Array.isArray(parsed.columns) && parsed.columns.length > 0) {
      const bp: WorkbookBlueprint = {
        columnCount: parsed.columnCount || parsed.columns.length,
        columns: parsed.columns,
        dividerX: typeof parsed.dividerX === 'number' ? parsed.dividerX : undefined,
        hasFourColumnSection: Boolean(parsed.hasFourColumnSection),
        numberingStyle: parsed.numberingStyle || 'sequential',
        numberingExamples: Array.isArray(parsed.numberingExamples) ? parsed.numberingExamples : [],
        sharedContextPatterns: Array.isArray(parsed.sharedContextPatterns) ? parsed.sharedContextPatterns : [],
        excludeHints: Array.isArray(parsed.excludeHints) ? parsed.excludeHints : [],
        analyzedModel: res.usedModel,
      };
      console.log(`[Blueprint] p.${pageNumber} 교재 구조 분석 완료 (${res.usedModel}): ${bp.columnCount}단, 번호=${bp.numberingStyle}`);
      return bp;
    }
  } catch (err: any) {
    console.warn(`[Blueprint] 교재 구조 분석 실패 (기본 모드 진행):`, err?.message || err);
  }
  return null;
}

/**
 * 심층 모델(Gemini 4 Neon)을 사용한 단일 페이지 단 구조 정밀 분석
 */
async function analyzePageLayout(
  ai: GoogleGenAI,
  pageImgPath: string,
  pageCounter: number,
  typeLabel: string,
  settings: AppSettings
): Promise<ColumnLayout | null> {
  const imgInput = await buildAiInputImage(pageImgPath);
  const prompt = `
이 이미지는 ${typeLabel}의 ${pageCounter}페이지입니다.
이 페이지의 단(column) 레이아웃 구조만 정확히 파악해서 순수 JSON 배열로 반환하세요.

[규칙]
1. 1단인지 2단(좌/우)인지 파악하세요. (A단계 기초연산 4소열이면 4개 열을 모두 반환)
2. 각 단의 x 시작점(left)과 x 끝점(right)을 0~1 사이 비율로 반환하세요.
3. 중앙에 점선/실선 구분선이 있으면 그 구분선을 포함하지 않도록 양쪽 단 경계를 구분선 안쪽으로 잡으세요.

마크다운(\`\`\`) 없이 순수 JSON 배열만 반환하세요:
[
  { "left": 0.04, "right": 0.48 },
  { "left": 0.52, "right": 0.96 }
]
`;

  try {
    const res = await callGeminiDeep(ai, [{ inlineData: imgInput }, prompt], settings.deepModel);
    const jsonStr = res.text.replace(/```json/gi, '').replace(/```/g, '').trim();
    const match = jsonStr.match(/\[[\s\S]*\]/);
    const parsed = JSON.parse(match ? match[0] : jsonStr);

    if (Array.isArray(parsed) && parsed.length > 0) {
      console.log(`[Deep Layout] p.${pageCounter} 분석 성공 (${res.usedModel}): ${parsed.length}단`);
      return { columns: parsed, pageNumber: pageCounter };
    }
  } catch (err: any) {
    console.error(`[Deep Layout] p.${pageCounter} 분석 실패:`, err?.message || err);
  }
  return null;
}

/**
 * Gemini 네이티브 box_2d(0~1000) + 공통 보기(sharedContexts) + 그래프 플래그(hasGraph) 통합 프롬프트
 */
function buildExtractionPrompt(params: {
  typeLabel: string;
  pageNumber: number;
  blueprint?: WorkbookBlueprint;
  forcedLayout?: ColumnLayout;
  prevColumnLayout?: ColumnLayout;
  extraHints?: string;
  startNumber?: string;
}): string {
  const { typeLabel, pageNumber, blueprint, forcedLayout, prevColumnLayout, extraHints, startNumber } = params;

  let prompt = `
이 이미지는 ${typeLabel}의 ${pageNumber}페이지입니다.
이 페이지의 모든 '개별 문제'와 '여러 문제가 함께 공유하는 공통 보기/지문/지시문'을 찾아 정확한 좌표(box_2d)를 추출하세요.

[좌표 형식 규칙 - 매우 중요]
- 모든 좌표는 반드시 [ymin, xmin, ymax, xmax] 순서의 **0~1000 정수 배열**("box_2d")로 반환하세요.
  (예: 좌상단 문제 -> [120, 45, 310, 480]. 절대로 0~1 소수점이나 width/height로 혼동하지 마세요!)
- ymin < ymax, xmin < xmax 를 반드시 지키세요.

[다단 레이아웃 및 잘림 방지 규칙 - 최우선]
1. 각 문제의 box_2d는 자신이 속한 단(column) 내에서만 설정하며, 중앙 수직 구분선(점선/실선)이나 옆 단을 침범하지 마세요.
2. box_2d는 '문제 번호'부터 해당 문제의 마지막 글자·분수·선택지(①~⑤)·그림·그래프·표까지 **단 1글자도 잘리지 않게** 넉넉히 포함하세요.
3. 특히 위쪽(문제 번호·지수·분자)과 아래쪽(마지막 선택지 ④·⑤·분모)이 잘리지 않도록 여유를 두고 잡으세요.
4. 서로 다른 두 문제의 box_2d가 겹치면 안 됩니다. 같은 단 내에서는 위에서 아래로 문제 번호 순서대로 배치되어야 합니다.
5. 문제 번호가 없는 '개념 정리', '유형 설명', '공식 요약', '페이지 번호', '상단 단원명'은 추출하지 마세요.

[공통 보기 / 공통 지문 / 공통 지시문(sharedContexts) 추출 규칙 - 핵심]
1. "[12~14] 다음 글을 읽고 물음에 답하시오", "[0001~0008] 다음 수의 제곱근을 구하시오", "다음 그림(표)을 보고 5번, 6번에 답하시오"처럼 **2개 이상의 연속된 문제가 공통으로 참조하는 지시문·<보기>·지문·공통 그래프 영역**이 있다면 반드시 "sharedContexts" 배열로 별도 추출하세요!
2. 각 공통 보기에는 고유 id("ctx_1", "ctx_2"...), 표시 라벨(label), 적용 대상 문제 번호 배열(targetNumbers), 그리고 공통 보기 자체의 box_2d를 기록하세요.
3. 해당 공통 보기를 참조하는 각 문제 객체에도 "sharedContextId": "ctx_1"을 반드시 연결하세요.
4. 주의: "[0110~0113]" 같은 묶음 문제를 하나로 통째로 추출하지 말고, **공통 지시문은 sharedContexts로, 0110/0111/0112/0113은 각각 개별 questions 항목으로 분리** 추출하세요!

[그래프·도형·표 감지 규칙]
- 문제 안에 좌표평면, 함수 그래프, 기하 도형, 표, 다이어그램이 포함되어 있으면 해당 문제에 "hasGraph": true 를 표시하세요.

[문제 번호 규칙]
- 화면에 보이는 순수 문제 번호만 기재하세요 ('번' 제거, 예: "0001", "A01", "04-1"). 페이지 번호(P011_)는 코드에서 자동으로 붙이므로 넣지 마세요.
`;

  if (blueprint) {
    prompt += `\n[교재 상위 구조(Blueprint) 가이드]\n`;
    prompt += `- 기본 단 구조: ${blueprint.columnCount}단`;
    if (blueprint.columns.length > 0) {
      prompt += ` (${blueprint.columns.map((c, idx) => `${idx + 1}단 xmin=${Math.round(c.left * 1000)}~xmax=${Math.round(c.right * 1000)}`).join(', ')})`;
    }
    prompt += `\n`;
    if (blueprint.dividerX) {
      prompt += `- 중앙 구분선 위치: x≈${Math.round(blueprint.dividerX * 1000)} (구분선 침범 금지)\n`;
    }
    if (blueprint.hasFourColumnSection) {
      prompt += `- 이 교재에는 2단 내부가 다시 2소열(총 4열)로 나뉜 A단계 기초연산 페이지가 존재합니다. 4열 페이지라면 각 소열 문제를 정확히 분리하고 상단 공통 지시문을 sharedContexts로 추출하세요.\n`;
    }
    if (blueprint.numberingExamples && blueprint.numberingExamples.length > 0) {
      prompt += `- 문제 번호 예시: ${blueprint.numberingExamples.join(', ')}\n`;
    }
    if (blueprint.excludeHints && blueprint.excludeHints.length > 0) {
      prompt += `- 제외 영역: ${blueprint.excludeHints.join(', ')}\n`;
    }
  }

  const activeLayout = forcedLayout || prevColumnLayout;
  if (activeLayout && activeLayout.columns.length > 0) {
    prompt += `\n[${forcedLayout ? '확정된 페이지 단 경계' : `이전 페이지(p.${activeLayout.pageNumber}) 참조 단 경계`}]\n`;
    for (let i = 0; i < activeLayout.columns.length; i++) {
      const col = activeLayout.columns[i];
      prompt += `- ${i + 1}단: xmin≈${Math.round(col.left * 1000)}, xmax≈${Math.round(col.right * 1000)}\n`;
    }
  }

  if (startNumber) {
    prompt += `\n[힌트] 기준 문제 번호 형식은 "${startNumber}" 입니다.\n`;
  }

  if (extraHints) {
    prompt += `\n${extraHints}\n`;
  }

  prompt += `
반드시 마크다운(\`\`\`) 없이 아래 순수 JSON 형식으로만 반환하세요:
{
  "sharedContexts": [
    {
      "id": "ctx_1",
      "label": "[0012~0014] 공통 보기",
      "targetNumbers": ["0012", "0013", "0014"],
      "box_2d": [100, 45, 230, 485]
    }
  ],
  "questions": [
    {
      "number": "0012",
      "hasGraph": true,
      "sharedContextId": "ctx_1",
      "box_2d": [240, 45, 420, 485]
    }
  ]
}
(공통 보기가 없는 페이지라면 "sharedContexts": [] 로 반환하세요.)
`;

  return prompt;
}

interface ParsedSharedContext {
  id: string;
  label: string;
  targetNumbers: string[];
  bbox: { x: number; y: number; width: number; height: number };
}

interface ParsedPageExtraction {
  sharedContexts: ParsedSharedContext[];
  questions: NormalizedQuestionItem[];
}

/**
 * AI 응답 JSON 파싱 (box_2d 0~1000 및 레거시 bbox 모두 호환)
 */
function parseAiExtractionResponse(responseText: string): ParsedPageExtraction {
  let cleanText = (responseText || '').replace(/```json/gi, '').replace(/```/g, '').trim();
  const jsonMatch = cleanText.match(/\{[\s\S]*\}/);
  if (jsonMatch) {
    cleanText = jsonMatch[0];
  }

  const parsed = JSON.parse(cleanText);
  const sharedContexts: ParsedSharedContext[] = [];
  const questions: NormalizedQuestionItem[] = [];

  if (Array.isArray(parsed.sharedContexts)) {
    for (let i = 0; i < parsed.sharedContexts.length; i++) {
      const sc = parsed.sharedContexts[i];
      const bbox = parseRawBbox(sc);
      if (!bbox) continue;
      sharedContexts.push({
        id: String(sc.id || `ctx_${i + 1}`),
        label: String(sc.label || '공통 보기'),
        targetNumbers: Array.isArray(sc.targetNumbers)
          ? sc.targetNumbers.map((n: any) => normalizeCoreNumber(String(n)))
          : [],
        bbox: { x: bbox.x, y: bbox.y, width: bbox.width, height: bbox.height },
      });
    }
  }

  if (Array.isArray(parsed.questions)) {
    for (const q of parsed.questions) {
      if (!q?.number) continue;
      const bbox = parseRawBbox(q);
      if (!bbox) continue;
      questions.push({
        number: String(q.number),
        bbox: { x: bbox.x, y: bbox.y, width: bbox.width, height: bbox.height },
        hasGraph: Boolean(q.hasGraph),
        sharedContextId: q.sharedContextId ? String(q.sharedContextId) : undefined,
        wasYmaxCorrected: bbox.wasYmaxCorrected,
      });
    }
  }

  return { sharedContexts, questions };
}

/**
 * 단일 페이지 AI 분석 + 기하학 검증 + 잉크 경계 확장 크롭 + 공통 보기 매핑
 */
async function analyzeAndCropPage(params: {
  ai: GoogleGenAI;
  settings: AppSettings;
  pageImgPath: string;
  pageCounter: number;
  pageWidth: number;
  pageHeight: number;
  workbookId: string;
  typeLabel: string;
  blueprint?: WorkbookBlueprint;
  extraHints?: string;
  startNumber?: string;
  prevColumnLayout?: ColumnLayout;
  prevSharedContexts?: Array<{ groupId: string; label: string; imagePath: string; targetNumbers: string[] }>;
  forceDeepAnalysis?: boolean;
}): Promise<{
  questions: Question[];
  columnLayout: ColumnLayout | null;
  exportedSharedContexts: Array<{ groupId: string; label: string; imagePath: string; targetNumbers: string[] }>;
}> {
  const {
    ai,
    settings,
    pageImgPath,
    pageCounter,
    pageWidth,
    pageHeight,
    workbookId,
    typeLabel,
    blueprint,
    extraHints,
    startNumber,
    prevColumnLayout,
    prevSharedContexts,
    forceDeepAnalysis = false,
  } = params;

  const sharp = await getSharp();
  const useProLayout = Boolean(settings.useProLayout);
  const autoDeepFallback = settings.autoDeepFallback !== false;

  // 페이지 그레이스케일 버퍼 1회 로드 (중앙 구분선 탐지 + 잉크 경계 자동 확장 공용)
  const grey = await loadPageGreyscale(pageImgPath);
  const detectedDividerX = detectVerticalDividerX(grey) ?? blueprint?.dividerX ?? null;

  // AI 전송용 경량 이미지 생성 (크롭은 원본 초고해상도 PNG 사용)
  const aiImage = await buildAiInputImage(pageImgPath);

  let forcedLayout: ColumnLayout | undefined;
  let useDeepModel = forceDeepAnalysis;

  if (!useDeepModel && useProLayout) {
    const deepLayout = await analyzePageLayout(ai, pageImgPath, pageCounter, typeLabel, settings);
    if (deepLayout && deepLayout.columns.length > 0) {
      forcedLayout = deepLayout;
    }
  }

  const prompt = buildExtractionPrompt({
    typeLabel,
    pageNumber: pageCounter,
    blueprint,
    forcedLayout,
    prevColumnLayout,
    extraHints,
    startNumber,
  });

  const aiContents = [
    {
      role: 'user',
      parts: [{ inlineData: aiImage }, { text: prompt }],
    },
  ];

  const aiRes = useDeepModel
    ? await callGeminiDeep(ai, aiContents, settings.deepModel)
    : await callGeminiGeneral(ai, aiContents, settings.generalModel);

  const extracted = parseAiExtractionResponse(aiRes.text);

  // 공통 보기가 발견되었는데 일반 모델로만 추출했다면, 심층 모델(Gemini 4 Neon)로 1회 정밀 재검증 승격
  if (!useDeepModel && autoDeepFallback && extracted.sharedContexts.length > 0) {
    console.log(
      `[Deep Upgrade] p.${pageCounter} 공통 보기 ${extracted.sharedContexts.length}건 감지 → 심층 모델(${settings.deepModel || 'gemini-4-neon'}) 정밀 추출`
    );
    return analyzeAndCropPage({
      ...params,
      extraHints:
        (extraHints ? `${extraHints}\n` : '') +
        '[심층 공통보기 모드] 이 페이지에는 여러 문제가 공유하는 공통 보기/지시문이 있습니다. 공통 보기 영역(sharedContexts)과 각 개별 문제 영역이 겹치거나 잘리지 않도록 정밀하게 분리하고 targetNumbers와 sharedContextId를 정확히 매핑하세요.',
      forceDeepAnalysis: true,
    });
  }

  // 단 너비 정규화 + 소수점 10배 오타 차단 + 중앙 구분선 회피
  const normRes = normalizeColumnWidths(
    extracted.questions,
    forcedLayout || prevColumnLayout,
    detectedDividerX
  );
  normRes.columnLayout.pageNumber = pageCounter;

  // 이상치 종합 검사 (폭 붕괴, 박스 겹침, Y역전, y+h>1.0)
  const anomalyCheck = detectPageAnomalies(normRes.normalized, blueprint?.columnCount);
  const allAnomalyReasons = [...normRes.outlierReasons, ...anomalyCheck.reasons];

  // 일반 모델 분석에서 명백한 이상치가 감지되면 심층 모델(Gemini 4 Neon)로 자동 재분석 (1회)
  if (!useDeepModel && autoDeepFallback && (normRes.hasOutlier || anomalyCheck.hasAnomaly)) {
    console.warn(
      `[Auto Deep Fallback] p.${pageCounter} 이상치 감지(${allAnomalyReasons.slice(0, 3).join('; ')}) → 심층 모델 재분석`
    );
    return analyzeAndCropPage({
      ...params,
      extraHints:
        (extraHints ? `${extraHints}\n` : '') +
        `[심층 재분석 지시] 직전 추출에서 다음 오류가 감지되었습니다: ${allAnomalyReasons.slice(0, 4).join(', ')}. 각 단 경계와 문제별 위아래 좌표를 다시 정확히 측정하고, 서로 다른 문제가 겹치거나 잘리지 않게 추출하세요.`,
      forceDeepAnalysis: true,
    });
  }

  const pagePrefix = `P${String(pageCounter).padStart(3, '0')}_`;
  const imgDir = getQuestionsImageDir(workbookId);

  // 1) 공통 보기(sharedContexts) 고해상도 크롭 및 저장
  const sharedContextMap = new Map<string, { groupId: string; label: string; imagePath: string; targetNumbers: string[] }>();
  const exportedSharedContexts: Array<{ groupId: string; label: string; imagePath: string; targetNumbers: string[] }> = [];

  for (let idx = 0; idx < extracted.sharedContexts.length; idx++) {
    const sc = extracted.sharedContexts[idx];
    const groupId = `${pagePrefix}G${idx + 1}`;
    const ctxFilePath = path.join(imgDir, `${pagePrefix}shared_${idx + 1}.png`);

    const rawPixelBox = {
      left: Math.floor(sc.bbox.x * pageWidth),
      top: Math.floor(sc.bbox.y * pageHeight),
      width: Math.floor(sc.bbox.width * pageWidth),
      height: Math.floor(sc.bbox.height * pageHeight),
    };
    const expandedCtx = expandPixelBoxToWhitespace(grey, rawPixelBox, {
      minX: 0,
      maxX: pageWidth,
      minY: 0,
      maxY: pageHeight,
    });

    if (expandedCtx.width <= 10 || expandedCtx.height <= 10) continue;

    await sharp(pageImgPath)
      .extract(expandedCtx)
      .sharpen({ sigma: 0.8, m1: 1.0, m2: 0.5 })
      .png({ compressionLevel: 6, adaptiveFiltering: true })
      .toFile(ctxFilePath);

    if (await isBlankImage(ctxFilePath)) {
      if (fs.existsSync(ctxFilePath)) fs.unlinkSync(ctxFilePath);
      continue;
    }

    const entry = {
      groupId,
      label: sc.label,
      imagePath: ctxFilePath,
      targetNumbers: sc.targetNumbers,
    };
    sharedContextMap.set(sc.id, entry);
    exportedSharedContexts.push(entry);
  }

  // 2) 개별 문제 크롭 (같은 단 인접 문제 & 중앙 구분선을 bounds로 잡아 잉크 경계 확장 시 침범 차단)
  const pageQuestions: Question[] = [];
  const dividerPx = detectedDividerX ? Math.floor(detectedDividerX * pageWidth) : null;

  // 같은 단 문제들을 y순으로 정렬해 위/아래 하드 경계 계산
  const byColKey = new Map<string, NormalizedQuestionItem[]>();
  for (const q of normRes.normalized) {
    const key = q.bbox.x.toFixed(3);
    if (!byColKey.has(key)) byColKey.set(key, []);
    byColKey.get(key)!.push(q);
  }
  for (const list of byColKey.values()) {
    list.sort((a, b) => a.bbox.y - b.bbox.y);
  }

  for (const colList of byColKey.values()) {
    for (let idx = 0; idx < colList.length; idx++) {
      const aq = colList[idx];
      const coreNum = normalizeCoreNumber(aq.number);
      // 이중 접두사(P020_P020_04) 방지를 위해 항상 coreNum에 페이지 접두사를 1회만 부착
      const normalizedNumber = `${pagePrefix}${coreNum}`;

      const rawLeft = Math.floor(aq.bbox.x * pageWidth);
      const rawTop = Math.floor(aq.bbox.y * pageHeight);
      const rawWidth = Math.floor(aq.bbox.width * pageWidth);
      const rawHeight = Math.floor(aq.bbox.height * pageHeight);
      if (rawWidth <= 5 || rawHeight <= 5) continue;

      // 상하 하드 경계: 위/아래 인접 문제 중간 지점까지로 제한
      const prevQ = idx > 0 ? colList[idx - 1] : null;
      const nextQ = idx < colList.length - 1 ? colList[idx + 1] : null;
      const prevBottomPx = prevQ ? Math.floor((prevQ.bbox.y + prevQ.bbox.height) * pageHeight) : 0;
      const nextTopPx = nextQ ? Math.floor(nextQ.bbox.y * pageHeight) : pageHeight;

      const minY = prevQ ? Math.min(rawTop, Math.floor((prevBottomPx + rawTop) / 2)) : 0;
      const maxY = nextQ ? Math.max(rawTop + rawHeight, Math.floor((rawTop + rawHeight + nextTopPx) / 2)) : pageHeight;

      // 좌우 하드 경계: 중앙 구분선 침범 방지
      let minX = Math.max(0, rawLeft - Math.floor(pageWidth * 0.015));
      let maxX = Math.min(pageWidth, rawLeft + rawWidth + Math.floor(pageWidth * 0.015));
      if (dividerPx !== null && normRes.columnLayout.columns.length === 2) {
        const centerX = rawLeft + rawWidth / 2;
        if (centerX < dividerPx) {
          maxX = Math.min(maxX, dividerPx - 6);
        } else {
          minX = Math.max(minX, dividerPx + 6);
        }
      }

      // [핵심] 픽셀 잉크 경계 감지 자동 확장으로 상·하·좌·우 잘림 원천 차단
      const finalBox = expandPixelBoxToWhitespace(
        grey,
        { left: rawLeft, top: rawTop, width: rawWidth, height: rawHeight },
        { minX, maxX: Math.max(minX + 10, maxX), minY, maxY: Math.max(minY + 10, maxY) }
      );

      if (finalBox.width <= 10 || finalBox.height <= 10) continue;

      const outputPath = getQuestionImagePath(workbookId, normalizedNumber);

      // 초고해상도 원본에서 크롭 + 비손실 선명화(.sharpen) 적용 → 화질 흐림 해결
      await sharp(pageImgPath)
        .extract(finalBox)
        .sharpen({ sigma: 0.8, m1: 1.0, m2: 0.5 })
        .png({ compressionLevel: 6, adaptiveFiltering: true })
        .toFile(outputPath);

      if (await isBlankImage(outputPath)) {
        console.warn(`[BlankFilter] 문제 ${normalizedNumber} (p.${pageCounter}): 빈 이미지 감지 → 제거`);
        if (fs.existsSync(outputPath)) fs.unlinkSync(outputPath);
        continue;
      }

      // 공통 보기 매칭: (1) sharedContextId 직접 매칭 → (2) 현재 페이지 targetNumbers 매칭 → (3) 직전 페이지 세트 연속 매칭
      let matchedShared = aq.sharedContextId ? sharedContextMap.get(aq.sharedContextId) : undefined;
      if (!matchedShared) {
        matchedShared = exportedSharedContexts.find(sc => sc.targetNumbers.includes(coreNum));
      }
      if (!matchedShared && prevSharedContexts && prevSharedContexts.length > 0) {
        matchedShared = prevSharedContexts.find(sc => sc.targetNumbers.includes(coreNum));
      }

      pageQuestions.push({
        id: `${workbookId}_q${normalizedNumber}`,
        workbookId,
        number: normalizedNumber,
        page: pageCounter,
        type: '미분류',
        imagePath: outputPath,
        bbox: {
          x: finalBox.left / pageWidth,
          y: finalBox.top / pageHeight,
          width: finalBox.width / pageWidth,
          height: finalBox.height / pageHeight,
        },
        hasGraph: Boolean(aq.hasGraph) || finalBox.height / Math.max(1, finalBox.width) > 0.72,
        sharedContextImagePath: matchedShared?.imagePath,
        sharedGroupId: matchedShared?.groupId,
        sharedContextLabel: matchedShared?.label,
      });
    }
  }

  return {
    questions: pageQuestions,
    columnLayout: pageQuestions.length > 0 ? normRes.columnLayout : null,
    exportedSharedContexts,
  };
}

/**
 * 빠른정답(텍스트 전용) 페이지 분석 함수 (항상 심층 모델 Gemini 4 Neon 사용)
 */
async function analyzeQuickAnswerPage(
  ai: GoogleGenAI,
  settings: AppSettings,
  pageImgPath: string,
  pageCounter: number,
  workbookId: string,
  startNumber?: string
): Promise<{ questions: Question[] }> {
  const aiImage = await buildAiInputImage(pageImgPath);

  let prompt = `
이 이미지는 교사용 "빠른 정답" (단답형/객관식 정답만 빽빽하게 나열된 표 또는 목록 형태) 페이지입니다.
이 이미지에 있는 모든 문제 번호와 그에 해당하는 정답 텍스트를 하나도 빠짐없이 순서대로 추출하세요.

[추출 핵심 규칙]
1. 다단(column)이 있다면 왼쪽 단부터 오른쪽 단 순서로 위에서 아래로 읽으세요.
2. 문제 번호 뒤에 '번'이 있다면 제거하세요 (예: "0112번" -> "0112").
3. 정답 텍스트는 보기 번호(예: "③", "②") 또는 주관식 텍스트(예: "240", "해설참조") 형태입니다.
4. 좌표는 필요하지 않습니다.

반드시 마크다운 태그 없이 순수 JSON만 반환하세요:
{
  "questions": [
    { "number": "0112", "answer": "②" },
    { "number": "0113", "answer": "③" }
  ]
}
`;

  if (startNumber) {
    prompt += `\n[힌트] 이 페이지의 첫 문제 번호는 '${startNumber}' 주변일 가능성이 높습니다.\n`;
  }

  const res = await callGeminiDeep(ai, [prompt, { inlineData: aiImage }], settings.deepModel);
  let cleanText = res.text.replace(/```json/gi, '').replace(/```/g, '').trim();
  const jsonMatch = cleanText.match(/\{[\s\S]*\}/);
  if (jsonMatch) cleanText = jsonMatch[0];

  let parsed: any;
  try {
    parsed = JSON.parse(cleanText);
  } catch (e) {
    console.error(`[QuickAnswer] JSON 파싱 에러 (p.${pageCounter}):`, e);
    return { questions: [] };
  }

  const pageQuestions: Question[] = [];
  if (Array.isArray(parsed.questions)) {
    for (const aq of parsed.questions) {
      if (!aq.number || !aq.answer) continue;
      pageQuestions.push({
        id: `q_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        workbookId,
        number: String(aq.number),
        page: pageCounter,
        type: '미분류',
        imagePath: '',
        answerText: String(aq.answer),
        textContent: String(aq.answer),
        bbox: { x: 0, y: 0, width: 0, height: 0 },
      });
    }
  }

  return { questions: pageQuestions };
}

/**
 * PDF 사전 등록 (Stage 0 Blueprint → Phase 1 고속 추출 & 심층 보정 → Phase 2 누락 복구)
 */
export async function createPdfIndex(
  pdfPath: string,
  workbookId: string,
  type: 'student' | 'teacher' | 'teacher_quick',
  onProgress: (msg: string, percent: number) => void,
  startNumber?: string,
  analyzeStartPage?: number,
  analyzeEndPage?: number,
  cancelToken?: string
): Promise<Question[]> {
  const settings = getAppSettings();
  if (!settings.geminiApiKey) throw new Error('API 키가 없습니다.');

  onProgress('PDF 문서를 고해상도로 준비하고 교재 구조 분석을 시작합니다...', 5);

  const ai = new GoogleGenAI({ apiKey: settings.geminiApiKey });
  const typeLabel =
    type === 'student' ? '학생용 문제집' : type === 'teacher_quick' ? '교사용 빠른정답' : '교사용 답안지';

  const { pdf } = await import('pdf-to-img');
  const sharp = await getSharp();

  const tempDir = path.join(getDataDirectory(), 'temp', workbookId);
  if (!fs.existsSync(tempDir)) fs.mkdirSync(tempDir, { recursive: true });

  let allQuestions: Question[] = [];
  let startPage = 1;

  const existingQuestions = getQuestions(workbookId);
  if (existingQuestions.length > 0) {
    allQuestions = [...existingQuestions];
    const maxPage = Math.max(...existingQuestions.map(q => q.page));
    startPage = maxPage + 1;
    console.log(`[Resume] 기존 분석 데이터 발견. ${startPage}페이지부터 이어서 분석합니다.`);
  }

  // 기존에 저장된 Blueprint가 있으면 재사용
  const currentWb = getWorkbooks().find(w => w.id === workbookId);
  let blueprint: WorkbookBlueprint | undefined = currentWb?.blueprint;

  const pageDataMap: Map<number, { imgPath: string; width: number; height: number }> = new Map();
  let prevColumnLayout: ColumnLayout | undefined;
  let prevSharedContexts: Array<{ groupId: string; label: string; imagePath: string; targetNumbers: string[] }> = [];

  // 화질 흐림 해결: scale 4.5 (약 324 DPI) 초고해상도 렌더링
  const document = await pdf(pdfPath, { scale: 4.5 });

  let pageCounter = 0;
  const totalPages = document.length || 100;
  let isAborted = false;
  const chunkLimit = settings.concurrentScanLimit || 1;
  let currentChunk: Array<{ buffer: Buffer; pageCounter: number }> = [];

  const processChunk = async (chunk: Array<{ buffer: Buffer; pageCounter: number }>) => {
    // Stage 0: Blueprint가 아직 없고 첫 실제 분석 페이지가 들어오면 Gemini 4 Neon으로 1회 교재 구조 파악
    if (!blueprint && type !== 'teacher_quick' && chunk.length > 0 && (settings.autoDeepFallback !== false || settings.useProLayout)) {
      const first = chunk[0];
      const firstImgPath = path.join(tempDir, `page_${first.pageCounter}.png`);
      if (!fs.existsSync(firstImgPath)) {
        fs.writeFileSync(firstImgPath, first.buffer);
      }
      onProgress(`[0/2] 상위 구조 분석(Blueprint) 수행 중 (p.${first.pageCounter})...`, 8);
      const bp = await analyzeWorkbookBlueprint(ai, firstImgPath, first.pageCounter, typeLabel, settings);
      if (bp) {
        blueprint = bp;
        const wb = getWorkbooks().find(w => w.id === workbookId);
        if (wb) {
          wb.blueprint = bp;
          saveWorkbook(wb);
        }
      }
    }

    const promises = chunk.map(async ({ buffer, pageCounter: pNum }) => {
      const token = cancelToken || workbookId;
      if (activeAnalyses[token]?.abort) {
        return {
          questions: [] as Question[],
          columnLayout: null as ColumnLayout | null,
          exportedSharedContexts: [] as Array<{ groupId: string; label: string; imagePath: string; targetNumbers: string[] }>,
        };
      }

      const percent = Math.floor((pNum / totalPages) * 85);
      onProgress(`[1/2] PDF ${pNum}/${totalPages}페이지 분석 및 정밀 크롭 중...`, percent);

      const pageImgPath = path.join(tempDir, `page_${pNum}.png`);
      if (!fs.existsSync(pageImgPath)) {
        fs.writeFileSync(pageImgPath, buffer);
      }
      const metadata = await sharp(pageImgPath).metadata();
      const pageWidth = metadata.width || 0;
      const pageHeight = metadata.height || 0;

      pageDataMap.set(pNum, { imgPath: pageImgPath, width: pageWidth, height: pageHeight });

      let pageQuestions: Question[] = [];
      let pageColumnLayout: ColumnLayout | null = null;
      let pageSharedContexts: Array<{ groupId: string; label: string; imagePath: string; targetNumbers: string[] }> = [];
      let retryCount = 0;
      const maxRetries = 3;

      while (retryCount < maxRetries) {
        if (activeAnalyses[token]?.abort) break;

        try {
          const isDeepRetry = retryCount > 0 && (settings.autoDeepFallback !== false || !!settings.useProLayout);
          const extraHints =
            retryCount > 0
              ? '[주의] 이전 분석에서 문제를 찾지 못했거나 오류가 발생했습니다. 페이지의 모든 문제 번호를 다시 꼼꼼히 확인해 추출해 주세요.'
              : undefined;

          if (type === 'teacher_quick') {
            const res = await analyzeQuickAnswerPage(ai, settings, pageImgPath, pNum, workbookId, startNumber);
            pageQuestions = res.questions;
          } else {
            const res = await analyzeAndCropPage({
              ai,
              settings,
              pageImgPath,
              pageCounter: pNum,
              pageWidth,
              pageHeight,
              workbookId,
              typeLabel,
              blueprint,
              extraHints,
              startNumber,
              prevColumnLayout,
              prevSharedContexts,
              forceDeepAnalysis: isDeepRetry,
            });
            pageQuestions = res.questions;
            pageColumnLayout = res.columnLayout;
            pageSharedContexts = res.exportedSharedContexts;
          }

          if (pageQuestions.length > 0) break;
          console.warn(`[Retry] p.${pNum} 문제 미검출. 재시도 중... (${retryCount + 1}/${maxRetries})`);
        } catch (err: any) {
          console.error(`[Error] p.${pNum} 분석 실패. 재시도 중... (${retryCount + 1}/${maxRetries})`, err?.message || err);
        }

        retryCount++;
        if (retryCount < maxRetries) {
          await delay(3000);
        }
      }

      if (!activeAnalyses[token]?.abort && pageQuestions.length === 0) {
        console.warn(`[Notice] p.${pNum} 3회 시도 결과 추출 문항 0개 (표지/개념 페이지 또는 분석 실패)`);
      }

      return {
        questions: pageQuestions,
        columnLayout: pageColumnLayout,
        exportedSharedContexts: pageSharedContexts,
      };
    });

    const results = await Promise.all(promises);
    for (const res of results) {
      allQuestions.push(...res.questions);
      if (res.exportedSharedContexts.length > 0) {
        prevSharedContexts = res.exportedSharedContexts;
      }
    }

    const lastResultWithLayout = [...results].reverse().find(r => r.columnLayout !== null);
    if (lastResultWithLayout?.columnLayout) {
      prevColumnLayout = lastResultWithLayout.columnLayout;
    }

    try {
      const workbooks = getWorkbooks();
      const wb = workbooks.find(w => w.id === workbookId);
      if (wb) {
        wb.lastAnalyzedPage = chunk[chunk.length - 1].pageCounter;
        wb.totalQuestions = allQuestions.length;
        saveWorkbook(wb);
      }
      saveQuestions(workbookId, allQuestions);
    } catch (e) {
      console.error(`[Phase1] Chunk DB 저장 실패:`, e);
    }
  };

  for await (const pageImageBuffer of document) {
    pageCounter++;

    if (pageCounter < startPage || (analyzeStartPage !== undefined && pageCounter < analyzeStartPage)) {
      continue;
    }
    if (analyzeEndPage !== undefined && pageCounter > analyzeEndPage) {
      console.log(`[Limit] 지정된 분석 끝 페이지(${analyzeEndPage})에 도달하여 종료합니다.`);
      break;
    }

    const token = cancelToken || workbookId;
    if (activeAnalyses[token]?.abort) {
      console.log(`[Cancel] 분석 중단 요청 감지 (현재 페이지: ${pageCounter})`);
      onProgress('분석이 일시 중지되었습니다.', Math.floor((pageCounter / totalPages) * 85));
      isAborted = true;
      break;
    }

    currentChunk.push({ buffer: pageImageBuffer, pageCounter });

    if (currentChunk.length >= chunkLimit) {
      await processChunk(currentChunk);
      currentChunk = [];
      await delay(1200);

      if (activeAnalyses[token]?.abort) {
        isAborted = true;
        break;
      }
    }
  }

  if (currentChunk.length > 0 && !isAborted) {
    await processChunk(currentChunk);
    await delay(1200);
  }

  if (isAborted) {
    const token = cancelToken || workbookId;
    delete activeAnalyses[token];
    saveQuestions(workbookId, allQuestions);
    return allQuestions;
  }

  // ===== Phase 2: 누락 번호 연속성 감사 및 Gemini 4 Neon 정밀 복구 =====
  const { missing, pages: retryPages } = findMissingNumbers(allQuestions);

  if (missing.length > 0 && retryPages.length > 0) {
    console.log(
      `[Phase2] 누락 ${missing.length}문항 감지(${missing.slice(0, 10).map(m => m.label).join(', ')}) → ${retryPages.length}페이지 심층 복구`
    );
    onProgress(`[2/2] 누락 문제 ${missing.length}개 감지, ${retryPages.length}페이지 심층 복구 중...`, 88);

    // 중복 방지 키: 접두사 + 정수 번호 기준 (P052_0100과 0100의 불일치 버그 해결)
    const existingKeys = new Set<string>();
    for (const q of allQuestions) {
      const p = parseNumberFormat(q.number);
      if (p) existingKeys.add(`${q.page}::${p.prefix}#${p.num}`);
      existingKeys.add(`${q.page}::${normalizeCoreNumber(q.number)}`);
    }

    for (const retryPage of retryPages) {
      const pageData = pageDataMap.get(retryPage);
      if (!pageData || !fs.existsSync(pageData.imgPath)) continue;

      // 해당 페이지 문항 번호 범위를 접두사 포함 정확하게 파싱 (기존 /^\d+$/ 및 NaN 버그 수정!)
      const pageParsed = allQuestions
        .filter(q => q.page === retryPage)
        .map(q => parseNumberFormat(q.number))
        .filter((p): p is NonNullable<ReturnType<typeof parseNumberFormat>> => p !== null);

      const relevantMissing = missing.filter(m => {
        if (pageParsed.length === 0) return true; // 통페이지 누락(0문항)이면 전체 후보 전달
        const samePrefix = pageParsed.filter(p => p.prefix === m.prefix);
        if (samePrefix.length === 0) return false;
        const minNum = Math.min(...samePrefix.map(p => p.num));
        const maxNum = Math.max(...samePrefix.map(p => p.num));
        return m.num >= minNum - 12 && m.num <= maxNum + 12;
      });

      if (relevantMissing.length === 0) continue;

      try {
        let retryQuestions: Question[] = [];
        if (type === 'teacher_quick') {
          const res = await analyzeQuickAnswerPage(ai, settings, pageData.imgPath, retryPage, workbookId, startNumber);
          retryQuestions = res.questions;
        } else {
          const extraHints = `
[심층 누락 복구 모드] 이 페이지(p.${retryPage})에서 다음 문제 번호들이 누락된 것으로 의심됩니다:
${relevantMissing.map(m => m.label).join(', ')}
위 번호들이 이 페이지에 실제로 존재하는지 정밀하게 확인하고, 존재한다면 빠짐없이 정확한 box_2d로 추출해 주세요.
(단, 페이지에 실제로 없는 번호를 억지로 지어내지는 마세요.)
`;
          const res = await analyzeAndCropPage({
            ai,
            settings,
            pageImgPath: pageData.imgPath,
            pageCounter: retryPage,
            pageWidth: pageData.width,
            pageHeight: pageData.height,
            workbookId,
            typeLabel,
            blueprint,
            extraHints,
            startNumber,
            prevColumnLayout,
            forceDeepAnalysis: true, // 누락 복구는 항상 심층 모델(Gemini 4 Neon) 사용
          });
          retryQuestions = res.questions;
        }

        for (const q of retryQuestions) {
          const p = parseNumberFormat(q.number);
          const key1 = p ? `${q.page}::${p.prefix}#${p.num}` : `${q.page}::${normalizeCoreNumber(q.number)}`;
          if (!existingKeys.has(key1)) {
            allQuestions.push(q);
            existingKeys.add(key1);
            console.log(`[Phase2] 누락 문제 복구 성공: ${q.number} (p.${retryPage})`);
          }
        }
      } catch (e) {
        console.error(`[Phase2] 페이지 ${retryPage} 심층 복구 실패:`, e);
      }

      await delay(1200);
    }
  } else {
    console.log(`[Phase2] 번호 연속성 감사 완료: 누락 없음`);
  }

  // ===== 임시 이미지 정리 =====
  if (fs.existsSync(tempDir)) fs.rmSync(tempDir, { recursive: true, force: true });

  // 페이지 및 번호순 정렬
  allQuestions.sort((a, b) => {
    if (a.page !== b.page) return a.page - b.page;
    const pa = parseNumberFormat(a.number);
    const pb = parseNumberFormat(b.number);
    if (pa && pb && pa.prefix === pb.prefix && pa.num !== pb.num) {
      return pa.num - pb.num;
    }
    return a.number.localeCompare(b.number, undefined, { numeric: true });
  });

  saveQuestions(workbookId, allQuestions);

  const summaryMsg =
    missing.length > 0
      ? `추출 완료: ${allQuestions.length}문제 (누락 의심 ${missing.length}건 심층 복구 점검 완료)`
      : `추출 완료: ${allQuestions.length}문제 처리됨`;

  onProgress(summaryMsg, 100);
  return allQuestions;
}

/**
 * 구형 호환 래퍼 (이미 createPdfIndex에서 전체 추출 완료)
 */
export async function extractAndCropQuestions(
  workbookId: string,
  pdfPath: string,
  targetQuestions: Question[],
  type: 'student' | 'teacher' | 'teacher_quick'
): Promise<Question[]> {
  return targetQuestions;
}

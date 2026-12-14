// ================================================================
// pdfGeometry.ts - 바운딩 박스 파싱, 단 정규화, 이상치 감지, 픽셀 잉크 경계 확장
//
// 왜 별도 모듈로 분리했는가?
// Electron 의존성이 없는 순수 기하학·이미지 처리 계층으로 분리하여
// (1) 실데이터에서 발견된 6대 결함(소수점 10배 오타 가짜 3단, y+h>1.0,
//     박스 중복 오매핑, Y역전, 테두리 잘림, 중앙 점선 침범)을 코드 레벨에서 원천 차단하고
// (2) CLI 하네스(npm run harness:eval)에서 단독 회귀 테스트가 가능하도록 하기 위함
// ================================================================

import sharp from 'sharp';
import { BoundingBox } from './types.js';

export interface ColumnLayout {
  columns: Array<{ left: number; right: number }>;
  dividerX?: number;
  pageNumber: number;
}

export interface NormalizedQuestionItem {
  number: string;
  bbox: BoundingBox;
  hasGraph?: boolean;
  sharedContextId?: string;
  wasYmaxCorrected?: boolean;
}

export interface PageGreyscaleBuffer {
  data: Buffer;
  width: number;
  height: number;
}

export interface PixelBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface PixelBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

const COLUMN_GROUP_THRESHOLD = 0.085;
const COLUMN_DEVIATION_THRESHOLD = 0.08;
const LEFT_MARGIN_SAFETY = 0.018;
const TOP_MARGIN_SAFETY = 0.005;
const BOTTOM_MARGIN_SAFETY = 0.008;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Gemini 네이티브 box_2d([ymin, xmin, ymax, xmax], 0~1000) 또는
 * 레거시 bbox({x, y, width, height}, 0~1)을 정규화된 0~1 BoundingBox로 변환
 *
 * 실데이터 결함 방어:
 * 기존 쎈/자이스토리 JSON에서 AI가 height 자리에 ymax를 넣는 오류(y+height > 1.02)를 자동 교정함
 */
export function parseRawBbox(raw: any): (BoundingBox & { wasYmaxCorrected?: boolean }) | null {
  if (!raw) return null;

  // 1순위: Gemini 네이티브 box_2d: [ymin, xmin, ymax, xmax]
  const box2d = raw.box_2d || raw.box2d;
  if (Array.isArray(box2d) && box2d.length === 4 && box2d.every((n: any) => typeof n === 'number' && !isNaN(n))) {
    const maxVal = Math.max(...box2d);
    const scale = maxVal > 1.05 ? 1000 : 1;
    let ymin = clamp(box2d[0] / scale, 0, 1);
    let xmin = clamp(box2d[1] / scale, 0, 1);
    let ymax = clamp(box2d[2] / scale, 0, 1);
    let xmax = clamp(box2d[3] / scale, 0, 1);
    if (ymax < ymin) [ymin, ymax] = [ymax, ymin];
    if (xmax < xmin) [xmin, xmax] = [xmax, xmin];
    const width = xmax - xmin;
    const height = ymax - ymin;
    if (width <= 0.005 || height <= 0.005) return null;
    return { x: xmin, y: ymin, width, height, wasYmaxCorrected: false };
  }

  // 2순위: 레거시 { x, y, width, height }
  const b = raw.bbox || raw;
  if (
    b &&
    typeof b.x === 'number' &&
    typeof b.y === 'number' &&
    typeof b.width === 'number' &&
    typeof b.height === 'number'
  ) {
    const maxVal = Math.max(b.x, b.y, b.width, b.height);
    const scale = maxVal > 1.5 ? 1000 : 1;
    let x = clamp(b.x / scale, 0, 1);
    let y = clamp(b.y / scale, 0, 1);
    let width = b.width / scale;
    let height = b.height / scale;
    let wasYmaxCorrected = false;

    // [치명 버그 방어] y + height > 1.02 이고 height가 y보다 크면 AI가 ymax를 height 자리에 넣은 것
    if (y + height > 1.02 && height > y && height <= 1.02) {
      height = Math.max(0.02, height - y);
      wasYmaxCorrected = true;
    }
    if (x + width > 1.02 && width > x && width <= 1.02) {
      width = Math.max(0.05, width - x);
      wasYmaxCorrected = true;
    }

    width = clamp(width, 0, 1 - x);
    height = clamp(height, 0, 1 - y);
    if (width <= 0.005 || height <= 0.005) return null;
    return { x, y, width, height, wasYmaxCorrected };
  }

  return null;
}

/**
 * 페이지 원본 이미지를 1채널 그레이스케일 버퍼로 1회 로드 (픽셀 경계 검사/구분선 탐지 공용)
 */
export async function loadPageGreyscale(pageImgPath: string): Promise<PageGreyscaleBuffer> {
  const { data, info } = await sharp(pageImgPath)
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

/**
 * 2단 교재 중앙 수직 구분선(점선/실선) x좌표 자동 탐지
 * 왜 필요? 우공비Q, 마플시너지, 감정평가사처럼 중앙 점선이 크롭 이미지 테두리에
 * 지저분하게 딸려 들어오는 현상을 차단하기 위함
 */
export function detectVerticalDividerX(grey: PageGreyscaleBuffer): number | null {
  const { data, width, height } = grey;
  const startX = Math.floor(width * 0.44);
  const endX = Math.floor(width * 0.56);
  const startY = Math.floor(height * 0.12);
  const endY = Math.floor(height * 0.88);
  const spanY = Math.max(1, endY - startY);

  let bestX = -1;
  let bestDensity = 0;
  const densities: number[] = [];

  for (let x = startX; x <= endX; x++) {
    let dark = 0;
    for (let y = startY; y < endY; y += 2) {
      if (data[y * width + x] < 210) dark++;
    }
    const density = dark / (spanY / 2);
    densities.push(density);
    if (density > bestDensity) {
      bestDensity = density;
      bestX = x;
    }
  }

  // 점선도 최소 18% 이상의 수직 밀도를 가지며, 주변 여백 평균보다 월등히 뚜렷해야 구분선으로 인정
  const avgDensity = densities.reduce((s, v) => s + v, 0) / Math.max(1, densities.length);
  if (bestX >= 0 && bestDensity > 0.18 && bestDensity > avgDensity * 3.0) {
    return bestX / width;
  }
  return null;
}

/**
 * 단(Column) 너비 정규화 + 소수점 10배 오타 방어 + 중앙값 경계 보호 + 중앙 구분선 회피
 *
 * 실데이터 28개 교재 진단에서 가장 빈번했던 치명 결함(가짜 3단 붕괴 141쪽, 폭 붕괴 1,580문항)을
 * 구조적으로 해결함.
 */
export function normalizeColumnWidths<T extends NormalizedQuestionItem>(
  items: T[],
  prevColumnLayout?: ColumnLayout,
  dividerX?: number | null
): {
  normalized: T[];
  columnLayout: ColumnLayout;
  hasOutlier: boolean;
  outlierReasons: string[];
} {
  if (items.length === 0) {
    return {
      normalized: [],
      columnLayout: { columns: [], dividerX: dividerX ?? undefined, pageNumber: 0 },
      hasOutlier: false,
      outlierReasons: [],
    };
  }

  const cloned: T[] = items.map(it => ({
    ...it,
    bbox: { ...it.bbox },
  }));

  let hasOutlier = false;
  const outlierReasons: string[] = [];

  // 1단계: 1차 x좌표 클러스터링
  const clusterByX = (list: T[]) => {
    const sorted = [...list].sort((a, b) => a.bbox.x - b.bbox.x);
    const cols: T[][] = [];
    for (const item of sorted) {
      let assigned = false;
      for (const col of cols) {
        const colMedX = median(col.map(q => q.bbox.x));
        if (Math.abs(item.bbox.x - colMedX) < COLUMN_GROUP_THRESHOLD) {
          col.push(item);
          assigned = true;
          break;
        }
      }
      if (!assigned) cols.push([item]);
    }
    cols.sort((a, b) => median(a.map(q => q.bbox.x)) - median(b.map(q => q.bbox.x)));
    return cols;
  };

  let columns = clusterByX(cloned);

  // [치명 버그 #1 방어] 소수점 10배 오타 (예: 0.081 -> 0.81, 0.089 -> 0.89, 0.095 -> 0.95)
  // 진짜 A단계 4열 구조(각 열에 2개 이상 문항이 균형 있게 존재)가 아닌데,
  // x >= 0.72 영역에 1~2개 외톨이 문항이 떨어져 있으면 좌측 단 소수점 오타로 판정하여 복원!
  const isGenuineFourColumn =
    columns.length >= 3 &&
    columns.length <= 4 &&
    columns.filter(c => c.length >= 2).length >= 3;

  if (!isGenuineFourColumn && columns.length >= 3) {
    const dominantCols = columns.filter(c => c.length >= 2);
    const leftAnchor = prevColumnLayout?.columns?.[0]?.left
      ?? (dominantCols.length > 0 ? median(dominantCols[0].map(q => q.bbox.x)) : 0.06);

    for (const col of columns) {
      if (col.length <= 2) {
        const colMedX = median(col.map(q => q.bbox.x));
        const colMedW = median(col.map(q => q.bbox.width));
        // 소수점 밀림 패턴: x >= 0.70 이고 폭이 좁으며 x/10이 좌측 단 근처인 경우
        if (colMedX >= 0.70 && colMedW < 0.28 && Math.abs(colMedX / 10 - leftAnchor) < 0.08) {
          hasOutlier = true;
          outlierReasons.push(`소수점 10배 오타 감지(x=${colMedX.toFixed(3)} → ${leftAnchor.toFixed(3)})`);
          for (const item of col) {
            item.bbox.x = leftAnchor;
            // 좌측 단 폭 복원
            item.bbox.width = Math.max(item.bbox.width, 0.38);
          }
        } else if (colMedW < 0.25 && dominantCols.length > 0) {
          // 외톨이 협폭 이상치 → 가장 가까운 정상 단으로 귀속
          hasOutlier = true;
          let nearestCol = dominantCols[0];
          let minDist = Infinity;
          for (const dc of dominantCols) {
            const d = Math.abs(colMedX - median(dc.map(q => q.bbox.x)));
            if (d < minDist) {
              minDist = d;
              nearestCol = dc;
            }
          }
          const targetX = median(nearestCol.map(q => q.bbox.x));
          outlierReasons.push(`외톨이 가짜 단 감지(x=${colMedX.toFixed(3)} → ${targetX.toFixed(3)})`);
          for (const item of col) {
            item.bbox.x = targetX;
            item.bbox.width = Math.max(item.bbox.width, median(nearestCol.map(q => q.bbox.width)));
          }
        }
      }
    }
    // 복원 후 재클러스터링
    columns = clusterByX(cloned);
  }

  // [방어 2단계] 이전 페이지 단 구조와 비교하여 단 기준 x좌표 큰 이탈 보정
  if (
    prevColumnLayout &&
    prevColumnLayout.columns.length > 0 &&
    columns.length === prevColumnLayout.columns.length &&
    !isGenuineFourColumn
  ) {
    for (let i = 0; i < columns.length; i++) {
      const col = columns[i];
      const prevCol = prevColumnLayout.columns[i];
      const currentLeft = median(col.map(q => q.bbox.x));
      const deviation = currentLeft - prevCol.left;

      if (deviation > COLUMN_DEVIATION_THRESHOLD) {
        hasOutlier = true;
        outlierReasons.push(`단${i + 1} 우측 이탈(+${deviation.toFixed(3)})`);
        for (const item of col) {
          item.bbox.x = prevCol.left;
        }
      } else if (deviation < -COLUMN_DEVIATION_THRESHOLD * 2) {
        hasOutlier = true;
        outlierReasons.push(`단${i + 1} 좌측 이탈(${deviation.toFixed(3)})`);
        for (const item of col) {
          item.bbox.x = prevCol.left;
        }
      }
    }
  }

  // 2단계: 각 단의 경계를 중앙값 기반으로 안정적으로 확정 (단 1개 이상치로 옆 단이 줄어드는 현상 차단)
  const currentLayout: ColumnLayout = {
    columns: [],
    dividerX: dividerX ?? prevColumnLayout?.dividerX,
    pageNumber: 0,
  };
  const normalized: T[] = [];
  const effectiveDividerX = dividerX ?? prevColumnLayout?.dividerX ?? null;

  for (let i = 0; i < columns.length; i++) {
    const col = columns[i];
    // 최소값 대신 하위 분위/중앙값에 근접한 안정적 좌측 경계 계산
    const sortedXs = col.map(q => q.bbox.x).sort((a, b) => a - b);
    const p20Left = sortedXs[Math.floor(sortedXs.length * 0.2)];
    let colLeft = Math.max(0, p20Left - LEFT_MARGIN_SAFETY);

    // 이전 단의 우측 경계 및 중앙 수직 구분선 침범 차단
    if (i > 0 && currentLayout.columns.length > 0) {
      const prevRight = currentLayout.columns[i - 1].right;
      colLeft = Math.max(colLeft, prevRight + 0.006);
    }
    if (columns.length === 2 && i === 1 && effectiveDividerX !== null) {
      // 우측 단은 중앙 점선 오른쪽으로 0.6% 이상 띄워 점선 혼입 방지
      colLeft = Math.max(colLeft, effectiveDividerX + 0.006);
    }

    // 우측 경계 결정: 다음 단의 중앙값 시작점 직전까지 허용
    const maxAiRight = Math.max(...col.map(q => q.bbox.x + q.bbox.width));
    let colRight: number;

    if (i < columns.length - 1) {
      const nextColXs = columns[i + 1].map(q => q.bbox.x).sort((a, b) => a - b);
      const nextColMedLeft = nextColXs[Math.floor(nextColXs.length * 0.3)];
      let hardRightLimit = nextColMedLeft - 0.008;

      if (columns.length === 2 && i === 0 && effectiveDividerX !== null) {
        // 좌측 단은 중앙 점선 왼쪽으로 0.6% 안쪽에서 멈춰 점선 혼입 방지
        hardRightLimit = Math.min(hardRightLimit, effectiveDividerX - 0.006);
      }
      colRight = Math.min(Math.max(maxAiRight + 0.02, colLeft + 0.15), hardRightLimit);
    } else {
      colRight = Math.min(maxAiRight + 0.025, 0.995);
    }

    const colWidth = Math.max(0.05, colRight - colLeft);
    currentLayout.columns.push({ left: colLeft, right: colRight });

    // 같은 단 내 문제들을 y좌표 순 정렬하여 상·하 안전 마진 적용 (인접 문제 침범 방지)
    const colSortedY = [...col].sort((a, b) => a.bbox.y - b.bbox.y);
    for (let j = 0; j < colSortedY.length; j++) {
      const item = colSortedY[j];
      const prevBottom = j > 0 ? colSortedY[j - 1].bbox.y + colSortedY[j - 1].bbox.height : 0;
      const nextTop = j < colSortedY.length - 1 ? colSortedY[j + 1].bbox.y : 1.0;

      const safeTop = Math.max(prevBottom + 0.001, item.bbox.y - TOP_MARGIN_SAFETY);
      const safeBottom = Math.min(nextTop - 0.001, item.bbox.y + item.bbox.height + BOTTOM_MARGIN_SAFETY);
      const safeHeight = Math.max(0.015, safeBottom - safeTop);

      normalized.push({
        ...item,
        bbox: {
          x: colLeft,
          y: clamp(safeTop, 0, 0.99),
          width: colWidth,
          height: clamp(safeHeight, 0.01, 1 - clamp(safeTop, 0, 0.99)),
        },
      });
    }
  }

  return { normalized, columnLayout: currentLayout, hasOutlier, outlierReasons };
}

/**
 * 페이지 단위 기하학 이상치 종합 감지
 * 하나라도 감지되면 pdfAnalyzer가 자동으로 심층 모델(gemini-4-neon) 재분석을 트리거함
 */
export function detectPageAnomalies(
  items: NormalizedQuestionItem[],
  expectedColumnCount?: number
): { hasAnomaly: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (items.length === 0) return { hasAnomaly: false, reasons };

  const distinctCols = [...new Set(items.map(q => q.bbox.x.toFixed(2)))];
  const isFourCol = distinctCols.length >= 3 && distinctCols.length <= 4 && items.length >= 8;

  for (const q of items) {
    if (q.wasYmaxCorrected) {
      reasons.push(`y+height 초과 교정(${q.number})`);
    }
    if (!isFourCol && q.bbox.width < 0.25) {
      reasons.push(`폭 붕괴(${q.number}: w=${q.bbox.width.toFixed(2)})`);
    }
    if (expectedColumnCount === 2 && q.bbox.width > 0.68) {
      reasons.push(`2단 병합 의심(${q.number}: w=${q.bbox.width.toFixed(2)})`);
    }
  }

  // 같은 단 내 박스 겹침 & Y좌표 역전 검사
  const cols = new Map<string, NormalizedQuestionItem[]>();
  for (const q of items) {
    const key = q.bbox.x.toFixed(2);
    if (!cols.has(key)) cols.set(key, []);
    cols.get(key)!.push(q);
  }

  const parseNum = (raw: string) => {
    const cleaned = String(raw).replace(/^(?:P\d+[_ \-])+/i, '').replace(/번$/, '').trim();
    const m = cleaned.match(/^(.*?)(\d+)$/);
    return m ? { prefix: m[1], num: parseInt(m[2], 10) } : null;
  };

  for (const colQs of cols.values()) {
    for (let i = 0; i < colQs.length; i++) {
      for (let j = i + 1; j < colQs.length; j++) {
        const a = colQs[i].bbox;
        const b = colQs[j].bbox;
        const xo = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
        const yo = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
        const minA = Math.min(a.width * a.height, b.width * b.height);
        if (minA > 0 && (xo * yo) / minA > 0.22) {
          reasons.push(`박스 겹침(${colQs[i].number}&${colQs[j].number}: ${Math.round(((xo * yo) / minA) * 100)}%)`);
        }

        const p1 = parseNum(colQs[i].number);
        const p2 = parseNum(colQs[j].number);
        if (p1 && p2 && p1.prefix === p2.prefix && p1.num !== p2.num) {
          if ((p1.num < p2.num && a.y > b.y + 0.035) || (p2.num < p1.num && b.y > a.y + 0.035)) {
            reasons.push(`Y순서 역전(${colQs[i].number} vs ${colQs[j].number})`);
          }
        }
      }
    }
  }

  return { hasAnomaly: reasons.length > 0, reasons };
}

/**
 * [핵심 잘림 방지] 픽셀 잉크 경계 감지 자동 확장 (Ink-Aware Auto-Expand)
 *
 * 왜 필요?
 * AI 좌표가 글자·분수·선택지(④,⑤)·그래프 테두리를 2~25px 살짝 잘라먹었을 때,
 * 실제 그레이스케일 픽셀을 스캔해 4면 테두리에 잉크가 닿아 있으면
 * 깨끗한 흰 여백(연속 3행/3열)이 나올 때까지 자동으로 박스를 확장하고 균일 패딩을 붙임.
 * 단, 인접 문제나 중앙 수직 구분선(bounds)은 절대 침범하지 않음.
 */
export function expandPixelBoxToWhitespace(
  grey: PageGreyscaleBuffer,
  box: PixelBox,
  bounds: PixelBounds
): PixelBox {
  const { data, width: pw, height: ph } = grey;
  const INK_THRESHOLD = 215;
  const maxExpandY = Math.floor(ph * 0.035);
  const maxExpandX = Math.floor(pw * 0.018);

  let top = clamp(Math.floor(box.top), bounds.minY, bounds.maxY - 1);
  let bottom = clamp(Math.floor(box.top + box.height), top + 1, bounds.maxY);
  let left = clamp(Math.floor(box.left), bounds.minX, bounds.maxX - 1);
  let right = clamp(Math.floor(box.left + box.width), left + 1, bounds.maxX);

  const rowHasInk = (y: number, x1: number, x2: number): boolean => {
    if (y < 0 || y >= ph) return false;
    let dark = 0;
    const offset = y * pw;
    for (let x = x1; x < x2; x++) {
      if (data[offset + x] < INK_THRESHOLD) {
        dark++;
        if (dark >= 3) return true;
      }
    }
    return false;
  };

  const colHasInk = (x: number, y1: number, y2: number): boolean => {
    if (x < 0 || x >= pw) return false;
    let dark = 0;
    for (let y = y1; y < y2; y++) {
      if (data[y * pw + x] < INK_THRESHOLD) {
        dark++;
        if (dark >= 3) return true;
      }
    }
    return false;
  };

  // 상단 확장: 테두리 안쪽 3px에 잉크가 있으면 흰 여백 3줄이 나올 때까지 위로 확장
  if (rowHasInk(top, left, right) || rowHasInk(top + 2, left, right)) {
    const limit = Math.max(bounds.minY, top - maxExpandY);
    let cleanStreak = 0;
    let y = top;
    while (y > limit) {
      y--;
      if (!rowHasInk(y, left, right)) {
        cleanStreak++;
        if (cleanStreak >= 3) break;
      } else {
        cleanStreak = 0;
      }
    }
    top = y;
  }

  // 하단 확장
  if (rowHasInk(bottom - 1, left, right) || rowHasInk(bottom - 3, left, right)) {
    const limit = Math.min(bounds.maxY, bottom + maxExpandY);
    let cleanStreak = 0;
    let y = bottom;
    while (y < limit) {
      if (!rowHasInk(y, left, right)) {
        cleanStreak++;
        if (cleanStreak >= 3) break;
      } else {
        cleanStreak = 0;
      }
      y++;
    }
    bottom = y;
  }

  // 좌측 확장
  if (colHasInk(left, top, bottom) || colHasInk(left + 2, top, bottom)) {
    const limit = Math.max(bounds.minX, left - maxExpandX);
    let cleanStreak = 0;
    let x = left;
    while (x > limit) {
      x--;
      if (!colHasInk(x, top, bottom)) {
        cleanStreak++;
        if (cleanStreak >= 3) break;
      } else {
        cleanStreak = 0;
      }
    }
    left = x;
  }

  // 우측 확장
  if (colHasInk(right - 1, top, bottom) || colHasInk(right - 3, top, bottom)) {
    const limit = Math.min(bounds.maxX, right + maxExpandX);
    let cleanStreak = 0;
    let x = right;
    while (x < limit) {
      if (!colHasInk(x, top, bottom)) {
        cleanStreak++;
        if (cleanStreak >= 3) break;
      } else {
        cleanStreak = 0;
      }
      x++;
    }
    right = x;
  }

  // 마지막으로 시각적 여유 패딩(상하 10px, 좌우 8px) 추가 (bounds 내부 유지)
  const padY = Math.min(10, Math.round(ph * 0.003));
  const padX = Math.min(8, Math.round(pw * 0.003));
  top = Math.max(bounds.minY, top - padY);
  bottom = Math.min(bounds.maxY, bottom + padY);
  left = Math.max(bounds.minX, left - padX);
  right = Math.min(bounds.maxX, right + padX);

  return {
    left,
    top,
    width: Math.max(1, right - left),
    height: Math.max(1, bottom - top),
  };
}

// ================================================================
// aiModels.ts - Gemini 모델 호출 및 폴백 관리 모듈
//
// 왜 분리했는가?
// 일반 고속 추출(gemini-4-hydrogen)과 심층 분석(gemini-4-neon)의
// 모델 우선순위, 폴백 에러 처리, 토큰/소요시간 계측을 한곳에서 관리하여
// 모델 전환과 하네스 분석을 쉽게 하기 위함
// ================================================================

import { GoogleGenAI } from '@google/genai';

export const DEFAULT_GENERAL_MODELS = [
  'gemini-4-hydrogen',
  'gemini-3.8-flash',
  'gemini-3.5-flash-lite',
];

export const DEFAULT_DEEP_MODELS = [
  'gemini-4-neon',
  'gemini-4-hydrogen',
  'gemini-3.1-pro-preview',
  'gemini-2.5-pro',
];

export interface GeminiCallResult {
  response: any;
  text: string;
  usedModel: string;
  elapsedMs: number;
}

function buildModelChain(preferred: string | undefined, defaults: string[]): string[] {
  const list: string[] = [];
  if (preferred && preferred.trim()) {
    list.push(preferred.trim());
  }
  for (const m of defaults) {
    if (!list.includes(m)) list.push(m);
  }
  return list;
}

function isModelUnavailableError(msg: string): boolean {
  const lower = msg.toLowerCase();
  return (
    lower.includes('404') ||
    lower.includes('not found') ||
    lower.includes('not_found') ||
    lower.includes('unsupported') ||
    lower.includes('400') ||
    lower.includes('invalid argument')
  );
}

async function callWithFallback(
  ai: GoogleGenAI,
  contents: any[],
  models: string[],
  tag: string
): Promise<GeminiCallResult> {
  let lastErr: any = null;

  for (const model of models) {
    const t0 = Date.now();
    try {
      console.log(`[${tag}] ${model} 모델 호출 중...`);
      const response = await ai.models.generateContent({
        model,
        contents,
      });
      const elapsedMs = Date.now() - t0;
      const usage = (response as any)?.usageMetadata;
      const usageStr = usage
        ? ` (in:${usage.promptTokenCount ?? '?'} / out:${usage.candidatesTokenCount ?? '?'})`
        : '';
      console.log(`[${tag}] ${model} 성공 (${elapsedMs}ms)${usageStr}`);
      return {
        response,
        text: response.text || '',
        usedModel: model,
        elapsedMs,
      };
    } catch (err: any) {
      lastErr = err;
      const msg = err?.message || String(err);
      console.warn(`[${tag}] ${model} 호출 실패:`, msg);
      if (isModelUnavailableError(msg)) {
        console.warn(`[${tag}] ${model} 접근 불가 → 다음 폴백 모델 시도`);
        continue;
      }
      throw err;
    }
  }

  throw lastErr || new Error(`[${tag}] 사용 가능한 Gemini 모델이 없습니다.`);
}

/**
 * 일반 문제 추출용 모델 호출 (기본: gemini-4-hydrogen)
 */
export async function callGeminiGeneral(
  ai: GoogleGenAI,
  contents: any[],
  preferredModel?: string
): Promise<GeminiCallResult> {
  const models = buildModelChain(preferredModel, DEFAULT_GENERAL_MODELS);
  return callWithFallback(ai, contents, models, 'Gemini General');
}

/**
 * 심층 분석용 모델 호출 (기본: gemini-4-neon)
 * 용도: 상위 교재 구조(Blueprint), 단 레이아웃 정밀 분석, 공통 보기 검증, 이상치 재분석, 빠른정답, 누락 복구
 */
export async function callGeminiDeep(
  ai: GoogleGenAI,
  contents: any[],
  preferredModel?: string
): Promise<GeminiCallResult> {
  const models = buildModelChain(preferredModel, DEFAULT_DEEP_MODELS);
  return callWithFallback(ai, contents, models, 'Gemini Deep');
}

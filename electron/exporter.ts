// ================================================================
// exporter.ts - 오답노트를 PDF 파일로 내보내기
//
// 핵심 개선 사항:
// 1. 그래프·도형·세로 긴 문제 동적 확대 (고정 55% → 종횡비 기반 최대 76~82% 확장)
// 2. 이어지는 문제의 공통 보기(sharedContextImagePath) 상단 자동 결합 렌더링
//    (같은 페이지 앞 셀에 이미 동일 공통 보기가 출력된 경우 중복 방지 안내 표시)
// 3. 빠른정답 텍스트(answerText) 답안지 생성 지원 보완
// ================================================================

import PDFDocument from 'pdfkit';
import sharp from 'sharp';
import * as fs from 'fs';
import * as path from 'path';
import { Question, ExportOptions, AppSettings } from './types.js';
import { getAppSettings } from './database.js';

// 색상 상수
const COLOR_BLACK = '#000000';
const COLOR_GRAY = '#64748b';
const COLOR_LIGHT_GRAY = '#cbd5e1';
const COLOR_SHARED_BG = '#f1f5f9';
const COLOR_SHARED_TEXT = '#334155';
const COLOR_QUESTION_NUMBER = '#e74c3c';

interface ImageDimensions {
  width: number;
  height: number;
  aspectRatio: number; // height / width
}

/**
 * 출력할 문제·공통보기 이미지들의 실제 픽셀 크기를 사전에 일괄 측정
 * 왜? PDFKit 렌더링은 동기 함수이므로, 그래프/세로 긴 문제의 정확한 종횡비를
 * 미리 계산해 셀 높이 배분을 동적으로 최적화하기 위함
 */
async function preloadImageDimensions(
  questions: Question[],
  isAnswerSheet: boolean
): Promise<Map<string, ImageDimensions>> {
  const dimMap = new Map<string, ImageDimensions>();
  const pathsToMeasure = new Set<string>();

  for (const q of questions) {
    const mainPath = isAnswerSheet ? (q.answerImagePath || q.imagePath) : q.imagePath;
    if (mainPath && fs.existsSync(mainPath)) pathsToMeasure.add(mainPath);
    if (!isAnswerSheet && q.sharedContextImagePath && fs.existsSync(q.sharedContextImagePath)) {
      pathsToMeasure.add(q.sharedContextImagePath);
    }
  }

  await Promise.all(
    Array.from(pathsToMeasure).map(async (p) => {
      try {
        const meta = await sharp(p).metadata();
        if (meta.width && meta.height) {
          dimMap.set(p, {
            width: meta.width,
            height: meta.height,
            aspectRatio: meta.height / meta.width,
          });
        }
      } catch {
        /* 측정 실패 시 기본 비율로 처리 */
      }
    })
  );

  return dimMap;
}

/**
 * 오답노트 PDF 생성
 */
export async function generatePdf(
  questions: Question[],
  studentName: string,
  workbookName: string,
  outputPath: string,
  isAnswerSheet: boolean = false,
  questionsPerPageOverride?: number
): Promise<void> {
  const settings = getAppSettings();
  const dimMap = await preloadImageDimensions(questions, isAnswerSheet);

  return new Promise((resolve, reject) => {
    try {
      const marginPt = 15 * 2.83465; // 고정 15mm

      const doc = new PDFDocument({
        size: settings.paperSize,
        margins: { top: marginPt, bottom: marginPt, left: marginPt, right: marginPt },
        info: {
          Title: `${workbookName}_${studentName}${isAnswerSheet ? '_답안지' : ''}`,
          Author: 'ODAPNOTE 전과목 개인별 학습 솔루션',
        },
      });

      const stream = fs.createWriteStream(outputPath);
      doc.pipe(stream);

      const fontPath = getFontPath();
      if (fontPath) {
        doc.registerFont('Korean', fontPath);
        doc.font('Korean');
      }

      const questionsPerPage = questionsPerPageOverride || settings.questionsPerPage || 4;
      const totalPages = Math.ceil(questions.length / questionsPerPage);

      for (let pageIdx = 0; pageIdx < totalPages; pageIdx++) {
        if (pageIdx > 0) doc.addPage();

        const pageQuestions = questions.slice(
          pageIdx * questionsPerPage,
          (pageIdx + 1) * questionsPerPage
        );

        drawHeader(doc, studentName, workbookName, isAnswerSheet, marginPt, settings.academyLogoPath);
        drawQuestionGrid(doc, pageQuestions, isAnswerSheet, settings, dimMap, questionsPerPageOverride);
      }

      doc.end();
      stream.on('finish', resolve);
      stream.on('error', reject);
    } catch (error) {
      reject(error);
    }
  });
}

/**
 * 헤더 영역 그리기
 */
function drawHeader(
  doc: PDFKit.PDFDocument,
  studentName: string,
  workbookName: string,
  isAnswerSheet: boolean,
  marginPt: number,
  academyLogoPath?: string
): void {
  const headerHeight = 50;
  const contentWidth = doc.page.width - marginPt * 2;

  doc.rect(marginPt, marginPt, contentWidth, headerHeight).stroke(COLOR_BLACK);

  doc
    .fontSize(12)
    .fillColor(COLOR_BLACK)
    .text(`이름 :  ${studentName}`, marginPt + 10, marginPt + 8, {
      width: contentWidth - 20,
    });

  const subtitle = isAnswerSheet ? '[답안지]' : '';
  doc.fontSize(12).text(`교재 :  ${workbookName} ${subtitle}`, marginPt + 10, marginPt + 28, {
    width: contentWidth - 20,
  });

  if (academyLogoPath && fs.existsSync(academyLogoPath)) {
    try {
      const logoMaxWidth = 250;
      const logoMaxHeight = 44;

      doc.image(academyLogoPath, marginPt + contentWidth - logoMaxWidth - 3, marginPt + 3, {
        fit: [logoMaxWidth, logoMaxHeight],
        align: 'right',
        valign: 'center',
      });
    } catch (e) {
      console.error('[Exporter] 로고 이미지 렌더링 실패:', e);
    }
  }
}

/**
 * 문제 특성에 따른 동적 최대 높이 비율 계산
 * 왜 필요? 기존 55% 고정 시 세로로 긴 그래프/표 문제(종횡비 > 0.72)가
 * 가로폭 40~60% 수준으로 과도하게 축소되어 글씨와 그래프 눈금이 흐려지는 문제를 해결
 */
function resolveImageHeightRatio(
  q: Question,
  dims: ImageDimensions | undefined,
  isAnswerSheet: boolean,
  autoEnlargeGraph: boolean
): number {
  if (isAnswerSheet) return 0.88;
  if (!autoEnlargeGraph) return 0.58;

  const ratio = dims?.aspectRatio ?? 0.5;
  // 초고세로 복합 그래프/빈칸 문제 (예: 마플 1799번 ratio=1.82)
  if (ratio > 1.25) return 0.82;
  // 일반 그래프·도형·표·긴 지문 문제
  if (q.hasGraph || ratio > 0.68) return 0.76;
  // 기본 텍스트 문제 (풀이 여백 42% 넉넉히 확보)
  return 0.58;
}

/**
 * 2×2 (또는 1×2, 2×3) 그리드 배치
 */
function drawQuestionGrid(
  doc: PDFKit.PDFDocument,
  questions: Question[],
  isAnswerSheet: boolean,
  settings: AppSettings,
  dimMap: Map<string, ImageDimensions>,
  questionsPerPageOverride?: number
): void {
  const marginPt = 15 * 2.83465;
  const headerHeight = 50;
  const gridTop = marginPt + headerHeight;
  const contentWidth = doc.page.width - marginPt * 2;
  const contentHeight = doc.page.height - marginPt * 2 - headerHeight;

  const questionsPerPage = questionsPerPageOverride || settings.questionsPerPage || 4;
  const autoEnlargeGraph = settings.autoEnlargeGraphQuestions !== false;

  let cols = 2;
  let rows = 2;
  if (questionsPerPage === 2) {
    cols = 1;
    rows = 2;
  } else if (questionsPerPage === 6) {
    cols = 2;
    rows = 3;
  }

  const cellWidth = contentWidth / cols;
  const cellHeight = contentHeight / rows;
  const cellPadding = 6;

  // 같은 페이지 내에서 이미 출력한 공통 보기 그룹 추적 (중복 공간 낭비 방지)
  const renderedSharedGroups = new Set<string>();

  for (let i = 0; i < questions.length && i < questionsPerPage; i++) {
    const q = questions[i];
    const col = i % cols;
    const row = Math.floor(i / cols);
    const cellX = marginPt + col * cellWidth;
    const cellY = gridTop + row * cellHeight;

    // 셀 테두리
    doc.rect(cellX, cellY, cellWidth, cellHeight).stroke(COLOR_BLACK);

    let cursorY = cellY + cellPadding;
    const imgAreaWidth = cellWidth - cellPadding * 2;

    const imagePath = isAnswerSheet ? (q.answerImagePath || q.imagePath) : q.imagePath;
    const mainDims = imagePath ? dimMap.get(imagePath) : undefined;

    if (isAnswerSheet && q.answerText) {
      doc.fillColor(COLOR_QUESTION_NUMBER).fontSize(13).text(`${q.number}`, cellX + cellPadding, cursorY + 8, {
        continued: true,
      });
      doc.fillColor(COLOR_BLACK).fontSize(13).text(`   ${q.answerText}`, { width: imgAreaWidth - 30 });
      continue;
    }

    // [신규] 이어지는 문제의 공통 보기(sharedContextImagePath) 자동 상단 결합
    const hasSharedFile =
      !isAnswerSheet &&
      Boolean(q.sharedContextImagePath) &&
      fs.existsSync(q.sharedContextImagePath!);

    if (hasSharedFile && q.sharedContextImagePath) {
      const groupKey = q.sharedGroupId || q.sharedContextImagePath;
      const alreadyShownOnPage = renderedSharedGroups.has(groupKey);
      const rawLabel = (q.sharedContextLabel || '공통 보기').trim();
      const displayLabel = rawLabel.startsWith('[') ? rawLabel : `[${rawLabel}]`;

      if (alreadyShownOnPage) {
        // 같은 페이지 앞 셀에 이미 출력된 경우 깔끔한 참조 배지만 표시하여 본 문제 공간을 최대화
        const badgeH = 15;
        doc.save();
        doc.roundedRect(cellX + cellPadding, cursorY, imgAreaWidth, badgeH, 3).fill(COLOR_SHARED_BG);
        doc
          .fillColor(COLOR_SHARED_TEXT)
          .fontSize(7.5)
          .text(`※ 앞 문제의 ${displayLabel} 참조`, cellX + cellPadding + 6, cursorY + 3, {
            width: imgAreaWidth - 12,
          });
        doc.restore();
        cursorY += badgeH + 4;
      } else {
        renderedSharedGroups.add(groupKey);

        // 공통 보기 + 본 문제를 비율대로 한 셀 안에 함께 배치 (최대 셀 높이 80% 활용)
        const totalAvailH = (cellHeight - cellPadding * 2) * 0.80;
        const badgeH = 13;
        const gapH = 6;
        const combinedImgBudget = Math.max(40, totalAvailH - badgeH - gapH);

        const ctxDims = dimMap.get(q.sharedContextImagePath);
        const ctxNaturalH = ctxDims ? imgAreaWidth * ctxDims.aspectRatio : combinedImgBudget * 0.42;
        const mainNaturalH = mainDims ? imgAreaWidth * mainDims.aspectRatio : combinedImgBudget * 0.58;
        const totalNatural = ctxNaturalH + mainNaturalH;

        let ctxAllocH = ctxNaturalH;
        let mainAllocH = mainNaturalH;
        if (totalNatural > combinedImgBudget) {
          const scale = combinedImgBudget / totalNatural;
          ctxAllocH = Math.max(combinedImgBudget * 0.28, ctxNaturalH * scale);
          mainAllocH = Math.max(combinedImgBudget * 0.35, combinedImgBudget - ctxAllocH);
        }

        // 1) 공통 보기 라벨 헤더
        doc.save();
        doc.roundedRect(cellX + cellPadding, cursorY, imgAreaWidth, badgeH, 2).fill(COLOR_SHARED_BG);
        doc
          .fillColor(COLOR_SHARED_TEXT)
          .fontSize(7)
          .text(displayLabel, cellX + cellPadding + 5, cursorY + 2.5, {
            width: imgAreaWidth - 10,
          });
        doc.restore();
        cursorY += badgeH + 2;

        // 2) 공통 보기 이미지 렌더링
        let renderedCtxH = ctxAllocH;
        try {
          if (ctxDims) {
            const fitScale = Math.min(imgAreaWidth / ctxDims.width, ctxAllocH / ctxDims.height);
            renderedCtxH = ctxDims.height * fitScale;
          }
          doc.image(q.sharedContextImagePath, cellX + cellPadding, cursorY, {
            fit: [imgAreaWidth, ctxAllocH],
          });
        } catch (err) {
          console.error('[Exporter] 공통 보기 이미지 렌더링 실패:', err);
        }
        cursorY += renderedCtxH + 3;

        // 3) 점선 구분선
        doc.save();
        doc
          .moveTo(cellX + cellPadding, cursorY)
          .lineTo(cellX + cellPadding + imgAreaWidth, cursorY)
          .dash(2, { space: 2 })
          .strokeColor(COLOR_LIGHT_GRAY)
          .lineWidth(0.6)
          .stroke();
        doc.restore();
        cursorY += 3;

        // 4) 본 문제 이미지 렌더링
        if (imagePath && fs.existsSync(imagePath)) {
          try {
            const remainingH = Math.max(30, cellY + cellHeight - cellPadding - cursorY);
            const finalMainH = Math.min(mainAllocH, remainingH * 0.92);
            doc.image(imagePath, cellX + cellPadding, cursorY, {
              fit: [imgAreaWidth, finalMainH],
            });
          } catch (imgErr) {
            doc
              .fillColor(COLOR_GRAY)
              .fontSize(8)
              .text(`[이미지 로드 실패: 문제 ${q.number}]`, cellX + cellPadding, cursorY);
          }
        }
        continue;
      }
    }

    // 일반 / 그래프 / 참조 배지 후 본 문제 렌더링
    const heightRatio = resolveImageHeightRatio(q, mainDims, isAnswerSheet, autoEnlargeGraph);
    const maxBottomY = cellY + cellHeight * heightRatio;
    const imgAreaHeight = Math.max(40, maxBottomY - cursorY);

    if (imagePath && fs.existsSync(imagePath)) {
      try {
        doc.image(imagePath, cellX + cellPadding, cursorY, {
          fit: [imgAreaWidth, imgAreaHeight],
        });
      } catch {
        doc
          .fillColor(COLOR_GRAY)
          .fontSize(8)
          .text(`[이미지 로드 실패: 문제 ${q.number}]`, cellX + cellPadding, cursorY);
      }
    } else {
      doc.fillColor(COLOR_QUESTION_NUMBER).fontSize(12).text(`${q.number}`, cellX + cellPadding, cursorY, {
        continued: true,
      });
      doc.fillColor(COLOR_BLACK).fontSize(9).text(`  ${q.textContent || ''}`, {
        width: imgAreaWidth - 30,
      });
    }
  }
}

/**
 * 시스템에서 한글 폰트 경로 찾기
 */
function getFontPath(): string | null {
  const candidates = [
    'C:\\Windows\\Fonts\\malgun.ttf',
    'C:\\Windows\\Fonts\\NanumGothic.ttf',
    'C:\\Windows\\Fonts\\gulim.ttc',
  ];

  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

/**
 * 오답노트 + 답안지를 한번에 생성
 */
export async function generateOdapNoteFiles(
  questions: Question[],
  studentName: string,
  workbookName: string,
  outputDir: string,
  options: ExportOptions
): Promise<{ notePath: string; answerPath: string | null }> {
  if (!fs.existsSync(outputDir)) {
    fs.mkdirSync(outputDir, { recursive: true });
  }

  const baseName = options.suffix
    ? `${workbookName}_${studentName}_${options.suffix}`
    : `${workbookName}_${studentName}`;

  const notePath = path.join(outputDir, `${baseName}.pdf`);
  await generatePdf(questions, studentName, workbookName, notePath, false, options.questionsPerPage);

  let answerPath: string | null = null;
  if (options.includeAnswers) {
    const hasAnswers = questions.some(q => q.answerImagePath || q.answerText);
    if (hasAnswers) {
      answerPath = path.join(outputDir, `${baseName}_답안지.pdf`);
      await generatePdf(questions, studentName, workbookName, answerPath, true, options.questionsPerPage);
    }
  }

  return { notePath, answerPath };
}

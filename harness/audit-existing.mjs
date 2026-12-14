/**
 * harness/audit-existing.mjs
 *
 * 왜 필요한가?
 * 기존 분석 결과(체크/, 문제집이미지/)의 JSON과 크롭 PNG를 전수 감사하여
 * 6대 결함(가짜 3단 폭 붕괴, y+h>1.0, 박스 겹침, Y역전, 누락 갭, 테두리 잉크 잘림)을
 * 정량 리포트(audit_report.json)와 시각 검수용 시트(contact_sheet.png)로 자동 생성합니다.
 * 원본 데이터는 절대 수정하지 않고 harness/runs/에만 결과를 저장합니다.
 */

import fs from 'fs';
import path from 'path';
import sharp from 'sharp';

sharp.cache(false);

const args = process.argv.slice(2);
const dirArgIdx = args.indexOf('--dir');
const targetDirs = dirArgIdx >= 0 && args[dirArgIdx + 1]
  ? [args[dirArgIdx + 1]]
  : ['체크', '문제집이미지'].filter(d => fs.existsSync(path.join(process.cwd(), d)));

function parseNumberCore(raw) {
  const cleaned = String(raw || '').replace(/^(P\d+[_ \-])+/i, '').replace(/번$/, '').trim();
  const isRange = cleaned.includes('~');
  const m = cleaned.match(/^(.*?)(\d+)$/);
  if (!m) return { cleaned, prefix: null, num: null, isRange };
  return { cleaned, prefix: m[1], num: parseInt(m[2], 10), isRange };
}

/**
 * 크롭 PNG의 4면 테두리(3px 이내) 잉크 접촉량 및 해상도·종횡비를 측정
 */
async function inspectImageMetrics(imagePath) {
  const { data, info } = await sharp(imagePath).greyscale().raw().toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = info;
  const DARK = 200;
  const EDGE = 3;
  let topDark = 0, botDark = 0, leftDark = 0, rightDark = 0;

  for (let y = 0; y < Math.min(EDGE, h); y++) {
    for (let x = 0; x < w; x++) if (data[y * w + x] < DARK) topDark++;
  }
  for (let y = Math.max(0, h - EDGE); y < h; y++) {
    for (let x = 0; x < w; x++) if (data[y * w + x] < DARK) botDark++;
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < Math.min(EDGE, w); x++) if (data[y * w + x] < DARK) leftDark++;
    for (let x = Math.max(0, w - EDGE); x < w; x++) if (data[y * w + x] < DARK) rightDark++;
  }

  const edges = [];
  if (topDark > 15) edges.push(`T(${topDark})`);
  if (botDark > 15) edges.push(`B(${botDark})`);
  if (leftDark > 15) edges.push(`L(${leftDark})`);
  if (rightDark > 15) edges.push(`R(${rightDark})`);

  return {
    width: w,
    height: h,
    aspectRatio: Number((h / Math.max(1, w)).toFixed(2)),
    edges,
    clipScore: topDark + botDark + leftDark + rightDark,
    isLowRes: w < 600 || h < 120,
    isTallGraphLike: h / Math.max(1, w) > 0.72,
  };
}

/**
 * 결함 의심 PNG들을 한눈에 육안 검수할 수 있는 격자 컨택트 시트 생성
 */
async function buildContactSheet(samples, outputPath) {
  if (samples.length === 0) return false;
  const cols = 3;
  const tileW = 420;
  const tileH = 300;
  const headerH = 32;
  const pad = 10;
  const rows = Math.ceil(samples.length / cols);
  const sheetW = cols * (tileW + pad) + pad;
  const sheetH = rows * (tileH + headerH + pad) + pad;

  const composites = [];
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = pad + col * (tileW + pad);
    const y = pad + row * (tileH + headerH + pad);

    const safeLabel = `${s.workbook.slice(0, 14)} | ${s.number} [${s.edges.join(',')}]`
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');

    const labelSvg = Buffer.from(
      `<svg width="${tileW}" height="${headerH}">
        <rect width="100%" height="100%" fill="#1e293b"/>
        <text x="8" y="21" font-family="Malgun Gothic, sans-serif" font-size="13" fill="#f8fafc">${safeLabel}</text>
      </svg>`
    );

    const thumbBuf = await sharp(s.imagePath)
      .resize({ width: tileW - 8, height: tileH - 8, fit: 'inside', background: { r: 255, g: 255, b: 255, alpha: 1 } })
      .extend({ top: 4, bottom: 4, left: 4, right: 4, background: { r: 241, g: 245, b: 249, alpha: 1 } })
      .png()
      .toBuffer();

    composites.push({ input: labelSvg, left: x, top: y });
    composites.push({ input: thumbBuf, left: x, top: y + headerH });
  }

  await sharp({
    create: { width: sheetW, height: sheetH, channels: 4, background: { r: 226, g: 232, b: 240, alpha: 1 } }
  })
    .composite(composites)
    .png()
    .toFile(outputPath);

  return true;
}

async function auditDirectory(dirRelPath) {
  const fullDir = path.isAbsolute(dirRelPath) ? dirRelPath : path.join(process.cwd(), dirRelPath);
  const wbMap = new Map();
  const wbJsonPath = path.join(fullDir, 'workbooks.json');
  if (fs.existsSync(wbJsonPath)) {
    try {
      const list = JSON.parse(fs.readFileSync(wbJsonPath, 'utf8'));
      for (const w of list) wbMap.set(w.id, w);
    } catch { /* 무시 */ }
  }

  const files = fs.readdirSync(fullDir).filter(f => f.startsWith('questions_') && f.endsWith('.json')).sort();
  const workbooksReport = [];
  const clippedPool = [];

  for (const f of files) {
    let qs;
    try {
      qs = JSON.parse(fs.readFileSync(path.join(fullDir, f), 'utf8'));
    } catch { continue; }
    if (!Array.isArray(qs)) continue;

    const wbId = qs[0]?.workbookId || f.replace(/^questions_/, '').replace(/\.json$/, '');
    const wbInfo = wbMap.get(wbId);
    const wbName = wbInfo?.name || (qs[0]?.imagePath ? path.basename(path.dirname(qs[0].imagePath)) : wbId);

    const byPage = new Map();
    const byPrefix = new Map();
    const seenKey = new Map();
    let duplicates = 0, rangeEntries = 0, doublePrefix = 0;

    for (const q of qs) {
      const p = q.page || 0;
      if (!byPage.has(p)) byPage.set(p, []);
      byPage.get(p).push(q);

      if (q.imagePath && /P\d+_P\d+_/i.test(path.basename(q.imagePath))) doublePrefix++;
      const parsed = parseNumberCore(q.number);
      if (parsed.isRange) rangeEntries++;
      if (parsed.num !== null) {
        const key = `${parsed.prefix}#${parsed.num}`;
        if (seenKey.has(key)) duplicates++;
        else seenKey.set(key, p);
        if (!byPrefix.has(parsed.prefix)) byPrefix.set(parsed.prefix, []);
        byPrefix.get(parsed.prefix).push({ num: parsed.num, page: p });
      }
    }

    const gaps = [];
    let missingCount = 0;
    for (const [prefix, arr] of byPrefix.entries()) {
      arr.sort((a, b) => a.num - b.num);
      const uniq = arr.filter((v, idx) => idx === 0 || v.num !== arr[idx - 1].num);
      for (let i = 0; i < uniq.length - 1; i++) {
        const diff = uniq[i + 1].num - uniq[i].num;
        if (diff > 1 && diff <= 35) {
          missingCount += diff - 1;
          gaps.push(`${prefix}${uniq[i].num}(p.${uniq[i].page})->${prefix}${uniq[i + 1].num}(p.${uniq[i + 1].page})[-${diff - 1}]`);
        }
      }
    }

    let fake3ColPages = 0, narrowWidth = 0, heightOverOne = 0, overlapCount = 0, yInversionCount = 0, tallGraphCount = 0, zeroBbox = 0;
    for (const [, list] of byPage.entries()) {
      const valid = list.filter(q => q.bbox && q.bbox.width > 0 && q.bbox.height > 0);
      zeroBbox += list.length - valid.length;
      if (valid.length === 0) continue;

      const distinctX = [...new Set(valid.map(q => q.bbox.x.toFixed(3)))];
      if (distinctX.length >= 3) fake3ColPages++;

      for (const q of valid) {
        const b = q.bbox;
        if (b.width < 0.28) narrowWidth++;
        if (b.y + b.height > 1.02) heightOverOne++;
        if ((b.height * 1.414) / Math.max(0.01, b.width) > 0.72) tallGraphCount++;
      }

      const cols = new Map();
      for (const q of valid) {
        const xKey = q.bbox.x.toFixed(2);
        if (!cols.has(xKey)) cols.set(xKey, []);
        cols.get(xKey).push(q);
      }
      for (const colQs of cols.values()) {
        for (let i = 0; i < colQs.length; i++) {
          for (let j = i + 1; j < colQs.length; j++) {
            const a = colQs[i].bbox, b = colQs[j].bbox;
            const xo = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
            const yo = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
            const minA = Math.min(a.width * a.height, b.width * b.height);
            if (minA > 0 && (xo * yo) / minA > 0.15) overlapCount++;

            const p1 = parseNumberCore(colQs[i].number);
            const p2 = parseNumberCore(colQs[j].number);
            if (p1.num !== null && p2.num !== null && p1.prefix === p2.prefix && p1.num !== p2.num) {
              if ((p1.num < p2.num && a.y > b.y + 0.03) || (p2.num < p1.num && b.y > a.y + 0.03)) {
                yInversionCount++;
              }
            }
          }
        }
      }
    }

    // 로컬 PNG 존재 시 최대 40개 샘플 픽셀 검사
    const existingImgs = qs.filter(q => q.imagePath && fs.existsSync(q.imagePath));
    let sampledPngs = 0, edgeClipped = 0;
    if (existingImgs.length > 0) {
      const step = Math.max(1, Math.floor(existingImgs.length / 40));
      const sampled = existingImgs.filter((_, idx) => idx % step === 0).slice(0, 40);
      sampledPngs = sampled.length;
      for (const q of sampled) {
        try {
          const m = await inspectImageMetrics(q.imagePath);
          if (m.edges.length > 0) {
            edgeClipped++;
            clippedPool.push({ workbook: wbName, number: q.number, page: q.page, imagePath: q.imagePath, ...m });
          }
        } catch { /* 무시 */ }
      }
    }

    // 품질 점수 산출 (100점 만점 감점제)
    let score = 100;
    score -= Math.min(25, missingCount * 1.5);
    score -= Math.min(25, fake3ColPages * 4 + Math.ceil(narrowWidth / 10));
    score -= Math.min(20, overlapCount * 3 + yInversionCount * 2 + heightOverOne * 3);
    score -= Math.min(15, rangeEntries * 2 + (doublePrefix > 0 ? 5 : 0));
    if (sampledPngs > 0) score -= Math.min(15, Math.round((edgeClipped / sampledPngs) * 25));
    score = Math.max(0, Math.round(score));

    workbooksReport.push({
      file: f,
      workbookName: wbName,
      totalQuestions: qs.length,
      qualityScore: score,
      missingCount,
      sampleGaps: gaps.slice(0, 10),
      duplicates,
      rangeEntries,
      doublePrefix,
      zeroBbox,
      fake3ColPages,
      narrowWidth,
      heightOverOne,
      overlapCount,
      yInversionCount,
      tallGraphCount,
      sampledPngs,
      edgeClipped,
    });
  }

  return { dir: dirRelPath, workbooks: workbooksReport, clippedPool };
}

async function main() {
  const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const outDir = path.join(process.cwd(), 'harness', 'runs', `audit_${ts}`);
  fs.mkdirSync(outDir, { recursive: true });

  const results = [];
  const allClipped = [];
  for (const dir of targetDirs) {
    const res = await auditDirectory(dir);
    results.push({ dir: res.dir, workbooks: res.workbooks });
    allClipped.push(...res.clippedPool);
  }

  allClipped.sort((a, b) => b.clipScore - a.clipScore);
  const topClipped = allClipped.slice(0, 12);
  const contactSheetPath = path.join(outDir, 'contact_sheet.png');
  const hasContactSheet = await buildContactSheet(topClipped, contactSheetPath);

  const summary = {
    generatedAt: new Date().toISOString(),
    auditedDirs: targetDirs,
    totalWorkbooks: results.reduce((s, r) => s + r.workbooks.length, 0),
    totalQuestions: results.reduce((s, r) => s + r.workbooks.reduce((a, w) => a + w.totalQuestions, 0), 0),
    totalMissing: results.reduce((s, r) => s + r.workbooks.reduce((a, w) => a + w.missingCount, 0), 0),
    totalFake3ColPages: results.reduce((s, r) => s + r.workbooks.reduce((a, w) => a + w.fake3ColPages, 0), 0),
    totalNarrowWidth: results.reduce((s, r) => s + r.workbooks.reduce((a, w) => a + w.narrowWidth, 0), 0),
    totalHeightOverOne: results.reduce((s, r) => s + r.workbooks.reduce((a, w) => a + w.heightOverOne, 0), 0),
    totalOverlaps: results.reduce((s, r) => s + r.workbooks.reduce((a, w) => a + w.overlapCount, 0), 0),
    totalYInversions: results.reduce((s, r) => s + r.workbooks.reduce((a, w) => a + w.yInversionCount, 0), 0),
    totalTallGraphRisk: results.reduce((s, r) => s + r.workbooks.reduce((a, w) => a + w.tallGraphCount, 0), 0),
    contactSheetPath: hasContactSheet ? contactSheetPath : null,
    results,
  };

  const reportPath = path.join(outDir, 'audit_report.json');
  fs.writeFileSync(reportPath, JSON.stringify(summary, null, 2), 'utf8');

  console.log('====================================================');
  console.log('[OdapNote Harness Audit 완료]');
  console.log(`리포트: ${reportPath}`);
  if (hasContactSheet) console.log(`검수 시트: ${contactSheetPath}`);
  console.log(`대상 교재: ${summary.totalWorkbooks}권 | 총 문항: ${summary.totalQuestions}개`);
  console.log(`누락 추정: ${summary.totalMissing}문항 | 가짜3단: ${summary.totalFake3ColPages}쪽 | 폭붕괴: ${summary.totalNarrowWidth}문항`);
  console.log(`y+h>1.0: ${summary.totalHeightOverOne}건 | 겹침: ${summary.totalOverlaps}건 | Y역전: ${summary.totalYInversions}건 | 그래프축소위험: ${summary.totalTallGraphRisk}문항`);
  console.log('====================================================');
}

main().catch((err) => {
  console.error('[Harness Audit 실패]', err);
  process.exit(1);
});

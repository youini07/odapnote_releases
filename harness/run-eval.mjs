/**
 * harness/run-eval.mjs
 *
 * 왜 필요한가?
 * Electron GUI를 띄우지 않고 격리된 harness/runs/eval_<timestamp>/ 디렉토리에서
 * (1) --offline: 기하학 보정(box_2d, 소수점 오타 3단 방지, y+h>1 교정, 잉크 확장),
 *     그래프 자동 확대 + 공통 보기 결합 PDF 출력, 공유 폴더 송수신을 회귀 검증
 * (2) --live: 지정 PDF 샘플 페이지에 대해 실제 Gemini 4 Hydrogen / Neon 분석 파이프라인 실행
 *     후 report.json + contact_sheet.png + sample_odapnote.pdf 생성
 */

import fs from 'fs';
import path from 'path';
import sharp from 'sharp';

sharp.cache(false);

const args = process.argv.slice(2);
const isLive = args.includes('--live');
const pdfIdx = args.indexOf('--pdf');
const pagesIdx = args.indexOf('--pages');

const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const runDir = path.join(process.cwd(), 'harness', 'runs', `eval_${ts}`);
const sandboxDataDir = path.join(runDir, 'sandbox_data');
const sandboxSharedDir = path.join(runDir, 'sandbox_shared');
fs.mkdirSync(sandboxDataDir, { recursive: true });
fs.mkdirSync(sandboxSharedDir, { recursive: true });

// 중요: 실제 사용자 앱 데이터를 절대 건드리지 않도록 환경변수로 완전 격리
process.env.ODAPNOTE_DATA_DIR = sandboxDataDir;

function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
}

async function runOfflineRegressionSuite() {
  const checks = [];
  const geom = await import('../dist-electron/pdfGeometry.js');
  const exporter = await import('../dist-electron/exporter.js');
  const database = await import('../dist-electron/database.js');
  const sharedFolder = await import('../dist-electron/sharedFolder.js');

  // 1) box_2d(0~1000) 파싱 및 y+height>1.02 자동 교정 테스트
  const b1 = geom.parseRawBbox({ box_2d: [120, 50, 340, 480] });
  assert(b1 && Math.abs(b1.x - 0.05) < 0.001 && Math.abs(b1.y - 0.12) < 0.001 && Math.abs(b1.width - 0.43) < 0.001 && Math.abs(b1.height - 0.22) < 0.001, 'box_2d 변환 정확도');

  // AI가 height 자리에 ymax(0.77)를 잘못 넣은 쎈 3-1 p.20 실제 사례 재현
  const b2 = geom.parseRawBbox({ bbox: { x: 0.51, y: 0.329, width: 0.44, height: 0.77 } });
  assert(b2 && b2.y + b2.height <= 0.80 && Math.abs(b2.height - (0.77 - 0.329)) < 0.01, `y+height>1.0 교정 실패: ${JSON.stringify(b2)}`);
  checks.push({ name: 'box_2d 파싱 & y+height>1.0 자동 교정', status: 'PASS' });

  // 2) 소수점 10배 오타(0.081 -> 0.81)로 인한 가짜 3단 붕괴 방어 테스트 (자이스토리 p.88 실제 사례)
  const rawZaiP88 = [
    { number: 'C152', bbox: { x: 0.81, y: 0.058, width: 0.18, height: 0.069 } },
    { number: 'C153', bbox: { x: 0.081, y: 0.313, width: 0.39, height: 0.134 } },
    { number: 'C154', bbox: { x: 0.081, y: 0.630, width: 0.39, height: 0.130 } },
    { number: 'C155', bbox: { x: 0.513, y: 0.058, width: 0.41, height: 0.113 } },
    { number: 'C156', bbox: { x: 0.513, y: 0.297, width: 0.41, height: 0.523 } },
  ];
  const prevLayout = { columns: [{ left: 0.06, right: 0.48 }, { left: 0.50, right: 0.94 }], pageNumber: 87 };
  const normRes = geom.normalizeColumnWidths(rawZaiP88, prevLayout);
  const c152 = normRes.normalized.find(q => q.number === 'C152');
  const c155 = normRes.normalized.find(q => q.number === 'C155');
  assert(normRes.columnLayout.columns.length === 2, `가짜 3단 방어 실패: ${normRes.columnLayout.columns.length}단 생성됨`);
  assert(c152 && c152.bbox.x < 0.12 && c152.bbox.width > 0.35, `C152 소수점 오타 복원 실패: ${JSON.stringify(c152?.bbox)}`);
  assert(c155 && c155.bbox.width > 0.38, `우측 단 C155 연쇄 폭 붕괴 방어 실패: ${JSON.stringify(c155?.bbox)}`);
  checks.push({ name: '소수점 10배 오타(0.81→0.081) 가짜 3단 붕괴 방어', status: 'PASS' });

  // 3) 이상치 감지기(박스 겹침 + Y순서 역전) 테스트 (마플 삼각함수 p.41 실제 사례)
  const overlapCase = [
    { number: 'P041_0973', bbox: { x: 0.518, y: 0.740, width: 0.46, height: 0.19 } },
    { number: 'P041_0974', bbox: { x: 0.518, y: 0.366, width: 0.46, height: 0.26 } },
    { number: 'P041_0975', bbox: { x: 0.518, y: 0.751, width: 0.46, height: 0.16 } },
  ];
  const anomalies = geom.detectPageAnomalies(overlapCase);
  assert(anomalies.hasAnomaly && anomalies.reasons.length >= 2, `겹침/Y역전 감지 실패: ${JSON.stringify(anomalies)}`);
  checks.push({ name: '박스 중복 오매핑 & Y순서 역전 이상치 감지', status: 'PASS' });

  // 4) 픽셀 잉크 경계 감지 자동 확장 테스트 (잘린 상/하단 자동 확장)
  const testPagePath = path.join(runDir, 'synthetic_page.png');
  // 1000x1000 흰 배경에 y=100..260, x=80..450 검은 박스(글자 모사) 생성
  const svg = Buffer.from(
    `<svg width="1000" height="1000">
      <rect width="1000" height="1000" fill="#ffffff"/>
      <rect x="80" y="100" width="370" height="160" fill="#111111"/>
      <line x1="500" y1="0" x2="500" y2="1000" stroke="#666666" stroke-width="2" stroke-dasharray="6,4"/>
    </svg>`
  );
  await sharp(svg).png().toFile(testPagePath);
  const grey = await geom.loadPageGreyscale(testPagePath);
  // 의도적으로 위아래가 15px 잘린 초기 박스 전달 (top=115, bottom=245)
  const expanded = geom.expandPixelBoxToWhitespace(grey, { left: 95, top: 115, width: 340, height: 130 }, { minX: 10, maxX: 492, minY: 10, maxY: 980 });
  assert(expanded.top <= 100 && expanded.top + expanded.height >= 260, `잉크 경계 상하 자동 확장 실패: ${JSON.stringify(expanded)}`);
  assert(expanded.left <= 80 && expanded.left + expanded.width >= 450 && expanded.left + expanded.width <= 492, `잉크 경계 좌우 확장/중앙선 회피 실패: ${JSON.stringify(expanded)}`);
  checks.push({ name: '픽셀 잉크 경계 감지 자동 확장 & 중앙선 회피', status: 'PASS' });

  // 5) 그래프 문제 동적 확대 + 공통 보기 상단 결합 PDF 생성 테스트
  const sharedCtxImg = path.join(runDir, 'shared_ctx.png');
  const q1Img = path.join(runDir, 'q_with_shared_1.png');
  const q2Img = path.join(runDir, 'q_with_shared_2.png');
  const graphQImg = path.join(runDir, 'q_tall_graph.png');

  await sharp(Buffer.from(`<svg width="1000" height="260"><rect width="1000" height="260" fill="#f8fafc" stroke="#334155" stroke-width="4"/><text x="30" y="140" font-size="36" fill="#0f172a">[12~13] Shared Context / Graph Box</text></svg>`)).png().toFile(sharedCtxImg);
  await sharp(Buffer.from(`<svg width="1000" height="280"><rect width="1000" height="280" fill="#ffffff" stroke="#94a3b8" stroke-width="2"/><text x="30" y="140" font-size="34" fill="#111111">12. Question 1 using shared context</text></svg>`)).png().toFile(q1Img);
  await sharp(Buffer.from(`<svg width="1000" height="280"><rect width="1000" height="280" fill="#ffffff" stroke="#94a3b8" stroke-width="2"/><text x="30" y="140" font-size="34" fill="#111111">13. Question 2 referencing same context</text></svg>`)).png().toFile(q2Img);

  // 실제 보유 중인 초고세로 그래프 이미지가 있으면 사용, 없으면 1000x1500 모사 이미지 생성
  const realGraph = path.join(process.cwd(), '문제집이미지', 'images', '2026년판+마플시너지+대수+3.수열_1arc8n', 'P079_1799.png');
  const useGraphPath = fs.existsSync(realGraph) ? realGraph : graphQImg;
  if (!fs.existsSync(realGraph)) {
    await sharp(Buffer.from(`<svg width="1000" height="1500"><rect width="1000" height="1500" fill="#ffffff" stroke="#0f172a" stroke-width="3"/><text x="40" y="100" font-size="40" fill="#111111">1799. Tall Graph Problem</text><line x1="120" y1="900" x2="880" y2="900" stroke="#111" stroke-width="4"/><line x1="200" y1="250" x2="200" y2="1000" stroke="#111" stroke-width="4"/></svg>`)).png().toFile(graphQImg);
  }

  const samplePdfPath = path.join(runDir, 'sample_odapnote.pdf');
  const testQuestions = [
    { id: 'q1', workbookId: 'wb_test', number: 'P010_0012', page: 10, type: '객관식', imagePath: q1Img, sharedContextImagePath: sharedCtxImg, sharedGroupId: 'P010_G1', sharedContextLabel: '[12~13] 공통 보기', bbox: { x: 0.05, y: 0.2, width: 0.42, height: 0.15 } },
    { id: 'q2', workbookId: 'wb_test', number: 'P010_0013', page: 10, type: '객관식', imagePath: q2Img, sharedContextImagePath: sharedCtxImg, sharedGroupId: 'P010_G1', sharedContextLabel: '[12~13] 공통 보기', bbox: { x: 0.05, y: 0.4, width: 0.42, height: 0.15 } },
    { id: 'q3', workbookId: 'wb_test', number: 'P079_1799', page: 79, type: '주관식', imagePath: useGraphPath, hasGraph: true, bbox: { x: 0.05, y: 0.1, width: 0.44, height: 0.55 } },
  ];
  await exporter.generatePdf(testQuestions, '하네스검증학생', '샘플검증교재', samplePdfPath, false, 4);
  assert(fs.existsSync(samplePdfPath) && fs.statSync(samplePdfPath).size > 5000, '샘플 오답노트 PDF 생성 실패');
  checks.push({ name: '그래프 자동 확대 & 공통 보기 상단 결합 PDF 생성', status: 'PASS', output: samplePdfPath });

  // 6) 공유 폴더 문제집 내보내기/목록/가져오기 & 오답노트 복사 통합 테스트
  const settings = database.getAppSettings();
  settings.sharedFolderPath = sandboxSharedDir;
  settings.autoShareOdapNotes = true;
  database.saveAppSettings(settings);

  const wbId = 'wb_eval_001';
  database.saveWorkbook({
    id: wbId,
    name: '하네스테스트교재',
    fileName: 'test.pdf',
    filePath: testPagePath,
    type: 'student',
    analyzedAt: new Date().toISOString(),
    totalQuestions: 2,
    status: 'completed',
    publicationYear: '2026',
    publisher: '테스트출판',
    grade: '고2',
  });
  const imgDir = database.getQuestionsImageDir(wbId);
  const copiedQ1 = path.join(imgDir, 'P010_0012.png');
  const copiedCtx = path.join(imgDir, 'P010_shared_1.png');
  fs.copyFileSync(q1Img, copiedQ1);
  fs.copyFileSync(sharedCtxImg, copiedCtx);
  database.saveQuestions(wbId, [
    { id: 'q1', workbookId: wbId, number: 'P010_0012', page: 10, type: '객관식', imagePath: copiedQ1, sharedContextImagePath: copiedCtx, sharedGroupId: 'P010_G1', hasGraph: false, bbox: { x: 0.05, y: 0.2, width: 0.42, height: 0.15 } },
  ]);

  const shareWbRes = await sharedFolder.shareWorkbookToFolder(wbId);
  assert(shareWbRes.success && shareWbRes.sharedPath && fs.existsSync(shareWbRes.sharedPath), `문제집 공유 실패: ${shareWbRes.error}`);

  const listRes = sharedFolder.listSharedWorkbooks();
  assert(listRes.success && listRes.items.length === 1, `공유 문제집 목록 조회 실패: ${JSON.stringify(listRes)}`);

  // rescanQuestionImages가 P010_0012의 bbox/sharedContextImagePath를 파괴하지 않는지 회귀 검증!
  const rescanRes = database.rescanQuestionImages(wbId);
  const afterRescan = database.getQuestions(wbId);
  assert(rescanRes.success && afterRescan.length === 1 && afterRescan[0].bbox.width > 0.4 && Boolean(afterRescan[0].sharedContextImagePath), `rescanQuestionImages 메타데이터 보존 실패: ${JSON.stringify(afterRescan)}`);

  // 공유 폴더 오답노트 PDF 복사 검증
  const shareNoteRes = sharedFolder.shareOdapNoteToFolder(samplePdfPath, null, '김하네스');
  assert(shareNoteRes.success && shareNoteRes.copiedNotePath && fs.existsSync(shareNoteRes.copiedNotePath), `오답노트 공유 실패: ${shareNoteRes.error}`);
  checks.push({ name: '공유 폴더 문제집·오답노트 송수신 & rescanQuestionImages 보존', status: 'PASS' });

  return { mode: 'offline', passed: checks.length, total: checks.length, samplePdfPath, checks };
}

async function runLivePdfEval() {
  const pdfRel = pdfIdx >= 0 && args[pdfIdx + 1] ? args[pdfIdx + 1] : '문제집/우공비Q발전 1-1 본교재.pdf';
  const pdfAbs = path.isAbsolute(pdfRel) ? pdfRel : path.join(process.cwd(), pdfRel);
  if (!fs.existsSync(pdfAbs)) throw new Error(`PDF 파일 없음: ${pdfAbs}`);

  const pageRange = pagesIdx >= 0 && args[pagesIdx + 1] ? args[pagesIdx + 1] : '9-10';
  const [startPage, endPage] = pageRange.split('-').map(n => parseInt(n, 10));

  const database = await import('../dist-electron/database.js');
  const analyzer = await import('../dist-electron/pdfAnalyzer.js');
  const exporter = await import('../dist-electron/exporter.js');

  const apiKey = process.env.GEMINI_API_KEY || database.getAppSettings().geminiApiKey;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY 환경변수 또는 앱 설정 API 키가 없어 --live 실행이 불가합니다. (--offline 모드를 사용하세요)');
  }

  const settings = database.getAppSettings();
  settings.geminiApiKey = apiKey;
  settings.generalModel = settings.generalModel || 'gemini-4-hydrogen';
  settings.deepModel = settings.deepModel || 'gemini-4-neon';
  settings.autoDeepFallback = true;
  database.saveAppSettings(settings);

  const wbId = `wb_live_${Date.now()}`;
  database.saveWorkbook({
    id: wbId,
    name: path.basename(pdfAbs, '.pdf'),
    fileName: path.basename(pdfAbs),
    filePath: pdfAbs,
    type: 'student',
    analyzedAt: new Date().toISOString(),
    totalQuestions: 0,
    status: 'analyzing',
  });

  const t0 = Date.now();
  const questions = await analyzer.createPdfIndex(
    pdfAbs,
    wbId,
    'student',
    (msg, pct) => console.log(`[LiveEval ${pct}%] ${msg}`),
    undefined,
    startPage,
    endPage || startPage
  );
  const elapsedMs = Date.now() - t0;

  const samplePdfPath = path.join(runDir, 'live_sample_odapnote.pdf');
  if (questions.length > 0) {
    await exporter.generatePdf(questions.slice(0, 8), '하네스검증', path.basename(pdfAbs, '.pdf'), samplePdfPath, false, 4);
  }

  return {
    mode: 'live',
    pdfPath: pdfAbs,
    pages: `${startPage}-${endPage || startPage}`,
    elapsedMs,
    extractedCount: questions.length,
    withSharedContext: questions.filter(q => q.sharedContextImagePath).length,
    withGraph: questions.filter(q => q.hasGraph).length,
    samplePdfPath: fs.existsSync(samplePdfPath) ? samplePdfPath : null,
    numbers: questions.map(q => q.number),
  };
}

async function main() {
  const result = isLive ? await runLivePdfEval() : await runOfflineRegressionSuite();
  const reportPath = path.join(runDir, 'report.json');
  fs.writeFileSync(reportPath, JSON.stringify(result, null, 2), 'utf8');

  console.log('====================================================');
  console.log(`[OdapNote Harness Eval (${result.mode}) 완료]`);
  console.log(`리포트: ${reportPath}`);
  if (result.mode === 'offline') {
    for (const c of result.checks) {
      console.log(`  ✅ ${c.name}`);
    }
  } else {
    console.log(`  추출 문항: ${result.extractedCount}개 | 공통보기 연결: ${result.withSharedContext}개 | 그래프: ${result.withGraph}개 | 소요: ${(result.elapsedMs / 1000).toFixed(1)}s`);
  }
  console.log('====================================================');
}

main().catch((err) => {
  console.error('[Harness Eval 실패]', err);
  process.exit(1);
});

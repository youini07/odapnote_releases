// ================================================================
// main.ts - Electron 메인 프로세스 진입점
// 밴드어드민과 동일한 구조: 창 생성 + IPC 핸들러 + 자동 업데이트
// ================================================================

// @ts-nocheck
import { app, BrowserWindow, ipcMain, dialog, shell } from 'electron';
import pkg from 'electron-updater';
const { autoUpdater } = pkg;
import path from 'path';
import * as fs from 'fs';
import { fileURLToPath } from 'url';
import { exec } from 'child_process';
import * as database from './database.js';
import { createPdfIndex, extractAndCropQuestions, activeAnalyses } from './pdfAnalyzer.js';
import * as exporter from './exporter.js';
import { generateOdapNoteFiles } from './exporter.js';
import { exportWorkbook, importWorkbook } from './libraryManager.js';
import {
  ensureSharedFolderReady,
  shareWorkbookToFolder,
  listSharedWorkbooks,
  importSharedWorkbook,
  shareOdapNoteToFolder,
} from './sharedFolder.js';
import * as cloudLibrary from './cloudLibrary.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

let mainWindow: BrowserWindow | null = null;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 900,
    minWidth: 1024,
    minHeight: 700,
    icon: path.join(__dirname, '../build/icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      backgroundThrottling: false,
    },
  });

  // 개발 모드에서는 Vite dev server, 프로덕션에서는 빌드된 파일
  if (process.env.VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
  }

  // Windows에서 Alt 키를 눌렀을 때 숨겨진 메뉴바가 포커스를 가로채어
  // 입력창이 먹통이 되는 현상 방지
  mainWindow.removeMenu();
}

// Windows에서 텍스트 입력창이나 드롭다운이 간헐적으로 먹통이 되는(클릭 무시)
// Chromium 하드웨어 가속 및 GPU 렌더링 완전 비활성화 (더 강력한 조치)
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('disable-gpu');
app.commandLine.appendSwitch('disable-gpu-compositing');
app.commandLine.appendSwitch('disable-software-rasterizer');

const gotTheLock = app.requestSingleInstanceLock();

if (!gotTheLock) {
  app.quit();
} else {
  app.on('second-instance', (event, commandLine, workingDirectory) => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    createWindow();

    // 앱 재시작 시, 이전 실행에서 강제 종료되어 'analyzing' 상태로 남아있는 문제집을 'paused'로 일괄 변경
  try {
    const workbooks = database.getWorkbooks();
    let hasStalled = false;
    workbooks.forEach(wb => {
      if (wb.status === 'analyzing') {
        wb.status = 'paused';
        database.saveWorkbook(wb);
        hasStalled = true;
      }
    });
    if (hasStalled) console.log('[Main] 비정상 종료된 분석 작업을 일시 중지 상태로 복구했습니다.');
  } catch (e) {
    console.error('[Main] 작업 복구 실패:', e);
  }

  // ====== 자동 업데이트 설정 ======
  autoUpdater.autoDownload = false;
  autoUpdater.on('update-available', (info: any) => {
    mainWindow?.webContents.send('update-available', info);
  });
  autoUpdater.on('update-not-available', () => {
    mainWindow?.webContents.send('update-not-available');
  });
  autoUpdater.on('download-progress', (progress: any) => {
    mainWindow?.webContents.send('download-progress', progress);
  });
  autoUpdater.on('update-downloaded', () => {
    mainWindow?.webContents.send('update-downloaded');
  });
  autoUpdater.on('error', (err: Error) => {
    mainWindow?.webContents.send('updater-error', err.message);
  });

  // 앱 시작 시 업데이트 체크 (프로덕션에서만)
  if (!process.env.VITE_DEV_SERVER_URL) {
    try { await autoUpdater.checkForUpdates(); } catch { /* 무시 */ }
  }
});
}

app.on('window-all-closed', () => {
  app.quit();
});

// ====== 문제집 관리 IPC ======

/** PDF 파일 선택 다이얼로그 */
ipcMain.handle('select-pdf-file', async () => {
  if (!mainWindow) return null;
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile'],
    filters: [{ name: 'PDF 파일', extensions: ['pdf'] }],
    title: 'PDF 문제집 선택',
  });
  if (!result.canceled && result.filePaths.length > 0) {
    return result.filePaths[0];
  }
  return null;
});

/** PDF 분석 시작 및 재개 */
ipcMain.handle('analyze-pdf', async (event, filePath: string, type: 'student' | 'teacher', startNumber?: string, analyzeStartPage?: number, analyzeEndPage?: number, existingWorkbookId?: string) => {
  try {
    let workbook;
    let wId = existingWorkbookId;

    if (!wId) {
      // 새 분석 시작
      const fileName = path.basename(filePath, '.pdf');
      const cleanName = fileName
        .replace(/\s*\(학생용\)\s*/g, '')
        .replace(/\s*\(교사용\)\s*/g, '')
        .replace(/\s*\(답안\)\s*/g, '')
        .trim();
      
      wId = `wb_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      workbook = {
        id: wId,
        name: cleanName,
        fileName: path.basename(filePath),
        filePath: filePath,
        type,
        analyzedAt: new Date().toISOString(),
        totalQuestions: 0,
        status: 'analyzing' as const,
        analyzeEndPage: analyzeEndPage, // 새 분석 시 사용자가 지정한 끝 페이지 저장
      };
    } else {
      // 이어서 분석
      const workbooks = database.getWorkbooks();
      workbook = workbooks.find(w => w.id === wId);
      if (!workbook) throw new Error('이어서 분석할 문제집을 찾을 수 없습니다.');
      workbook.status = 'analyzing' as const;
      
      // 이어서 분석 시 프론트엔드에서 analyzeEndPage를 전달하지 않은 경우, 이전에 저장된 값을 복원
      if (analyzeEndPage === undefined && workbook.analyzeEndPage !== undefined) {
        analyzeEndPage = workbook.analyzeEndPage;
      }
    }
    
    database.saveWorkbook(workbook);

    const onProgress = (msg: string, percent: number) => {
      // 진행 상황을 프론트엔드로 전달 (창이 닫히거나 새로고침된 경우 예외 방지)
      if (!event.sender.isDestroyed()) {
        event.sender.send('analysis-progress', { workbookId: wId, message: msg, percent });
      }
    };

    let questions;
    activeAnalyses[wId] = { abort: false, workbookId: wId };
    
    try {
      questions = await createPdfIndex(workbook.filePath, wId, workbook.type, onProgress, startNumber, analyzeStartPage, analyzeEndPage, wId);
    } catch (e) {
      console.error('[Analyze Error]', e);
      // 에러 발생 시 삭제하지 않고 일시정지(paused) 상태로 두어 이어서 분석이 가능하게 함
      const workbooksAfter = database.getWorkbooks();
      const erroredWorkbook = workbooksAfter.find(w => w.id === wId);
      if (erroredWorkbook) {
        erroredWorkbook.status = 'paused';
        database.saveWorkbook(erroredWorkbook);
      }
      delete activeAnalyses[wId];
      throw e;
    }

    delete activeAnalyses[wId];

    // 취소 요청에 의해 종료되었는지 확인 (pdfAnalyzer 내부에서 처리됨)
    // 분석이 정상적으로 끝난 경우 completed, 취소된 경우는 paused
    const workbooksAfter = database.getWorkbooks();
    const updatedWorkbook = workbooksAfter.find(w => w.id === wId);
    
    if (updatedWorkbook) {
      // 만약 cancel-analyze-pdf 가 호출되어 이미 paused 로 변경되었다면 덮어쓰지 않음
      if (updatedWorkbook.status !== 'paused') {
        updatedWorkbook.status = 'completed';
      }
      updatedWorkbook.totalQuestions = questions.length;
      database.saveWorkbook(updatedWorkbook);
      return { success: true, workbook: updatedWorkbook, questionCount: questions.length, status: updatedWorkbook.status };
    }
    
    return { success: true, workbook, questionCount: questions.length, status: 'completed' };
  } catch (error: any) {
    console.error('[Main] PDF 분석 실패:', error);
    return { success: false, error: error.message };
  }
});

/** PDF 분석 중지 */
ipcMain.handle('cancel-analyze-pdf', (event, workbookId: string) => {
  if (activeAnalyses[workbookId]) {
    activeAnalyses[workbookId].abort = true;
    
    // 상태를 미리 paused로 변경
    const workbooks = database.getWorkbooks();
    const workbook = workbooks.find(w => w.id === workbookId);
    if (workbook) {
      workbook.status = 'paused';
      database.saveWorkbook(workbook);
    }
  }
  return true;
});

/** 문제집 목록 조회 */
ipcMain.handle('get-workbooks', () => database.getWorkbooks());

/** 문제집 수정 (폴더명 변경 등) */
ipcMain.handle('update-workbook', (event, workbookId: string, updates: any) => {
  const workbooks = database.getWorkbooks();
  const workbook = workbooks.find(w => w.id === workbookId);
  if (workbook) {
    Object.assign(workbook, updates);
    database.saveWorkbook(workbook);
    return true;
  }
  return false;
});

/** 커스텀 표지 설정 */
ipcMain.handle('set-workbook-cover', async (event, workbookId: string, sourceImagePath: string) => {
  try {
    if (!fs.existsSync(sourceImagePath)) {
      return { success: false, error: '선택한 이미지가 존재하지 않습니다.' };
    }
    const ext = path.extname(sourceImagePath);
    const destFileName = `cover_${Date.now()}${ext}`;
    const destDir = database.getQuestionsImageDir(workbookId);
    if (!fs.existsSync(destDir)) {
      fs.mkdirSync(destDir, { recursive: true });
    }
    const destPath = path.join(destDir, destFileName);
    fs.copyFileSync(sourceImagePath, destPath);

    const workbooks = database.getWorkbooks();
    const workbook = workbooks.find(w => w.id === workbookId);
    if (workbook) {
      workbook.customCoverImagePath = destPath;
      database.saveWorkbook(workbook);
      return { success: true, newPath: destPath };
    }
    return { success: false, error: '문제집을 찾을 수 없습니다.' };
  } catch (error: any) {
    console.error('표지 설정 실패:', error);
    return { success: false, error: error.message };
  }
});

/** 목차 이미지 설정 */
ipcMain.handle('set-workbook-toc', async (event, workbookId: string, sourceImagePath: string) => {
  try {
    if (!fs.existsSync(sourceImagePath)) {
      return { success: false, error: '선택한 이미지가 존재하지 않습니다.' };
    }
    const ext = path.extname(sourceImagePath);
    const destFileName = `toc_${Date.now()}${ext}`;
    const destDir = database.getQuestionsImageDir(workbookId);
    if (!fs.existsSync(destDir)) {
      fs.mkdirSync(destDir, { recursive: true });
    }
    const destPath = path.join(destDir, destFileName);
    fs.copyFileSync(sourceImagePath, destPath);

    const workbooks = database.getWorkbooks();
    const workbook = workbooks.find(w => w.id === workbookId);
    if (workbook) {
      workbook.tocImagePath = destPath;
      database.saveWorkbook(workbook);
      return { success: true, newPath: destPath };
    }
    return { success: false, error: '문제집을 찾을 수 없습니다.' };
  } catch (error: any) {
    console.error('목차 이미지 설정 실패:', error);
    return { success: false, error: error.message };
  }
});

/** 문제집 삭제 */
ipcMain.handle('delete-workbook', (event, workbookId: string) => {
  database.deleteWorkbook(workbookId);
  return true;
});

/** 문제집 내보내기 (Export) */
ipcMain.handle('export-workbook', async (event, workbookId: string) => {
  const workbooks = database.getWorkbooks();
  const wb = workbooks.find((w: any) => w.id === workbookId);
  
  let defaultFileName = `odapnote_export_${workbookId.split('_').pop()}.odapbk`;
  if (wb) {
    const safeString = (str: string) => str ? str.replace(/[\/\\?%*:|"<>]/g, '_') : '미상';
    defaultFileName = `${safeString(wb.publicationYear)}_${safeString(wb.publisher)}_${safeString(wb.name)}_${safeString(wb.grade)}.odapbk`;
  }

  const { canceled, filePath } = await dialog.showSaveDialog(mainWindow!, {
    title: '문제집 내보내기',
    defaultPath: defaultFileName,
    filters: [{ name: '오답노트 백업 파일', extensions: ['odapbk'] }]
  });

  if (canceled || !filePath) return { success: false, error: '취소되었습니다.' };

  return exportWorkbook(workbookId, filePath);
});

/** 문제집 가져오기 (Import) */
ipcMain.handle('import-workbook', async () => {
  const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow!, {
    title: '문제집 가져오기',
    filters: [{ name: '오답노트 백업 파일', extensions: ['odapbk'] }],
    properties: ['openFile']
  });

  if (canceled || filePaths.length === 0) return { success: false, error: '취소되었습니다.' };

  return importWorkbook(filePaths[0]);
});

/** 학생용-교사용 매칭 */
ipcMain.handle('pair-workbooks', (event, studentId: string, teacherId: string) => {
  database.pairWorkbooks(studentId, teacherId);
  // 매칭 후 답안 이미지 연결
  database.matchAnswerImages(studentId, teacherId);
  return true;
});

/** 문제 목록 조회 */
ipcMain.handle('get-questions', (event, workbookId: string) => {
  return database.getQuestions(workbookId);
});

/** 수동 추가 이미지 스캔 */
ipcMain.handle('rescan-workbook-images', (event, workbookId: string) => {
  return database.rescanQuestionImages(workbookId);
});

/** 외부 미등록 폴더 스캔 및 연동 */
ipcMain.handle('scan-unregistered-folders', () => {
  return database.scanUnregisteredFolders();
});

/** 문제 삭제 */
ipcMain.handle('delete-questions', (event, workbookId: string, questionIds: string[]) => {
  return database.deleteQuestions(workbookId, questionIds);
});

// ====== 학생 관리 IPC ======

ipcMain.handle('get-students', () => database.getStudents());

ipcMain.handle('save-student', (event, student: any) => {
  database.saveStudent(student);
  return true;
});

ipcMain.handle('delete-student', (event, studentId: string) => {
  database.deleteStudent(studentId);
  return true;
});

// ====== 오답노트 생성 IPC ======

/** 오답노트 생성 */
ipcMain.handle('generate-odap-note', async (event, studentId: string, workbookId: string, questionNumbers: string[], includeAnswers: boolean) => {
  try {
    const students = database.getStudents();
    const student = students.find(s => s.id === studentId);
    if (!student) throw new Error('학생을 찾을 수 없습니다.');

    const workbooks = database.getWorkbooks();
    const workbook = workbooks.find(w => w.id === workbookId);
    if (!workbook) throw new Error('문제집을 찾을 수 없습니다.');

    // 선택된 번호의 문제 조회
    let questions = database.getQuestionsByNumbers(workbookId, questionNumbers);
    if (questions.length === 0) throw new Error('선택된 문제가 없습니다.');

    // V2: 이미 사전에 추출/크롭된 이미지를 사용하므로 온디맨드 처리 없이 배열을 통과시킵니다.
    questions = await extractAndCropQuestions(workbookId, workbook.filePath, questions, workbook.type);
    
    // 크롭 후 DB 업데이트 (imagePath 등 저장)
    const allQuestions = database.getQuestions(workbookId);
    questions.forEach(q => {
      const idx = allQuestions.findIndex(all => all.number === q.number);
      if (idx !== -1) allQuestions[idx] = q;
    });
    database.saveQuestions(workbookId, allQuestions);

    // 입력 순서대로 정렬
    const orderedQuestions = questionNumbers
      .map(num => questions.find(q => q.number === num))
      .filter(Boolean) as any[];

    // 출력 디렉토리
    const outputDir = path.join(database.getDataDirectory(), 'exports');

    // PDF 생성
    const result = await generateOdapNoteFiles(
      orderedQuestions,
      student.name,
      workbook.name,
      outputDir,
      { format: 'pdf', includeAnswers, outputDir }
    );

    // 학생 DB에 오답노트 기록 추가
    const recordId = `on_${Date.now()}`;
    const record = {
      id: recordId,
      name: `${workbook.name}_${student.name}`,
      workbookId,
      workbookName: workbook.name,
      questionNumbers,
      createdAt: new Date().toISOString(),
      exportedAs: 'pdf' as const,
      exportedPath: result.notePath,
    };
    database.addOdapNoteRecord(studentId, record);

    // 설정에서 공유 폴더 자동 저장이 켜져 있으면 오답노트 PDF를 공유 폴더로 안전 복사
    let sharedNotePath: string | null = null;
    let sharedError: string | undefined;
    try {
      const appSettings = database.getAppSettings();
      if (appSettings.autoShareOdapNotes && appSettings.sharedFolderPath) {
        const shareRes = shareOdapNoteToFolder(result.notePath, result.answerPath, student.name);
        if (shareRes.success) {
          sharedNotePath = shareRes.copiedNotePath || null;
        } else {
          sharedError = shareRes.error;
        }
      }
    } catch (shareErr: any) {
      sharedError = shareErr?.message || String(shareErr);
    }

    return {
      success: true,
      record,
      notePath: result.notePath,
      answerPath: result.answerPath,
      sharedNotePath,
      sharedError,
    };
  } catch (error: any) {
    console.error('[Main] 오답노트 생성 실패:', error);
    return { success: false, error: error.message };
  }
});

/** 화면을 PDF로 만들어 미리보기 */
ipcMain.handle('print-preview', async (event, htmlString?: string) => {
  try {
    let targetWebContents = event.sender;
    let hiddenWin: BrowserWindow | null = null;
    
    if (htmlString) {
      hiddenWin = new BrowserWindow({
        show: false,
        webPreferences: { nodeIntegration: false, contextIsolation: true, webSecurity: false }
      });
      await hiddenWin.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(htmlString)}`);
      // 스타일/폰트 렌더링 대기
      await new Promise(resolve => setTimeout(resolve, 500));
      targetWebContents = hiddenWin.webContents;
    } else {
      const win = BrowserWindow.fromWebContents(event.sender);
      if (!win) return { success: false, error: '창을 찾을 수 없습니다.' };
      targetWebContents = win.webContents;
    }
    
    const pdfData = await targetWebContents.printToPDF({
      printBackground: true,
      pageSize: 'A4',
      margins: { marginType: 'default' }
    });
    
    if (hiddenWin) hiddenWin.close();
    
    const tempPath = path.join(app.getPath('temp'), `print_preview_${Date.now()}.pdf`);
    fs.writeFileSync(tempPath, pdfData);
    
    await shell.openPath(tempPath);
    return { success: true };
  } catch (error: any) {
    console.error('[Main] PDF 미리보기 실패:', error);
    return { success: false, error: error.message };
  }
});

/** 즉시 프린트 */
ipcMain.handle('print-odap-note', async (event, filePath: string) => {
  try {
    // PDF 파일을 기본 프로그램으로 열어서 인쇄 (가장 안정적인 방법)
    await shell.openPath(filePath);
    return { success: true };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
});

/** 레이아웃 변경 후 프린트 */
ipcMain.handle('print-odap-note-with-layout', async (event, studentId: string, recordId: string, layout: number) => {
  try {
    const students = database.getStudents();
    const student = students.find(s => s.id === studentId);
    if (!student) throw new Error('학생을 찾을 수 없습니다.');

    const record = student.odapNotes.find(r => r.id === recordId);
    if (!record) throw new Error('오답노트 기록을 찾을 수 없습니다.');

    const workbooks = database.getWorkbooks();
    const workbook = workbooks.find(w => w.id === record.workbookId);
    if (!workbook) {
      if (record.exportedPath && fs.existsSync(record.exportedPath)) {
        await shell.openPath(record.exportedPath);
        return { success: true, isFallback: true };
      }
      throw new Error('문제집을 찾을 수 없습니다.');
    }

    const questions = database.getQuestionsByNumbers(workbook.id, record.questionNumbers);
    
    // 입력 순서대로 정렬
    const orderedQuestions = record.questionNumbers
      .map(num => questions.find(q => q.number === num))
      .filter(Boolean) as any[];

    if (orderedQuestions.length === 0) throw new Error('문제를 찾을 수 없습니다.');

    const outputDir = path.join(database.getDataDirectory(), 'exports');
    const suffix = `${layout}x_${Date.now()}`;

    // PDF 재생성
    const result = await generateOdapNoteFiles(
      orderedQuestions,
      student.name,
      workbook.name,
      outputDir,
      { format: 'pdf', includeAnswers: false, outputDir, questionsPerPage: layout, suffix }
    );
    
    // DB 업데이트
    database.updateOdapNoteRecord(studentId, recordId, { exportedPath: result.notePath });

    // PDF 열기
    await shell.openPath(result.notePath);
    return { success: true };
  } catch (error: any) {
    console.error('[Main] 오답노트 재생성 후 프린트 실패:', error);
    return { success: false, error: error.message };
  }
});

/** 개별 학생 오답노트 삭제 */
ipcMain.handle('delete-odap-note-record', (event, studentId: string, recordId: string) => {
  try {
    database.deleteOdapNoteRecord(studentId, recordId);
    return { success: true };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
});

/** 파일 저장 위치 선택 */
ipcMain.handle('select-save-dir', async () => {
  if (!mainWindow) return null;
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory'],
    title: '저장 폴더 선택',
  });
  if (!result.canceled && result.filePaths.length > 0) {
    return result.filePaths[0];
  }
  return null;
});

/** 학원 커스텀 로고 선택 다이얼로그 */
ipcMain.handle('select-logo-image', async () => {
  if (!mainWindow) return null;
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile'],
    filters: [{ name: '이미지 파일', extensions: ['png', 'jpg', 'jpeg'] }],
    title: '학원 로고 이미지 선택',
  });
  if (!result.canceled && result.filePaths.length > 0) {
    return result.filePaths[0];
  }
  return null;
});

/** 일반 이미지 선택 다이얼로그 (커스텀 표지용 등) */
ipcMain.handle('select-image-file', async () => {
  if (!mainWindow) return null;
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile'],
    filters: [{ name: '이미지 파일', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
    title: '이미지 파일 선택',
  });
  if (!result.canceled && result.filePaths.length > 0) {
    return result.filePaths[0];
  }
  return null;
});

// ====== 공유 폴더 연동 IPC ======

ipcMain.handle('select-shared-folder', async () => {
  if (!mainWindow) return null;
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory'],
    title: '문제집·오답노트 공유 폴더 선택 (OneDrive / NAS / 네트워크 폴더)',
  });
  if (!result.canceled && result.filePaths.length > 0) {
    return result.filePaths[0];
  }
  return null;
});

ipcMain.handle('list-shared-workbooks', () => {
  return listSharedWorkbooks();
});

ipcMain.handle('share-workbook-to-folder', async (event, workbookId: string) => {
  return shareWorkbookToFolder(workbookId);
});

ipcMain.handle('import-shared-workbook', async (event, filePath: string) => {
  return importSharedWorkbook(filePath);
});

ipcMain.handle('share-odap-note-to-folder', (event, notePath: string, answerPath?: string | null, studentName?: string) => {
  return shareOdapNoteToFolder(notePath, answerPath, studentName);
});

ipcMain.handle('open-shared-folder', async (event, subFolder?: 'workbooks' | 'odapnotes') => {
  const ready = ensureSharedFolderReady();
  if (!ready.ok || !ready.dirs) {
    return { success: false, error: ready.error };
  }
  const target =
    subFolder === 'workbooks'
      ? ready.dirs.workbooksDir
      : subFolder === 'odapnotes'
      ? ready.dirs.odapnotesDir
      : ready.dirs.root;
  await shell.openPath(target);
  return { success: true };
});

// ====== 중앙 클라우드 공유 서버 연동 IPC ======

ipcMain.handle('cloud-get-tree', (_event, authToken: string) => {
  return cloudLibrary.getCloudTree(authToken);
});

ipcMain.handle('cloud-create-folder', (_event, authToken: string, folderPath: string) => {
  return cloudLibrary.createCloudFolder(authToken, folderPath);
});

ipcMain.handle('cloud-rename-folder', (_event, authToken: string, fromPath: string, toPath: string) => {
  return cloudLibrary.renameCloudFolder(authToken, fromPath, toPath);
});

ipcMain.handle('cloud-delete-folder', (_event, authToken: string, folderPath: string) => {
  return cloudLibrary.deleteCloudFolder(authToken, folderPath);
});

ipcMain.handle('cloud-upload-workbook', (event, authToken: string, workbookId: string, folderPath: string) => {
  return cloudLibrary.uploadWorkbookToCloud(authToken, workbookId, folderPath, (progress) => {
    if (!event.sender.isDestroyed()) {
      event.sender.send('cloud-transfer-progress', progress);
    }
  });
});

ipcMain.handle('cloud-download-workbook', (event, authToken: string, workbookId: string) => {
  return cloudLibrary.downloadWorkbookFromCloud(authToken, workbookId, (progress) => {
    if (!event.sender.isDestroyed()) {
      event.sender.send('cloud-transfer-progress', progress);
    }
  });
});

ipcMain.handle('cloud-move-workbook', (_event, authToken: string, workbookId: string, folderPath: string) => {
  return cloudLibrary.moveCloudWorkbook(authToken, workbookId, folderPath);
});

ipcMain.handle('cloud-delete-workbook', (_event, authToken: string, workbookId: string) => {
  return cloudLibrary.deleteCloudWorkbook(authToken, workbookId);
});

ipcMain.handle('cloud-restore-workbook', (_event, authToken: string, workbookId: string, folderPath?: string) => {
  return cloudLibrary.restoreCloudWorkbook(authToken, workbookId, folderPath);
});

ipcMain.handle('cloud-purge-trash-item', (_event, authToken: string, workbookId: string) => {
  return cloudLibrary.purgeCloudTrashItem(authToken, workbookId);
});

ipcMain.handle('cloud-empty-trash', (_event, authToken: string) => {
  return cloudLibrary.emptyCloudTrash(authToken);
});

// ====== 설정 IPC ======

ipcMain.handle('get-app-settings', () => database.getAppSettings());

ipcMain.handle('save-app-settings', (event, settings: any) => {
  database.saveAppSettings(settings);
  return true;
});

// ====== 유틸리티 IPC ======

/** 이미지를 base64로 읽기 (렌더러 미리보기용) */
ipcMain.handle('read-image-base64', (event, imagePath: string) => {
  try {
    if (fs.existsSync(imagePath)) {
      const buffer = fs.readFileSync(imagePath);
      return `data:image/png;base64,${buffer.toString('base64')}`;
    }
  } catch { /* 무시 */ }
  return null;
});

/** 외부 프로그램으로 열기 */
ipcMain.handle('open-external', async (event, filePath: string) => {
  await shell.openPath(filePath);
});

/** 폴더에서 보기 */
ipcMain.handle('show-in-folder', (event, filePath: string) => {
  shell.showItemInFolder(filePath);
});

/** 앱 버전 가져오기 */
ipcMain.handle('get-app-version', () => app.getVersion());

/** 그림판으로 열기 */
ipcMain.handle('open-in-paint', (event, filePath: string) => {
  return new Promise((resolve, reject) => {
    // Windows 그림판 실행
    exec(`mspaint "${filePath}"`, (error) => {
      if (error) {
        console.error('[Main] 그림판 열기 실패:', error);
        reject(error);
      } else {
        resolve(true);
      }
    });
  });
});

// ====== 자동 업데이트 IPC ======

ipcMain.handle('check-for-updates', async () => {
  try {
    const result = await autoUpdater.checkForUpdates();
    return result?.updateInfo || null;
  } catch { return null; }
});

ipcMain.handle('download-update', async () => {
  return await autoUpdater.downloadUpdate();
});

ipcMain.handle('quit-and-install', () => {
  autoUpdater.quitAndInstall();
});

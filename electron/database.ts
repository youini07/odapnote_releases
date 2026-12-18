// ================================================================
// database.ts - JSON 파일 기반 데이터 관리
// 왜 JSON인가? 밴드어드민과 동일한 패턴으로, 별도 DB 서버 없이
// 로컬 파일 시스템에서 간단하게 데이터를 관리하기 위함
// ================================================================

import * as electronPkg from 'electron';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Workbook, Question, Student, OdapNoteRecord, AppSettings } from './types.js';

// 왜 이렇게? Electron 외부(CLI 하네스 Node.js 실행)에서도 안전하게 모듈을 로드하기 위함
const electronApp: { getPath?: (name: string) => string } | null =
  (electronPkg as any)?.app || (electronPkg as any)?.default?.app || null;

/** 시스템 기본 데이터 저장 디렉토리 (settings.json 등 유지) */
export function getSystemDataDir(): string {
  // CLI 평가 하네스가 실데이터를 건드리지 않도록 격리 환경변수 최우선 지원
  if (process.env.ODAPNOTE_DATA_DIR) {
    const dir = process.env.ODAPNOTE_DATA_DIR;
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    return dir;
  }
  const baseDir = electronApp?.getPath ? electronApp.getPath('userData') : os.tmpdir();
  const dir = path.join(baseDir, 'odapnote_data');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** 실제 데이터가 저장되는 디렉토리 (커스텀 경로가 있으면 우선 사용) */
export function getDataDir(): string {
  if (process.env.ODAPNOTE_DATA_DIR) {
    return getSystemDataDir();
  }
  const systemDir = getSystemDataDir();
  const settingsPath = path.join(systemDir, 'settings.json');
  try {
    if (fs.existsSync(settingsPath)) {
      const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf-8'));
      if (settings.customStorageDir && fs.existsSync(settings.customStorageDir)) {
        return settings.customStorageDir;
      }
    }
  } catch (e) {
    console.error('[DB] 설정 파일 읽기 에러:', e);
  }
  return systemDir;
}

/** 문제 이미지 저장 디렉토리 */
export function getQuestionsImageDir(workbookId: string): string {
  const workbooks = getWorkbooks();
  const wb = workbooks.find(w => w.id === workbookId);
  
  // 직관적인 폴더명: 문제집이름_고유ID뒷부분
  const safeName = wb ? wb.name.replace(/[\\/:*?"<>|]/g, '_') : '알수없는문제집';
  const shortId = workbookId.split('_').pop() || workbookId.substring(0, 6);
  const folderName = `${safeName}_${shortId}`;
  
  const dir = path.join(getDataDir(), 'images', folderName);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** JSON 파일 읽기 헬퍼 */
function readJson<T>(filePath: string, fallback: T): T {
  try {
    if (fs.existsSync(filePath)) {
      return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    }
  } catch (e) {
    console.error(`[DB] JSON 읽기 실패: ${filePath}`, e);
  }
  return fallback;
}

/** JSON 파일 쓰기 헬퍼 */
function writeJson(filePath: string, data: unknown): void {
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf-8');
}

// ===================== 문제집 관리 =====================

/** 모든 문제집 목록 조회 */
export function getWorkbooks(): Workbook[] {
  const filePath = path.join(getDataDir(), 'workbooks.json');
  return readJson<Workbook[]>(filePath, []);
}

/** 문제집 저장 (추가 또는 업데이트) */
export function saveWorkbook(workbook: Workbook): void {
  const workbooks = getWorkbooks();
  const idx = workbooks.findIndex(w => w.id === workbook.id);
  if (idx >= 0) {
    workbooks[idx] = workbook;
  } else {
    workbooks.push(workbook);
  }
  writeJson(path.join(getDataDir(), 'workbooks.json'), workbooks);
}

/** 문제집 삭제 */
export function deleteWorkbook(workbookId: string): void {
  let workbooks = getWorkbooks();
  
  // 매칭 해제
  workbooks = workbooks.map(w => {
    if (w.pairedWorkbookId === workbookId) {
      return { ...w, pairedWorkbookId: undefined };
    }
    return w;
  });
  
  // 이미지 폴더도 삭제 (새로운 직관적인 폴더명 방식)
  const wbToDelete = workbooks.find(w => w.id === workbookId);
  if (wbToDelete) {
    const safeName = wbToDelete.name.replace(/[\\/:*?"<>|]/g, '_');
    const shortId = workbookId.split('_').pop() || workbookId.substring(0, 6);
    const folderName = `${safeName}_${shortId}`;
    const newImgDir = path.join(getDataDir(), 'images', folderName);
    try {
      if (fs.existsSync(newImgDir)) fs.rmSync(newImgDir, { recursive: true, force: true });
    } catch (err) {
      console.error(`Failed to delete directory ${newImgDir}:`, err);
    }
  }
  
  // 구버전 폴더 방식 (혹시 남아있을 경우 삭제)
  const oldImgDir = path.join(getDataDir(), 'images', workbookId);
  try {
    if (fs.existsSync(oldImgDir)) fs.rmSync(oldImgDir, { recursive: true, force: true });
  } catch (err) {
    console.error(`Failed to delete old directory ${oldImgDir}:`, err);
  }
  
  writeJson(path.join(getDataDir(), 'workbooks.json'), workbooks.filter(w => w.id !== workbookId));
}

/** 학생용-교사용 문제집 매칭 */
export function pairWorkbooks(studentWorkbookId: string, teacherWorkbookId: string): void {
  const workbooks = getWorkbooks();
  const student = workbooks.find(w => w.id === studentWorkbookId);
  const teacher = workbooks.find(w => w.id === teacherWorkbookId);
  
  if (student && teacher) {
    student.pairedWorkbookId = teacherWorkbookId;
    teacher.pairedWorkbookId = studentWorkbookId;
    writeJson(path.join(getDataDir(), 'workbooks.json'), workbooks);
  }
}

// ===================== 문제 관리 =====================

/** 특정 문제집의 모든 문제 조회 */
export function getQuestions(workbookId: string): Question[] {
  const filePath = path.join(getDataDir(), `questions_${workbookId}.json`);
  return readJson<Question[]>(filePath, []);
}

/** 문제 목록 저장 (전체 교체) */
export function saveQuestions(workbookId: string, questions: Question[]): void {
  writeJson(path.join(getDataDir(), `questions_${workbookId}.json`), questions);
}

/** 선택한 문제 삭제 (이미지 파일 포함) */
export function deleteQuestions(workbookId: string, questionIds: string[]): { success: boolean, error?: string } {
  try {
    let questions = getQuestions(workbookId);
    const toDelete = questions.filter(q => questionIds.includes(q.id));
    const remaining = questions.filter(q => !questionIds.includes(q.id));

    // 남아있는 다른 문제가 여전히 참조 중인 공통 보기 이미지 집합
    const activeSharedPaths = new Set(
      remaining.map(q => q.sharedContextImagePath).filter(Boolean)
    );
    
    // 이미지 파일 삭제
    for (const q of toDelete) {
      if (q.imagePath && fs.existsSync(q.imagePath)) {
        fs.unlinkSync(q.imagePath);
      }
      // 다른 문제가 참조하지 않는 고아 공통 보기 이미지만 안전하게 삭제
      if (q.sharedContextImagePath && !activeSharedPaths.has(q.sharedContextImagePath) && fs.existsSync(q.sharedContextImagePath)) {
        fs.unlinkSync(q.sharedContextImagePath);
      }
    }
    
    questions = remaining;
    saveQuestions(workbookId, questions);
    
    const workbooks = getWorkbooks();
    const wb = workbooks.find(w => w.id === workbookId);
    if (wb) {
      wb.totalQuestions = questions.length;
      saveWorkbook(wb);
    }
    
    return { success: true };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

// 번호 정규화 유틸리티
function normalizeNumber(num: string): string {
  // P002_0740 와 같은 페이지 접두사 제거
  let cleaned = String(num).replace(/^P\d+[_ \-]/i, '');
  // 맨 앞, 맨 뒤의 특수문자 제거 (점, 괄호, 샵 등)
  cleaned = cleaned.replace(/^[^a-zA-Z0-9가-힣]+/, '').replace(/[^a-zA-Z0-9가-힣]+$/, '');
  cleaned = cleaned.replace(/번$/g, '').trim();
  
  if (/^\d+$/.test(cleaned)) {
    return cleaned.padStart(4, '0');
  }
  return cleaned;
}

/** 특정 번호의 문제들 조회 */
export function getQuestionsByNumbers(workbookId: string, numbers: string[]): Question[] {
  const questions = getQuestions(workbookId);
  const normalizedNumbers = numbers.map(normalizeNumber);
  return questions.filter(q => normalizedNumbers.includes(normalizeNumber(q.number)));
}

/** 문제에 답안 이미지 매칭 */
export function matchAnswerImages(studentWorkbookId: string, teacherWorkbookId: string): void {
  const workbooks = getWorkbooks();
  const teacherWorkbook = workbooks.find(w => w.id === teacherWorkbookId);
  if (!teacherWorkbook) return;

  const studentQuestions = getQuestions(studentWorkbookId);
  const teacherQuestions = getQuestions(teacherWorkbookId);
  
  // 문제 번호 기반으로 매칭
  for (const sq of studentQuestions) {
    const matchingAnswer = teacherQuestions.find(tq => normalizeNumber(tq.number) === normalizeNumber(sq.number));
    if (matchingAnswer) {
      if (teacherWorkbook.type === 'teacher_quick') {
        sq.answerText = matchingAnswer.answerText;
        // 기존 이미지 경로는 덮어쓰지 않거나 빈 값 유지
      } else {
        sq.answerImagePath = matchingAnswer.imagePath;
      }
    }
  }
  
  saveQuestions(studentWorkbookId, studentQuestions);
}

/** 문제 이미지 저장 경로 생성 */
export function getQuestionImagePath(workbookId: string, questionNumber: string): string {
  // 직관적인 파일명: '1.png', '2.png'
  return path.join(getQuestionsImageDir(workbookId), `${questionNumber}.png`);
}

// ===================== 학생 관리 =====================

/** 모든 학생 조회 */
export function getStudents(): Student[] {
  const filePath = path.join(getDataDir(), 'students.json');
  return readJson<Student[]>(filePath, []);
}

/** 학생 저장 (추가 또는 업데이트) */
export function saveStudent(student: Student): void {
  const students = getStudents();
  const idx = students.findIndex(s => s.id === student.id);
  if (idx >= 0) {
    students[idx] = student;
  } else {
    students.push(student);
  }
  writeJson(path.join(getDataDir(), 'students.json'), students);
}

/** 학생 삭제 */
export function deleteStudent(studentId: string): void {
  const students = getStudents().filter(s => s.id !== studentId);
  writeJson(path.join(getDataDir(), 'students.json'), students);
}

/** 학생에게 오답노트 기록 추가 */
export function addOdapNoteRecord(studentId: string, record: OdapNoteRecord): void {
  const students = getStudents();
  const student = students.find(s => s.id === studentId);
  if (student) {
    student.odapNotes.push(record);
    writeJson(path.join(getDataDir(), 'students.json'), students);
  }
}

/** 학생의 오답노트 기록 업데이트 */
export function updateOdapNoteRecord(studentId: string, recordId: string, updates: Partial<OdapNoteRecord>): void {
  const students = getStudents();
  const student = students.find(s => s.id === studentId);
  if (student) {
    const record = student.odapNotes.find(r => r.id === recordId);
    if (record) {
      Object.assign(record, updates);
      writeJson(path.join(getDataDir(), 'students.json'), students);
    }
  }
}

/** 학생의 오답노트 기록 삭제 */
export function deleteOdapNoteRecord(studentId: string, recordId: string): void {
  const students = getStudents();
  const student = students.find(s => s.id === studentId);
  if (student) {
    student.odapNotes = student.odapNotes.filter(r => r.id !== recordId);
    writeJson(path.join(getDataDir(), 'students.json'), students);
  }
}

// ===================== 앱 설정 =====================

export function getAppSettings(): AppSettings {
  const filePath = path.join(getSystemDataDir(), 'settings.json');
  const defaults: AppSettings = {
    geminiApiKey: '',
    paperSize: 'A4',
    academyLogoPath: '',
    academyName: '전과목 개인별 학습 솔루션',
    questionsPerPage: 4,
    dataPath: getDataDir(),
    showTabSuneung: true,
    showTabSchool: true,
    showTabMaterial: true,
    useProLayout: false,
    generalModel: 'gemini-4-hydrogen',
    deepModel: 'gemini-4-neon',
    autoDeepFallback: true,
    autoEnlargeGraphQuestions: true,
    sharedFolderPath: '',
    autoShareOdapNotes: false,
    cloudServerUrl: 'https://odapnote-storage-server-production.up.railway.app',
  };
  
  const savedSettings = readJson<AppSettings>(filePath, defaults);

  // 저장된 키가 없을 경우 822 Link에서 가져오기 시도 (선택적)
  if (!savedSettings.geminiApiKey) {
    savedSettings.geminiApiKey = getGeminiKeyFrom822Link();
  }
  
  return { ...defaults, ...savedSettings };
}

/** 앱 설정 저장 */
export function saveAppSettings(settings: AppSettings): void {
  writeJson(path.join(getSystemDataDir(), 'settings.json'), settings);
}

/**
 * 밴드어드민의 822 Link config에서 Gemini API 키 읽기 (fallback)
 * 왜? 동일한 사용자가 밴드어드민에 이미 키를 설정해둔 경우
 * 중복 입력 없이 자동으로 가져오기 위함
 */
function getGeminiKeyFrom822Link(): string {
  try {
    const appDataDir = electronApp?.getPath ? electronApp.getPath('appData') : process.env.APPDATA || '';
    if (!appDataDir) return '';
    const possiblePaths = [
      path.join(appDataDir, '822 Link', 'config.json'),
      path.join(appDataDir, '822-link', 'config.json'),
      path.join(appDataDir, 'Band Admin', 'catalog_config.json'),
    ];
    for (const p of possiblePaths) {
      if (fs.existsSync(p)) {
        const config = JSON.parse(fs.readFileSync(p, 'utf-8'));
        if (config.geminiKey) return config.geminiKey;
        if (config.geminiApiKey) return config.geminiApiKey;
      }
    }
  } catch { /* 실패 시 무시 */ }
  return '';
}

/** 데이터 디렉토리 경로 반환 (외부에서 사용) */
export function getDataDirectory(): string {
  return getDataDir();
}

/** 
 * 수동으로 추가된 누락된 문제 이미지를 폴더에서 스캔하여 데이터베이스에 반영
 */
export function rescanQuestionImages(workbookId: string): { success: boolean, addedCount: number, error?: string } {
  try {
    const dir = getQuestionsImageDir(workbookId);
    if (!fs.existsSync(dir)) return { success: false, error: '이미지 디렉토리를 찾을 수 없습니다.', addedCount: 0 };
    
    let questions = getQuestions(workbookId);

    // [중요 수정] 기존에는 /^P\d+_.+/ 문항을 일괄 삭제하여 정상 AI 분석 메타데이터(bbox/공통보기)가
    // 전부 유실되는 치명 버그가 있었음. 이제 기존 문항과 파일명을 그대로 보존하고 미등록 PNG만 안전 추가함.
    const existingFiles = new Set(
      questions.map(q => (q.imagePath ? path.basename(q.imagePath).toLowerCase() : '')).filter(Boolean)
    );
    const existingPageNumKeys = new Set(
      questions.map(q => `${q.page}::${normalizeNumber(q.number)}`)
    );
    
    const files = fs.readdirSync(dir);
    let addedCount = 0;
    
    for (const file of files) {
      const lower = file.toLowerCase();
      if (!lower.endsWith('.png')) continue;
      // 표지, 목차, 공통 보기 이미지는 개별 문제로 오등록하지 않도록 제외
      if (lower.startsWith('cover_') || lower.startsWith('toc_') || lower.includes('_shared_')) continue;
      if (existingFiles.has(lower)) continue;

      let basename = path.parse(file).name;
      let pageNum = 1;
      
      // P008_0018.png (또는 구버전 이중 접두사 P008_P008_0018.png) 분리 추출
      const match = basename.match(/^(?:P(\d+)_)+(.+)$/i);
      if (match) {
        pageNum = parseInt(match[1], 10);
        basename = match[2];
      }
      
      const num = normalizeNumber(basename);
      const pageNumKey = `${pageNum}::${num}`;
      
      if (!existingPageNumKeys.has(pageNumKey)) {
        questions.push({
          id: `q_manual_${Date.now()}_${Math.random().toString(36).slice(2,8)}`,
          number: `P${String(pageNum).padStart(3, '0')}_${num}`,
          page: pageNum,
          imagePath: path.join(dir, file),
          textContent: '',
          workbookId: workbookId,
          type: '미분류',
          bbox: { x: 0, y: 0, width: 0, height: 0 }
        });
        existingFiles.add(lower);
        existingPageNumKeys.add(pageNumKey);
        addedCount++;
      }
    }
    
    if (addedCount > 0) {
      questions.sort((a, b) => {
        if (a.page !== b.page) return a.page - b.page;
        const numA = parseInt(normalizeNumber(a.number), 10);
        const numB = parseInt(normalizeNumber(b.number), 10);
        if (!isNaN(numA) && !isNaN(numB) && numA !== numB) return numA - numB;
        return a.number.localeCompare(b.number);
      });
      saveQuestions(workbookId, questions);
      
      const workbooks = getWorkbooks();
      const wb = workbooks.find(w => w.id === workbookId);
      if (wb) {
        wb.totalQuestions = questions.length;
        saveWorkbook(wb);
      }
    }
    
    return { success: true, addedCount };
  } catch (error: any) {
    return { success: false, error: error.message, addedCount: 0 };
  }
}

/**
 * 외부에서 복사해온 이미지 폴더 스캔 및 자동 등록
 */
export function scanUnregisteredFolders(): { success: boolean, addedWorkbooks: number, error?: string } {
  try {
    const imagesDir = path.join(getDataDir(), 'images');
    if (!fs.existsSync(imagesDir)) {
      return { success: true, addedWorkbooks: 0 };
    }

    const workbooks = getWorkbooks();
    // 현재 등록된 문제집들이 사용하는 폴더명/경로 목록 수집
    const registeredDirs = new Set<string>();
    for (const wb of workbooks) {
      // getQuestionsImageDir(wb.id)의 폴더명 추출
      const safeName = wb.name.replace(/[\\/:*?"<>|]/g, '_');
      const shortId = wb.id.split('_').pop() || wb.id.substring(0, 6);
      registeredDirs.add(`${safeName}_${shortId}`);
      registeredDirs.add(wb.id); // 구버전 폴더명 대비
    }

    const allDirs = fs.readdirSync(imagesDir, { withFileTypes: true });
    let addedWorkbooks = 0;

    for (const dirent of allDirs) {
      if (!dirent.isDirectory()) continue;
      
      const folderName = dirent.name;
      if (!registeredDirs.has(folderName)) {
        // 미등록 폴더 발견!
        const fullPath = path.join(imagesDir, folderName);
        
        // 안에 이미지가 하나라도 있는지 확인
        const files = fs.readdirSync(fullPath);
        const imageFiles = files.filter(f => f.toLowerCase().endsWith('.png'));
        
        if (imageFiles.length === 0) continue; // 빈 폴더 무시

        // 폴더명 기반으로 이름 추출 (예: '수학의정석_1a2b3c' -> '수학의정석')
        let wbName = folderName;
        const lastUnderscore = folderName.lastIndexOf('_');
        if (lastUnderscore > 0) {
          wbName = folderName.substring(0, lastUnderscore);
        }

        const newWbId = `wb_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        
        const newWb: Workbook = {
          id: newWbId,
          name: wbName,
          fileName: folderName, // 원본 파일명 대신 폴더명 기록
          filePath: fullPath,
          type: 'student', // 기본적으로 학생용으로 등록
          folderName: '외부 연동 문제집', // UI에서 식별하기 쉽도록 폴더 지정
          analyzedAt: new Date().toISOString(),
          totalQuestions: 0,
          status: 'completed',
        };

        // 폴더명 변경 (새로운 ID 체계에 맞게)
        const safeName = newWb.name.replace(/[\\/:*?"<>|]/g, '_');
        const shortId = newWbId.split('_').pop() || newWbId.substring(0, 6);
        const newFolderName = `${safeName}_${shortId}`;
        const newFullPath = path.join(imagesDir, newFolderName);
        
        if (fullPath !== newFullPath) {
          fs.renameSync(fullPath, newFullPath);
        }

        // 문제 데이터 생성
        const questions: Question[] = [];
        for (const file of imageFiles) {
          let basename = path.parse(file).name;
          let pageNum = 1;
          const match = basename.match(/^P(\d+)_(.+)$/i);
          if (match) {
            pageNum = parseInt(match[1], 10);
            basename = match[2];
          }
          const num = normalizeNumber(basename);
          
          questions.push({
            id: `q_sync_${Date.now()}_${Math.random().toString(36).slice(2,8)}`,
            number: num,
            page: pageNum,
            imagePath: path.join(newFullPath, file),
            textContent: '',
            workbookId: newWbId,
            type: '미분류',
            bbox: { x: 0, y: 0, width: 0, height: 0 }
          });
        }
        
        // 정렬
        questions.sort((a, b) => {
           const numA = parseInt(a.number, 10);
           const numB = parseInt(b.number, 10);
           if (!isNaN(numA) && !isNaN(numB)) return numA - numB;
           return a.number.localeCompare(b.number);
        });

        newWb.totalQuestions = questions.length;
        
        // 저장
        saveQuestions(newWbId, questions);
        saveWorkbook(newWb);
        addedWorkbooks++;
      }
    }

    return { success: true, addedWorkbooks };
  } catch (error: any) {
    console.error('[DB] 미등록 폴더 스캔 실패:', error);
    return { success: false, addedWorkbooks: 0, error: error.message };
  }
}


// ================================================================
// sharedFolder.ts - 공유 폴더 기반 문제집(.odapbk) 및 오답노트(.pdf) 공유 모듈
//
// 왜 DB JSON 직접 공유 대신 파일 패키지(.odapbk) + PDF 복사 구조를 채택했는가?
// 여러 PC가 OneDrive / NAS / 네트워크 드라이브(\\서버\공유폴더)를 동시에 쓸 때
// workbooks.json이나 students.json 동시 쓰기 충돌·손실을 0%로 방지하기 위함
//
// 표준 폴더 구조:
//   {sharedFolderPath}/문제집/*.odapbk
//   {sharedFolderPath}/오답노트/{학생명}/*.pdf
// ================================================================

import * as fs from 'fs';
import * as path from 'path';
import AdmZip from 'adm-zip';
import { getAppSettings, getWorkbooks } from './database.js';
import { exportWorkbook, importWorkbook } from './libraryManager.js';
import { SharedWorkbookItem } from './types.js';

function sanitizeFileName(str: string | undefined, fallback: string): string {
  const cleaned = (str || '').replace(/[\/\\?%*:|"<>]/g, '_').trim();
  return cleaned || fallback;
}

export function getSharedSubdirs(sharedPath: string) {
  return {
    root: sharedPath,
    workbooksDir: path.join(sharedPath, '문제집'),
    odapnotesDir: path.join(sharedPath, '오답노트'),
  };
}

/**
 * 공유 폴더 경로 유효성 검사 및 표준 하위 폴더 초기화
 */
export function ensureSharedFolderReady(): {
  ok: boolean;
  dirs?: { root: string; workbooksDir: string; odapnotesDir: string };
  error?: string;
} {
  const settings = getAppSettings();
  const sharedPath = (settings.sharedFolderPath || '').trim();
  if (!sharedPath) {
    return { ok: false, error: '설정 탭에서 공유 폴더 경로를 먼저 지정해 주세요.' };
  }

  try {
    if (!fs.existsSync(sharedPath)) {
      fs.mkdirSync(sharedPath, { recursive: true });
    }
    const dirs = getSharedSubdirs(sharedPath);
    if (!fs.existsSync(dirs.workbooksDir)) fs.mkdirSync(dirs.workbooksDir, { recursive: true });
    if (!fs.existsSync(dirs.odapnotesDir)) fs.mkdirSync(dirs.odapnotesDir, { recursive: true });
    return { ok: true, dirs };
  } catch (err: any) {
    return {
      ok: false,
      error: `공유 폴더에 접근할 수 없습니다 (${sharedPath}): ${err?.message || err}`,
    };
  }
}

/**
 * 로컬 문제집 1권을 공유 폴더의 '문제집/'에 .odapbk 패키지로 원클릭 공유
 */
export async function shareWorkbookToFolder(
  workbookId: string
): Promise<{ success: boolean; sharedPath?: string; error?: string }> {
  const ready = ensureSharedFolderReady();
  if (!ready.ok || !ready.dirs) {
    return { success: false, error: ready.error };
  }

  const wb = getWorkbooks().find(w => w.id === workbookId);
  if (!wb) {
    return { success: false, error: '공유할 문제집을 찾을 수 없습니다.' };
  }

  const fileName = wb.publicationYear || wb.publisher || wb.grade
    ? `${sanitizeFileName(wb.publicationYear, '연도미상')}_${sanitizeFileName(wb.publisher, '출판사미상')}_${sanitizeFileName(wb.name, '문제집')}_${sanitizeFileName(wb.grade, '학년미상')}.odapbk`
    : `${sanitizeFileName(wb.name, '문제집')}_${workbookId.split('_').pop() || 'bk'}.odapbk`;

  const destPath = path.join(ready.dirs.workbooksDir, fileName);
  const res = await exportWorkbook(workbookId, destPath);
  if (!res.success) {
    return { success: false, error: res.error };
  }

  return { success: true, sharedPath: destPath };
}

/**
 * 공유 폴더 '문제집/' 안의 .odapbk 목록 조회 (로컬 보유 여부 포함)
 */
export function listSharedWorkbooks(): {
  success: boolean;
  items: SharedWorkbookItem[];
  sharedPath?: string;
  error?: string;
} {
  const ready = ensureSharedFolderReady();
  if (!ready.ok || !ready.dirs) {
    return { success: false, items: [], error: ready.error };
  }

  try {
    const localIds = new Set(getWorkbooks().map(w => w.id));
    const files = fs.readdirSync(ready.dirs.workbooksDir).filter(f => f.toLowerCase().endsWith('.odapbk'));
    const items: SharedWorkbookItem[] = [];

    for (const fileName of files) {
      const fullPath = path.join(ready.dirs.workbooksDir, fileName);
      let stat: fs.Stats;
      try {
        stat = fs.statSync(fullPath);
      } catch {
        continue;
      }

      let workbookId: string | undefined;
      let workbookName: string | undefined;
      let totalQuestions: number | undefined;
      try {
        const zip = new AdmZip(fullPath);
        const wbEntry = zip.getEntry('workbook.json');
        if (wbEntry) {
          const meta = JSON.parse(wbEntry.getData().toString('utf-8'));
          workbookId = meta.id;
          workbookName = meta.name;
          totalQuestions = meta.totalQuestions;
        }
      } catch {
        /* 메타데이터 파싱 실패 시 파일명만 표시 */
      }

      items.push({
        fileName,
        filePath: fullPath,
        sizeBytes: stat.size,
        modifiedAt: stat.mtime.toISOString(),
        workbookId,
        workbookName: workbookName || path.basename(fileName, '.odapbk'),
        totalQuestions,
        alreadyImported: workbookId ? localIds.has(workbookId) : false,
      });
    }

    items.sort((a, b) => new Date(b.modifiedAt).getTime() - new Date(a.modifiedAt).getTime());
    return { success: true, items, sharedPath: ready.dirs.workbooksDir };
  } catch (err: any) {
    return { success: false, items: [], error: err?.message || String(err) };
  }
}

/**
 * 공유 폴더의 .odapbk 문제집을 로컬로 원클릭 가져오기
 */
export async function importSharedWorkbook(
  filePath: string
): Promise<{ success: boolean; workbookId?: string; error?: string }> {
  if (!filePath || !fs.existsSync(filePath)) {
    return { success: false, error: '공유 파일이 존재하지 않습니다.' };
  }
  return importWorkbook(filePath);
}

/**
 * 생성된 오답노트 PDF (및 답안지 PDF)를 공유 폴더의 '오답노트/{학생명}/'에 복사
 */
export function shareOdapNoteToFolder(
  notePath: string,
  answerPath?: string | null,
  studentName?: string
): {
  success: boolean;
  copiedNotePath?: string;
  copiedAnswerPath?: string | null;
  error?: string;
} {
  const ready = ensureSharedFolderReady();
  if (!ready.ok || !ready.dirs) {
    return { success: false, error: ready.error };
  }

  try {
    if (!notePath || !fs.existsSync(notePath)) {
      return { success: false, error: '공유할 오답노트 PDF 파일을 찾을 수 없습니다.' };
    }

    const targetDir = studentName
      ? path.join(ready.dirs.odapnotesDir, sanitizeFileName(studentName, '미지정학생'))
      : ready.dirs.odapnotesDir;

    if (!fs.existsSync(targetDir)) {
      fs.mkdirSync(targetDir, { recursive: true });
    }

    const copiedNotePath = path.join(targetDir, path.basename(notePath));
    fs.copyFileSync(notePath, copiedNotePath);

    let copiedAnswerPath: string | null = null;
    if (answerPath && fs.existsSync(answerPath)) {
      copiedAnswerPath = path.join(targetDir, path.basename(answerPath));
      fs.copyFileSync(answerPath, copiedAnswerPath);
    }

    return { success: true, copiedNotePath, copiedAnswerPath };
  } catch (err: any) {
    return { success: false, error: `공유 폴더 복사 실패: ${err?.message || err}` };
  }
}

// ================================================================
// cloudLibrary.ts - 중앙 공유 서버(Railway + S3 Bucket) 연동 모듈
//
// 왜 스트리밍 방식(http/https + fs.createReadStream/WriteStream)을 사용하는가?
// 완권 문제집(.odapbk)은 50~200MB에 달하므로 메모리에 통째로 버퍼링하지 않고
// 디스크↔버킷 Presigned URL 간 스트리밍 전송으로 RAM 사용량을 최소화하고
// 실시간 업로드·다운로드 진행률(%)을 UI에 표시하기 위함
// ================================================================

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as http from 'http';
import * as https from 'https';
import { getAppSettings, getWorkbooks } from './database.js';
import { exportWorkbook, importWorkbook } from './libraryManager.js';
import { CloudTreeResult, CloudWorkbookItem } from './types.js';

export const DEFAULT_CLOUD_SERVER_URL = 'https://odapnote-storage-server-production.up.railway.app';

export type CloudTransferProgressCallback = (data: {
  workbookId: string;
  direction: 'upload' | 'download';
  message: string;
  percent: number;
}) => void;

function getCloudBaseUrl(): string {
  const settings = getAppSettings();
  return (settings.cloudServerUrl || DEFAULT_CLOUD_SERVER_URL).trim().replace(/\/+$/, '');
}

async function cloudFetchJson<T>(
  apiPath: string,
  authToken: string,
  options: { method?: string; body?: unknown } = {}
): Promise<T> {
  if (!authToken) {
    throw new Error('로그인 세션 토큰이 없습니다. 다시 로그인해 주세요.');
  }

  const baseUrl = getCloudBaseUrl();
  const res = await fetch(`${baseUrl}${apiPath}`, {
    method: options.method || 'GET',
    headers: {
      Authorization: `Bearer ${authToken}`,
      ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  const text = await res.text();
  let parsed: any = {};
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    throw new Error(`공유 서버 응답을 해석할 수 없습니다. (HTTP ${res.status})`);
  }

  if (!res.ok) {
    throw new Error(parsed?.error || `공유 서버 요청 실패 (HTTP ${res.status})`);
  }
  return parsed as T;
}

function getTempDir(): string {
  const dir = path.join(os.tmpdir(), 'odapnote_cloud_tmp');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function safeUnlink(filePath: string): void {
  try {
    if (filePath && fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch {
    /* 임시 파일 정리 실패 무시 */
  }
}

function streamFileToPresignedUrl(
  urlStr: string,
  filePath: string,
  totalBytes: number,
  onPct: (pct: number) => void
): Promise<void> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlStr);
    const transport = parsed.protocol === 'http:' ? http : https;
    const req = transport.request(
      parsed,
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(totalBytes),
        },
      },
      (res) => {
        let errBody = '';
        res.on('data', (chunk) => {
          if ((res.statusCode || 0) >= 400) errBody += chunk.toString();
        });
        res.on('end', () => {
          if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
            resolve();
          } else {
            reject(new Error(`버킷 업로드 실패 (HTTP ${res.statusCode}): ${errBody.slice(0, 200)}`));
          }
        });
      }
    );

    req.on('error', reject);

    let sent = 0;
    const rs = fs.createReadStream(filePath);
    rs.on('data', (chunk) => {
      sent += chunk.length;
      if (totalBytes > 0) {
        onPct(Math.min(100, Math.round((sent / totalBytes) * 100)));
      }
    });
    rs.on('error', (err) => {
      req.destroy(err);
      reject(err);
    });
    rs.pipe(req);
  });
}

function streamPresignedUrlToFile(
  urlStr: string,
  destPath: string,
  onPct: (pct: number) => void
): Promise<void> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlStr);
    const transport = parsed.protocol === 'http:' ? http : https;
    const req = transport.get(parsed, (res) => {
      if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        streamPresignedUrlToFile(res.headers.location, destPath, onPct).then(resolve, reject);
        return;
      }
      if (!res.statusCode || res.statusCode >= 400) {
        reject(new Error(`버킷 다운로드 실패 (HTTP ${res.statusCode})`));
        return;
      }

      const totalBytes = Number(res.headers['content-length'] || 0);
      let received = 0;
      const ws = fs.createWriteStream(destPath);

      res.on('data', (chunk) => {
        received += chunk.length;
        if (totalBytes > 0) {
          onPct(Math.min(100, Math.round((received / totalBytes) * 100)));
        }
      });
      ws.on('finish', resolve);
      ws.on('error', reject);
      res.on('error', (err) => {
        ws.destroy();
        reject(err);
      });
      res.pipe(ws);
    });

    req.on('error', reject);
  });
}

/**
 * 공유 서버 전체 폴더·문제집·휴지통 목록 조회 (로컬 보유 여부 대조 포함)
 */
export async function getCloudTree(authToken: string): Promise<CloudTreeResult> {
  try {
    const data = await cloudFetchJson<CloudTreeResult>('/api/cloud/tree', authToken);
    const localMap = new Map(getWorkbooks().map((w) => [w.id, w]));

    const workbooks = (data.workbooks || []).map((wb) => {
      const local = localMap.get(wb.id);
      return {
        ...wb,
        alreadyImported: Boolean(local),
        localUpdatedAt: local?.analyzedAt,
      };
    });

    return {
      success: true,
      folders: data.folders || [],
      workbooks,
      trash: data.trash || [],
      retentionDays: data.retentionDays ?? 30,
      autoPurgedCount: data.autoPurgedCount ?? 0,
    };
  } catch (err: any) {
    return {
      success: false,
      folders: [],
      workbooks: [],
      trash: [],
      error: err?.message || String(err),
    };
  }
}

export async function createCloudFolder(
  authToken: string,
  folderPath: string
): Promise<{ success: boolean; folderPath?: string; error?: string }> {
  try {
    const res = await cloudFetchJson<{ success: boolean; folderPath: string }>('/api/cloud/folders', authToken, {
      method: 'POST',
      body: { path: folderPath },
    });
    return { success: true, folderPath: res.folderPath };
  } catch (err: any) {
    return { success: false, error: err?.message || String(err) };
  }
}

export async function renameCloudFolder(
  authToken: string,
  fromPath: string,
  toPath: string
): Promise<{ success: boolean; error?: string }> {
  try {
    await cloudFetchJson('/api/cloud/folders', authToken, {
      method: 'PATCH',
      body: { fromPath, toPath },
    });
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err?.message || String(err) };
  }
}

export async function deleteCloudFolder(
  authToken: string,
  folderPath: string
): Promise<{ success: boolean; movedToTrashCount?: number; error?: string }> {
  try {
    const res = await cloudFetchJson<{ movedToTrashCount?: number }>('/api/cloud/folders', authToken, {
      method: 'DELETE',
      body: { path: folderPath },
    });
    return { success: true, movedToTrashCount: res.movedToTrashCount ?? 0 };
  } catch (err: any) {
    return { success: false, error: err?.message || String(err) };
  }
}

/**
 * 로컬 분석 완료 문제집을 .odapbk 패키지로 묶어 공유 서버의 지정 폴더로 업로드
 */
export async function uploadWorkbookToCloud(
  authToken: string,
  workbookId: string,
  folderPath: string,
  onProgress?: CloudTransferProgressCallback
): Promise<{ success: boolean; workbook?: CloudWorkbookItem; error?: string }> {
  const tmpPath = path.join(getTempDir(), `up_${workbookId}_${Date.now()}.odapbk`);

  try {
    const wb = getWorkbooks().find((w) => w.id === workbookId);
    if (!wb) {
      return { success: false, error: '업로드할 로컬 문제집을 찾을 수 없습니다.' };
    }
    if (wb.status && wb.status !== 'completed') {
      return { success: false, error: '분석이 완료된 문제집만 공유 서버에 올릴 수 있습니다.' };
    }

    onProgress?.({ workbookId, direction: 'upload', message: '문제집 패키지 압축 중...', percent: 10 });
    const exportRes = await exportWorkbook(workbookId, tmpPath);
    if (!exportRes.success || !fs.existsSync(tmpPath)) {
      return { success: false, error: exportRes.error || '문제집 패키징 실패' };
    }

    const sizeBytes = fs.statSync(tmpPath).size;
    onProgress?.({ workbookId, direction: 'upload', message: '업로드 경로 발급 중...', percent: 18 });

    const { uploadUrl } = await cloudFetchJson<{ uploadUrl: string }>(
      '/api/cloud/workbooks/upload-url',
      authToken,
      { method: 'POST', body: { workbookId, sizeBytes } }
    );

    let lastPct = -1;
    await streamFileToPresignedUrl(uploadUrl, tmpPath, sizeBytes, (pct) => {
      const mapped = 20 + Math.round(pct * 0.72);
      if (mapped !== lastPct) {
        lastPct = mapped;
        onProgress?.({
          workbookId,
          direction: 'upload',
          message: `공유 서버로 업로드 중... (${pct}%)`,
          percent: mapped,
        });
      }
    });

    onProgress?.({ workbookId, direction: 'upload', message: '목록에 등록 중...', percent: 95 });
    const completeRes = await cloudFetchJson<{ workbook: CloudWorkbookItem }>(
      '/api/cloud/workbooks/complete',
      authToken,
      {
        method: 'POST',
        body: {
          workbookId: wb.id,
          name: wb.name,
          fileName: wb.fileName,
          type: wb.type,
          totalQuestions: wb.totalQuestions,
          grade: wb.grade,
          publicationYear: wb.publicationYear,
          publisher: wb.publisher,
          folderPath,
          sizeBytes,
        },
      }
    );

    onProgress?.({ workbookId, direction: 'upload', message: '업로드 완료!', percent: 100 });
    return { success: true, workbook: completeRes.workbook };
  } catch (err: any) {
    return { success: false, error: err?.message || String(err) };
  } finally {
    safeUnlink(tmpPath);
  }
}

/**
 * 공유 서버의 문제집을 로컬 PC의 내 문제집 라이브러리로 다운로드 및 자동 등록
 */
export async function downloadWorkbookFromCloud(
  authToken: string,
  workbookId: string,
  onProgress?: CloudTransferProgressCallback
): Promise<{ success: boolean; workbookId?: string; error?: string }> {
  const tmpPath = path.join(getTempDir(), `down_${workbookId}_${Date.now()}.odapbk`);

  try {
    onProgress?.({ workbookId, direction: 'download', message: '다운로드 URL 확인 중...', percent: 8 });
    const { downloadUrl, workbook } = await cloudFetchJson<{
      downloadUrl: string;
      workbook: CloudWorkbookItem;
    }>(`/api/cloud/workbooks/${encodeURIComponent(workbookId)}/download-url`, authToken);

    let lastPct = -1;
    await streamPresignedUrlToFile(downloadUrl, tmpPath, (pct) => {
      const mapped = 10 + Math.round(pct * 0.72);
      if (mapped !== lastPct) {
        lastPct = mapped;
        onProgress?.({
          workbookId,
          direction: 'download',
          message: `공유 서버에서 내려받는 중... (${pct}%)`,
          percent: mapped,
        });
      }
    });

    onProgress?.({ workbookId, direction: 'download', message: '내 문제집 라이브러리에 등록 중...', percent: 88 });
    const fallbackFolder = workbook?.folderPath
      ? workbook.folderPath.split('/').pop() || workbook.folderPath
      : undefined;
    const importRes = await importWorkbook(tmpPath, fallbackFolder);
    if (!importRes.success) {
      return { success: false, error: importRes.error || '로컬 라이브러리 등록 실패' };
    }

    onProgress?.({ workbookId, direction: 'download', message: '다운로드 완료!', percent: 100 });
    return { success: true, workbookId: importRes.workbookId };
  } catch (err: any) {
    return { success: false, error: err?.message || String(err) };
  } finally {
    safeUnlink(tmpPath);
  }
}

export async function moveCloudWorkbook(
  authToken: string,
  workbookId: string,
  folderPath: string
): Promise<{ success: boolean; error?: string }> {
  try {
    await cloudFetchJson(`/api/cloud/workbooks/${encodeURIComponent(workbookId)}/move`, authToken, {
      method: 'PATCH',
      body: { folderPath },
    });
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err?.message || String(err) };
  }
}

export async function deleteCloudWorkbook(
  authToken: string,
  workbookId: string
): Promise<{ success: boolean; retentionDays?: number; error?: string }> {
  try {
    const res = await cloudFetchJson<{ retentionDays?: number }>(
      `/api/cloud/workbooks/${encodeURIComponent(workbookId)}`,
      authToken,
      { method: 'DELETE' }
    );
    return { success: true, retentionDays: res.retentionDays ?? 30 };
  } catch (err: any) {
    return { success: false, error: err?.message || String(err) };
  }
}

export async function restoreCloudWorkbook(
  authToken: string,
  workbookId: string,
  folderPath?: string
): Promise<{ success: boolean; error?: string }> {
  try {
    await cloudFetchJson(`/api/cloud/trash/${encodeURIComponent(workbookId)}/restore`, authToken, {
      method: 'POST',
      body: folderPath !== undefined ? { folderPath } : {},
    });
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err?.message || String(err) };
  }
}

export async function purgeCloudTrashItem(
  authToken: string,
  workbookId: string
): Promise<{ success: boolean; error?: string }> {
  try {
    await cloudFetchJson(`/api/cloud/trash/${encodeURIComponent(workbookId)}`, authToken, {
      method: 'DELETE',
    });
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err?.message || String(err) };
  }
}

export async function emptyCloudTrash(
  authToken: string
): Promise<{ success: boolean; purgedCount?: number; error?: string }> {
  try {
    const res = await cloudFetchJson<{ purgedCount?: number }>('/api/cloud/trash', authToken, {
      method: 'DELETE',
    });
    return { success: true, purgedCount: res.purgedCount ?? 0 };
  } catch (err: any) {
    return { success: false, error: err?.message || String(err) };
  }
}

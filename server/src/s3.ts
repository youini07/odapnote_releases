// ================================================================
// s3.ts - Railway S3 호환 Object Storage 클라이언트 및 카탈로그/휴지통 관리
//
// 왜 모든 폴더·메타데이터를 버킷에 저장하는가?
// 별도 SQL DB 비용 없이도 서버 재시작/재배포 후 데이터가 100% 영구 보존되며,
// 대용량 .odapbk 파일은 Presigned URL로 앱↔버킷 직통 전송해 서버 부하를 0으로 유지하기 위함
// ================================================================

import {
  S3Client,
  GetObjectCommand,
  PutObjectCommand,
  DeleteObjectCommand,
  ListObjectsV2Command,
  HeadObjectCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { CloudFolderRecord, CloudFoldersCatalog, CloudWorkbookMeta } from './types.js';

const FOLDERS_CATALOG_KEY = 'catalog/folders.json';
const META_PREFIX = 'meta/';
const WORKBOOK_PREFIX = 'workbooks/';
export const TRASH_RETENTION_DAYS = 30;
const TRASH_RETENTION_MS = TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000;

function getBucketName(): string {
  const name = process.env.S3_BUCKET || process.env.BUCKET || '';
  if (!name) throw new Error('S3_BUCKET 환경변수가 설정되지 않았습니다.');
  return name;
}

let cachedS3: S3Client | null = null;
export function getS3Client(): S3Client {
  if (cachedS3) return cachedS3;
  const endpoint = process.env.S3_ENDPOINT || process.env.ENDPOINT;
  const accessKeyId = process.env.S3_ACCESS_KEY_ID || process.env.ACCESS_KEY_ID || '';
  const secretAccessKey = process.env.S3_SECRET_ACCESS_KEY || process.env.SECRET_ACCESS_KEY || '';
  const region = process.env.S3_REGION || process.env.REGION || 'auto';
  const forcePathStyle = process.env.S3_FORCE_PATH_STYLE === 'true';

  if (!endpoint || !accessKeyId || !secretAccessKey) {
    throw new Error('Object Storage(S3) 연결 환경변수가 불완전합니다.');
  }

  cachedS3 = new S3Client({
    region,
    endpoint,
    forcePathStyle,
    credentials: { accessKeyId, secretAccessKey },
    // S3 호환 버킷 Presigned PUT 시 불필요한 체크섬 헤더 서명 충돌 방지
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
  return cachedS3;
}

// 폴더 목록 동시 수정 경합을 막기 위한 단일 프로세스 직렬화 잠금
let catalogLock: Promise<void> = Promise.resolve();
export async function withCatalogLock<T>(fn: () => Promise<T>): Promise<T> {
  const prev = catalogLock;
  let release!: () => void;
  catalogLock = new Promise<void>((res) => {
    release = res;
  });
  await prev;
  try {
    return await fn();
  } finally {
    release();
  }
}

/**
 * 경로 문자열을 안전한 윈도우 디렉토리 스타일의 정규화 경로로 변환
 * 예: " /고등수학//마플시너지/ " -> "고등수학/마플시너지"
 */
export function normalizeFolderPath(rawPath: string | undefined | null): string {
  if (!rawPath) return '';
  const cleaned = String(rawPath)
    .replace(/\\/g, '/')
    .split('/')
    .map((seg) => seg.trim())
    .filter((seg) => seg.length > 0 && seg !== '.' && seg !== '..')
    .map((seg) => seg.replace(/[*?:"<>|]/g, '_'));
  return cleaned.join('/');
}

/**
 * 상위 계층 경로까지 모두 전개 (예: "a/b/c" -> ["a", "a/b", "a/b/c"])
 */
export function expandAncestorPaths(folderPath: string): string[] {
  const norm = normalizeFolderPath(folderPath);
  if (!norm) return [];
  const parts = norm.split('/');
  const res: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    res.push(parts.slice(0, i + 1).join('/'));
  }
  return res;
}

export function sanitizeWorkbookId(rawId: string): string {
  const cleaned = String(rawId || '').replace(/[^a-zA-Z0-9가-힣_-]/g, '');
  if (!cleaned) throw new Error('유효하지 않은 문제집 ID입니다.');
  return cleaned;
}

export function getMetaKey(workbookId: string): string {
  return `${META_PREFIX}${sanitizeWorkbookId(workbookId)}.json`;
}

export function getWorkbookObjectKey(workbookId: string): string {
  return `${WORKBOOK_PREFIX}${sanitizeWorkbookId(workbookId)}.odapbk`;
}

async function readJsonObject<T>(key: string): Promise<T | null> {
  try {
    const res = await getS3Client().send(
      new GetObjectCommand({ Bucket: getBucketName(), Key: key })
    );
    const body = await res.Body?.transformToString('utf-8');
    if (!body) return null;
    return JSON.parse(body) as T;
  } catch (err: any) {
    if (err?.name === 'NoSuchKey' || err?.$metadata?.httpStatusCode === 404) {
      return null;
    }
    throw err;
  }
}

async function writeJsonObject(key: string, data: unknown): Promise<void> {
  await getS3Client().send(
    new PutObjectCommand({
      Bucket: getBucketName(),
      Key: key,
      Body: JSON.stringify(data, null, 2),
      ContentType: 'application/json; charset=utf-8',
    })
  );
}

export async function deleteBucketObject(key: string): Promise<void> {
  try {
    await getS3Client().send(
      new DeleteObjectCommand({ Bucket: getBucketName(), Key: key })
    );
  } catch (err: any) {
    if (err?.name !== 'NoSuchKey' && err?.$metadata?.httpStatusCode !== 404) {
      throw err;
    }
  }
}

export async function headWorkbookObject(workbookId: string): Promise<{ exists: boolean; sizeBytes: number }> {
  try {
    const res = await getS3Client().send(
      new HeadObjectCommand({ Bucket: getBucketName(), Key: getWorkbookObjectKey(workbookId) })
    );
    return { exists: true, sizeBytes: Number(res.ContentLength || 0) };
  } catch (err: any) {
    if (err?.name === 'NotFound' || err?.$metadata?.httpStatusCode === 404) {
      return { exists: false, sizeBytes: 0 };
    }
    throw err;
  }
}

// ===================== 폴더 카탈로그 관리 =====================

export async function readFoldersCatalog(): Promise<CloudFoldersCatalog> {
  const existing = await readJsonObject<CloudFoldersCatalog>(FOLDERS_CATALOG_KEY);
  if (!existing || !Array.isArray(existing.folders)) {
    return { folders: [], updatedAt: new Date().toISOString() };
  }
  return existing;
}

export async function writeFoldersCatalog(folders: CloudFolderRecord[]): Promise<CloudFoldersCatalog> {
  const dedup = new Map<string, CloudFolderRecord>();
  for (const f of folders) {
    const norm = normalizeFolderPath(f.path);
    if (!norm) continue;
    if (!dedup.has(norm)) {
      dedup.set(norm, { ...f, path: norm });
    }
  }
  const sorted = Array.from(dedup.values()).sort((a, b) => a.path.localeCompare(b.path, 'ko'));
  const catalog: CloudFoldersCatalog = {
    folders: sorted,
    updatedAt: new Date().toISOString(),
  };
  await writeJsonObject(FOLDERS_CATALOG_KEY, catalog);
  return catalog;
}

/**
 * 경로에 포함된 모든 상위 폴더까지 자동으로 생성 보장
 */
export async function ensureFolderPathExists(folderPath: string, createdBy: string): Promise<void> {
  const ancestors = expandAncestorPaths(folderPath);
  if (ancestors.length === 0) return;

  await withCatalogLock(async () => {
    const catalog = await readFoldersCatalog();
    const existingSet = new Set(catalog.folders.map((f) => f.path));
    const now = new Date().toISOString();
    let changed = false;

    for (const p of ancestors) {
      if (!existingSet.has(p)) {
        catalog.folders.push({ path: p, createdAt: now, createdBy });
        existingSet.add(p);
        changed = true;
      }
    }
    if (changed) {
      await writeFoldersCatalog(catalog.folders);
    }
  });
}

// ===================== 문제집 메타 & 30일 휴지통 관리 =====================

export async function getWorkbookMeta(workbookId: string): Promise<CloudWorkbookMeta | null> {
  return readJsonObject<CloudWorkbookMeta>(getMetaKey(workbookId));
}

export async function saveWorkbookMeta(meta: CloudWorkbookMeta): Promise<void> {
  await writeJsonObject(getMetaKey(meta.id), meta);
}

/**
 * 버킷에서 전체 문제집 메타데이터를 읽으면서 30일 만료 휴지통 항목을 자동 영구 삭제
 */
export async function listAllWorkbookMetasWithAutoPurge(): Promise<{
  active: CloudWorkbookMeta[];
  trash: CloudWorkbookMeta[];
  autoPurgedCount: number;
}> {
  const s3 = getS3Client();
  const bucket = getBucketName();
  const keys: string[] = [];
  let continuationToken: string | undefined;

  do {
    const listRes = await s3.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: META_PREFIX,
        ContinuationToken: continuationToken,
      })
    );
    for (const obj of listRes.Contents || []) {
      if (obj.Key && obj.Key.endsWith('.json')) {
        keys.push(obj.Key);
      }
    }
    continuationToken = listRes.IsTruncated ? listRes.NextContinuationToken : undefined;
  } while (continuationToken);

  const metas: CloudWorkbookMeta[] = [];
  const BATCH_SIZE = 15;
  for (let i = 0; i < keys.length; i += BATCH_SIZE) {
    const batch = keys.slice(i, i + BATCH_SIZE);
    const loaded = await Promise.all(batch.map((k) => readJsonObject<CloudWorkbookMeta>(k)));
    for (const m of loaded) {
      if (m && m.id) metas.push(m);
    }
  }

  const nowMs = Date.now();
  const active: CloudWorkbookMeta[] = [];
  const trash: CloudWorkbookMeta[] = [];
  let autoPurgedCount = 0;

  for (const meta of metas) {
    if (meta.deletedAt) {
      const purgeMs = meta.purgeAt
        ? Date.parse(meta.purgeAt)
        : Date.parse(meta.deletedAt) + TRASH_RETENTION_MS;

      if (!isNaN(purgeMs) && nowMs >= purgeMs) {
        // 30일 경과 항목 자동 영구 삭제
        try {
          await permanentlyDeleteWorkbook(meta.id);
          autoPurgedCount++;
        } catch (e) {
          console.error(`[AutoPurge] ${meta.id} 영구 삭제 실패:`, e);
          trash.push(meta);
        }
      } else {
        trash.push(meta);
      }
    } else {
      active.push(meta);
    }
  }

  active.sort((a, b) => Date.parse(b.updatedAt || b.createdAt) - Date.parse(a.updatedAt || a.createdAt));
  trash.sort((a, b) => Date.parse(b.deletedAt || '') - Date.parse(a.deletedAt || ''));

  return { active, trash, autoPurgedCount };
}

export async function softDeleteWorkbookMeta(
  meta: CloudWorkbookMeta,
  deletedBy: string
): Promise<CloudWorkbookMeta> {
  const now = new Date();
  const purgeAt = new Date(now.getTime() + TRASH_RETENTION_MS);
  const updated: CloudWorkbookMeta = {
    ...meta,
    originalFolderPath: meta.folderPath,
    deletedAt: now.toISOString(),
    deletedBy,
    purgeAt: purgeAt.toISOString(),
    updatedAt: now.toISOString(),
  };
  await saveWorkbookMeta(updated);
  return updated;
}

export async function permanentlyDeleteWorkbook(workbookId: string): Promise<void> {
  await Promise.all([
    deleteBucketObject(getWorkbookObjectKey(workbookId)),
    deleteBucketObject(getMetaKey(workbookId)),
  ]);
}

export async function createUploadPresignedUrl(workbookId: string): Promise<{ uploadUrl: string; objectKey: string }> {
  const objectKey = getWorkbookObjectKey(workbookId);
  const cmd = new PutObjectCommand({
    Bucket: getBucketName(),
    Key: objectKey,
    ContentType: 'application/octet-stream',
  });
  const uploadUrl = await getSignedUrl(getS3Client(), cmd, { expiresIn: 15 * 60 });
  return { uploadUrl, objectKey };
}

export async function createDownloadPresignedUrl(workbookId: string): Promise<string> {
  const cmd = new GetObjectCommand({
    Bucket: getBucketName(),
    Key: getWorkbookObjectKey(workbookId),
  });
  return getSignedUrl(getS3Client(), cmd, { expiresIn: 15 * 60 });
}

export async function checkBucketHealth(): Promise<boolean> {
  await getS3Client().send(
    new ListObjectsV2Command({ Bucket: getBucketName(), MaxKeys: 1 })
  );
  return true;
}

// ================================================================
// index.ts - 오답노트 클라우드 공유 서버 엔트리포인트
//
// 기능:
// 1. 로그인한 모든 계정이 공용으로 사용 가능한 문제집 클라우드 서재
// 2. 윈도우 탐색기 스타일 다단계 폴더 분류 (생성/이름변경/이동/삭제)
// 3. Presigned URL 기반 .odapbk 직통 고속 업로드·다운로드
// 4. 휴지통 30일 보관 (복구 / 개별 영구 삭제 / 비우기 / 30일 경과 자동 파기)
// ================================================================

import express from 'express';
import cors from 'cors';
import { requireAuth, AuthedRequest } from './auth.js';
import {
  TRASH_RETENTION_DAYS,
  withCatalogLock,
  normalizeFolderPath,
  expandAncestorPaths,
  sanitizeWorkbookId,
  readFoldersCatalog,
  writeFoldersCatalog,
  ensureFolderPathExists,
  getWorkbookMeta,
  saveWorkbookMeta,
  listAllWorkbookMetasWithAutoPurge,
  softDeleteWorkbookMeta,
  permanentlyDeleteWorkbook,
  headWorkbookObject,
  createUploadPresignedUrl,
  createDownloadPresignedUrl,
  checkBucketHealth,
} from './s3.js';
import { CloudWorkbookMeta } from './types.js';

const app = express();
const PORT = Number(process.env.PORT || 8080);

app.use(cors());
app.use(express.json({ limit: '2mb' }));

function calcDaysRemaining(purgeAt: string | null): number {
  if (!purgeAt) return TRASH_RETENTION_DAYS;
  const diffMs = Date.parse(purgeAt) - Date.now();
  return Math.max(0, Math.ceil(diffMs / (24 * 60 * 60 * 1000)));
}

/**
 * 헬스체크 (인증 불필요 - Railway 헬스프로브용)
 */
app.get('/health', async (_req, res) => {
  try {
    await checkBucketHealth();
    res.status(200).json({ status: 'ok', service: 'odapnote-storage-server', bucket: 'connected' });
  } catch (err: any) {
    res.status(503).json({ status: 'degraded', error: err?.message || String(err) });
  }
});

/**
 * 전체 디렉토리 트리 + 활성 문제집 + 휴지통 목록 조회
 * 조회 시 30일 만료 항목도 함께 자동 정리
 */
app.get('/api/cloud/tree', requireAuth, async (_req: AuthedRequest, res) => {
  try {
    const [catalog, metasResult] = await Promise.all([
      readFoldersCatalog(),
      listAllWorkbookMetasWithAutoPurge(),
    ]);

    // 활성 문제집에 등록된 폴더가 catalog에 누락되었으면 보완
    const folderMap = new Map(catalog.folders.map((f) => [f.path, f]));
    for (const wb of metasResult.active) {
      for (const anc of expandAncestorPaths(wb.folderPath)) {
        if (!folderMap.has(anc)) {
          folderMap.set(anc, { path: anc, createdAt: wb.createdAt, createdBy: wb.uploadedBy });
        }
      }
    }

    const folders = Array.from(folderMap.values()).sort((a, b) => a.path.localeCompare(b.path, 'ko'));
    const trash = metasResult.trash.map((t) => ({
      ...t,
      daysRemaining: calcDaysRemaining(t.purgeAt),
    }));

    res.status(200).json({
      success: true,
      folders,
      workbooks: metasResult.active,
      trash,
      retentionDays: TRASH_RETENTION_DAYS,
      autoPurgedCount: metasResult.autoPurgedCount,
    });
  } catch (err: any) {
    console.error('[/api/cloud/tree Error]', err);
    res.status(500).json({ error: err?.message || '공유 서버 목록을 불러오지 못했습니다.' });
  }
});

/**
 * 새 폴더(또는 중첩 폴더) 생성
 */
app.post('/api/cloud/folders', requireAuth, async (req: AuthedRequest, res) => {
  try {
    const folderPath = normalizeFolderPath(req.body?.path);
    if (!folderPath) {
      res.status(400).json({ error: '유효한 폴더 이름을 입력해 주세요.' });
      return;
    }

    await ensureFolderPathExists(folderPath, req.authUser?.displayName || '사용자');
    const catalog = await readFoldersCatalog();
    res.status(201).json({ success: true, folderPath, folders: catalog.folders });
  } catch (err: any) {
    console.error('[POST /api/cloud/folders Error]', err);
    res.status(500).json({ error: err?.message || '폴더 생성에 실패했습니다.' });
  }
});

/**
 * 폴더 이름 변경 또는 상위 폴더로 이동 (하위 폴더 및 내부 문제집 경로 일괄 변경)
 */
app.patch('/api/cloud/folders', requireAuth, async (req: AuthedRequest, res) => {
  try {
    const fromPath = normalizeFolderPath(req.body?.fromPath);
    const toPath = normalizeFolderPath(req.body?.toPath);
    if (!fromPath || !toPath) {
      res.status(400).json({ error: '변경 전/후 폴더 경로가 모두 필요합니다.' });
      return;
    }
    if (fromPath === toPath) {
      res.status(200).json({ success: true, fromPath, toPath });
      return;
    }
    if (toPath.startsWith(`${fromPath}/`)) {
      res.status(400).json({ error: '폴더를 자기 자신의 하위 폴더로 이동할 수 없습니다.' });
      return;
    }

    const rewritePath = (p: string): string => {
      if (p === fromPath) return toPath;
      if (p.startsWith(`${fromPath}/`)) return `${toPath}${p.slice(fromPath.length)}`;
      return p;
    };

    const userDisplay = req.authUser?.displayName || '사용자';

    await withCatalogLock(async () => {
      const catalog = await readFoldersCatalog();
      const now = new Date().toISOString();
      const nextFolders = catalog.folders.map((f) => ({
        ...f,
        path: rewritePath(f.path),
      }));
      for (const anc of expandAncestorPaths(toPath)) {
        if (!nextFolders.some((f) => f.path === anc)) {
          nextFolders.push({ path: anc, createdAt: now, createdBy: userDisplay });
        }
      }
      await writeFoldersCatalog(nextFolders);
    });

    const { active } = await listAllWorkbookMetasWithAutoPurge();
    const targets = active.filter((w) => w.folderPath === fromPath || w.folderPath.startsWith(`${fromPath}/`));
    await Promise.all(
      targets.map((w) =>
        saveWorkbookMeta({
          ...w,
          folderPath: rewritePath(w.folderPath),
          updatedAt: new Date().toISOString(),
        })
      )
    );

    res.status(200).json({ success: true, fromPath, toPath, updatedWorkbooks: targets.length });
  } catch (err: any) {
    console.error('[PATCH /api/cloud/folders Error]', err);
    res.status(500).json({ error: err?.message || '폴더 변경에 실패했습니다.' });
  }
});

/**
 * 폴더 삭제 (안에 있는 문제집들은 즉시 파기하지 않고 안전하게 휴지통 30일 보관으로 이동)
 */
app.delete('/api/cloud/folders', requireAuth, async (req: AuthedRequest, res) => {
  try {
    const targetPath = normalizeFolderPath((req.body?.path as string) || (req.query?.path as string));
    if (!targetPath) {
      res.status(400).json({ error: '삭제할 폴더 경로를 지정해 주세요.' });
      return;
    }

    const deleter = req.authUser?.displayName || '사용자';
    const { active } = await listAllWorkbookMetasWithAutoPurge();
    const inside = active.filter(
      (w) => w.folderPath === targetPath || w.folderPath.startsWith(`${targetPath}/`)
    );

    await Promise.all(inside.map((w) => softDeleteWorkbookMeta(w, deleter)));

    await withCatalogLock(async () => {
      const catalog = await readFoldersCatalog();
      const remaining = catalog.folders.filter(
        (f) => f.path !== targetPath && !f.path.startsWith(`${targetPath}/`)
      );
      await writeFoldersCatalog(remaining);
    });

    res.status(200).json({
      success: true,
      deletedFolder: targetPath,
      movedToTrashCount: inside.length,
    });
  } catch (err: any) {
    console.error('[DELETE /api/cloud/folders Error]', err);
    res.status(500).json({ error: err?.message || '폴더 삭제에 실패했습니다.' });
  }
});

/**
 * .odapbk 업로드용 Presigned PUT URL 발급
 */
app.post('/api/cloud/workbooks/upload-url', requireAuth, async (req: AuthedRequest, res) => {
  try {
    const workbookId = sanitizeWorkbookId(req.body?.workbookId);
    const { uploadUrl, objectKey } = await createUploadPresignedUrl(workbookId);
    res.status(200).json({ success: true, workbookId, uploadUrl, objectKey });
  } catch (err: any) {
    console.error('[POST /api/cloud/workbooks/upload-url Error]', err);
    res.status(400).json({ error: err?.message || '업로드 URL 발급에 실패했습니다.' });
  }
});

/**
 * .odapbk 업로드 완료 등록 (폴더 경로 보장 + 메타데이터 저장)
 */
app.post('/api/cloud/workbooks/complete', requireAuth, async (req: AuthedRequest, res) => {
  try {
    const body = req.body || {};
    const workbookId = sanitizeWorkbookId(body.workbookId || body.id);
    const folderPath = normalizeFolderPath(body.folderPath);
    const uploader = req.authUser?.displayName || '사용자';

    const head = await headWorkbookObject(workbookId);
    if (!head.exists) {
      res.status(400).json({ error: '스토리지 버킷에서 업로드된 파일을 확인할 수 없습니다.' });
      return;
    }

    if (folderPath) {
      await ensureFolderPathExists(folderPath, uploader);
    }

    const existing = await getWorkbookMeta(workbookId);
    const now = new Date().toISOString();
    const meta: CloudWorkbookMeta = {
      id: workbookId,
      name: String(body.name || existing?.name || '이름 없는 문제집').trim(),
      fileName: String(body.fileName || existing?.fileName || `${workbookId}.odapbk`),
      type: body.type === 'teacher' || body.type === 'teacher_quick' ? body.type : 'student',
      totalQuestions: Number(body.totalQuestions ?? existing?.totalQuestions ?? 0),
      grade: body.grade ? String(body.grade) : undefined,
      publicationYear: body.publicationYear ? String(body.publicationYear) : undefined,
      publisher: body.publisher ? String(body.publisher) : undefined,
      folderPath,
      sizeBytes: Number(body.sizeBytes || head.sizeBytes || 0),
      objectKey: `workbooks/${workbookId}.odapbk`,
      uploadedBy: uploader,
      createdAt: existing?.createdAt || now,
      updatedAt: now,
      deletedAt: null,
      deletedBy: null,
      purgeAt: null,
      originalFolderPath: null,
    };

    await saveWorkbookMeta(meta);
    res.status(200).json({ success: true, workbook: meta });
  } catch (err: any) {
    console.error('[POST /api/cloud/workbooks/complete Error]', err);
    res.status(500).json({ error: err?.message || '문제집 메타데이터 저장에 실패했습니다.' });
  }
});

/**
 * .odapbk 다운로드용 Presigned GET URL 발급
 */
app.get('/api/cloud/workbooks/:id/download-url', requireAuth, async (req: AuthedRequest, res) => {
  try {
    const workbookId = sanitizeWorkbookId(String(req.params.id || ''));
    const meta = await getWorkbookMeta(workbookId);
    if (!meta || meta.deletedAt) {
      res.status(404).json({ error: '공유 서버에서 해당 문제집을 찾을 수 없습니다.' });
      return;
    }

    const downloadUrl = await createDownloadPresignedUrl(workbookId);
    res.status(200).json({ success: true, downloadUrl, workbook: meta });
  } catch (err: any) {
    console.error('[GET /api/cloud/workbooks/:id/download-url Error]', err);
    res.status(500).json({ error: err?.message || '다운로드 URL 발급에 실패했습니다.' });
  }
});

/**
 * 문제집을 다른 폴더로 이동
 */
app.patch('/api/cloud/workbooks/:id/move', requireAuth, async (req: AuthedRequest, res) => {
  try {
    const workbookId = sanitizeWorkbookId(String(req.params.id || ''));
    const folderPath = normalizeFolderPath(req.body?.folderPath);
    const meta = await getWorkbookMeta(workbookId);
    if (!meta || meta.deletedAt) {
      res.status(404).json({ error: '이동할 문제집을 찾을 수 없습니다.' });
      return;
    }

    if (folderPath) {
      await ensureFolderPathExists(folderPath, req.authUser?.displayName || '사용자');
    }

    const updated: CloudWorkbookMeta = {
      ...meta,
      folderPath,
      updatedAt: new Date().toISOString(),
    };
    await saveWorkbookMeta(updated);
    res.status(200).json({ success: true, workbook: updated });
  } catch (err: any) {
    console.error('[PATCH /api/cloud/workbooks/:id/move Error]', err);
    res.status(500).json({ error: err?.message || '폴더 이동에 실패했습니다.' });
  }
});

/**
 * 문제집 삭제 -> 즉시 파기하지 않고 휴지통 30일 보관으로 이동 (누구나 가능)
 */
app.delete('/api/cloud/workbooks/:id', requireAuth, async (req: AuthedRequest, res) => {
  try {
    const workbookId = sanitizeWorkbookId(String(req.params.id || ''));
    const meta = await getWorkbookMeta(workbookId);
    if (!meta) {
      res.status(404).json({ error: '문제집을 찾을 수 없습니다.' });
      return;
    }
    if (meta.deletedAt) {
      res.status(200).json({ success: true, workbook: meta, alreadyInTrash: true });
      return;
    }

    const updated = await softDeleteWorkbookMeta(meta, req.authUser?.displayName || '사용자');
    res.status(200).json({ success: true, workbook: updated, retentionDays: TRASH_RETENTION_DAYS });
  } catch (err: any) {
    console.error('[DELETE /api/cloud/workbooks/:id Error]', err);
    res.status(500).json({ error: err?.message || '휴지통 이동에 실패했습니다.' });
  }
});

/**
 * 휴지통 문제집 복구 (원래 폴더가 삭제되었어도 자동 복원)
 */
app.post('/api/cloud/trash/:id/restore', requireAuth, async (req: AuthedRequest, res) => {
  try {
    const workbookId = sanitizeWorkbookId(String(req.params.id || ''));
    const meta = await getWorkbookMeta(workbookId);
    if (!meta || !meta.deletedAt) {
      res.status(404).json({ error: '휴지통에서 해당 문제집을 찾을 수 없습니다.' });
      return;
    }

    const targetFolder = req.body?.folderPath !== undefined
      ? normalizeFolderPath(req.body.folderPath)
      : normalizeFolderPath(meta.originalFolderPath ?? meta.folderPath);

    if (targetFolder) {
      await ensureFolderPathExists(targetFolder, req.authUser?.displayName || '사용자');
    }

    const restored: CloudWorkbookMeta = {
      ...meta,
      folderPath: targetFolder,
      deletedAt: null,
      deletedBy: null,
      purgeAt: null,
      originalFolderPath: null,
      updatedAt: new Date().toISOString(),
    };
    await saveWorkbookMeta(restored);
    res.status(200).json({ success: true, workbook: restored });
  } catch (err: any) {
    console.error('[POST /api/cloud/trash/:id/restore Error]', err);
    res.status(500).json({ error: err?.message || '문제집 복구에 실패했습니다.' });
  }
});

/**
 * 휴지통 개별 항목 즉시 영구 삭제
 */
app.delete('/api/cloud/trash/:id', requireAuth, async (req: AuthedRequest, res) => {
  try {
    const workbookId = sanitizeWorkbookId(String(req.params.id || ''));
    const meta = await getWorkbookMeta(workbookId);
    if (!meta || !meta.deletedAt) {
      res.status(404).json({ error: '휴지통에 없는 문제집입니다.' });
      return;
    }
    await permanentlyDeleteWorkbook(workbookId);
    res.status(200).json({ success: true, deletedId: workbookId });
  } catch (err: any) {
    console.error('[DELETE /api/cloud/trash/:id Error]', err);
    res.status(500).json({ error: err?.message || '영구 삭제에 실패했습니다.' });
  }
});

/**
 * 휴지통 전체 비우기 (모든 휴지통 항목 영구 삭제)
 */
app.delete('/api/cloud/trash', requireAuth, async (_req: AuthedRequest, res) => {
  try {
    const { trash } = await listAllWorkbookMetasWithAutoPurge();
    await Promise.all(trash.map((t) => permanentlyDeleteWorkbook(t.id)));
    res.status(200).json({ success: true, purgedCount: trash.length });
  } catch (err: any) {
    console.error('[DELETE /api/cloud/trash Error]', err);
    res.status(500).json({ error: err?.message || '휴지통 비우기에 실패했습니다.' });
  }
});

// 서버 기동 및 6시간 주기 만료 휴지통 자동 정리 스케줄러
app.listen(PORT, () => {
  console.log(`[OdapNote Storage Server] listening on port ${PORT}`);
  listAllWorkbookMetasWithAutoPurge()
    .then((r) => console.log(`[Init] 활성 ${r.active.length}권, 휴지통 ${r.trash.length}권 (자동 파기 ${r.autoPurgedCount}권)`))
    .catch((e) => console.warn('[Init] 버킷 초기 스캔 대기(환경변수 확인 필요):', e?.message || e));

  setInterval(() => {
    listAllWorkbookMetasWithAutoPurge().catch((e) =>
      console.warn('[AutoPurge Timer Error]', e?.message || e)
    );
  }, 6 * 60 * 60 * 1000);
});

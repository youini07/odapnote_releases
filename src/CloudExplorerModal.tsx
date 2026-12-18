// ================================================================
// CloudExplorerModal.tsx - 윈도우 탐색기형 공유 서버 문제집 라이브러리 & 30일 휴지통
//
// 핵심 기능:
// 1. 좌측 계층형 폴더 트리 + 상단 경로 바(Breadcrumb) + 검색
// 2. 폴더 생성 / 이름 변경 / 삭제 (내부 문제집은 휴지통 30일 보관으로 안전 이동)
// 3. 문제집 원클릭 내 라이브러리 다운로드 + 폴더 이동 + 휴지통 삭제
// 4. 휴지통(30일 보관) 복구 / 영구 삭제 / 휴지통 비우기
// ================================================================

import { useState, useEffect, useCallback } from 'react';
import {
  Cloud, CloudDownload, Folder, FolderOpen, FolderPlus, Trash2, RotateCcw,
  ChevronRight, ArrowUp, RefreshCw, Search, X, Loader2, CheckCircle2,
  AlertCircle, Edit2, FolderInput, Layers
} from 'lucide-react';
import type { CloudFolder, CloudWorkbookItem } from './types';
import {
  buildFolderTree,
  formatBytes,
  getDirectChildFolders,
  getFolderLeafName,
  getParentPath,
  joinCloudPath,
  type FolderTreeNode,
} from './cloudFolderHelpers';

interface CloudExplorerModalProps {
  isOpen: boolean;
  authToken: string;
  onClose: () => void;
  onDownloaded: () => void;
}

type ViewMode = 'all' | 'folder' | 'trash';

export default function CloudExplorerModal({
  isOpen,
  authToken,
  onClose,
  onDownloaded,
}: CloudExplorerModalProps) {
  const [folders, setFolders] = useState<CloudFolder[]>([]);
  const [workbooks, setWorkbooks] = useState<CloudWorkbookItem[]>([]);
  const [trash, setTrash] = useState<CloudWorkbookItem[]>([]);
  const [retentionDays, setRetentionDays] = useState(30);

  const [viewMode, setViewMode] = useState<ViewMode>('folder');
  const [currentPath, setCurrentPath] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState('');
  const [expandedNodes, setExpandedNodes] = useState<Set<string>>(new Set());

  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [downloadProgress, setDownloadProgress] = useState<{
    workbookId: string;
    message: string;
    percent: number;
  } | null>(null);

  // 인라인 생성 / 이름변경 / 이동 모달 상태
  const [newFolderInput, setNewFolderInput] = useState('');
  const [showNewFolderBox, setShowNewFolderBox] = useState(false);
  const [movingBook, setMovingBook] = useState<CloudWorkbookItem | null>(null);
  const [moveTargetPath, setMoveTargetPath] = useState('');

  const loadTree = useCallback(async () => {
    if (!authToken) return;
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await window.electronAPI.cloudGetTree(authToken);
      if (res.success) {
        setFolders(res.folders || []);
        setWorkbooks(res.workbooks || []);
        setTrash(res.trash || []);
        if (res.retentionDays) setRetentionDays(res.retentionDays);
      } else {
        setErrorMsg(res.error || '공유 서버 목록을 불러오지 못했습니다.');
      }
    } catch (e: any) {
      setErrorMsg(e?.message || '공유 서버 연결에 실패했습니다.');
    } finally {
      setLoading(false);
    }
  }, [authToken]);

  useEffect(() => {
    if (isOpen) {
      loadTree();
    }
  }, [isOpen, loadTree]);

  useEffect(() => {
    if (!isOpen) return;
    const unsub = window.electronAPI.onCloudTransferProgress((data) => {
      if (data.direction === 'download') {
        setDownloadProgress({
          workbookId: data.workbookId,
          message: data.message,
          percent: data.percent,
        });
      }
    });
    return unsub;
  }, [isOpen]);

  const navigateToFolder = (folderPath: string) => {
    setViewMode('folder');
    setCurrentPath(folderPath);
    if (folderPath) {
      // 상위 경로까지 자동 펼침
      const parts = folderPath.split('/');
      setExpandedNodes((prev) => {
        const next = new Set(prev);
        for (let i = 1; i <= parts.length; i++) {
          next.add(parts.slice(0, i).join('/'));
        }
        return next;
      });
    }
  };

  const handleCreateFolder = async () => {
    const trimmed = newFolderInput.trim();
    if (!trimmed) return;
    const base = viewMode === 'folder' ? currentPath : '';
    const fullPath = joinCloudPath(base, trimmed);
    setBusyId('create_folder');
    try {
      const res = await window.electronAPI.cloudCreateFolder(authToken, fullPath);
      if (res.success) {
        setNewFolderInput('');
        setShowNewFolderBox(false);
        await loadTree();
        if (res.folderPath) navigateToFolder(res.folderPath);
      } else {
        alert(`폴더 생성 실패: ${res.error}`);
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleRenameFolder = async (oldPath: string) => {
    const oldName = getFolderLeafName(oldPath);
    const nextName = window.prompt(`'${oldName}' 폴더의 새 이름을 입력하세요:`, oldName);
    if (!nextName || nextName.trim() === '' || nextName.trim() === oldName) return;

    const parent = getParentPath(oldPath);
    const toPath = joinCloudPath(parent, nextName);
    setBusyId(`rename_${oldPath}`);
    try {
      const res = await window.electronAPI.cloudRenameFolder(authToken, oldPath, toPath);
      if (res.success) {
        if (currentPath === oldPath || currentPath.startsWith(`${oldPath}/`)) {
          setCurrentPath(toPath + currentPath.slice(oldPath.length));
        }
        await loadTree();
      } else {
        alert(`이름 변경 실패: ${res.error}`);
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteFolder = async (folderPath: string) => {
    const countInside = workbooks.filter(
      (w) => w.folderPath === folderPath || w.folderPath.startsWith(`${folderPath}/`)
    ).length;
    const msg =
      countInside > 0
        ? `'${folderPath}' 폴더를 삭제할까요?\n폴더 안에 있는 문제집 ${countInside}권은 삭제되지 않고 [휴지통]으로 이동해 ${retentionDays}일간 보관됩니다.`
        : `'${folderPath}' 빈 폴더를 삭제할까요?`;
    if (!window.confirm(msg)) return;

    setBusyId(`delfolder_${folderPath}`);
    try {
      const res = await window.electronAPI.cloudDeleteFolder(authToken, folderPath);
      if (res.success) {
        if (currentPath === folderPath || currentPath.startsWith(`${folderPath}/`)) {
          setCurrentPath(getParentPath(folderPath));
        }
        await loadTree();
      } else {
        alert(`폴더 삭제 실패: ${res.error}`);
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleDownloadWorkbook = async (wb: CloudWorkbookItem) => {
    setBusyId(wb.id);
    setDownloadProgress({ workbookId: wb.id, message: '다운로드 준비 중...', percent: 5 });
    try {
      const res = await window.electronAPI.cloudDownloadWorkbook(authToken, wb.id);
      if (res.success) {
        alert(`'${wb.name}' 문제집이 내 라이브러리에 다운로드되었습니다!`);
        await loadTree();
        onDownloaded();
      } else {
        alert(`다운로드 실패: ${res.error}`);
      }
    } finally {
      setBusyId(null);
      setDownloadProgress(null);
    }
  };

  const handleMoveWorkbookSubmit = async () => {
    if (!movingBook) return;
    setBusyId(`move_${movingBook.id}`);
    try {
      const res = await window.electronAPI.cloudMoveWorkbook(authToken, movingBook.id, moveTargetPath);
      if (res.success) {
        setMovingBook(null);
        await loadTree();
      } else {
        alert(`폴더 이동 실패: ${res.error}`);
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteWorkbook = async (wb: CloudWorkbookItem) => {
    if (
      !window.confirm(
        `'${wb.name}' 문제집을 공유 서버에서 삭제하시겠습니까?\n(실수 방지를 위해 [휴지통]으로 이동하여 ${retentionDays}일간 보관됩니다.)`
      )
    ) {
      return;
    }
    setBusyId(`del_${wb.id}`);
    try {
      const res = await window.electronAPI.cloudDeleteWorkbook(authToken, wb.id);
      if (res.success) {
        await loadTree();
      } else {
        alert(`삭제 실패: ${res.error}`);
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleRestoreTrash = async (wb: CloudWorkbookItem) => {
    setBusyId(`restore_${wb.id}`);
    try {
      const res = await window.electronAPI.cloudRestoreWorkbook(authToken, wb.id);
      if (res.success) {
        await loadTree();
      } else {
        alert(`복구 실패: ${res.error}`);
      }
    } finally {
      setBusyId(null);
    }
  };

  const handlePurgeTrashItem = async (wb: CloudWorkbookItem) => {
    if (!window.confirm(`'${wb.name}'을(를) 서버에서 즉시 영구 삭제할까요?\n영구 삭제 후에는 복구할 수 없습니다.`)) {
      return;
    }
    setBusyId(`purge_${wb.id}`);
    try {
      const res = await window.electronAPI.cloudPurgeTrashItem(authToken, wb.id);
      if (res.success) {
        await loadTree();
      } else {
        alert(`영구 삭제 실패: ${res.error}`);
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleEmptyTrash = async () => {
    if (trash.length === 0) return;
    if (
      !window.confirm(
        `휴지통의 ${trash.length}권 문제집을 모두 영구 삭제할까요?\n영구 삭제 후에는 복구할 수 없습니다.`
      )
    ) {
      return;
    }
    setBusyId('empty_trash');
    try {
      const res = await window.electronAPI.cloudEmptyTrash(authToken);
      if (res.success) {
        await loadTree();
      } else {
        alert(`휴지통 비우기 실패: ${res.error}`);
      }
    } finally {
      setBusyId(null);
    }
  };

  if (!isOpen) return null;

  const treeNodes = buildFolderTree(folders);
  const query = searchQuery.trim().toLowerCase();

  // 필터링된 문제집 및 하위 폴더 계산
  const matchesQuery = (wb: CloudWorkbookItem) =>
    !query ||
    wb.name.toLowerCase().includes(query) ||
    (wb.publisher && wb.publisher.toLowerCase().includes(query)) ||
    (wb.grade && wb.grade.toLowerCase().includes(query)) ||
    (wb.uploadedBy && wb.uploadedBy.toLowerCase().includes(query)) ||
    (wb.folderPath && wb.folderPath.toLowerCase().includes(query));

  const visibleChildFolders =
    viewMode === 'folder' && !query ? getDirectChildFolders(folders, currentPath) : [];

  const visibleWorkbooks =
    viewMode === 'all' || query
      ? workbooks.filter(matchesQuery)
      : viewMode === 'folder'
      ? workbooks.filter((w) => (w.folderPath || '') === currentPath)
      : [];

  const visibleTrash = trash.filter(matchesQuery);

  const countInSubtree = (folderPath: string) =>
    workbooks.filter((w) => w.folderPath === folderPath || w.folderPath.startsWith(`${folderPath}/`)).length;

  const breadcrumbs = currentPath ? currentPath.split('/') : [];

  const toggleExpand = (pathStr: string) => {
    setExpandedNodes((prev) => {
      const next = new Set(prev);
      if (next.has(pathStr)) next.delete(pathStr);
      else next.add(pathStr);
      return next;
    });
  };

  const renderSidebarTree = (nodes: FolderTreeNode[], depth = 0) =>
    nodes.map((node) => {
      const isActive = viewMode === 'folder' && currentPath === node.fullPath;
      const isExpanded = expandedNodes.has(node.fullPath);
      const count = countInSubtree(node.fullPath);

      return (
        <div key={node.fullPath}>
          <div
            style={{ paddingLeft: `${10 + depth * 14}px` }}
            className={`group flex items-center gap-1.5 py-1.5 pr-2 rounded-lg text-xs cursor-pointer transition-colors ${
              isActive
                ? 'bg-indigo-100 text-indigo-800 font-bold'
                : 'text-slate-700 hover:bg-slate-200/70'
            }`}
            onClick={() => navigateToFolder(node.fullPath)}
          >
            {node.children.length > 0 ? (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  toggleExpand(node.fullPath);
                }}
                className="p-0.5 text-slate-400 hover:text-slate-700"
              >
                <ChevronRight
                  size={12}
                  className={`transition-transform ${isExpanded ? 'rotate-90' : ''}`}
                />
              </button>
            ) : (
              <span className="w-4 shrink-0" />
            )}
            {isActive ? (
              <FolderOpen size={14} className="text-amber-500 shrink-0" />
            ) : (
              <Folder size={14} className="text-amber-500 shrink-0" />
            )}
            <span className="truncate flex-1">{node.name}</span>
            <span className="text-[10px] text-slate-400 shrink-0">{count}</span>
          </div>
          {isExpanded && node.children.length > 0 && (
            <div>{renderSidebarTree(node.children, depth + 1)}</div>
          )}
        </div>
      );
    });

  return (
    <div
      className="fixed inset-0 bg-black/55 backdrop-blur-sm flex items-center justify-center z-50 p-4"
      onClick={() => !busyId && onClose()}
    >
      <div
        className="bg-white border border-slate-200 rounded-2xl w-full max-w-5xl h-[85vh] flex flex-col shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 상단 헤더 */}
        <div className="px-6 py-4 border-b border-slate-200 bg-slate-50 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-indigo-600 text-white flex items-center justify-center shadow-sm">
              <Cloud size={20} />
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-800">공유 서버 문제집 라이브러리</h3>
              <p className="text-[11px] text-slate-500">
                로그인한 모든 PC에서 폴더별로 정리된 문제집을 올리고 내 라이브러리로 바로 내려받을 수 있습니다.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <div className="relative">
              <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="문제집 / 출판사 / 학년 검색..."
                className="pl-8 pr-3 py-1.5 w-56 bg-white border border-slate-200 rounded-lg text-xs focus:outline-none focus:border-indigo-500"
              />
            </div>
            <button
              onClick={loadTree}
              disabled={loading}
              className="p-2 bg-white border border-slate-200 rounded-lg text-slate-600 hover:text-indigo-600 transition-colors"
              title="새로고침"
            >
              <RefreshCw size={15} className={loading ? 'animate-spin' : ''} />
            </button>
            <button
              onClick={onClose}
              className="p-2 text-slate-400 hover:text-slate-700 rounded-lg"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {/* 본문: 좌측 폴더 트리 + 우측 탐색 창 */}
        <div className="flex-1 flex min-h-0">
          {/* 좌측 디렉토리 트리 사이드바 */}
          <aside className="w-64 shrink-0 border-r border-slate-200 bg-slate-50/70 flex flex-col">
            <div className="p-3 space-y-1 flex-1 overflow-y-auto custom-scrollbar">
              <button
                type="button"
                onClick={() => setViewMode('all')}
                className={`w-full flex items-center gap-2 px-3 py-2 rounded-lg text-xs transition-colors ${
                  viewMode === 'all'
                    ? 'bg-indigo-100 text-indigo-800 font-bold'
                    : 'text-slate-700 hover:bg-slate-200/70'
                }`}
              >
                <Layers size={14} className="text-indigo-600" />
                <span className="flex-1 text-left">전체 문제집 보기</span>
                <span className="text-[10px] text-slate-500">{workbooks.length}</span>
              </button>

              <button
                type="button"
                onClick={() => navigateToFolder('')}
                className={`w-full flex items-center gap-2 px-3 py-2 rounded-lg text-xs transition-colors ${
                  viewMode === 'folder' && currentPath === ''
                    ? 'bg-indigo-100 text-indigo-800 font-bold'
                    : 'text-slate-700 hover:bg-slate-200/70'
                }`}
              >
                <FolderOpen size={14} className="text-amber-500" />
                <span className="flex-1 text-left">공유 서버 (루트 /)</span>
                <span className="text-[10px] text-slate-500">
                  {workbooks.filter((w) => !w.folderPath).length}
                </span>
              </button>

              <div className="pt-1 space-y-0.5">{renderSidebarTree(treeNodes)}</div>
            </div>

            {/* 하단 휴지통 (30일 보관) 메뉴 */}
            <div className="p-3 border-t border-slate-200 bg-slate-100/80">
              <button
                type="button"
                onClick={() => setViewMode('trash')}
                className={`w-full flex items-center gap-2 px-3 py-2 rounded-lg text-xs transition-colors ${
                  viewMode === 'trash'
                    ? 'bg-rose-50 text-rose-700 border border-rose-200 font-bold'
                    : 'text-slate-600 hover:bg-slate-200'
                }`}
              >
                <Trash2 size={14} className={viewMode === 'trash' ? 'text-rose-600' : 'text-slate-500'} />
                <span className="flex-1 text-left">휴지통 ({retentionDays}일 보관)</span>
                {trash.length > 0 && (
                  <span className="px-1.5 py-0.5 rounded-full bg-rose-600 text-white text-[10px] font-bold">
                    {trash.length}
                  </span>
                )}
              </button>
            </div>
          </aside>

          {/* 우측 메인 탐색 패널 */}
          <div className="flex-1 flex flex-col min-w-0 bg-white">
            {/* 상단 경로 바 (Breadcrumb + 새 폴더) */}
            <div className="px-5 py-3 border-b border-slate-200 flex items-center justify-between gap-3 bg-white shrink-0">
              {viewMode === 'trash' ? (
                <div className="flex items-center gap-2 text-sm font-bold text-red-600">
                  <Trash2 size={16} />
                  <span>휴지통 ({retentionDays}일 보관 후 자동 영구 삭제)</span>
                </div>
              ) : viewMode === 'all' ? (
                <div className="flex items-center gap-2 text-sm font-bold text-slate-700">
                  <Layers size={16} className="text-indigo-600" />
                  <span>전체 공유 문제집 ({visibleWorkbooks.length}권)</span>
                </div>
              ) : (
                <div className="flex items-center gap-1 text-xs flex-wrap min-w-0">
                  <button
                    type="button"
                    onClick={() => navigateToFolder(getParentPath(currentPath))}
                    disabled={!currentPath}
                    className="p-1.5 rounded-md border border-slate-200 text-slate-600 hover:bg-slate-100 disabled:opacity-35 mr-1"
                    title="상위 폴더로 이동"
                  >
                    <ArrowUp size={13} />
                  </button>
                  <button
                    type="button"
                    onClick={() => navigateToFolder('')}
                    className={`px-2 py-1 rounded hover:bg-slate-100 ${
                      currentPath === '' ? 'font-bold text-indigo-700' : 'text-slate-600'
                    }`}
                  >
                    공유 서버
                  </button>
                  {breadcrumbs.map((seg, idx) => {
                    const segPath = breadcrumbs.slice(0, idx + 1).join('/');
                    const isLast = idx === breadcrumbs.length - 1;
                    return (
                      <div key={segPath} className="flex items-center gap-1">
                        <ChevronRight size={13} className="text-slate-400" />
                        <button
                          type="button"
                          onClick={() => navigateToFolder(segPath)}
                          className={`px-2 py-1 rounded hover:bg-slate-100 ${
                            isLast ? 'font-bold text-indigo-700' : 'text-slate-600'
                          }`}
                        >
                          {seg}
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}

              <div className="flex items-center gap-2 shrink-0">
                {viewMode === 'trash' ? (
                  trash.length > 0 && (
                    <button
                      type="button"
                      onClick={handleEmptyTrash}
                      disabled={Boolean(busyId)}
                      className="px-3 py-1.5 bg-rose-50 hover:bg-rose-100 border border-rose-200 text-rose-600 text-xs font-semibold rounded-lg flex items-center gap-1.5 disabled:opacity-50 whitespace-nowrap"
                    >
                      <Trash2 size={13} />
                      휴지통 비우기
                    </button>
                  )
                ) : (
                  <button
                    type="button"
                    onClick={() => setShowNewFolderBox((v) => !v)}
                    className="px-3 py-1.5 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 text-indigo-700 text-xs font-semibold rounded-lg flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <FolderPlus size={13} />
                    새 폴더
                  </button>
                )}
              </div>
            </div>

            {/* 새 폴더 입력 바 */}
            {showNewFolderBox && viewMode !== 'trash' && (
              <div className="px-5 py-2.5 bg-indigo-50/60 border-b border-indigo-100 flex items-center gap-2">
                <input
                  type="text"
                  value={newFolderInput}
                  onChange={(e) => setNewFolderInput(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && handleCreateFolder()}
                  placeholder={
                    viewMode === 'folder' && currentPath
                      ? `'${currentPath}' 안에 생성할 폴더명 (예: 대수)`
                      : '새 폴더명 (예: 고등수학 또는 중등수학/쎈)'
                  }
                  autoFocus
                  className="flex-1 px-3 py-1.5 bg-white border border-indigo-200 rounded-lg text-xs focus:outline-none focus:border-indigo-500"
                />
                <button
                  type="button"
                  onClick={handleCreateFolder}
                  disabled={!newFolderInput.trim() || Boolean(busyId)}
                  className="px-3.5 py-1.5 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold rounded-lg disabled:opacity-50"
                >
                  생성
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowNewFolderBox(false);
                    setNewFolderInput('');
                  }}
                  className="px-2.5 py-1.5 text-xs text-slate-500 hover:text-slate-800"
                >
                  취소
                </button>
              </div>
            )}

            {/* 콘텐츠 리스트 */}
            <div className="flex-1 overflow-y-auto p-5 space-y-4 custom-scrollbar">
              {errorMsg && (
                <div className="p-4 bg-red-50 border border-red-200 rounded-xl flex items-start gap-2.5 text-xs text-red-700">
                  <AlertCircle size={16} className="shrink-0 mt-0.5 text-red-500" />
                  <div>{errorMsg}</div>
                </div>
              )}

              {loading && workbooks.length === 0 && trash.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-20 text-slate-400">
                  <Loader2 size={32} className="animate-spin text-indigo-500 mb-3" />
                  <span className="text-sm">공유 서버 목록을 불러오는 중...</span>
                </div>
              ) : viewMode === 'trash' ? (
                <>
                  <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-800">
                    실수로 삭제한 문제집은 <b>{retentionDays}일간</b> 보관되며 언제든 원래 폴더로 복구할 수 있습니다. 기간이 지나면 서버에서 자동 영구 삭제됩니다.
                  </div>

                  {visibleTrash.length === 0 ? (
                    <div className="text-center py-16 text-slate-400 text-sm">휴지통이 비어 있습니다.</div>
                  ) : (
                    <div className="space-y-2.5">
                      {visibleTrash.map((item) => (
                        <div
                          key={item.id}
                          className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl flex items-center justify-between gap-3"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-sm font-bold text-slate-800 truncate">{item.name}</span>
                              <span className="text-[10px] px-2 py-0.5 rounded-full bg-red-100 text-red-700 font-bold">
                                {item.daysRemaining !== undefined ? `${item.daysRemaining}일 남음` : '보관중'}
                              </span>
                            </div>
                            <div className="text-[11px] text-slate-500 mt-1 flex items-center gap-2.5 flex-wrap">
                              <span>원래 폴더: /{item.originalFolderPath || '(루트)'}</span>
                              <span>·</span>
                              <span>{item.totalQuestions}문제</span>
                              <span>·</span>
                              <span>{formatBytes(item.sizeBytes)}</span>
                              {item.deletedBy && (
                                <>
                                  <span>·</span>
                                  <span>삭제자: {item.deletedBy}</span>
                                </>
                              )}
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => handleRestoreTrash(item)}
                              disabled={Boolean(busyId)}
                              className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold rounded-lg flex items-center gap-1 disabled:opacity-50 whitespace-nowrap shadow-xs"
                            >
                              <RotateCcw size={12} />
                              복구
                            </button>
                            <button
                              type="button"
                              onClick={() => handlePurgeTrashItem(item)}
                              disabled={Boolean(busyId)}
                              className="px-3 py-1.5 bg-white hover:bg-rose-50 border border-rose-200 text-rose-600 text-xs font-semibold rounded-lg disabled:opacity-50 whitespace-nowrap"
                            >
                              영구 삭제
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              ) : (
                <>
                  {/* 1) 하위 폴더 카드 (윈도우 탐색기 폴더 영역) */}
                  {visibleChildFolders.length > 0 && (
                    <div>
                      <div className="text-[11px] font-bold text-slate-400 uppercase tracking-wider mb-2">
                        폴더 ({visibleChildFolders.length})
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                        {visibleChildFolders.map((folderPath) => {
                          const count = countInSubtree(folderPath);
                          return (
                            <div
                              key={folderPath}
                              onClick={() => navigateToFolder(folderPath)}
                              className="group p-3 bg-amber-50/40 hover:bg-amber-50 border border-slate-200 hover:border-amber-300 rounded-xl flex items-center justify-between gap-2 cursor-pointer transition-all"
                            >
                              <div className="flex items-center gap-2.5 min-w-0">
                                <Folder size={20} className="text-amber-500 shrink-0" />
                                <div className="min-w-0">
                                  <div className="text-xs font-bold text-slate-800 truncate">
                                    {getFolderLeafName(folderPath)}
                                  </div>
                                  <div className="text-[10px] text-slate-500">{count}개 문제집</div>
                                </div>
                              </div>
                              <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity shrink-0">
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleRenameFolder(folderPath);
                                  }}
                                  className="p-1 text-slate-400 hover:text-indigo-600 rounded"
                                  title="폴더 이름 변경"
                                >
                                  <Edit2 size={12} />
                                </button>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleDeleteFolder(folderPath);
                                  }}
                                  className="p-1 text-slate-400 hover:text-red-500 rounded"
                                  title="폴더 삭제"
                                >
                                  <Trash2 size={12} />
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* 2) 현재 위치(또는 전체/검색)의 문제집 목록 */}
                  <div>
                    <div className="text-[11px] font-bold text-slate-400 uppercase tracking-wider mb-2">
                      문제집 ({visibleWorkbooks.length})
                    </div>
                    {visibleWorkbooks.length === 0 && visibleChildFolders.length === 0 ? (
                      <div className="text-center py-14 text-slate-400 text-sm">
                        이 폴더에 아직 공유된 문제집이 없습니다.<br />
                        <span className="text-xs text-slate-400 mt-1 block">
                          로컬 라이브러리 또는 문제집 관리에서 분석 완료된 문제집의 [공유 서버에 업로드]를 눌러 올려보세요.
                        </span>
                      </div>
                    ) : visibleWorkbooks.length === 0 ? (
                      <div className="text-xs text-slate-400 py-4">이 폴더에 직접 담긴 문제집은 없습니다.</div>
                    ) : (
                      <div className="space-y-2.5">
                        {visibleWorkbooks.map((wb) => {
                          const isDownloading =
                            downloadProgress && downloadProgress.workbookId === wb.id;
                          return (
                            <div
                              key={wb.id}
                              className="p-3.5 bg-slate-50 hover:bg-indigo-50/35 border border-slate-200 rounded-xl transition-colors"
                            >
                              <div className="flex items-center justify-between gap-3">
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center gap-2 flex-wrap">
                                    <span className="text-sm font-bold text-slate-800 truncate">
                                      {wb.name}
                                    </span>
                                    <span
                                      className={`text-[10px] px-2 py-0.5 rounded-full font-semibold border ${
                                        wb.type === 'student'
                                          ? 'bg-indigo-50 text-indigo-700 border-indigo-200'
                                          : 'bg-amber-50 text-amber-700 border-amber-200'
                                      }`}
                                    >
                                      {wb.type === 'student'
                                        ? '학생용'
                                        : wb.type === 'teacher_quick'
                                        ? '빠른정답'
                                        : '교사용'}
                                    </span>
                                    {wb.alreadyImported && (
                                      <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700 font-semibold flex items-center gap-0.5">
                                        <CheckCircle2 size={10} />
                                        내 PC 보유중
                                      </span>
                                    )}
                                  </div>
                                  <div className="text-[11px] text-slate-500 mt-1 flex items-center gap-2 flex-wrap">
                                    <span>{wb.totalQuestions}문제</span>
                                    <span>·</span>
                                    <span>{formatBytes(wb.sizeBytes)}</span>
                                    {(wb.publicationYear || wb.publisher || wb.grade) && (
                                      <>
                                        <span>·</span>
                                        <span>
                                          {[wb.publicationYear, wb.publisher, wb.grade]
                                            .filter(Boolean)
                                            .join(' / ')}
                                        </span>
                                      </>
                                    )}
                                    {(viewMode === 'all' || query) && (
                                      <>
                                        <span>·</span>
                                        <span className="font-mono text-indigo-600">
                                          /{wb.folderPath || '(루트)'}
                                        </span>
                                      </>
                                    )}
                                    <span>·</span>
                                    <span>업로드: {wb.uploadedBy}</span>
                                    <span>·</span>
                                    <span>{new Date(wb.updatedAt).toLocaleDateString()}</span>
                                  </div>
                                </div>

                                <div className="flex items-center gap-1.5 shrink-0">
                                  <button
                                    type="button"
                                    onClick={() => handleDownloadWorkbook(wb)}
                                    disabled={Boolean(busyId)}
                                    className={`px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors disabled:opacity-50 whitespace-nowrap ${
                                      wb.alreadyImported
                                        ? 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 shadow-xs'
                                        : 'bg-indigo-600 hover:bg-indigo-700 text-white shadow-sm'
                                    }`}
                                  >
                                    {busyId === wb.id ? (
                                      <Loader2 size={13} className="animate-spin" />
                                    ) : (
                                      <CloudDownload size={13} />
                                    )}
                                    {wb.alreadyImported ? '다시 받기' : '내 라이브러리로'}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setMovingBook(wb);
                                      setMoveTargetPath(wb.folderPath || '');
                                    }}
                                    disabled={Boolean(busyId)}
                                    className="p-2 bg-white border border-slate-200 hover:border-indigo-300 text-slate-600 hover:text-indigo-600 rounded-lg disabled:opacity-40"
                                    title="폴더 이동"
                                  >
                                    <FolderInput size={14} />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleDeleteWorkbook(wb)}
                                    disabled={Boolean(busyId)}
                                    className="p-2 bg-white border border-slate-200 hover:border-rose-300 text-slate-500 hover:text-rose-600 rounded-lg disabled:opacity-40"
                                    title="휴지통으로 삭제 (30일 보관)"
                                  >
                                    <Trash2 size={14} />
                                  </button>
                                </div>
                              </div>

                              {isDownloading && (
                                <div className="mt-2.5 space-y-1">
                                  <div className="flex justify-between text-[11px] text-indigo-700">
                                    <span>{downloadProgress.message}</span>
                                    <span className="font-bold">{downloadProgress.percent}%</span>
                                  </div>
                                  <div className="w-full h-1.5 bg-slate-200 rounded-full overflow-hidden">
                                    <div
                                      className="h-full bg-indigo-600 transition-all duration-200"
                                      style={{ width: `${downloadProgress.percent}%` }}
                                    />
                                  </div>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>
          </div>
        </div>

        {/* 문제집 폴더 이동 서브 모달 */}
        {movingBook && (
          <div
            className="fixed inset-0 bg-black/40 flex items-center justify-center z-[60] p-4"
            onClick={() => setMovingBook(null)}
          >
            <div
              className="bg-white border border-slate-200 rounded-xl p-5 w-full max-w-md shadow-2xl space-y-4"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between">
                <h4 className="text-sm font-bold text-slate-800 flex items-center gap-2">
                  <FolderInput size={16} className="text-indigo-600" />
                  폴더 이동: {movingBook.name}
                </h4>
                <button onClick={() => setMovingBook(null)} className="text-slate-400 hover:text-slate-700">
                  <X size={16} />
                </button>
              </div>

              <div className="space-y-2">
                <label className="block text-xs text-slate-500">이동할 폴더 선택</label>
                <select
                  value={moveTargetPath}
                  onChange={(e) => setMoveTargetPath(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-800"
                >
                  <option value="">/ (최상위 루트)</option>
                  {folders.map((f) => (
                    <option key={f.path} value={f.path}>
                      /{f.path}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  value={moveTargetPath}
                  onChange={(e) => setMoveTargetPath(e.target.value)}
                  placeholder="또는 새 폴더 경로 직접 입력 (예: 고등수학/수열)"
                  className="w-full px-3 py-2 bg-white border border-slate-200 rounded-lg text-xs text-slate-800"
                />
              </div>

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setMovingBook(null)}
                  className="px-3.5 py-1.5 text-xs bg-slate-100 text-slate-600 rounded-lg"
                >
                  취소
                </button>
                <button
                  type="button"
                  onClick={handleMoveWorkbookSubmit}
                  disabled={Boolean(busyId)}
                  className="px-4 py-1.5 text-xs font-bold bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg disabled:opacity-50"
                >
                  이동 저장
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

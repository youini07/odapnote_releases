// ================================================================
// CloudUploadModal.tsx - 공유 서버에 문제집 업로드 시 저장할 폴더 선택 모달
// ================================================================

import { useState, useEffect, useCallback } from 'react';
import { CloudUpload, Folder, FolderPlus, X, Loader2, CheckCircle2, AlertCircle } from 'lucide-react';
import type { CloudFolder, Workbook } from './types';
import { buildFolderTree, joinCloudPath, type FolderTreeNode } from './cloudFolderHelpers';

interface CloudUploadModalProps {
  isOpen: boolean;
  authToken: string;
  workbook: Workbook | null;
  onClose: () => void;
  onUploaded: () => void;
}

export default function CloudUploadModal({
  isOpen,
  authToken,
  workbook,
  onClose,
  onUploaded,
}: CloudUploadModalProps) {
  const [folders, setFolders] = useState<CloudFolder[]>([]);
  const [selectedFolder, setSelectedFolder] = useState<string>('');
  const [newFolderName, setNewFolderName] = useState('');
  const [loading, setLoading] = useState(false);
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState<{ message: string; percent: number } | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadFolders = useCallback(async () => {
    if (!authToken) return;
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await window.electronAPI.cloudGetTree(authToken);
      if (res.success) {
        setFolders(res.folders || []);
      } else {
        setErrorMsg(res.error || '서버 폴더 목록을 불러오지 못했습니다.');
      }
    } catch (e: any) {
      setErrorMsg(e?.message || '공유 서버 연결 실패');
    } finally {
      setLoading(false);
    }
  }, [authToken]);

  useEffect(() => {
    if (isOpen && workbook) {
      setSelectedFolder(workbook.folderName ? workbook.folderName.replace(/[\\]/g, '/') : '');
      setProgress(null);
      setErrorMsg(null);
      loadFolders();
    }
  }, [isOpen, workbook, loadFolders]);

  useEffect(() => {
    if (!isOpen || !workbook) return;
    const unsub = window.electronAPI.onCloudTransferProgress((data) => {
      if (data.workbookId === workbook.id && data.direction === 'upload') {
        setProgress({ message: data.message, percent: data.percent });
      }
    });
    return unsub;
  }, [isOpen, workbook]);

  const handleCreateFolder = async () => {
    const trimmed = newFolderName.trim();
    if (!trimmed) return;
    const targetPath = joinCloudPath(selectedFolder, trimmed);
    setCreatingFolder(true);
    setErrorMsg(null);
    try {
      const res = await window.electronAPI.cloudCreateFolder(authToken, targetPath);
      if (res.success && res.folderPath) {
        setNewFolderName('');
        await loadFolders();
        setSelectedFolder(res.folderPath);
      } else {
        setErrorMsg(res.error || '폴더 생성 실패');
      }
    } finally {
      setCreatingFolder(false);
    }
  };

  const handleUpload = async () => {
    if (!workbook) return;
    setUploading(true);
    setErrorMsg(null);
    setProgress({ message: '업로드 준비 중...', percent: 5 });
    try {
      const res = await window.electronAPI.cloudUploadWorkbook(authToken, workbook.id, selectedFolder);
      if (res.success) {
        alert(
          `'${workbook.name}' 문제집이 공유 서버에 업로드되었습니다!\n위치: ${selectedFolder || '/ (최상위 루트)'}`
        );
        onUploaded();
        onClose();
      } else {
        setErrorMsg(res.error || '업로드 실패');
      }
    } catch (e: any) {
      setErrorMsg(e?.message || '업로드 중 오류가 발생했습니다.');
    } finally {
      setUploading(false);
    }
  };

  if (!isOpen || !workbook) return null;

  const tree = buildFolderTree(folders);

  const renderTree = (nodes: FolderTreeNode[], depth = 0) =>
    nodes.map((node) => {
      const isSelected = selectedFolder === node.fullPath;
      return (
        <div key={node.fullPath}>
          <button
            type="button"
            onClick={() => setSelectedFolder(node.fullPath)}
            style={{ paddingLeft: `${12 + depth * 18}px` }}
            className={`w-full text-left py-2 pr-3 rounded-lg text-xs flex items-center gap-2 transition-colors ${
              isSelected
                ? 'bg-indigo-600 text-white font-bold shadow-sm'
                : 'text-slate-700 hover:bg-slate-100'
            }`}
          >
            <Folder size={14} className={isSelected ? 'text-amber-200' : 'text-amber-500'} />
            <span className="truncate flex-1">{node.name}</span>
            {isSelected && <CheckCircle2 size={13} className="shrink-0" />}
          </button>
          {node.children.length > 0 && <div className="mt-0.5">{renderTree(node.children, depth + 1)}</div>}
        </div>
      );
    });

  return (
    <div
      className="fixed inset-0 bg-black/50 backdrop-blur-sm flex items-center justify-center z-50 p-4"
      onClick={() => !uploading && onClose()}
    >
      <div
        className="bg-white border border-slate-200 rounded-2xl w-full max-w-lg flex flex-col shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-6 py-4 border-b border-slate-200 bg-slate-50 flex items-center justify-between">
          <div>
            <h3 className="text-base font-bold text-slate-800 flex items-center gap-2">
              <CloudUpload size={18} className="text-indigo-600" />
              공유 서버에 문제집 올리기
            </h3>
            <p className="text-xs text-slate-500 mt-0.5 truncate max-w-sm">
              대상: <span className="font-semibold text-slate-700">{workbook.name}</span> ({workbook.totalQuestions}문제)
            </p>
          </div>
          <button
            onClick={() => !uploading && onClose()}
            disabled={uploading}
            className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg disabled:opacity-40"
          >
            <X size={18} />
          </button>
        </div>

        <div className="p-5 space-y-4">
          {errorMsg && (
            <div className="p-3 bg-red-50 border border-red-200 rounded-lg flex items-start gap-2 text-xs text-red-700">
              <AlertCircle size={15} className="shrink-0 mt-0.5 text-red-500" />
              <span>{errorMsg}</span>
            </div>
          )}

          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1.5">
              업로드할 공유 서버 폴더 선택
            </label>
            <div className="border border-slate-200 rounded-xl bg-slate-50/70 p-2 max-h-56 overflow-y-auto space-y-0.5">
              {loading ? (
                <div className="py-8 flex items-center justify-center text-xs text-slate-400 gap-2">
                  <Loader2 size={15} className="animate-spin" />
                  서버 폴더 목록 불러오는 중...
                </div>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => setSelectedFolder('')}
                    className={`w-full text-left px-3 py-2 rounded-lg text-xs flex items-center gap-2 transition-colors ${
                      selectedFolder === ''
                        ? 'bg-indigo-600 text-white font-bold shadow-sm'
                        : 'text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    <Folder size={14} className={selectedFolder === '' ? 'text-amber-200' : 'text-amber-500'} />
                    <span className="flex-1">공유 서버 (최상위 루트 /)</span>
                    {selectedFolder === '' && <CheckCircle2 size={13} />}
                  </button>
                  {renderTree(tree)}
                </>
              )}
            </div>
          </div>

          {/* 선택한 위치 안에 새 폴더 바로 만들기 */}
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleCreateFolder()}
              placeholder={
                selectedFolder
                  ? `'${selectedFolder}' 안에 새 하위 폴더명...`
                  : '최상위에 새 폴더명 (예: 고등수학/마플시너지)'
              }
              disabled={uploading || creatingFolder}
              className="flex-1 px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-800 focus:outline-none focus:border-indigo-500"
            />
            <button
              type="button"
              onClick={handleCreateFolder}
              disabled={uploading || creatingFolder || !newFolderName.trim()}
              className="px-3 py-2 bg-slate-100 hover:bg-slate-200 border border-slate-200 text-slate-700 text-xs font-semibold rounded-lg flex items-center gap-1 transition-colors disabled:opacity-40 whitespace-nowrap"
            >
              {creatingFolder ? <Loader2 size={13} className="animate-spin" /> : <FolderPlus size={13} />}
              폴더 추가
            </button>
          </div>

          <div className="text-[11px] text-slate-500 bg-indigo-50/70 border border-indigo-100 rounded-lg px-3 py-2">
            저장 경로: <span className="font-mono font-bold text-indigo-700">/{selectedFolder || '(최상위 루트)'}</span>
          </div>

          {progress && (
            <div className="space-y-1.5">
              <div className="flex justify-between text-xs text-slate-600">
                <span className="flex items-center gap-1.5">
                  <Loader2 size={12} className="animate-spin text-indigo-600" />
                  {progress.message}
                </span>
                <span className="font-bold text-indigo-600">{progress.percent}%</span>
              </div>
              <div className="w-full h-2 bg-slate-200 rounded-full overflow-hidden">
                <div
                  className="h-full bg-indigo-600 transition-all duration-200"
                  style={{ width: `${progress.percent}%` }}
                />
              </div>
            </div>
          )}
        </div>

        <div className="px-6 py-3.5 bg-slate-50 border-t border-slate-200 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={uploading}
            className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-200 bg-slate-100 rounded-lg disabled:opacity-40"
          >
            취소
          </button>
          <button
            type="button"
            onClick={handleUpload}
            disabled={uploading}
            className="px-5 py-2 text-xs font-bold text-white bg-indigo-600 hover:bg-indigo-500 rounded-lg shadow-sm flex items-center gap-1.5 disabled:opacity-50"
          >
            {uploading ? <Loader2 size={14} className="animate-spin" /> : <CloudUpload size={14} />}
            {uploading ? '업로드 중...' : '공유 서버에 업로드'}
          </button>
        </div>
      </div>
    </div>
  );
}

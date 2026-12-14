// ================================================================
// SharedWorkbooksModal.tsx - 공유 폴더 문제집함 모달
//
// 왜 분리했는가?
// 문제집 관리(WorkbookPanel)와 서재(LibraryPanel) 양쪽에서 동일한
// 공유 폴더 조회·가져오기 UI를 재사용하기 위함
// ================================================================

import { useState, useEffect, useCallback } from 'react';
import { FolderSync, Download, RefreshCw, FolderOpen, X, Loader2, CheckCircle2, AlertCircle } from 'lucide-react';
import type { SharedWorkbookItem } from './types';

interface SharedWorkbooksModalProps {
  isOpen: boolean;
  onClose: () => void;
  onImported: () => void;
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export default function SharedWorkbooksModal({ isOpen, onClose, onImported }: SharedWorkbooksModalProps) {
  const [items, setItems] = useState<SharedWorkbookItem[]>([]);
  const [sharedPath, setSharedPath] = useState<string>('');
  const [loading, setLoading] = useState(false);
  const [importingPath, setImportingPath] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadList = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await window.electronAPI.listSharedWorkbooks();
      if (res.success) {
        setItems(res.items || []);
        setSharedPath(res.sharedPath || '');
      } else {
        setItems([]);
        setErrorMsg(res.error || '공유 폴더를 불러오지 못했습니다.');
      }
    } catch (e: any) {
      setErrorMsg(e?.message || '공유 폴더 조회 중 오류가 발생했습니다.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (isOpen) {
      loadList();
    }
  }, [isOpen, loadList]);

  const handleImport = async (item: SharedWorkbookItem) => {
    setImportingPath(item.filePath);
    try {
      const res = await window.electronAPI.importSharedWorkbook(item.filePath);
      if (res.success) {
        alert(`'${item.workbookName || item.fileName}' 문제집을 성공적으로 가져왔습니다.`);
        await loadList();
        onImported();
      } else {
        alert(`가져오기 실패: ${res.error}`);
      }
    } catch (e: any) {
      alert(`오류가 발생했습니다: ${e?.message || e}`);
    } finally {
      setImportingPath(null);
    }
  };

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 bg-black/50 backdrop-blur-sm flex items-center justify-center z-50 p-4"
      onClick={onClose}
    >
      <div
        className="bg-white border border-slate-200 rounded-2xl w-full max-w-2xl max-h-[82vh] flex flex-col shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between bg-slate-50">
          <div>
            <h3 className="text-base font-bold text-slate-800 flex items-center gap-2">
              <FolderSync size={18} className="text-indigo-600" />
              공유 폴더 문제집함
            </h3>
            {sharedPath && (
              <p className="text-[11px] text-slate-500 font-mono mt-0.5 truncate max-w-md" title={sharedPath}>
                {sharedPath}
              </p>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => window.electronAPI.openSharedFolder('workbooks')}
              className="px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:text-indigo-600 bg-white border border-slate-200 rounded-lg flex items-center gap-1 transition-colors"
              title="공유 폴더 열기"
            >
              <FolderOpen size={13} />
              폴더 열기
            </button>
            <button
              onClick={loadList}
              disabled={loading}
              className="p-1.5 text-slate-500 hover:text-indigo-600 bg-white border border-slate-200 rounded-lg transition-colors"
              title="새로고침"
            >
              <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
            </button>
            <button
              onClick={onClose}
              className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg transition-colors"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        <div className="p-5 overflow-y-auto flex-1 space-y-2.5">
          {loading ? (
            <div className="flex flex-col items-center justify-center py-14 text-slate-400">
              <Loader2 size={28} className="animate-spin text-indigo-500 mb-3" />
              <span className="text-sm">공유 폴더의 문제집을 스캔하는 중...</span>
            </div>
          ) : errorMsg ? (
            <div className="p-4 bg-amber-50 border border-amber-200 rounded-xl flex items-start gap-2.5 text-amber-800 text-sm">
              <AlertCircle size={18} className="shrink-0 mt-0.5 text-amber-600" />
              <div>
                <div className="font-semibold mb-1">공유 폴더를 확인할 수 없습니다</div>
                <div className="text-xs leading-relaxed">{errorMsg}</div>
              </div>
            </div>
          ) : items.length === 0 ? (
            <div className="text-center py-14 text-slate-500 text-sm">
              공유 폴더에 등록된 문제집 파일(`.odapbk`)이 아직 없습니다.<br />
              <span className="text-xs text-slate-400 mt-1 block">
                다른 PC에서 문제집 카드의 [공유 폴더로 공유] 버튼을 누르면 이곳에 표시됩니다.
              </span>
            </div>
          ) : (
            items.map((item) => {
              const isImporting = importingPath === item.filePath;
              return (
                <div
                  key={item.filePath}
                  className="p-3.5 bg-slate-50 hover:bg-indigo-50/40 border border-slate-200 rounded-xl flex items-center justify-between gap-3 transition-colors"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-bold text-slate-800 truncate">
                        {item.workbookName || item.fileName}
                      </span>
                      {item.alreadyImported && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-700 font-semibold flex items-center gap-0.5 shrink-0">
                          <CheckCircle2 size={10} />
                          보유중
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-slate-500 mt-1 flex items-center gap-2.5 flex-wrap">
                      {item.totalQuestions !== undefined && <span>{item.totalQuestions}문제</span>}
                      <span>{formatFileSize(item.sizeBytes)}</span>
                      <span>수정일: {new Date(item.modifiedAt).toLocaleString()}</span>
                    </div>
                  </div>
                  <button
                    onClick={() => handleImport(item)}
                    disabled={Boolean(importingPath)}
                    className={`px-3.5 py-2 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-colors shrink-0 disabled:opacity-50 ${
                      item.alreadyImported
                        ? 'bg-white border border-slate-300 text-slate-700 hover:bg-slate-100'
                        : 'bg-indigo-600 hover:bg-indigo-500 text-white shadow-sm'
                    }`}
                  >
                    {isImporting ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />}
                    {item.alreadyImported ? '최신 덮어쓰기' : '가져오기'}
                  </button>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}

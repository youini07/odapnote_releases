import { useState, useEffect } from 'react';
import { Lock } from 'lucide-react';
import WorkbookPanel from './WorkbookPanel';

interface Props {
  isUnlocked: boolean;
  onUnlock: () => void;
  authToken?: string;
}

export default function WorkbookLockGuard({ isUnlocked, onUnlock, authToken = '' }: Props) {
  const [password, setPassword] = useState('');
  const [expectedPassword, setExpectedPassword] = useState<string | null>(null);
  const [isChecking, setIsChecking] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');
  const [isLockEnabled, setIsLockEnabled] = useState(false);

  useEffect(() => {
    if (isUnlocked) return; // 이미 해제된 경우 설정 불러올 필요 없음

    window.electronAPI.getAppSettings().then(settings => {
      if (settings.isWorkbookLockEnabled && settings.workbookTabPassword) {
        setExpectedPassword(settings.workbookTabPassword);
        setIsLockEnabled(true);
      } else {
        setIsLockEnabled(false);
      }
      setIsChecking(false);
    });
  }, []);

  const handleUnlock = (e: React.FormEvent) => {
    e.preventDefault();
    if (password === expectedPassword) {
      onUnlock();
    } else {
      setErrorMsg('비밀번호가 일치하지 않습니다.');
      setPassword('');
    }
  };

  // 이미 해제된 상태면 WorkbookPanel 렌더링
  if (isUnlocked) {
    return <WorkbookPanel authToken={authToken} />;
  }

  if (isChecking) return null;

  // 잠금 기능이 비활성화된 경우에도 WorkbookPanel 렌더링
  if (!isLockEnabled) {
    return <WorkbookPanel authToken={authToken} />;
  }

  return (
    <div className="h-full w-full flex items-center justify-center bg-slate-50 p-6 animate-fade-in">
      <div className="w-full max-w-sm bg-white border border-slate-200 rounded-2xl p-8 shadow-xl shadow-slate-200/70 flex flex-col items-center">
        <div className="w-16 h-16 bg-indigo-50 rounded-full flex items-center justify-center mb-6 border border-indigo-100">
          <Lock size={28} className="text-indigo-600" />
        </div>
        <h2 className="text-xl font-bold text-slate-800 mb-2">문제집 관리 탭 잠김</h2>
        <p className="text-sm text-slate-500 text-center mb-8">
          원장님이 설정한 비밀번호를 입력해야 이 페이지에 접근할 수 있습니다.
        </p>
        <form onSubmit={handleUnlock} className="w-full space-y-4">
          <div>
            <input
              type="password"
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                setErrorMsg('');
              }}
              placeholder="비밀번호 입력..."
              autoFocus
              className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl text-center text-slate-800 placeholder:text-slate-400 text-lg tracking-widest focus:bg-white focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/15 transition-all"
            />
            {errorMsg && <p className="text-rose-600 text-xs font-medium mt-2 text-center">{errorMsg}</p>}
          </div>
          <button 
            type="submit"
            className="w-full py-3 bg-indigo-600 hover:bg-indigo-700 text-white font-bold rounded-xl shadow-sm shadow-indigo-600/20 transition-all active:scale-95"
          >
            잠금 해제
          </button>
        </form>
      </div>
    </div>
  );
}

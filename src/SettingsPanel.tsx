// ================================================================
// SettingsPanel.tsx - 설정 탭
// ================================================================

import { useState, useEffect, useRef } from 'react';
import { Settings, HardDrive, FileText, Printer, RefreshCw, CheckCircle2, AlertCircle, Lock, Folder, KeyRound, UserCircle, FolderSync, Sparkles, Maximize2, Cloud } from 'lucide-react';
import type { AppSettings } from './types';
import { ChangePasswordModal } from './ChangePasswordModal';

interface SettingsPanelProps {
  token?: string;
  onSettingsChange?: (settings: AppSettings) => void;
}

export default function SettingsPanel({ token, onSettingsChange }: SettingsPanelProps) {
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const originalSettingsRef = useRef<AppSettings | null>(null);
  const [appVersion, setAppVersion] = useState<string>('로딩 중...');
  const [saveMsg, setSaveMsg] = useState<string | null>(null);
  const [isPasswordModalOpen, setIsPasswordModalOpen] = useState(false);
  const [logoPreviewUrl, setLogoPreviewUrl] = useState<string | null>(null);
  const [unlockPromptVisible, setUnlockPromptVisible] = useState(false);
  const [unlockPasswordInput, setUnlockPasswordInput] = useState('');
  const [unlockTargetAction, setUnlockTargetAction] = useState<'toggle' | 'change_password' | null>(null);

  const handleUnlockSubmit = () => {
    const original = originalSettingsRef.current;
    if (unlockPasswordInput !== original?.workbookTabPassword) {
      alert("비밀번호가 일치하지 않습니다.");
      return;
    }
    if (unlockTargetAction === 'toggle') {
      setSettings({ ...settings!, isWorkbookLockEnabled: false, workbookTabPassword: '' });
    } else if (unlockTargetAction === 'change_password') {
      originalSettingsRef.current = { ...original!, workbookTabPassword: '' };
    }
    setUnlockPromptVisible(false);
  };


  useEffect(() => {
    window.electronAPI.getAppSettings().then(s => {
      setSettings(s);
      originalSettingsRef.current = s;
      if (s.academyLogoPath) {
        window.electronAPI.readImageAsBase64(s.academyLogoPath).then(setLogoPreviewUrl);
      }
    });
    window.electronAPI.getAppVersion().then(v => setAppVersion(`v${v}`));
  }, []);

  const handleSave = async () => {
    if (!settings) return;
    await window.electronAPI.saveAppSettings(settings);
    originalSettingsRef.current = settings;
    onSettingsChange?.(settings);
    setSaveMsg('설정이 저장되었습니다.');
    setTimeout(() => setSaveMsg(null), 3000);
  };

  const handleCheckUpdate = async () => {
    setSaveMsg('업데이트 확인 중...');
    try {
      const info = await window.electronAPI.checkForUpdates();
      const currentVersion = await window.electronAPI.getAppVersion();
      
      if (!info || info.version === currentVersion) {
        setSaveMsg('현재 최신 버전입니다.');
        setTimeout(() => setSaveMsg(null), 5000);
      } else {
        // 새 버전이 있으면 UpdaterModal이 팝업을 띄우므로 여기 메시지는 지움
        setSaveMsg(null);
      }
    } catch (e) {
      setSaveMsg('업데이트 확인에 실패했습니다.');
      setTimeout(() => setSaveMsg(null), 5000);
    }
  };

  const handleSelectStorageDir = async () => {
    const newDir = await window.electronAPI.selectSaveDir();
    if (newDir && settings) {
      setSettings({ ...settings, customStorageDir: newDir });
    }
  };

  const handleSelectSharedFolder = async () => {
    const folder = await window.electronAPI.selectSharedFolder();
    if (folder && settings) {
      setSettings({ ...settings, sharedFolderPath: folder });
    }
  };

  const handleSelectLogo = async () => {
    const logoPath = await window.electronAPI.selectLogoImage();
    if (logoPath && settings) {
      setSettings({ ...settings, academyLogoPath: logoPath });
      const base64 = await window.electronAPI.readImageAsBase64(logoPath);
      setLogoPreviewUrl(base64);
    }
  };

  const handleClearLogo = () => {
    if (settings) {
      setSettings({ ...settings, academyLogoPath: undefined });
      setLogoPreviewUrl(null);
    }
  };

  if (!settings) {
    return <div className="p-6 text-slate-500">로딩 중...</div>;
  }

  return (
    <div className="p-6 h-full overflow-y-auto">
      <div className="max-w-7xl mx-auto">
        <div className="flex items-center justify-between mb-6">
          <h2 className="text-lg font-bold text-slate-800 flex items-center gap-2">
            <Settings size={20} className="text-indigo-600" />
            설정
          </h2>
          <button
            onClick={handleSave}
            className="px-5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-bold rounded-lg shadow-sm shadow-indigo-600/20 transition-all active:scale-95 flex items-center gap-2 whitespace-nowrap"
          >
            <CheckCircle2 size={16} />
            전체 설정 저장
          </button>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
          {/* 왼쪽 열 (Left Column) */}
          <div className="space-y-6">
            
            {/* 개인 계정 설정 */}
            <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-sm">
              <h3 className="text-sm font-semibold text-slate-800 mb-3 flex items-center gap-2">
                <UserCircle size={15} className="text-indigo-500" />
                개인 계정 설정
              </h3>
              <p className="text-xs text-slate-500 mb-4 leading-relaxed">
                발급받은 초기 라이선스 비밀번호를 본인만의 안전한 비밀번호로 변경할 수 있습니다.
              </p>
              <button
                onClick={() => setIsPasswordModalOpen(true)}
                className="px-4 py-2 bg-white hover:bg-slate-50 border border-slate-200 rounded-lg text-slate-700 text-sm font-medium shadow-xs transition-colors flex items-center gap-2"
              >
                <KeyRound size={15} className="text-indigo-500" />
                내 비밀번호 변경
              </button>
            </div>

            {/* 문제집 관리 탭 접근 보안 */}
            <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-sm">
              <h3 className="text-sm font-semibold text-slate-800 mb-3 flex items-center gap-2">
                <Lock size={15} className="text-rose-500" />
                문제집 관리 탭 잠금
              </h3>
              <p className="text-[11px] text-slate-500 mb-4 leading-relaxed">
                공용 컴퓨터 사용 시, 실수로 문제집이 삭제되거나 API 비용이 발생하는 것을 방지하기 위해 탭 접근을 제한합니다.
              </p>
              
              <div className="flex items-center justify-between mb-4 bg-slate-50/70 p-3 rounded-xl border border-slate-200">
                <span className="text-sm text-slate-700 font-medium">잠금 기능 사용</span>
                <button 
                  type="button"
                  onClick={() => {
                    const isEnabled = settings.isWorkbookLockEnabled || false;
                    const original = originalSettingsRef.current;
                    
                    if (isEnabled && original?.isWorkbookLockEnabled) {
                      setUnlockTargetAction('toggle');
                      setUnlockPromptVisible(true);
                      setUnlockPasswordInput('');
                      return;
                    }
                    
                    setSettings({ 
                      ...settings, 
                      isWorkbookLockEnabled: !isEnabled,
                      workbookTabPassword: isEnabled ? '' : settings.workbookTabPassword
                    });
                  }}
                  className={`w-11 h-6 rounded-full transition-colors relative shrink-0 ${settings.isWorkbookLockEnabled ? 'bg-indigo-600' : 'bg-slate-300'}`}
                >
                  <div className={`absolute top-1 left-1 w-4 h-4 rounded-full bg-white shadow-sm transition-transform ${settings.isWorkbookLockEnabled ? 'translate-x-5' : 'translate-x-0'}`} />
                </button>
              </div>
              
              {settings.isWorkbookLockEnabled && (
                <div className="space-y-2 animate-fade-in border-t border-slate-200 pt-3">
                  <label className="block text-xs text-slate-500 font-medium">접근 비밀번호 (숫자 권장)</label>
                  <div className="flex items-center gap-2">
                    <input
                      type="password"
                      value={settings.workbookTabPassword || ''}
                      onChange={(e) => {
                        const original = originalSettingsRef.current;
                        if (original?.isWorkbookLockEnabled && original?.workbookTabPassword) {
                          return;
                        }
                        setSettings({ ...settings, workbookTabPassword: e.target.value });
                      }}
                      onFocus={() => {
                        const original = originalSettingsRef.current;
                        if (original?.isWorkbookLockEnabled && original?.workbookTabPassword && !unlockPromptVisible) {
                           setUnlockTargetAction('change_password');
                           setUnlockPromptVisible(true);
                           setUnlockPasswordInput('');
                        }
                      }}
                      placeholder="비밀번호 설정..."
                      className="flex-1 px-4 py-2.5 bg-slate-50 border border-slate-200 rounded-lg text-slate-800 text-sm font-mono focus:bg-white focus:outline-none focus:border-indigo-500 transition-colors"
                    />
                  </div>
                  <p className="text-[11px] text-amber-700 pt-1 leading-relaxed">
                    * 설정 변경 후 우측 상단의 <b>[전체 설정 저장]</b> 버튼을 꼭 눌러주세요.<br/>
                    * 주의: 이 비밀번호를 잊어버리면 문제집 탭에 접근할 수 없습니다.
                  </p>
                </div>
              )}
            </div>

            {/* 좌측 탭 표시 설정 */}
            <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-sm">
              <h3 className="text-sm font-semibold text-slate-800 mb-3 flex items-center gap-2">
                <Folder size={15} className="text-indigo-500" />
                좌측 탭 표시 설정
              </h3>
              
              <div className="space-y-2.5">
                <div className="flex items-center justify-between bg-slate-50/70 p-3 rounded-xl border border-slate-200">
                  <span className="text-sm text-slate-700 font-medium">수능·모의고사 탭 표시</span>
                  <button 
                    type="button"
                    onClick={() => setSettings({ ...settings, showTabSuneung: !(settings.showTabSuneung ?? true) })}
                    className={`w-11 h-6 rounded-full transition-colors relative shrink-0 ${(settings.showTabSuneung ?? true) ? 'bg-indigo-600' : 'bg-slate-300'}`}
                  >
                    <div className={`absolute top-1 left-1 w-4 h-4 rounded-full bg-white shadow-sm transition-transform ${(settings.showTabSuneung ?? true) ? 'translate-x-5' : 'translate-x-0'}`} />
                  </button>
                </div>

                <div className="flex items-center justify-between bg-slate-50/70 p-3 rounded-xl border border-slate-200">
                  <span className="text-sm text-slate-700 font-medium">학교 기출 탭 표시</span>
                  <button 
                    type="button"
                    onClick={() => setSettings({ ...settings, showTabSchool: !(settings.showTabSchool ?? true) })}
                    className={`w-11 h-6 rounded-full transition-colors relative shrink-0 ${(settings.showTabSchool ?? true) ? 'bg-indigo-600' : 'bg-slate-300'}`}
                  >
                    <div className={`absolute top-1 left-1 w-4 h-4 rounded-full bg-white shadow-sm transition-transform ${(settings.showTabSchool ?? true) ? 'translate-x-5' : 'translate-x-0'}`} />
                  </button>
                </div>

                <div className="flex items-center justify-between bg-slate-50/70 p-3 rounded-xl border border-slate-200">
                  <span className="text-sm text-slate-700 font-medium">자료·시험지 탭 표시</span>
                  <button 
                    type="button"
                    onClick={() => setSettings({ ...settings, showTabMaterial: !(settings.showTabMaterial ?? true) })}
                    className={`w-11 h-6 rounded-full transition-colors relative shrink-0 ${(settings.showTabMaterial ?? true) ? 'bg-indigo-600' : 'bg-slate-300'}`}
                  >
                    <div className={`absolute top-1 left-1 w-4 h-4 rounded-full bg-white shadow-sm transition-transform ${(settings.showTabMaterial ?? true) ? 'translate-x-5' : 'translate-x-0'}`} />
                  </button>
                </div>
              </div>
            </div>

            {/* API 키 설정 */}
            <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-sm">
              <h3 className="text-sm font-semibold text-slate-800 mb-3 flex items-center gap-2">
                <Lock size={15} className="text-amber-500" />
                Gemini AI API 키
              </h3>
              <div className="space-y-3">
                <input
                  type="password"
                  value={settings.geminiApiKey}
                  onChange={(e) => setSettings({ ...settings, geminiApiKey: e.target.value })}
                  placeholder="AIzaSy..."
                  className="w-full px-4 py-2.5 bg-slate-50 border border-slate-200 rounded-lg text-slate-800 text-sm font-mono focus:bg-white focus:outline-none focus:border-indigo-500 transition-colors"
                />
                <div className="flex items-center gap-2 px-1">
                  {settings.geminiApiKey ? (
                    <>
                      <CheckCircle2 size={14} className="text-indigo-600" />
                      <span className="text-xs font-medium text-indigo-600">API 키가 입력되어 있습니다.</span>
                    </>
                  ) : (
                    <>
                      <AlertCircle size={14} className="text-rose-500" />
                      <span className="text-xs font-medium text-rose-600">API 키를 입력해주세요.</span>
                    </>
                  )}
                </div>
              </div>
              <p className="text-[11px] text-slate-500 mt-4 bg-slate-50 border border-slate-200/70 p-2.5 rounded-lg">
                * Google AI Studio에서 발급받은 Gemini API 키를 입력하세요.
              </p>
            </div>

            {/* 데이터 저장 경로 */}
            <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-sm">
              <h3 className="text-sm font-semibold text-slate-800 mb-4 flex items-center gap-2">
                <Folder size={15} className="text-indigo-500" />
                데이터 저장 경로 및 폴더 스캔
              </h3>
              <div className="space-y-3">
                <div className="flex items-center gap-2.5">
                  <div className="flex-1 px-4 py-2.5 bg-slate-50 border border-slate-200 rounded-lg text-slate-600 text-sm font-mono truncate" title={settings.customStorageDir || settings.dataPath}>
                    {settings.customStorageDir || settings.dataPath}
                  </div>
                  <button
                    onClick={handleSelectStorageDir}
                    className="px-4 py-2.5 bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 text-sm font-semibold rounded-lg shadow-xs transition-colors whitespace-nowrap"
                  >
                    폴더 변경
                  </button>
                </div>
                
                <div className="pt-1">
                  <button
                    onClick={async () => {
                      setSaveMsg('외부 폴더 스캔 중...');
                      const res = await window.electronAPI.scanUnregisteredFolders();
                      if (res.success) {
                        if (res.addedWorkbooks > 0) {
                          alert(`스캔 완료: ${res.addedWorkbooks}개의 새로운 폴더를 감지하여 문제집으로 등록했습니다.\n'문제집 관리' 탭에서 확인하세요.`);
                        } else {
                          alert('새롭게 감지된 미등록 폴더가 없습니다.');
                        }
                        setSaveMsg(null);
                      } else {
                        alert(`스캔 실패: ${res.error}`);
                        setSaveMsg(null);
                      }
                    }}
                    className="w-full py-2.5 bg-slate-50 hover:bg-indigo-50/70 border border-slate-200 hover:border-indigo-200 text-slate-700 hover:text-indigo-700 text-sm font-semibold rounded-lg transition-colors flex items-center justify-center gap-2"
                  >
                    <RefreshCw size={14} />
                    미등록 외부 폴더 스캔 및 연동
                  </button>
                </div>

                <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 mt-2">
                  <div className="flex gap-2">
                    <AlertCircle size={14} className="text-amber-600 shrink-0 mt-0.5" />
                    <div className="text-xs text-amber-800 leading-relaxed">
                      <strong>주의:</strong> 경로를 변경하면 프로그램은 변경된 새 경로에서 데이터를 찾습니다. 기존 작업물을 유지하려면 윈도우 탐색기에서 예전 데이터를 새 폴더로 직접 옮겨주세요.<br/>
                      <strong>외부 폴더 복사 후:</strong> 다른 PC에서 가져온 이미지 폴더를 복사해 넣은 뒤, <b>[미등록 외부 폴더 스캔 및 연동]</b> 버튼을 눌러야 프로그램에 등록됩니다.
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* 중앙 공유 서버 연동 */}
            <div className="bg-white shadow-sm border border-slate-200 rounded-xl p-5">
              <h3 className="text-sm font-semibold text-slate-800 mb-2 flex items-center gap-2">
                <Cloud size={15} className="text-indigo-600" />
                중앙 공유 서버 연결 주소
              </h3>
              <p className="text-[11px] text-slate-500 mb-3 leading-relaxed">
                로그인한 모든 PC에서 문제집을 폴더별로 공유하고 휴지통(30일 보관)을 사용할 수 있는 클라우드 서버 주소입니다. (기본값 자동 연결)
              </p>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={settings.cloudServerUrl ?? 'https://odapnote-storage-server-production.up.railway.app'}
                  onChange={(e) => setSettings({ ...settings, cloudServerUrl: e.target.value })}
                  placeholder="https://odapnote-storage-server-production.up.railway.app"
                  className="flex-1 px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-slate-700 text-xs font-mono focus:outline-none focus:border-indigo-500"
                />
                  <button
                    type="button"
                    onClick={() =>
                      setSettings({
                        ...settings,
                        cloudServerUrl: 'https://odapnote-storage-server-production.up.railway.app',
                      })
                    }
                    className="px-3 py-2 bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 text-xs font-semibold rounded-lg shadow-xs whitespace-nowrap transition-colors"
                  >
                    기본값
                  </button>
                </div>
              </div>

              {/* 공유 폴더 연동 (문제집 · 오답노트 공유) */}
              <div className="bg-white shadow-sm border border-slate-200 rounded-xl p-5">
                <h3 className="text-sm font-semibold text-slate-800 mb-3 flex items-center gap-2">
                  <FolderSync size={15} className="text-indigo-500" />
                  공유 폴더 연동 (문제집 · 오답노트 공유)
                </h3>
                <p className="text-[11px] text-slate-500 mb-3 leading-relaxed">
                  OneDrive, NAS, 학원 네트워크 공유 폴더(`\\서버\공유폴더`)를 지정하면 여러 PC에서 문제집(`.odapbk`)과 생성된 오답노트 PDF를 충돌 없이 안전하게 공유할 수 있습니다.
                </p>
                <div className="space-y-3">
                  <div className="flex items-center gap-2">
                    <div
                      className="flex-1 px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-lg text-slate-600 text-xs font-mono truncate"
                      title={settings.sharedFolderPath || '설정되지 않음'}
                    >
                      {settings.sharedFolderPath || '공유 폴더가 지정되지 않았습니다'}
                    </div>
                    <button
                      onClick={handleSelectSharedFolder}
                      className="px-3.5 py-2.5 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 text-indigo-700 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap"
                    >
                      폴더 선택
                    </button>
                    {settings.sharedFolderPath && (
                      <button
                        onClick={async () => {
                          const res = await window.electronAPI.openSharedFolder();
                          if (!res.success) alert(res.error || '폴더를 열 수 없습니다.');
                        }}
                        className="px-3 py-2.5 bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 text-xs font-medium rounded-lg shadow-xs transition-colors whitespace-nowrap"
                      >
                        열기
                      </button>
                    )}
                  </div>

                  <div
                    onClick={() => setSettings({ ...settings, autoShareOdapNotes: !settings.autoShareOdapNotes })}
                    className="flex items-center justify-between px-3.5 py-2.5 bg-slate-50/70 border border-slate-200 rounded-xl cursor-pointer hover:border-indigo-300 transition-colors gap-3"
                  >
                    <div>
                      <div className="text-xs font-semibold text-slate-700">오답노트 생성 시 공유 폴더에 자동 저장</div>
                      <div className="text-[10px] text-slate-500 mt-0.5">
                        `&#123;공유폴더&#125;/오답노트/&#123;학생이름&#125;/` 폴더에 문제지·답안지 PDF를 자동 복사합니다.
                      </div>
                    </div>
                    <div className={`w-11 h-6 rounded-full transition-colors relative shrink-0 ${settings.autoShareOdapNotes ? 'bg-indigo-600' : 'bg-slate-300'}`}>
                      <div className={`absolute top-1 left-1 w-4 h-4 rounded-full bg-white shadow-sm transition-transform ${settings.autoShareOdapNotes ? 'translate-x-5' : 'translate-x-0'}`} />
                    </div>
                  </div>
                </div>
              </div>

            </div>

            {/* 오른쪽 열 (Right Column) */}
            <div className="space-y-6">
              
              {/* 출력 설정 */}
              <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-sm">
                <h3 className="text-sm font-semibold text-slate-800 mb-4 flex items-center gap-2">
                  <Printer size={15} className="text-indigo-500" />
                  출력 설정
                </h3>

                <div className="space-y-5">
                  {/* 1열: 용지 & 페이지 설정 */}
                  <div className="grid grid-cols-2 gap-4">
                    {/* 용지 크기 */}
                    <div>
                      <label className="block text-xs text-slate-500 mb-2 font-medium">용지 크기</label>
                      <div className="flex gap-1.5 bg-slate-100 p-1 rounded-xl border border-slate-200">
                        {(['A4', 'B4'] as const).map(size => (
                          <button
                            key={size}
                            type="button"
                            onClick={() => setSettings({ ...settings, paperSize: size })}
                            className={`flex-1 py-1.5 text-sm rounded-lg transition-all ${
                              settings.paperSize === size
                                ? 'bg-white text-indigo-700 font-bold shadow-sm ring-1 ring-indigo-200/80'
                                : 'text-slate-500 font-medium hover:text-slate-700'
                            }`}
                          >
                            {size}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* 페이지당 문제 수 */}
                    <div>
                      <label className="block text-xs text-slate-500 mb-2 font-medium">페이지당 문제 수</label>
                      <select
                        value={settings.questionsPerPage}
                        onChange={(e) => setSettings({ ...settings, questionsPerPage: parseInt(e.target.value) })}
                        className="w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-slate-800 text-sm focus:bg-white focus:outline-none focus:border-indigo-500 transition-colors"
                      >
                        <option value={2}>2문제 (1×2)</option>
                        <option value={4}>4문제 (2×2)</option>
                        <option value={6}>6문제 (2×3)</option>
                      </select>
                    </div>
                  </div>

                  {/* 고속 스캔(병렬 처리) 모드 */}
                  <div className="pt-4 border-t border-slate-200">
                    <label className="block text-xs text-slate-600 mb-1.5 font-semibold flex items-center justify-between gap-2">
                      <span>고속 스캔 (동시 분석 페이지 수)</span>
                      <span className="text-[10px] font-semibold text-amber-700 bg-amber-50 border border-amber-200 px-2.5 py-0.5 rounded-full whitespace-nowrap">
                        유료 API 권장
                      </span>
                    </label>
                    <p className="text-[11px] text-slate-500 mb-3 leading-relaxed">
                      한 번에 여러 페이지를 동시에 분석하여 속도를 획기적으로 높입니다.<br/>
                      (주의: 구글 무료 티어 사용 시 3~5개로 설정하면 오류가 발생할 수 있습니다.)
                    </p>
                    <select
                      value={settings.concurrentScanLimit || 1}
                      onChange={(e) => setSettings({ ...settings, concurrentScanLimit: parseInt(e.target.value) })}
                      className="w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-slate-800 text-sm focus:bg-white focus:outline-none focus:border-indigo-500 transition-colors"
                    >
                      <option value={1}>1페이지씩 (기본, 가장 안전함)</option>
                      <option value={2}>2페이지 동시 분석 (2배속)</option>
                      <option value={3}>3페이지 동시 분석 (3배속)</option>
                      <option value={5}>5페이지 동시 분석 (5배속 - 유료 전용)</option>
                    </select>
                  </div>

                  {/* 그래프·도형 문제 자동 확대 */}
                  <div className="pt-4 border-t border-slate-200">
                    <label className="block text-xs text-slate-600 mb-1.5 font-semibold flex items-center justify-between gap-2">
                      <span className="flex items-center gap-1.5">
                        <Maximize2 size={13} className="text-indigo-500" />
                        그래프·도형·긴 문제 자동 확대 출력
                      </span>
                      <span className="text-[10px] font-semibold text-indigo-700 bg-indigo-50 border border-indigo-200 px-2.5 py-0.5 rounded-full whitespace-nowrap">
                        화질·가독성 개선
                      </span>
                    </label>
                    <p className="text-[11px] text-slate-500 mb-2.5 leading-relaxed">
                      그래프나 보기가 들어가 세로로 긴 문제가 작게 축소되지 않도록 셀 높이 제한을 최대 76~82%까지 자동 확장합니다.
                    </p>
                    <div
                      onClick={() => setSettings({ ...settings, autoEnlargeGraphQuestions: !(settings.autoEnlargeGraphQuestions ?? true) })}
                      className="flex items-center justify-between px-3.5 py-2.5 bg-slate-50/70 border border-slate-200 rounded-xl cursor-pointer hover:border-indigo-300 transition-colors gap-3"
                    >
                      <span className="text-sm font-medium text-slate-700 flex items-center gap-2">
                        <span className={`w-2 h-2 rounded-full shrink-0 ${(settings.autoEnlargeGraphQuestions ?? true) ? 'bg-indigo-600' : 'bg-slate-300'}`} />
                        {(settings.autoEnlargeGraphQuestions ?? true) ? '그래프·긴 문제 자동 확대 켜짐' : '고정 비율(58%) 사용'}
                      </span>
                      <div className={`w-11 h-6 rounded-full transition-colors relative shrink-0 ${(settings.autoEnlargeGraphQuestions ?? true) ? 'bg-indigo-600' : 'bg-slate-300'}`}>
                        <div className={`absolute top-1 left-1 w-4 h-4 rounded-full bg-white shadow-sm transition-transform ${(settings.autoEnlargeGraphQuestions ?? true) ? 'translate-x-5' : 'translate-x-0'}`} />
                      </div>
                    </div>
                  </div>

                  {/* AI 분석 모델 & 심층 분석 모드 (Hydrogen / Neon) */}
                  <div className="pt-4 border-t border-slate-200 space-y-3">
                    <label className="block text-xs text-slate-600 font-semibold flex items-center justify-between gap-2">
                      <span className="flex items-center gap-1.5">
                        <Sparkles size={13} className="text-indigo-500" />
                        AI 분석 모델 (Gemini 4 Hydrogen / Neon)
                      </span>
                      <span className="text-[10px] font-semibold text-violet-700 bg-violet-50 border border-violet-200 px-2.5 py-0.5 rounded-full whitespace-nowrap">
                        최신 4세대
                      </span>
                    </label>

                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[11px] text-slate-500 mb-1">일반 분석 모델</label>
                        <select
                          value={settings.generalModel || 'gemini-4-hydrogen'}
                          onChange={(e) => setSettings({ ...settings, generalModel: e.target.value })}
                          className="w-full px-2.5 py-2 bg-slate-50 border border-slate-200 rounded-lg text-slate-800 text-xs focus:bg-white focus:outline-none focus:border-indigo-500"
                        >
                          <option value="gemini-4-hydrogen">Gemini 4 Hydrogen (권장)</option>
                          <option value="gemini-3.8-flash">Gemini 3.8 Flash</option>
                          <option value="gemini-3.5-flash-lite">Gemini 3.5 Flash-Lite (초저비용)</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-[11px] text-slate-500 mb-1">심층 분석 모델</label>
                        <select
                          value={settings.deepModel || 'gemini-4-neon'}
                          onChange={(e) => setSettings({ ...settings, deepModel: e.target.value })}
                          className="w-full px-2.5 py-2 bg-slate-50 border border-slate-200 rounded-lg text-slate-800 text-xs focus:bg-white focus:outline-none focus:border-indigo-500"
                        >
                          <option value="gemini-4-neon">Gemini 4 Neon (권장)</option>
                          <option value="gemini-4-hydrogen">Gemini 4 Hydrogen</option>
                          <option value="gemini-3.1-pro-preview">Gemini 3.1 Pro</option>
                        </select>
                      </div>
                    </div>

                    <div
                      onClick={() => setSettings({ ...settings, autoDeepFallback: !(settings.autoDeepFallback ?? true) })}
                      className="flex items-center justify-between px-3.5 py-2.5 bg-slate-50/70 border border-slate-200 rounded-xl cursor-pointer hover:border-indigo-300 transition-colors gap-3"
                    >
                      <div>
                        <div className="text-xs font-semibold text-slate-700 flex items-center gap-2">
                          <span className={`w-2 h-2 rounded-full shrink-0 ${(settings.autoDeepFallback ?? true) ? 'bg-indigo-600' : 'bg-slate-300'}`} />
                          {(settings.autoDeepFallback ?? true) ? '자동 심층 보정 켜짐 (권장)' : '자동 심층 보정 꺼짐'}
                        </div>
                        <div className="text-[10px] text-slate-500 mt-0.5 pl-4">
                          교재 구조(Blueprint)·공통 보기·잘림 이상치·누락 페이지 감지 시 자동으로 심층 모델(Neon)이 정밀 보정합니다.
                        </div>
                      </div>
                      <div className={`w-11 h-6 rounded-full transition-colors relative shrink-0 ${(settings.autoDeepFallback ?? true) ? 'bg-indigo-600' : 'bg-slate-300'}`}>
                        <div className={`absolute top-1 left-1 w-4 h-4 rounded-full bg-white shadow-sm transition-transform ${(settings.autoDeepFallback ?? true) ? 'translate-x-5' : 'translate-x-0'}`} />
                      </div>
                    </div>

                    <div
                      onClick={() => setSettings({ ...settings, useProLayout: !settings.useProLayout })}
                      className="flex items-center justify-between px-3.5 py-2.5 bg-slate-50/70 border border-slate-200 rounded-xl cursor-pointer hover:border-indigo-300 transition-colors gap-3"
                    >
                      <div>
                        <div className="text-xs font-semibold text-slate-700 flex items-center gap-2">
                          <span className={`w-2 h-2 rounded-full shrink-0 ${settings.useProLayout ? 'bg-indigo-600' : 'bg-slate-300'}`} />
                          {settings.useProLayout ? '전 페이지 레이아웃 심층 분석 켜짐' : '전 페이지 심층 레이아웃 비활성화'}
                        </div>
                        <div className="text-[10px] text-slate-500 mt-0.5 pl-4">
                          매 페이지마다 단 구조를 심층 모델로 먼저 분석합니다 (정확도 최대, API 비용 증가).
                        </div>
                      </div>
                      <div className={`w-11 h-6 rounded-full transition-colors relative shrink-0 ${settings.useProLayout ? 'bg-indigo-600' : 'bg-slate-300'}`}>
                        <div className={`absolute top-1 left-1 w-4 h-4 rounded-full bg-white shadow-sm transition-transform ${settings.useProLayout ? 'translate-x-5' : 'translate-x-0'}`} />
                      </div>
                    </div>
                  </div>

                  {/* 학원 이름 설정 */}
                  <div className="pt-4 border-t border-slate-200">
                    <label className="block text-xs text-slate-500 mb-1.5 font-medium">학원 이름 (상단 고정)</label>
                    <input
                      type="text"
                      value={settings.academyName || ''}
                      onChange={(e) => setSettings({ ...settings, academyName: e.target.value })}
                      placeholder="예: 전과목 개인별 학습 솔루션"
                      className="w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-lg text-slate-800 text-sm focus:bg-white focus:outline-none focus:border-indigo-500 transition-colors"
                    />
                  </div>

                  {/* 학원 커스텀 로고 */}
                  <div className="pt-4 border-t border-slate-200">
                    <label className="block text-xs text-slate-500 mb-1.5 font-medium">
                      학원 전용 로고 / 전화번호 이미지
                    </label>
                    <p className="text-[11px] text-slate-500 mb-4 bg-slate-50 border border-slate-200/70 p-2.5 rounded-lg leading-relaxed">
                      * 추천 사이즈: 가로 250px × 세로 50px (비율 5:1)<br/>투명 배경의 PNG 파일을 권장합니다. 출력 시 PDF 헤더 우측 상단에 고정 출력됩니다.
                    </p>
                    
                    <div className="flex items-center gap-3 mb-3">
                      <button
                        onClick={handleSelectLogo}
                        className="px-4 py-2 bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 text-sm font-medium rounded-lg transition-colors flex items-center gap-2 whitespace-nowrap shadow-xs"
                      >
                        <Folder size={14} className="text-indigo-500" />
                        이미지 파일 찾기
                      </button>
                      
                      {settings.academyLogoPath && (
                        <button
                          onClick={handleClearLogo}
                          className="px-3 py-2 text-xs font-semibold text-rose-600 bg-rose-50 hover:bg-rose-100 border border-rose-200 rounded-lg transition-colors whitespace-nowrap"
                        >
                          초기화
                        </button>
                      )}
                    </div>

                    <div className="w-full min-h-[80px] bg-slate-50/70 border border-slate-200 rounded-xl flex items-center justify-center p-4 relative overflow-hidden group">
                      {logoPreviewUrl ? (
                        <img src={logoPreviewUrl} alt="로고 미리보기" className="h-[40px] max-w-full object-contain" />
                      ) : (
                        <span className="text-sm text-slate-500">등록된 로고가 없습니다.</span>
                      )}
                    </div>
                    
                    {settings.academyLogoPath && (
                      <div className="mt-2 text-[10px] text-slate-500 font-mono truncate" title={settings.academyLogoPath}>
                        경로: {settings.academyLogoPath}
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* 데이터 & 앱 정보 */}
              <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-sm">
                <h3 className="text-sm font-semibold text-slate-800 mb-4 flex items-center gap-2">
                  <HardDrive size={15} className="text-indigo-500" />
                  앱 정보
                </h3>
                <div className="space-y-3 text-sm bg-slate-50/70 rounded-xl p-4 border border-slate-200">
                  <div className="flex justify-between items-center text-slate-500 border-b border-slate-200 pb-2">
                    <span>앱 버전</span>
                    <span className="text-indigo-700 font-semibold font-mono bg-indigo-50 border border-indigo-200 px-2.5 py-0.5 rounded-full text-xs">{appVersion}</span>
                  </div>
                  <div className="flex justify-between items-center text-slate-500 pt-1">
                    <span>기본 시스템 경로</span>
                    <span className="text-slate-600 text-[11px] font-mono truncate max-w-[220px]" title={settings.dataPath}>
                      {settings.dataPath}
                    </span>
                  </div>
                </div>
                <button
                  onClick={handleCheckUpdate}
                  className="w-full mt-4 py-2.5 bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 text-sm font-semibold rounded-lg transition-colors flex items-center justify-center gap-2 shadow-xs"
                >
                  <RefreshCw size={14} className="text-indigo-500" />
                  소프트웨어 업데이트 확인
                </button>
              </div>

            </div>
          </div>
        </div>

        {/* 저장 메시지 */}
        {saveMsg && (
          <div className="fixed bottom-6 right-6 bg-white border border-indigo-200 rounded-xl px-4 py-3 shadow-xl text-sm font-medium text-indigo-700 flex items-center gap-2 animate-fade-in">
            <CheckCircle2 size={16} className="text-indigo-600" />
            {saveMsg}
          </div>
        )}

      {/* 비밀번호 변경 모달 */}
      <ChangePasswordModal 
        isOpen={isPasswordModalOpen} 
        onClose={() => setIsPasswordModalOpen(false)} 
        token={token || ''} 
      />
      {/* 잠금 해제 확인 모달 */}
      {unlockPromptVisible && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
          <div className="bg-white border border-slate-200 rounded-2xl shadow-2xl w-full max-w-sm overflow-hidden animate-fade-in-up p-6">
            <h3 className="text-lg font-bold text-slate-800 mb-2">보안 확인</h3>
            <p className="text-sm text-slate-500 mb-4">현재 설정된 접근 비밀번호를 입력해주세요.</p>
            <input 
              type="password" 
              autoFocus
              value={unlockPasswordInput}
              onChange={e => setUnlockPasswordInput(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter') handleUnlockSubmit();
              }}
              className="w-full px-4 py-2 bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:border-indigo-500 mb-4 text-slate-800"
            />
            <div className="flex justify-end gap-2">
              <button onClick={() => setUnlockPromptVisible(false)} className="px-4 py-2 text-slate-500 hover:bg-slate-100 rounded-lg text-sm">취소</button>
              <button onClick={handleUnlockSubmit} className="px-4 py-2 bg-indigo-600 text-white rounded-lg text-sm font-bold hover:bg-indigo-500">확인</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

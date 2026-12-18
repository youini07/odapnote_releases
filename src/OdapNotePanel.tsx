// ================================================================
// OdapNotePanel.tsx - 오답노트 생성 탭 (핵심 기능)
// 학생 선택 → 문제집 선택 → 문제번호 입력 → 오답노트 생성/출력
// ================================================================

import { useState, useEffect, useCallback, useRef } from 'react';
import {
  FileText, Download, Printer, Eye, Loader2,
  CheckCircle2, AlertCircle, Plus, X, Image,
  BookOpen, User, ChevronDown, Search, Share2
} from 'lucide-react';
import type { Student, Workbook, Question } from './types';

// ===================== 독립된 페이지 검색 컴포넌트 =====================
// 부모 컴포넌트의 거대한 리렌더링(성능 저하 및 포커스 잃음)을 방지하기 위해 
// 입력 상태를 독립적으로 관리합니다.
function PageSearchInput({ onSearch }: { onSearch: (page: number) => void }) {
  const [val, setVal] = useState('');
  
  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      const page = parseInt(val, 10);
      if (!isNaN(page)) onSearch(page);
    }
  };

  const handleSearch = () => {
    const page = parseInt(val, 10);
    if (!isNaN(page)) onSearch(page);
  };

  return (
    <div className="flex items-center gap-2 bg-slate-50 p-2 rounded-lg border border-slate-200">
      <Search size={14} className="text-slate-500" />
      <input
        type="text"
        inputMode="numeric"
        value={val}
        onChange={(e) => setVal(e.target.value.replace(/[^0-9]/g, ''))}
        onKeyDown={handleKeyDown}
        placeholder="페이지 이동 (예: 46)"
        className="bg-transparent border-none text-sm text-slate-800 focus:outline-none w-32 placeholder-slate-500"
      />
      <button
        onClick={handleSearch}
        className="px-2 py-1 bg-slate-200 hover:bg-slate-300 rounded text-xs text-slate-700 font-medium transition-colors"
      >
        이동
      </button>
    </div>
  );
}

export default function OdapNotePanel() {
  const [students, setStudents] = useState<Student[]>([]);
  const [workbooks, setWorkbooks] = useState<Workbook[]>([]);
  const [selectedStudentId, setSelectedStudentId] = useState('');
  const [selectedWorkbookId, setSelectedWorkbookId] = useState('');
  const [questionNumbersInput, setQuestionNumbersInput] = useState('');
  const [includeAnswers, setIncludeAnswers] = useState(true);
  const [isGenerating, setIsGenerating] = useState(false);
  const [previewQuestions, setPreviewQuestions] = useState<Question[]>([]);
  const [previewImages, setPreviewImages] = useState<Record<string, string>>({});
  const [result, setResult] = useState<{
    success: boolean;
    notePath?: string;
    answerPath?: string | null;
    sharedNotePath?: string | null;
    sharedError?: string;
    error?: string;
    name?: string;
    studentName?: string;
  } | null>(null);
  const [allQuestions, setAllQuestions] = useState<Question[]>([]);
  const [allQuestionImages, setAllQuestionImages] = useState<Record<string, string>>({});

  // 데이터 로딩
  const loadData = useCallback(async () => {
    const [studentsData, workbooksData] = await Promise.all([
      window.electronAPI.getStudents(),
      window.electronAPI.getWorkbooks(),
    ]);
    setStudents(studentsData);
    // 학생용 문제집만 표시 (오답노트는 학생용에서 생성)
    setWorkbooks(workbooksData.filter(w => w.type === 'student'));
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // 문제집 선택 시 전체 문제 목록 로드
  useEffect(() => {
    if (selectedWorkbookId) {
      window.electronAPI.getQuestions(selectedWorkbookId).then(async (qs) => {
        setAllQuestions(qs);
        const images: Record<string, string> = {};
        try {
          await Promise.all(qs.map(async (q) => {
            const base64 = await window.electronAPI.readImageAsBase64(q.imagePath);
            if (base64) images[q.id] = base64;
          }));
        } catch (err) {
          console.error("Failed to load some images:", err);
        }
        setAllQuestionImages(images);
      });
    } else {
      setAllQuestions([]);
      setAllQuestionImages({});
    }
  }, [selectedWorkbookId]);

  const toggleQuestionSelection = (num: string) => {
    const currentNums = parseQuestionNumbers(questionNumbersInput);
    const normalizedTarget = normalizeNumber(num);
    if (currentNums.includes(normalizedTarget)) {
      // Remove
      const newNums = currentNums.filter(n => n !== normalizedTarget);
      setQuestionNumbersInput(newNums.join(', '));
    } else {
      // Add
      const newNums = [...currentNums, num];
      setQuestionNumbersInput(newNums.join(', '));
    }
  };

  const scrollToPage = (pageNum: number) => {
    const firstQ = allQuestions.find(q => q.page === pageNum);
    if (firstQ) {
      const el = document.getElementById(`gallery-q-${firstQ.id}`);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el.style.transition = 'box-shadow 0.3s';
        el.style.boxShadow = '0 0 0 3px #10b981';
        setTimeout(() => { el.style.boxShadow = 'none'; }, 1500);
      } else {
        alert(`${pageNum}페이지를 찾을 수 없습니다.`);
      }
    } else {
      alert(`${pageNum}페이지에 해당하는 문제가 없습니다.`);
    }
  };

  // 번호 파싱 및 정규화
  const normalizeNumber = (num: string) => {
    let cleaned = num.replace(/번$/g, '').trim();
    if (/^\d+$/.test(cleaned)) {
      return cleaned.padStart(4, '0');
    }
    return cleaned;
  };

  const parseQuestionNumbers = (input: string): string[] => {
    return input
      .split(/[,\s]+/)
      .map(n => n.trim())
      .filter(n => n !== '')
      .map(normalizeNumber);
  };

  // 미리보기 로딩
  const handlePreview = async () => {
    const numbers = parseQuestionNumbers(questionNumbersInput);
    if (numbers.length === 0 || !selectedWorkbookId) return;

    // 전체 문제에서 입력된 번호 매칭
    const matched = numbers
      .map(num => allQuestions.find(q => normalizeNumber(q.number) === num))
      .filter(Boolean) as Question[];

    setPreviewQuestions(matched);

    // 이미지 로딩 (공통 보기 이미지 포함)
    const images: Record<string, string> = {};
    for (const q of matched) {
      const base64 = await window.electronAPI.readImageAsBase64(q.imagePath);
      if (base64) images[q.id] = base64;
      if (q.sharedContextImagePath) {
        const ctxBase64 = await window.electronAPI.readImageAsBase64(q.sharedContextImagePath);
        if (ctxBase64) images[`ctx_${q.id}`] = ctxBase64;
      }
    }
    setPreviewImages(images);
  };

  // 오답노트 생성
  const handleGenerate = async () => {
    if (!selectedStudentId || !selectedWorkbookId) return;
    const numbers = parseQuestionNumbers(questionNumbersInput);
    if (numbers.length === 0) return;

    setIsGenerating(true);
    setResult(null);

    const res = await window.electronAPI.generateOdapNote(
      selectedStudentId,
      selectedWorkbookId,
      numbers,
      includeAnswers
    );

    setIsGenerating(false);
    const stuName = students.find(s => s.id === selectedStudentId)?.name;
    setResult({
      success: res.success,
      notePath: res.notePath,
      answerPath: res.answerPath,
      sharedNotePath: res.sharedNotePath,
      sharedError: res.sharedError,
      error: res.error,
      name: res.record?.name,
      studentName: stuName,
    });

    if (res.success) {
      // 학생 데이터 리로드 (기록 갱신)
      const updatedStudents = await window.electronAPI.getStudents();
      setStudents(updatedStudents);
    }
  };

  // 찾을 수 없는 문제번호 체크
  const inputNumbers = parseQuestionNumbers(questionNumbersInput);
  const missingNumbers = inputNumbers.filter(
    num => !allQuestions.some(q => normalizeNumber(q.number) === num)
  );

  const selectedStudent = students.find(s => s.id === selectedStudentId);
  const selectedWorkbook = workbooks.find(w => w.id === selectedWorkbookId);

  const studentOptions = students.map(s => {
    let group = s.affiliation || '미분류';
    let label = s.name;
    const sub = [s.schoolName, s.grade].filter(Boolean).join(' ');
    if (sub) label += ` (${sub})`;
    else if (s.memo && !s.affiliation && !s.schoolName && !s.grade) label += ` (${s.memo})`;
    
    return { value: s.id, label, group };
  });

  const workbookOptions = workbooks.map(w => ({
    value: w.id,
    label: `${w.name} (${w.totalQuestions}문제)`,
    group: w.folderName || '미분류'
  }));

  return (
    <div className="p-6 space-y-6 h-full overflow-y-auto">
      {/* 상단: 입력 영역 */}
      <div className="bg-white shadow-sm border border-slate-200 rounded-xl p-6">
        <h2 className="text-lg font-bold text-slate-800 mb-5 flex items-center gap-2">
          <FileText size={20} className="text-indigo-600" />
          오답노트 생성
        </h2>

        <div className="grid grid-cols-2 gap-4 mb-4">
          {/* 학생 선택 */}
          <div>
            <label className="block text-xs text-slate-500 mb-1.5 font-medium flex items-center gap-1">
              <User size={12} />
              학생 선택
            </label>
            <SearchableDropdown
              options={studentOptions}
              value={selectedStudentId}
              onChange={setSelectedStudentId}
              placeholder="-- 학생을 선택하세요 --"
            />
          </div>

          {/* 문제집 선택 */}
          <div>
            <label className="block text-xs text-slate-500 mb-1.5 font-medium flex items-center gap-1">
              <BookOpen size={12} />
              문제집 선택
            </label>
            <SearchableDropdown
              options={workbookOptions}
              value={selectedWorkbookId}
              onChange={setSelectedWorkbookId}
              placeholder="-- 문제집을 선택하세요 --"
            />
          </div>
        </div>

        {/* 문제번호 입력 */}
        <div className="mb-4">
          <label className="block text-xs text-slate-500 mb-1.5 font-medium">
            문제번호 입력 (쉼표로 구분)
          </label>
          <div className="flex gap-2">
            <input
              type="text"
              value={questionNumbersInput}
              onChange={(e) => setQuestionNumbersInput(e.target.value)}
              placeholder="예: 11, 19, 5, 102, 140, 350"
              className="flex-1 px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-lg text-slate-800 text-sm focus:outline-none focus:border-indigo-500 transition-colors font-mono"
            />
            <button
              onClick={handlePreview}
              disabled={!selectedWorkbookId || inputNumbers.length === 0}
              className="px-4 py-2 bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 text-sm font-semibold rounded-lg shadow-xs transition-colors flex items-center gap-1.5 disabled:opacity-40 whitespace-nowrap"
            >
              <Eye size={14} className="text-indigo-500" />
              미리보기
            </button>
          </div>

          {/* 입력 상태 표시 */}
          <div className="flex items-center gap-3 mt-2 text-[11px]">
            {inputNumbers.length > 0 && (
              <span className="text-slate-500">
                {inputNumbers.length}개 문제 선택
              </span>
            )}
            {missingNumbers.length > 0 && (
              <span className="text-amber-600 font-medium flex items-center gap-1">
                <AlertCircle size={10} />
                문제집에 없는 번호: {missingNumbers.join(', ')}
              </span>
            )}
          </div>
        </div>

        {/* 옵션 + 생성 버튼 */}
        <div className="flex items-center justify-between">
          <label className="flex items-center gap-2 text-sm text-slate-600 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={includeAnswers}
              onChange={(e) => setIncludeAnswers(e.target.checked)}
              className="w-4 h-4 rounded bg-white border-slate-300 text-indigo-600 focus:ring-indigo-500 accent-indigo-600"
            />
            답안지도 함께 생성
          </label>

          <button
            onClick={handleGenerate}
            disabled={isGenerating || !selectedStudentId || !selectedWorkbookId || inputNumbers.length === 0}
            className="px-6 py-2.5 bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white font-bold rounded-lg shadow-sm shadow-indigo-500/20 transition-all disabled:from-slate-200 disabled:to-slate-200 disabled:text-slate-400 disabled:shadow-none disabled:cursor-not-allowed flex items-center gap-2 text-sm whitespace-nowrap"
          >
            {isGenerating ? (
              <>
                <Loader2 size={16} className="animate-spin" />
                생성 중...
              </>
            ) : (
              <>
                <Plus size={16} />
                오답노트 생성
              </>
            )}
          </button>
        </div>

        {/* 오답노트 이름 미리보기 */}
        {selectedStudent && selectedWorkbook && (
          <div className="mt-3 text-xs text-slate-500">
            생성될 파일명: <span className="text-indigo-600 font-mono">{selectedWorkbook.name}_{selectedStudent.name}.pdf</span>
          </div>
        )}
      </div>

      {/* 결과 알림 */}
      {result && (
        <div className={`rounded-xl border p-4 flex flex-wrap items-start gap-3 ${
          result.success
            ? 'bg-indigo-50/70 border-indigo-200'
            : 'bg-rose-50 border-rose-200'
        }`}>
          {result.success ? (
            <CheckCircle2 size={20} className="text-indigo-600 shrink-0 mt-0.5" />
          ) : (
            <AlertCircle size={20} className="text-rose-600 shrink-0 mt-0.5" />
          )}
          <div className="flex-1 min-w-[200px]">
            {result.success ? (
              <>
                <div className="text-sm font-bold text-indigo-800 mb-1">
                  오답노트가 성공적으로 생성되었습니다!
                </div>
                <div className="text-xs text-indigo-700/80">
                  {result.name}
                </div>
                {result.sharedNotePath && (
                  <div className="text-[11px] text-emerald-700 mt-1 font-medium">
                    ✓ 공유 폴더에도 자동 저장됨: {result.sharedNotePath}
                  </div>
                )}
                {result.sharedError && (
                  <div className="text-[11px] text-amber-700 mt-1 font-medium">
                    ⚠ 공유 폴더 자동 저장 실패 (로컬 PDF는 정상 생성됨): {result.sharedError}
                  </div>
                )}
              </>
            ) : (
              <>
                <div className="text-sm font-bold text-rose-700 mb-1">생성 실패</div>
                <div className="text-xs text-rose-600">{result.error}</div>
              </>
            )}
          </div>
          {result.success && (
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {result.notePath && (
                <>
                  <button
                    onClick={() => window.electronAPI.openExternal(result.notePath!)}
                    className="px-3 py-1.5 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg flex items-center gap-1 transition-colors shadow-xs whitespace-nowrap"
                  >
                    <Download size={12} />
                    열기
                  </button>
                  <button
                    onClick={() => window.electronAPI.printOdapNote(result.notePath!)}
                    className="px-3 py-1.5 text-xs font-semibold text-indigo-700 bg-white hover:bg-indigo-50 border border-indigo-200 rounded-lg flex items-center gap-1 transition-colors whitespace-nowrap"
                  >
                    <Printer size={12} />
                    프린트
                  </button>
                  <button
                    onClick={async () => {
                      const shareRes = await window.electronAPI.shareOdapNoteToFolder(
                        result.notePath!,
                        result.answerPath,
                        result.studentName
                      );
                      if (shareRes.success) {
                        alert(`공유 폴더에 복사되었습니다.\n${shareRes.copiedNotePath}`);
                      } else {
                        alert(`공유 실패: ${shareRes.error}`);
                      }
                    }}
                    className="px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-lg flex items-center gap-1 transition-colors whitespace-nowrap"
                  >
                    <Share2 size={12} className="text-indigo-500" />
                    공유 폴더로
                  </button>
                </>
              )}
              {result.answerPath && (
                <button
                  onClick={() => window.electronAPI.openExternal(result.answerPath!)}
                  className="px-3 py-1.5 text-xs font-semibold text-amber-700 bg-amber-50 hover:bg-amber-100 border border-amber-200 rounded-lg flex items-center gap-1 transition-colors whitespace-nowrap"
                >
                  <FileText size={12} />
                  답안지
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* 미리보기 영역 (2×2 그리드) */}
      {previewQuestions.length > 0 && (
        <div className="bg-white shadow-sm border border-slate-200 rounded-xl p-5">
          <div className="flex items-center justify-between mb-4">
            <h3 className="text-sm font-semibold text-slate-800 flex items-center gap-2">
              <Eye size={16} className="text-indigo-600" />
              오답노트 미리보기
              <span className="text-slate-500 font-normal">({previewQuestions.length}문제)</span>
            </h3>
            <button
              onClick={() => { setPreviewQuestions([]); setPreviewImages({}); }}
              className="p-1 text-slate-500 hover:text-slate-800 rounded"
            >
              <X size={16} />
            </button>
          </div>

          {/* 페이지별 2×2 그리드 미리보기 */}
          {Array.from({ length: Math.ceil(previewQuestions.length / 4) }).map((_, pageIdx) => {
            const pageQuestions = previewQuestions.slice(pageIdx * 4, (pageIdx + 1) * 4);
            return (
              <div key={pageIdx} className="mb-4">
                {pageIdx > 0 && (
                  <div className="text-[10px] text-slate-600 text-center my-2">--- 페이지 {pageIdx + 1} ---</div>
                )}
                <div className="bg-white rounded-lg p-3 shadow-inner">
                  {/* 헤더 */}
                  <div className="border border-gray-400 p-2 mb-0.5">
                    <div className="text-[11px] text-gray-800 font-bold">
                      이름 : {selectedStudent?.name || '???'}
                    </div>
                    <div className="text-[11px] text-gray-800 font-bold">
                      교재 : {selectedWorkbook?.name || '???'}
                    </div>
                  </div>
                  {/* 2×2 그리드 */}
                  <div className="grid grid-cols-2 gap-0.5">
                    {pageQuestions.map((q) => (
                      <div key={q.id} className="border border-gray-300 p-2 min-h-[120px] space-y-1">
                        {previewImages[`ctx_${q.id}`] && (
                          <div className="bg-slate-50 border border-slate-200 rounded p-1">
                            <div className="text-[9px] font-bold text-indigo-600 mb-0.5">
                              [{q.sharedContextLabel || '공통 보기'}]
                            </div>
                            <img
                              src={previewImages[`ctx_${q.id}`]}
                              alt={`공통보기 ${q.number}`}
                              className="max-h-[56px] object-contain"
                            />
                          </div>
                        )}
                        {previewImages[q.id] ? (
                          <img
                            src={previewImages[q.id]}
                            alt={`문제 ${q.number}`}
                            className="max-h-[85px] object-contain"
                          />
                        ) : (
                          <div className="flex items-center gap-1 text-[10px] text-gray-600 py-2">
                            <span className="text-red-500 font-bold">{q.number}</span>
                            <span className="truncate">{q.textContent || '(생성 시 자동 추출됨)'}</span>
                          </div>
                        )}
                      </div>
                    ))}
                    {/* 빈 셀 채우기 */}
                    {Array.from({ length: 4 - pageQuestions.length }).map((_, i) => (
                      <div key={`empty-${i}`} className="border border-gray-200 bg-gray-50 min-h-[120px]" />
                    ))}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* 전체 문제 갤러리 뷰 */}
      {selectedWorkbookId && allQuestions.length > 0 && (
        <div className="bg-white shadow-sm border border-slate-200 rounded-xl p-5 mt-6">
          <div className="flex items-center justify-between mb-4">
            <h3 className="text-sm font-semibold text-slate-800 flex items-center gap-2">
              <BookOpen size={16} className="text-indigo-600" />
              전체 문제 갤러리
              <span className="text-slate-500 font-normal">({allQuestions.length}문제)</span>
            </h3>
            <PageSearchInput onSearch={scrollToPage} />
          </div>
          
          <div className="text-xs font-medium text-indigo-700 bg-indigo-50 border border-indigo-100 px-3 py-2 rounded-lg mb-4 inline-block">
            문제를 클릭하면 오답노트 문제번호에 자동으로 추가/취소됩니다.
          </div>

          <div className="grid grid-cols-4 gap-2.5">
            {[...allQuestions].sort((a, b) => {
              if (a.page !== b.page) return a.page - b.page;
              return a.number.localeCompare(b.number, undefined, { numeric: true, sensitivity: 'base' });
            }).map(q => {
              const isSelected = inputNumbers.includes(normalizeNumber(q.number));
              return (
                <div 
                  key={q.id} 
                  id={`gallery-q-${q.id}`}
                  className={`relative rounded-lg p-2 border transition-all cursor-pointer group ${
                    isSelected 
                      ? 'border-indigo-500 ring-2 ring-indigo-500/20 bg-indigo-50/40' 
                      : 'bg-slate-50 border-slate-200 hover:border-indigo-400'
                  }`}
                  onClick={() => toggleQuestionSelection(q.number)}
                >
                  <div className="absolute top-2 right-2 z-10">
                    <div className={`w-4 h-4 rounded-full border flex items-center justify-center transition-colors ${
                      isSelected ? 'bg-indigo-600 border-indigo-600' : 'border-slate-300 bg-white'
                    }`}>
                      {isSelected && <CheckCircle2 size={12} className="text-white" />}
                    </div>
                  </div>
                  <div className="flex flex-col h-full">
                    <div className="flex items-center justify-between mb-1 pr-6">
                      <div className="flex items-center gap-1 flex-wrap">
                        <span className="text-[10px] font-bold text-indigo-600">#{q.number.replace(/^(?:P\d+[_ \-])+/, '')}</span>
                        <span className="text-[9px] text-slate-500">p.{q.page}</span>
                        {q.sharedContextImagePath && (
                          <span className="text-[8px] px-1 rounded bg-indigo-50 border border-indigo-200 text-indigo-700 font-semibold">공통보기</span>
                        )}
                        {q.hasGraph && (
                          <span className="text-[8px] px-1 rounded bg-emerald-50 border border-emerald-200 text-emerald-700 font-semibold">그래프</span>
                        )}
                      </div>
                    </div>
                    {allQuestionImages[q.id] ? (
                      <img
                        src={allQuestionImages[q.id]}
                        alt={`문제 ${q.number}`}
                        className="w-full h-20 object-contain bg-white/90 rounded group-hover:brightness-95 transition-all"
                      />
                    ) : (
                      <div className="w-full h-20 bg-slate-100 rounded flex items-center justify-center">
                        <Image size={16} className="text-slate-600" />
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

// ===================== 커스텀 검색 가능 드롭다운 =====================

interface DropdownOption {
  value: string;
  label: string;
  group?: string;
}

function SearchableDropdown({
  options,
  value,
  onChange,
  placeholder
}: {
  options: DropdownOption[];
  value: string;
  onChange: (val: string) => void;
  placeholder: string;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const wrapperRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (wrapperRef.current && !wrapperRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const filteredOptions = options.filter(opt => opt.label.toLowerCase().includes(searchTerm.toLowerCase()));
  
  const groups: Record<string, DropdownOption[]> = {};
  filteredOptions.forEach(opt => {
    const groupName = opt.group || '미분류';
    if (!groups[groupName]) groups[groupName] = [];
    groups[groupName].push(opt);
  });

  const selectedOption = options.find(o => o.value === value);

  return (
    <div className="relative w-full" ref={wrapperRef}>
      <div 
        className="w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-lg text-sm flex items-center justify-between cursor-pointer focus:outline-none focus:border-indigo-500 transition-colors"
        onClick={() => setIsOpen(!isOpen)}
      >
        <span className={selectedOption ? 'text-slate-800' : 'text-slate-500'}>
          {selectedOption ? selectedOption.label : placeholder}
        </span>
        <ChevronDown size={14} className="text-slate-500" />
      </div>

      {isOpen && (
        <div className="absolute z-50 w-full mt-1 bg-slate-50 border border-slate-200 rounded-lg shadow-xl overflow-hidden max-h-[300px] flex flex-col">
          <div className="p-2 border-b border-slate-200 shrink-0">
            <input
              type="text"
              placeholder="검색어를 입력하세요..."
              className="w-full bg-white border border-slate-200 rounded px-2 py-1.5 text-sm text-slate-800 focus:outline-none focus:border-indigo-500"
              value={searchTerm}
              onChange={e => setSearchTerm(e.target.value)}
              onClick={e => e.stopPropagation()}
              autoFocus
            />
          </div>
          <div className="overflow-y-auto flex-1">
            {Object.keys(groups).sort((a,b) => {
              if (a === '미분류') return 1;
              if (b === '미분류') return -1;
              return a.localeCompare(b);
            }).map(group => (
              <div key={group}>
                <div className="px-3 py-1.5 text-[11px] font-bold text-indigo-500 bg-slate-50 uppercase tracking-wider sticky top-0 backdrop-blur-sm z-10 border-b border-slate-200">
                  {group}
                </div>
                {groups[group].map(opt => (
                  <div
                    key={opt.value}
                    className={`px-3 py-2.5 text-sm cursor-pointer hover:bg-indigo-500/10 hover:text-indigo-600 transition-colors flex items-center justify-between ${value === opt.value ? 'bg-indigo-500/20 text-indigo-600' : 'text-slate-600'}`}
                    onClick={() => {
                      onChange(opt.value);
                      setIsOpen(false);
                      setSearchTerm('');
                    }}
                  >
                    <span>{opt.label}</span>
                    {value === opt.value && <CheckCircle2 size={14} className="text-indigo-600" />}
                  </div>
                ))}
              </div>
            ))}
            {filteredOptions.length === 0 && (
              <div className="px-3 py-6 text-center text-slate-500 text-sm">
                검색 결과가 없습니다
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

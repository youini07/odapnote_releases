// ================================================================
// 공통 타입 정의 - Electron 메인 프로세스 + 렌더러에서 공유
// ================================================================

/** 상위 구조 설계(Blueprint) 요약 - 교재별 단/번호/공통보기 규칙 */
export interface WorkbookBlueprint {
  columnCount: number; // 주 단 개수 (1 또는 2)
  columns: Array<{ left: number; right: number }>;
  dividerX?: number; // 중앙 수직 구분선 x좌표 (0~1)
  hasFourColumnSection?: boolean; // 쎈/RPM A단계 등 4소열 구간 존재 여부
  numberingStyle: 'sequential' | 'prefix_alpha' | 'sub_hyphen' | 'page_reset' | 'mixed';
  numberingExamples?: string[];
  sharedContextPatterns?: string[]; // 예: "[12~14]", "<보기>", "[0001~0008]"
  excludeHints?: string[]; // 제외할 개념/유형 박스 특징
  analyzedModel?: string;
}

/** 문제집 정보 */
export interface Workbook {
  id: string;
  name: string;           // 문제집 이름 (파일명에서 추출)
  fileName: string;       // 원본 PDF 파일명
  filePath: string;       // 원본 PDF 파일 경로
  type: 'student' | 'teacher' | 'teacher_quick';  // 학생용/교사용/교사용(빠른정답)
  pairedWorkbookId?: string;     // 매칭된 반대 타입 문제집 ID
  analyzedAt: string;     // 분석 완료 시각 (ISO 문자열)
  totalQuestions: number;  // 총 문제 수
  status?: 'analyzing' | 'paused' | 'completed' | 'error'; // 분석 진행 상태
  lastAnalyzedPage?: number; // 마지막으로 분석된 페이지 번호
  analyzeEndPage?: number; // 사용자가 설정했던 분석 끝 페이지
  folderName?: string; // 분류를 위한 폴더명 커스텀 지원
  customCoverImagePath?: string; // 사용자가 등록한 커스텀 표지 경로
  tocImagePath?: string; // 목차 이미지 경로
  grade?: string; // 학년
  publicationYear?: string; // 출판년도
  publisher?: string; // 출판사
  blueprint?: WorkbookBlueprint; // 상위 구조 분석 결과
}

/** 개별 문제 정보 */
export interface Question {
  id: string;
  workbookId: string;
  number: string;         // 문제 번호 (문자열 형태, 예: "0001", "1-01" 등 지원)
  page: number;           // PDF 페이지 번호
  type: '객관식' | '주관식' | '미분류';
  imagePath: string;      // 크롭된 문제 이미지 절대 경로
  answerImagePath?: string; // 매칭된 답안 이미지 경로 (교사용에서)
  answerText?: string;      // 매칭된 정답 텍스트 (빠른정답용)
  textContent?: string;   // AI가 인식한 텍스트 (참고용/빠른정답 원본 텍스트)
  bbox: BoundingBox;      // 페이지 내 위치 (비율 좌표)
  sharedContextImagePath?: string; // 이어지는 문제의 공통 보기/지문 이미지 경로
  sharedGroupId?: string;          // 같은 공통 보기를 공유하는 그룹 ID (예: P012_G1)
  sharedContextLabel?: string;     // 공통 보기 라벨 (예: "[12~14] 공통 보기")
  hasGraph?: boolean;              // 그래프/도형/표 포함 여부 (오답노트 자동 확대용)
}

/** 바운딩 박스 - 페이지 크기 대비 비율 (0~1) */
export interface BoundingBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 학생 정보 */
export interface Student {
  id: string;
  name: string;
  memo?: string;          // 하위 호환성 위해 남겨둠
  affiliation?: string;   // 소속
  schoolName?: string;    // 학교명
  grade?: string;         // 학년
  createdAt: string;
  odapNotes: OdapNoteRecord[];
}

/** 오답노트 기록 */
export interface OdapNoteRecord {
  id: string;
  name: string;           // "문제집이름_학생이름" 형식
  workbookId: string;
  workbookName: string;
  questionNumbers: string[];  // 선택된 문제 번호 목록
  createdAt: string;
  exportedAs?: 'pdf' | 'hwpx';
  exportedPath?: string;     // 내보낸 파일 경로
  printedAt?: string;
}

/** PDF 분석 진행 상황 */
export interface AnalysisProgress {
  status: 'uploading' | 'analyzing' | 'cropping' | 'saving' | 'done' | 'error';
  message: string;
  percent: number;        // 0~100
  currentPage?: number;
  totalPages?: number;
}

/** AI 분석 결과 - 단일 문제 */
export interface AIQuestionResult {
  number: string;
  page: number;
  type: '객관식' | '주관식' | '미분류';
  hasImage: boolean;
  bbox: BoundingBox;
  textContent: string;
}

/** AI 분석 결과 - 전체 */
export interface AIAnalysisResult {
  questions: AIQuestionResult[];
}

/** 앱 설정 */
export interface AppSettings {
  geminiApiKey: string;
  paperSize: 'A4' | 'B4';
  academyLogoPath?: string; // 학원 커스텀 로고
  academyName?: string;
  questionsPerPage: number; // 페이지당 문제 수 (기본: 4)
  dataPath: string;        // 데이터 저장 경로
  customStorageDir?: string; // 사용자 지정 저장 경로
  concurrentScanLimit?: number; // 동시 분석 페이지 수 (기본 1)
  isWorkbookLockEnabled?: boolean; // 문제집 관리 탭 잠금 여부
  workbookTabPassword?: string; // 문제집 관리 탭 잠금 비밀번호
  showTabSuneung?: boolean; // 수능/모의고사 탭 표시 여부
  showTabSchool?: boolean; // 학교기출 탭 표시 여부
  showTabMaterial?: boolean; // 자료/시험지 탭 표시 여부
  useProLayout?: boolean; // 상위 구조·레이아웃 심층 분석 (Gemini 4 Neon)
  generalModel?: string; // 일반 문제 추출 모델 (기본: gemini-4-hydrogen)
  deepModel?: string; // 심층 분석 모델 (기본: gemini-4-neon)
  autoDeepFallback?: boolean; // 이상치/공통보기/누락 감지 시 심층 모델 자동 재분석
  autoEnlargeGraphQuestions?: boolean; // 그래프·세로 긴 문제 오답노트 자동 확대
  sharedFolderPath?: string; // 문제집/오답노트 공유 폴더 경로
  autoShareOdapNotes?: boolean; // 오답노트 생성 시 공유 폴더 자동 복사 여부
  cloudServerUrl?: string; // 중앙 공유 서버 URL
}

/** 공유 폴더 내 문제집 패키지 정보 */
export interface SharedWorkbookItem {
  fileName: string;
  filePath: string;
  sizeBytes: number;
  modifiedAt: string;
  workbookId?: string;
  workbookName?: string;
  totalQuestions?: number;
  alreadyImported?: boolean;
}

/** 중앙 공유 서버 폴더 항목 */
export interface CloudFolder {
  path: string;
  createdAt: string;
  createdBy: string;
}

/** 중앙 공유 서버 문제집 항목 */
export interface CloudWorkbookItem {
  id: string;
  name: string;
  fileName: string;
  type: 'student' | 'teacher' | 'teacher_quick';
  totalQuestions: number;
  grade?: string;
  publicationYear?: string;
  publisher?: string;
  folderPath: string;
  sizeBytes: number;
  objectKey: string;
  uploadedBy: string;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  deletedBy: string | null;
  purgeAt: string | null;
  originalFolderPath: string | null;
  daysRemaining?: number;
  alreadyImported?: boolean;
  localUpdatedAt?: string;
}

export interface CloudTreeResult {
  success: boolean;
  folders: CloudFolder[];
  workbooks: CloudWorkbookItem[];
  trash: CloudWorkbookItem[];
  retentionDays?: number;
  autoPurgedCount?: number;
  error?: string;
}

/** Electron API */
export interface ElectronAPI {
  getAppSettings: () => Promise<AppSettings>;
  saveAppSettings: (settings: AppSettings) => Promise<boolean>;
  getAppVersion: () => Promise<string>;
  checkForUpdates: () => Promise<any>;
}

/** 내보내기 옵션 */
export interface ExportOptions {
  format: 'pdf' | 'hwpx';
  includeAnswers: boolean;  // 답안지 포함 여부
  outputDir: string;
  questionsPerPage?: number;
  suffix?: string;
}

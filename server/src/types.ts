// ================================================================
// types.ts - 클라우드 공유 서버 공용 타입 정의
// ================================================================

export interface CloudFolderRecord {
  path: string;       // 정규화된 경로 (예: "고등수학/마플시너지", 루트 "" 제외)
  createdAt: string;
  createdBy: string;
}

export interface CloudFoldersCatalog {
  folders: CloudFolderRecord[];
  updatedAt: string;
}

export interface CloudWorkbookMeta {
  id: string;
  name: string;
  fileName: string;
  type: 'student' | 'teacher' | 'teacher_quick';
  totalQuestions: number;
  grade?: string;
  publicationYear?: string;
  publisher?: string;
  folderPath: string; // "" 이면 루트, 그 외 "폴더/하위폴더"
  sizeBytes: number;
  objectKey: string;  // "workbooks/{id}.odapbk"
  uploadedBy: string;
  createdAt: string;
  updatedAt: string;
  // 휴지통(30일 보관) 상태 필드
  deletedAt: string | null;
  deletedBy: string | null;
  purgeAt: string | null;
  originalFolderPath: string | null;
}

export interface AuthenticatedUser {
  username: string;
  displayName: string;
  role: string;
}

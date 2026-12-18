// ================================================================
// cloudFolderHelpers.ts - 공유 서버 윈도우 탐색기형 폴더 트리 공용 헬퍼
// ================================================================

import type { CloudFolder } from './types';

export interface FolderTreeNode {
  name: string;
  fullPath: string;
  children: FolderTreeNode[];
}

export function formatBytes(bytes: number): string {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function getParentPath(folderPath: string): string {
  if (!folderPath) return '';
  const idx = folderPath.lastIndexOf('/');
  return idx > 0 ? folderPath.slice(0, idx) : '';
}

export function getFolderLeafName(folderPath: string): string {
  if (!folderPath) return '공유 서버 (루트)';
  const idx = folderPath.lastIndexOf('/');
  return idx >= 0 ? folderPath.slice(idx + 1) : folderPath;
}

export function joinCloudPath(parentPath: string, name: string): string {
  const cleanName = name.replace(/[\\/*?:"<>|]/g, '_').trim().replace(/^\/+|\/+$/g, '');
  if (!cleanName) return parentPath;
  return parentPath ? `${parentPath}/${cleanName}` : cleanName;
}

/**
 * 평면 경로 배열("고등수학", "고등수학/마플")을 중첩 트리 구조로 변환
 */
export function buildFolderTree(folders: CloudFolder[]): FolderTreeNode[] {
  const rootChildren: FolderTreeNode[] = [];
  const nodeMap = new Map<string, FolderTreeNode>();

  const ensureNode = (fullPath: string): FolderTreeNode => {
    const existing = nodeMap.get(fullPath);
    if (existing) return existing;

    const parentPath = getParentPath(fullPath);
    const node: FolderTreeNode = {
      name: getFolderLeafName(fullPath),
      fullPath,
      children: [],
    };
    nodeMap.set(fullPath, node);

    if (!parentPath) {
      rootChildren.push(node);
    } else {
      const parent = ensureNode(parentPath);
      parent.children.push(node);
    }
    return node;
  };

  for (const f of folders) {
    if (f.path) ensureNode(f.path);
  }

  const sortRecursive = (nodes: FolderTreeNode[]) => {
    nodes.sort((a, b) => a.name.localeCompare(b.name, 'ko'));
    for (const n of nodes) sortRecursive(n.children);
  };
  sortRecursive(rootChildren);
  return rootChildren;
}

/**
 * 특정 폴더 바로 아래의 직계 하위 폴더 경로 목록 반환
 */
export function getDirectChildFolders(folders: CloudFolder[], parentPath: string): string[] {
  const seen = new Set<string>();
  const prefix = parentPath ? `${parentPath}/` : '';

  for (const f of folders) {
    if (!f.path) continue;
    if (prefix && !f.path.startsWith(prefix)) continue;
    const rest = prefix ? f.path.slice(prefix.length) : f.path;
    if (!rest) continue;
    const firstSeg = rest.split('/')[0];
    const childFull = prefix ? `${prefix}${firstSeg}` : firstSeg;
    seen.add(childFull);
  }

  return Array.from(seen).sort((a, b) => getFolderLeafName(a).localeCompare(getFolderLeafName(b), 'ko'));
}

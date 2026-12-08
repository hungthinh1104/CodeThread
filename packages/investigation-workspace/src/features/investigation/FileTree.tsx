import { useMemo, useState } from 'react';
import { useI18n } from '../shared/i18n/index.tsx';
import type { FilePage } from './types.ts';

type FileItem = FilePage['items'][number];

type FolderNode = {
  name: string;
  fullPath: string;
  folders: Map<string, FolderNode>;
  files: FileItem[];
  fileCount: number;
};

function createFolder(name: string, fullPath: string): FolderNode {
  return { name, fullPath, folders: new Map(), files: [], fileCount: 0 };
}

function buildTree(items: readonly FileItem[]): FolderNode {
  const root = createFolder('', '');
  for (const file of items) {
    const parts = file.path.split('/').filter(Boolean);
    let node = root;
    node.fileCount += 1;
    for (let index = 0; index < parts.length - 1; index += 1) {
      const part = parts[index]!;
      const nextPath = node.fullPath ? `${node.fullPath}/${part}` : part;
      let child = node.folders.get(part);
      if (!child) {
        child = createFolder(part, nextPath);
        node.folders.set(part, child);
      }
      node = child;
      node.fileCount += 1;
    }
    node.files.push(file);
  }
  return root;
}

function compactFolder(node: FolderNode): FolderNode {
  let current = node;
  let displayName = node.name;
  while (current.files.length === 0 && current.folders.size === 1) {
    const onlyChild = [...current.folders.values()][0]!;
    displayName = displayName
      ? `${displayName}/${onlyChild.name}`
      : onlyChild.name;
    current = onlyChild;
  }
  return { ...current, name: displayName };
}

type Props = {
  items: readonly FileItem[];
  onChooseFile: (file: FileItem) => void;
  onFilterFolder: (folderPath: string) => void;
};

export function FileTree({ items, onChooseFile, onFilterFolder }: Props) {
  const { m, format } = useI18n();
  const root = useMemo(() => buildTree(items), [items]);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  function toggleFolder(folderPath: string) {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(folderPath)) next.delete(folderPath);
      else next.add(folderPath);
      return next;
    });
  }

  function formatStatus(status: FileItem['status']): string {
    return status === 'analyzed'
      ? m.explorer.statusAnalyzed
      : status === 'not_analyzed'
        ? m.explorer.statusNotAnalyzed
        : status.replace('_', ' ');
  }

  function renderNode(node: FolderNode, depth: number) {
    const sortedFolders = [...node.folders.values()]
      .map(compactFolder)
      .sort((a, b) => a.name.localeCompare(b.name));
    const sortedFiles = [...node.files].sort((a, b) =>
      a.path.localeCompare(b.path),
    );

    return (
      <ul className="folder-tree-list" role={depth === 0 ? 'tree' : 'group'}>
        {sortedFolders.map((folder) => {
          const isOpen = !collapsed.has(folder.fullPath);
          return (
            <li
              key={folder.fullPath}
              className="folder-tree-branch"
              role="treeitem"
              aria-expanded={isOpen}
            >
              <div className="folder-tree-row">
                <button
                  type="button"
                  className="folder-toggle-btn"
                  aria-expanded={isOpen}
                  onClick={() => toggleFolder(folder.fullPath)}
                >
                  <span className="folder-chevron" aria-hidden="true">
                    {isOpen ? '▾' : '▸'}
                  </span>
                  <code className="folder-name">{folder.name}/</code>
                  <span className="folder-count">{folder.fileCount}</span>
                </button>
                <button
                  type="button"
                  className="btn-ghost folder-filter-btn"
                  aria-label={format(m.explorer.filterFolderAria, {
                    folder: folder.fullPath,
                  })}
                  title={format(m.explorer.filterFolderAria, {
                    folder: folder.fullPath,
                  })}
                  onClick={() => onFilterFolder(`${folder.fullPath}/`)}
                >
                  {m.explorer.filterFolder}
                </button>
              </div>
              {isOpen ? renderNode(folder, depth + 1) : null}
            </li>
          );
        })}
        {sortedFiles.map((file) => {
          const baseName = file.path.split('/').at(-1) ?? file.path;
          return (
            <li key={file.path} className="folder-tree-file" role="treeitem">
              <button
                type="button"
                className="folder-file-btn"
                title={file.path}
                aria-label={file.path}
                onClick={() => onChooseFile(file)}
              >
                <code>{baseName}</code>
                <span className={`status-text status-${file.status}`}>
                  {formatStatus(file.status)}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    );
  }

  return <div className="folder-tree">{renderNode(root, 0)}</div>;
}

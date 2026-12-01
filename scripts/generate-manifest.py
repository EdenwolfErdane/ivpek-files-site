#!/usr/bin/env python3
"""
IVPEK File Browser — manifest generator.

Scans the /files directory at the repository root and writes
manifest.json describing the full tree with file sizes, mtimes
and totals. The static site loads manifest.json on every visit,
so any file added/removed/renamed in /files will be reflected
after the next run of this script (manually or via GitHub Action).

Output schema (manifest.json):
{
  "generatedAt": "2024-01-01T12:00:00Z",
  "root": "files",
  "totalFiles": 157,
  "totalFolders": 65,
  "totalSize": 101717699,
  "tree": {
    "type": "dir",
    "name": "",
    "size": 101717699,
    "modified": 1704067200,
    "children": [ ... { type:"dir|file", name, size, modified, children? } ]
  }
}

Usage:
    python3 scripts/generate-manifest.py [--root files] [--out manifest.json]
"""
from __future__ import annotations

import argparse
import datetime
import fnmatch
import json
import os
import sys
from pathlib import Path

# Files / directories to skip when generating the manifest.
EXCLUDE_NAMES = {'.DS_Store', 'Thumbs.db', '__MACOSX', '.git', '.github'}
# Files we never put into the manifest even if present in /files.
EXCLUDE_FILES = {'manifest.json'}
# Glob patterns for OS / app temp files we want to ignore:
#   ~$*.docx  — Word lock files
#   ~$*.xlsx  — Excel lock files
#   ~$*.pptx  — PowerPoint lock files
#   *.tmp     — generic temp
#   *.swp     — vim swap
#   *.bak     — backups
EXCLUDE_PATTERNS = ['~$*', '*.tmp', '*.swp', '*.bak', '*~']


def is_excluded(name: str, is_file: bool) -> bool:
    if name in EXCLUDE_NAMES:
        return True
    if is_file:
        if name in EXCLUDE_FILES:
            return True
        return any(fnmatch.fnmatch(name, pat) for pat in EXCLUDE_PATTERNS)
    return False


def build_node(path: Path, name: str) -> dict:
    """Recursively build a tree node for a file or directory."""
    try:
        st = path.stat()
    except OSError:
        return {'type': 'file', 'name': name, 'size': 0, 'modified': 0}

    if path.is_dir():
        children = []
        try:
            entries = sorted(path.iterdir(), key=lambda p: (not p.is_dir(), p.name.lower()))
        except OSError:
            entries = []
        for entry in entries:
            if is_excluded(entry.name, entry.is_file()):
                continue
            children.append(build_node(entry, entry.name))
        total_size = sum(c.get('size', 0) for c in children)
        modified = max([c.get('modified', 0) for c in children] + [int(st.st_mtime)])
        return {
            'type': 'dir',
            'name': name,
            'size': total_size,
            'modified': modified,
            'children': children,
        }
    else:
        return {
            'type': 'file',
            'name': name,
            'size': st.st_size,
            'modified': int(st.st_mtime),
        }


def count_nodes(node: dict) -> tuple[int, int, int]:
    """Return (files, folders, total_size) under node."""
    if node['type'] == 'file':
        return 1, 0, node.get('size', 0)
    files = 0
    folders = 0
    size = 0
    for child in node.get('children', []):
        f, d, s = count_nodes(child)
        files += f
        folders += d
        size += s
    # Don't count the root itself as a folder
    if node.get('name'):
        folders += 1
    return files, folders, size


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description='Generate manifest.json for IVPEK file browser.')
    default_repo_root = Path(__file__).resolve().parent.parent
    parser.add_argument('--root', default=str(default_repo_root / 'files'),
                        help='Path to the files directory (default: <repo>/files)')
    parser.add_argument('--out', default=str(default_repo_root / 'manifest.json'),
                        help='Output manifest.json path (default: <repo>/manifest.json)')
    args = parser.parse_args(argv)

    root_path = Path(args.root).resolve()
    out_path = Path(args.out).resolve()

    if not root_path.exists():
        print(f'ERROR: files directory does not exist: {root_path}', file=sys.stderr)
        return 1
    if not root_path.is_dir():
        print(f'ERROR: not a directory: {root_path}', file=sys.stderr)
        return 1

    print(f'Scanning {root_path} ...')
    tree = build_node(root_path, '')
    files, folders, total_size = count_nodes(tree)
    manifest = {
        'generatedAt': datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='seconds'),
        'root': root_path.name,
        'totalFiles': files,
        'totalFolders': folders,
        'totalSize': total_size,
        'tree': tree,
    }
    out_path.parent.mkdir(parents=True, exist_ok=True)
    with out_path.open('w', encoding='utf-8') as f:
        json.dump(manifest, f, ensure_ascii=False, separators=(',', ':'))
    print(f'Wrote {out_path}')
    print(f'  files:   {files}')
    print(f'  folders: {folders}')
    print(f'  size:    {total_size} bytes ({total_size / 1024 / 1024:.1f} MB)')
    return 0


if __name__ == '__main__':
    sys.exit(main())

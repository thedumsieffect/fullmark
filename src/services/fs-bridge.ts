/**
 * Thin typed bridge over Tauri's filesystem layer.
 *
 * Responsibilities:
 *   - typed wrappers around our custom Rust commands (atomic_write_text,
 *     list_dir, read_text_file, resolve_path)
 *   - markdown filtering + recursive walk on the JS side
 *   - write-token suppression: every write tags its target path with an
 *     expiring token; watcher events with a non-expired matching token are
 *     dropped so we don't self-trigger a reload after our own save
 *   - per-file write queue: rapid edits on the same file serialize, no race
 *
 * Architecture: see docs/ARCHITECTURE.md #4 (atomic writes), #5 (write-token).
 */

import { invoke } from "@tauri-apps/api/core";
import { watch, type UnwatchFn, type WatchEvent } from "@tauri-apps/plugin-fs";
import { debugLog, debugLogNow, textDigest } from "@/services/debug-log";

export type DirEntry = {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
  modifiedMs?: number;
};

export type ReadResult = {
  content: string;
  canonicalPath: string;
  modifiedMs?: number;
};

const MD_EXTENSIONS = new Set([".md", ".mdx", ".markdown"]);
const ALWAYS_HIDE = new Set([
  ".git",
  ".svn",
  ".hg",
  ".DS_Store",
  ".editor",
  ".obsidian",
  "node_modules",
  "dist",
  "build",
  "target",
  ".next",
  ".turbo",
]);

// -- Write-token suppression -------------------------------------------------

const pendingWrites = new Map<string, { token: string; expiresAt: number }>();
const SUPPRESS_WINDOW_MS = 800;
const WATCH_DEBOUNCE_MS = 200;

function makeToken() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Should the watcher ignore an event for this path because we just wrote it?
 * Returns true if there's a non-expired pending-write token for the path.
 */
export function shouldSuppressWatcherEvent(path: string): boolean {
  const entry = pendingWrites.get(path);
  if (!entry) return false;
  if (entry.expiresAt < Date.now()) {
    pendingWrites.delete(path);
    return false;
  }
  return true;
}

// -- Per-file write queue ---------------------------------------------------

const writeQueues = new Map<string, Promise<unknown>>();

function queueWrite<T>(path: string, op: () => Promise<T>): Promise<T> {
  const prev = writeQueues.get(path) ?? Promise.resolve();
  const next = prev.then(op, op);
  writeQueues.set(
    path,
    next.finally(() => {
      // Only clear if the queue head hasn't been replaced by a later write
      if (writeQueues.get(path) === next) writeQueues.delete(path);
    }),
  );
  return next;
}

// -- Public API -------------------------------------------------------------

/** Resolve `~/path` or relative paths against `$HOME` and canonicalize. */
export async function resolvePath(path: string): Promise<string> {
  return invoke<string>("resolve_path", { path });
}

/** Read a text file. Returns content + canonical path + modified time. */
export async function readTextFile(path: string): Promise<ReadResult> {
  debugLog("js.fs.read.begin", { path });
  try {
    const result = await invoke<{
      content: string;
      canonicalPath: string;
      modifiedMs?: number;
    }>("read_text_file", { path });
    debugLog("js.fs.read.success", {
      path,
      canonicalPath: result.canonicalPath,
      modifiedMs: result.modifiedMs,
      content: textDigest(result.content),
    });
    return result;
  } catch (e) {
    debugLog("js.fs.read.error", { path, error: String(e) });
    throw e;
  }
}

/**
 * Atomic write — temp file + fsync + rename. Serialized per-path.
 * Tags the path with a suppression token so the watcher won't bounce.
 */
export async function atomicWrite(
  path: string,
  content: string,
  expectedContent: string,
): Promise<string> {
  debugLog("js.fs.atomic_write.enqueue", {
    path,
    content: textDigest(content),
    expectedContent: textDigest(expectedContent),
  });
  return queueWrite(path, async () => {
    const token = makeToken();
    pendingWrites.set(path, {
      token,
      expiresAt: Date.now() + SUPPRESS_WINDOW_MS,
    });
    try {
      await debugLogNow("js.fs.atomic_write.invoke", {
        path,
        token,
        content: textDigest(content),
        expectedContent: textDigest(expectedContent),
      });
      const result = await invoke<string>("atomic_write_text", {
        path,
        content,
        expectedContent,
      });
      debugLog("js.fs.atomic_write.success", { path, token, result });
      return result;
    } catch (e) {
      pendingWrites.delete(path);
      debugLog("js.fs.atomic_write.error", { path, token, error: String(e) });
      throw e;
    }
  });
}

export async function watchTextFile(
  path: string,
  onChange: (event: WatchEvent) => void,
): Promise<UnwatchFn> {
  debugLog("js.fs.watch.start", { path, dir: dirname(path) });
  return watch(
    dirname(path),
    (event) => {
      debugLog("js.fs.watch.event", { path, event });
      if (!isReloadEvent(event) || !eventTouchesPath(event, path)) {
        debugLog("js.fs.watch.ignore", { path, reason: "not-target", event });
        return;
      }
      if (shouldSuppressWatcherEvent(path)) {
        debugLog("js.fs.watch.ignore", { path, reason: "pending-write", event });
        return;
      }
      debugLog("js.fs.watch.forward", { path, event });
      onChange(event);
    },
    { recursive: false, delayMs: WATCH_DEBOUNCE_MS },
  );
}

/** List immediate children of a directory (single level). */
export async function listDir(path: string): Promise<DirEntry[]> {
  return invoke<DirEntry[]>("list_dir", { path });
}

// -- Recursive walk + .md filter --------------------------------------------

export type TreeNode = {
  name: string;
  path: string;
  isDir: boolean;
  children?: TreeNode[];
  /** Whether this node (or any descendant) contains a markdown file. */
  hasMarkdown?: boolean;
};

function isMarkdown(name: string): boolean {
  const idx = name.lastIndexOf(".");
  if (idx < 0) return false;
  return MD_EXTENSIONS.has(name.slice(idx).toLowerCase());
}

function isHidden(name: string): boolean {
  if (ALWAYS_HIDE.has(name)) return true;
  // Other dot-files: hide except for our own future config
  if (name.startsWith(".")) return true;
  return false;
}

function dirname(path: string): string {
  const idx = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return idx <= 0 ? path : path.slice(0, idx);
}

function normalizePath(path: string): string {
  return path.replace(/\\/g, "/");
}

function eventTouchesPath(event: WatchEvent, path: string): boolean {
  const normalizedPath = normalizePath(path);
  return event.paths.some(
    (eventPath) => normalizePath(eventPath) === normalizedPath,
  );
}

function isReloadEvent(event: WatchEvent): boolean {
  const type = event.type;
  if (typeof type !== "object") return type === "any" || type === "other";

  return "create" in type || "modify" in type || "remove" in type;
}

/**
 * Walk a directory recursively, returning a tree of **markdown files only**.
 * Non-markdown files are hidden. Directories with no markdown descendants
 * are pruned. Dotfiles, build directories, and common cruft are skipped.
 *
 * This is a hard rule for FullMark — there is no "show everything" escape
 * hatch by design. FullMark is a markdown editor; anything else is noise.
 */
export async function walkWorkspace(root: string): Promise<TreeNode> {
  async function walk(dir: string, name: string): Promise<TreeNode> {
    const entries = await listDir(dir).catch(() => [] as DirEntry[]);
    const children: TreeNode[] = [];
    for (const e of entries) {
      if (isHidden(e.name)) continue;
      if (e.isDir) {
        const sub = await walk(e.path, e.name);
        if (sub.hasMarkdown) children.push(sub);
      } else if (isMarkdown(e.name)) {
        children.push({ name: e.name, path: e.path, isDir: false });
      }
    }
    const hasMd = children.some(
      (c) => (!c.isDir && isMarkdown(c.name)) || (c.isDir && c.hasMarkdown),
    );
    return { name, path: dir, isDir: true, children, hasMarkdown: hasMd };
  }

  return walk(root, root.split("/").pop() || root);
}

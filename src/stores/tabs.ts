/**
 * Tabs store: open files, dirty state, active tab.
 *
 * **Single-tab-per-path constraint**: opening a file already open switches
 * focus to the existing tab. This is a hard correctness rule — multi-tab
 * same-file = silent data corruption. See docs/ARCHITECTURE.md #6.
 */

import { create } from "zustand";
import { readTextFile, atomicWrite } from "@/services/fs-bridge";
import { debugLog, debugLogNow, textDigest } from "@/services/debug-log";

export type Tab = {
  /** Canonical absolute path. Identity key. */
  path: string;
  /** Display name (filename). */
  name: string;
  /** Original markdown loaded from disk (what's currently saved). */
  baseContent: string;
  /** Current markdown in the editor (may have unsaved changes). */
  content: string;
  /** baseContent !== content */
  dirty: boolean;
  /** mtime when last read/written, for external-change detection. */
  lastSyncedMs?: number;
  /** Disk changed after this tab's baseline; saving would overwrite it. */
  externalChanged: boolean;
  /** Incremented only when disk reloads must remount editor internals. */
  reloadVersion: number;
};

type TabsState = {
  tabs: Tab[];
  activePath: string | null;

  openFile: (path: string) => Promise<string>;
  closeTab: (path: string) => void;
  switchTo: (path: string) => void;
  updateContent: (path: string, content: string, source?: string) => void;
  reloadFromDisk: (path: string) => Promise<void>;
  save: (path: string) => Promise<boolean>;
  saveActive: () => Promise<boolean>;
  isDirty: (path: string) => boolean;
};

function basename(p: string): string {
  const idx = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
  return idx < 0 ? p : p.slice(idx + 1);
}

export const useTabsStore = create<TabsState>((set, get) => ({
  tabs: [],
  activePath: null,

  openFile: async (path) => {
    await debugLogNow("tabs.open.begin", {
      path,
      existingTabs: summarizeTabs(get().tabs),
    });
    const result = await readTextFile(path);
    const canonical = result.canonicalPath;
    await debugLogNow("tabs.open.read_result", {
      path,
      canonical,
      modifiedMs: result.modifiedMs,
      content: textDigest(result.content),
      existingTabs: summarizeTabs(get().tabs),
    });

    // Single-tab-per-path: focus existing if already open.
    const existing = get().tabs.find(
      (t) => t.path === path || t.path === canonical,
    );
    if (existing) {
      await debugLogNow("tabs.open.existing", {
        requestedPath: path,
        canonical,
        existing: summarizeTab(existing),
        diskContent: textDigest(result.content),
      });
      set((s) => ({
        tabs: s.tabs.map((t) => {
          if (t.path !== existing.path) return t;
          if (t.dirty) {
            return result.content !== t.baseContent
              ? { ...t, externalChanged: true }
              : t;
          }
          return {
            ...t,
            path: canonical,
            name: basename(canonical),
            baseContent: result.content,
            content: result.content,
            dirty: false,
            lastSyncedMs: result.modifiedMs,
            externalChanged: false,
            reloadVersion:
              t.content === result.content
                ? t.reloadVersion
                : t.reloadVersion + 1,
          };
        }),
        activePath: existing.dirty ? existing.path : canonical,
      }));
      await debugLogNow("tabs.open.existing.done", {
        activePath: get().activePath,
        tabs: summarizeTabs(get().tabs),
      });
      return existing.dirty ? existing.path : canonical;
    }

    const tab: Tab = {
      path: canonical,
      name: basename(canonical),
      baseContent: result.content,
      content: result.content,
      dirty: false,
      lastSyncedMs: result.modifiedMs,
      externalChanged: false,
      reloadVersion: 0,
    };
    set((s) => ({
      tabs: [...s.tabs, tab],
      activePath: canonical,
    }));
    await debugLogNow("tabs.open.new.done", {
      activePath: get().activePath,
      tab: summarizeTab(tab),
      tabs: summarizeTabs(get().tabs),
    });
    return canonical;
  },

  closeTab: (path) => {
    set((s) => {
      const idx = s.tabs.findIndex((t) => t.path === path);
      if (idx < 0) return s;
      const tabs = s.tabs.filter((t) => t.path !== path);
      let activePath = s.activePath;
      if (activePath === path) {
        const next = tabs[idx] ?? tabs[idx - 1] ?? null;
        activePath = next?.path ?? null;
      }
      return { tabs, activePath };
    });
  },

  switchTo: (path) => {
    if (get().tabs.some((t) => t.path === path)) {
      set({ activePath: path });
    }
  },

  updateContent: (path, content, source = "unknown") => {
    const tab = get().tabs.find((t) => t.path === path);
    debugLog("tabs.update_content", {
      path,
      source,
      before: tab ? summarizeTab(tab) : null,
      incoming: textDigest(content),
      incomingEqualsBase: tab ? content === tab.baseContent : null,
      incomingEqualsCurrent: tab ? content === tab.content : null,
    });
    set((s) => ({
      tabs: s.tabs.map((t) =>
        t.path === path
          ? { ...t, content, dirty: content !== t.baseContent }
          : t,
      ),
    }));
  },

  reloadFromDisk: async (path) => {
    const tab = get().tabs.find((t) => t.path === path);
    await debugLogNow("tabs.reload.begin", {
      path,
      tab: tab ? summarizeTab(tab) : null,
    });
    if (!tab) return;

    const result = await readTextFile(tab.path);
    await debugLogNow("tabs.reload.read_result", {
      path,
      canonicalPath: result.canonicalPath,
      modifiedMs: result.modifiedMs,
      content: textDigest(result.content),
      tab: summarizeTab(tab),
    });
    if (tab.dirty) {
      if (result.content !== tab.baseContent) setExternalChanged(path);
      await debugLogNow("tabs.reload.dirty_skip", {
        path,
        diskDiffersFromBase: result.content !== tab.baseContent,
      });
      return;
    }

    set((s) => {
      const current = s.tabs.find((t) => t.path === path);
      if (!current || current.dirty) {
        debugLog("tabs.reload.skip", {
          path,
          reason: current ? "became-dirty" : "missing-tab",
        });
        return s;
      }
      if (current.baseContent === result.content) {
        debugLog("tabs.reload.skip", { path, reason: "unchanged" });
        return s;
      }

      debugLog("tabs.reload.apply", {
        path,
        before: summarizeTab(current),
        diskContent: textDigest(result.content),
      });
      return {
        tabs: s.tabs.map((t) =>
          t.path === path
            ? {
                ...t,
                path: result.canonicalPath,
                name: basename(result.canonicalPath),
                baseContent: result.content,
                content: result.content,
                dirty: false,
                lastSyncedMs: result.modifiedMs,
                externalChanged: false,
                reloadVersion: t.reloadVersion + 1,
              }
            : t,
        ),
        activePath: s.activePath === path ? result.canonicalPath : s.activePath,
      };
    });
  },

  save: async (path) => {
    const tab = get().tabs.find((t) => t.path === path);
    await debugLogNow("tabs.save.begin", {
      path,
      tab: tab ? summarizeTab(tab) : null,
    });
    if (!tab) {
      await debugLogNow("tabs.save.skip", { path, reason: "missing-tab" });
      return false;
    }
    // Save-on-dirty only: skip writes when nothing changed.
    // This is the mitigation for first-save normalization (see fidelity-gate-results.md).
    if (!tab.dirty) {
      await debugLogNow("tabs.save.skip", { path, reason: "not-dirty" });
      return true;
    }
    if (tab.externalChanged) {
      await debugLogNow("tabs.save.skip", {
        path,
        reason: "external-changed",
      });
      return false;
    }

    try {
      await debugLogNow("tabs.save.atomic_write", {
        path: tab.path,
        content: textDigest(tab.content),
        baseContent: textDigest(tab.baseContent),
      });
      await atomicWrite(tab.path, tab.content, tab.baseContent);
    } catch (e) {
      console.warn(`Refusing to save ${tab.path}; file changed on disk.`, e);
      await debugLogNow("tabs.save.error", { path, error: String(e) });
      setExternalChanged(path);
      return false;
    }

    set((s) => ({
      tabs: s.tabs.map((t) =>
        t.path === path
          ? {
              ...t,
              baseContent: t.content,
              dirty: false,
              lastSyncedMs: Date.now(),
              externalChanged: false,
            }
          : t,
      ),
    }));
    await debugLogNow("tabs.save.success", {
      path,
      tabs: summarizeTabs(get().tabs),
    });
    return true;
  },

  saveActive: async () => {
    const active = get().activePath;
    debugLog("tabs.save_active", { activePath: active });
    if (active) return get().save(active);
    return false;
  },

  isDirty: (path) => {
    return get().tabs.find((t) => t.path === path)?.dirty ?? false;
  },
}));

// Selector helpers
export const selectActiveTab = (s: TabsState): Tab | null =>
  s.activePath ? (s.tabs.find((t) => t.path === s.activePath) ?? null) : null;

function setExternalChanged(path: string): void {
  debugLog("tabs.external_changed", { path });
  useTabsStore.setState((s) => ({
    tabs: s.tabs.map((t) =>
      t.path === path ? { ...t, externalChanged: true } : t,
    ),
  }));
}

function summarizeTabs(tabs: Tab[]) {
  return tabs.map(summarizeTab);
}

function summarizeTab(tab: Tab) {
  return {
    path: tab.path,
    name: tab.name,
    dirty: tab.dirty,
    externalChanged: tab.externalChanged,
    reloadVersion: tab.reloadVersion,
    lastSyncedMs: tab.lastSyncedMs,
    baseContent: textDigest(tab.baseContent),
    content: textDigest(tab.content),
    contentEqualsBase: tab.content === tab.baseContent,
  };
}

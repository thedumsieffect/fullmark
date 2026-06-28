/**
 * Wraps the editor with workspace/tabs integration:
 *  - loads content from the active tab
 *  - propagates edits back into the tabs store (sets dirty)
 *  - switches between rendered (TipTap) and source (textarea) views
 *  - registers Cmd+S to save the active tab
 *  - reader mode forces rendered + locks editing
 */

import { useEffect } from "react";
import { BlockEditor } from "./BlockEditor";
import { SourceEditor } from "./SourceEditor";
import { watchTextFile } from "@/services/fs-bridge";
import { debugLog } from "@/services/debug-log";
import { useTabsStore, selectActiveTab } from "@/stores/tabs";
import { useUIStore } from "@/stores/ui";

export function EditorPane() {
  const activeTab = useTabsStore(selectActiveTab);
  const updateContent = useTabsStore((s) => s.updateContent);
  const reloadFromDisk = useTabsStore((s) => s.reloadFromDisk);
  const saveActive = useTabsStore((s) => s.saveActive);
  const readerMode = useUIStore((s) => s.readerMode);
  const viewMode = useUIStore((s) => s.viewMode);

  const effectiveMode = readerMode ? "rendered" : viewMode;

  // Cmd+S to save (suppressed in reader mode — there's nothing to save)
  useEffect(() => {
    if (readerMode) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "s") {
        e.preventDefault();
        debugLog("editor.cmd_s", { activePath: activeTab?.path });
        void saveActive();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [saveActive, readerMode]);

  useEffect(() => {
    if (!activeTab) return;

    let unwatch: (() => void) | undefined;
    let disposed = false;
    debugLog("editor.watch.effect_start", { path: activeTab.path });

    void watchTextFile(activeTab.path, () => {
      debugLog("editor.watch.reload_request", { path: activeTab.path });
      void reloadFromDisk(activeTab.path).catch((e) => {
        console.error("Failed to reload changed file:", e);
      });
    })
      .then((fn) => {
        if (disposed) {
          fn();
          return;
        }
        unwatch = fn;
      })
      .catch((e) => {
        console.error("Failed to watch active file:", e);
      });

    return () => {
      disposed = true;
      debugLog("editor.watch.effect_cleanup", { path: activeTab.path });
      unwatch?.();
    };
  }, [activeTab?.path, reloadFromDisk]);

  if (!activeTab) {
    return (
      <div className="editor-empty">
        <p>Click a file in the sidebar to start editing.</p>
      </div>
    );
  }

  if (effectiveMode === "source") {
    return (
      <SourceEditor
        value={activeTab.content}
        onChange={(md) => updateContent(activeTab.path, md, "source-editor")}
      />
    );
  }

  return (
    <div className="editor-canvas">
      <BlockEditor
        key={`${activeTab.path}:${activeTab.reloadVersion}`}
        initialMarkdown={activeTab.content}
        onChange={(md) => updateContent(activeTab.path, md, "block-editor")}
        editable={!readerMode}
      />
    </div>
  );
}

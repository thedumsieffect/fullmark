import { useEffect, useState, type MouseEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Sidebar } from "@/components/Sidebar/Sidebar";
import { TabBar } from "@/components/Tabs/TabBar";
import { EditorPane } from "@/components/Editor/EditorPane";
import { Welcome } from "@/components/Welcome";
import { QuickSwitcher } from "@/components/CommandPalette/QuickSwitcher";
import { SettingsModal } from "@/components/Settings/SettingsModal";
import { ViewToggle } from "@/components/Editor/ViewToggle";
import { useWorkspaceStore } from "@/stores/workspace";
import { useTabsStore, selectActiveTab } from "@/stores/tabs";
import { useUIStore } from "@/stores/ui";
import {
  MAX_EDITOR_WIDTH_PERCENT,
  MIN_EDITOR_WIDTH_PERCENT,
} from "@/stores/ui";
import {
  resolveAppearancePreference,
  resolveThemeFamilyId,
} from "@/services/themes";
import { debugLog, debugLogNow, getDebugLogPath } from "@/services/debug-log";

export default function App() {
  const root = useWorkspaceStore((s) => s.root);
  const refreshTree = useWorkspaceStore((s) => s.refreshTree);
  const activeTab = useTabsStore(selectActiveTab);
  const readerMode = useUIStore((s) => s.readerMode);
  const readerZoom = useUIStore((s) => s.readerZoom);
  const toggleReaderMode = useUIStore((s) => s.toggleReaderMode);
  const zoomReaderIn = useUIStore((s) => s.zoomReaderIn);
  const zoomReaderOut = useUIStore((s) => s.zoomReaderOut);
  const resetReaderZoom = useUIStore((s) => s.resetReaderZoom);
  const lightThemeFamily = useUIStore((s) => s.lightThemeFamily);
  const darkThemeFamily = useUIStore((s) => s.darkThemeFamily);
  const appearancePreference = useUIStore((s) => s.appearancePreference);
  const themePreviewAppearance = useUIStore((s) => s.themePreviewAppearance);
  const viewMode = useUIStore((s) => s.viewMode);
  const toggleViewMode = useUIStore((s) => s.toggleViewMode);
  const editorWidthPercent = useUIStore((s) => s.editorWidthPercent);
  const setEditorWidthPercent = useUIStore((s) => s.setEditorWidthPercent);
  const [cmdkOpen, setCmdkOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const zoomEnabled = Boolean(
    activeTab && (readerMode || viewMode === "rendered"),
  );

  useEffect(() => {
    debugLog("app.mount", {
      version: "0.1.14",
      root,
    });
    void getDebugLogPath().then((path) => {
      console.info(`FullMark debug log: ${path}`);
      debugLog("app.debug_log_path", { path });
    });
  }, []);

  // Restore workspace tree on launch
  useEffect(() => {
    if (root && !useWorkspaceStore.getState().tree) {
      void refreshTree();
    }
  }, [root, refreshTree]);

  // Theme application — settings preview can temporarily force light/dark.
  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      const appearance =
        themePreviewAppearance ??
        resolveAppearancePreference(appearancePreference, mq.matches);
      const themeFamily = resolveThemeFamilyId(
        appearance,
        lightThemeFamily,
        darkThemeFamily,
      );
      document.documentElement.setAttribute("data-theme", appearance);
      document.documentElement.setAttribute("data-appearance", appearance);
      document.documentElement.setAttribute("data-theme-family", themeFamily);
      document.documentElement.style.colorScheme = appearance;
    };
    apply();
    if (appearancePreference === "system" && !themePreviewAppearance) {
      mq.addEventListener("change", apply);
      return () => mq.removeEventListener("change", apply);
    }
  }, [
    appearancePreference,
    darkThemeFamily,
    lightThemeFamily,
    themePreviewAppearance,
  ]);

  // Default body font
  useEffect(() => {
    document.documentElement.setAttribute("data-font-body", "charter");
  }, []);

  // Reflect reader mode into the DOM so CSS can hide chrome
  useEffect(() => {
    document.documentElement.setAttribute(
      "data-reader",
      readerMode ? "true" : "false",
    );
  }, [readerMode]);

  // Rendered editor zoom behaves like browser zoom:
  // Cmd/Ctrl +/- steps levels, 0 resets.
  useEffect(() => {
    document.documentElement.style.setProperty(
      "--reader-zoom",
      String(readerZoom),
    );
  }, [readerZoom]);

  useEffect(() => {
    document.documentElement.style.setProperty(
      "--editor-width-percent",
      String(editorWidthPercent),
    );
  }, [editorWidthPercent]);

  useEffect(() => {
    if (!zoomEnabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;

      if (isZoomInKey(e)) {
        e.preventDefault();
        e.stopPropagation();
        zoomReaderIn();
        return;
      }

      if (isZoomOutKey(e)) {
        e.preventDefault();
        e.stopPropagation();
        zoomReaderOut();
        return;
      }

      if (isZoomResetKey(e)) {
        e.preventDefault();
        e.stopPropagation();
        resetReaderZoom();
      }
    };
    window.addEventListener("keydown", onKey, { capture: true });
    return () =>
      window.removeEventListener("keydown", onKey, { capture: true });
  }, [resetReaderZoom, zoomEnabled, zoomReaderIn, zoomReaderOut]);

  useEffect(() => {
    if (!zoomEnabled) return;
    let lastZoomAt = 0;
    const onWheel = (e: WheelEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      e.preventDefault();
      e.stopPropagation();

      const now = Date.now();
      if (now - lastZoomAt < 120) return;
      lastZoomAt = now;

      if (e.deltaY < 0) {
        zoomReaderIn();
      } else if (e.deltaY > 0) {
        zoomReaderOut();
      }
    };
    window.addEventListener("wheel", onWheel, {
      capture: true,
      passive: false,
    });
    return () =>
      window.removeEventListener("wheel", onWheel, { capture: true });
  }, [zoomEnabled, zoomReaderIn, zoomReaderOut]);

  // Cmd+R toggles reader mode. Registered on the capture phase + with
  // preventDefault so WKWebView's default page-reload doesn't fire — that
  // was the source of the perceived "freeze". Capture phase runs before the
  // WebView's own handler.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (
        (e.metaKey || e.ctrlKey) &&
        !e.shiftKey &&
        !e.altKey &&
        e.key.toLowerCase() === "r"
      ) {
        e.preventDefault();
        e.stopPropagation();
        toggleReaderMode();
      }
      // Also block Cmd+Shift+R (hard reload) so it doesn't reload either.
      if (
        (e.metaKey || e.ctrlKey) &&
        e.shiftKey &&
        e.key.toLowerCase() === "r"
      ) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener("keydown", onKey, { capture: true });
    return () =>
      window.removeEventListener("keydown", onKey, { capture: true });
  }, [toggleReaderMode]);

  // Cmd+K opens the quick switcher (requires a workspace; ignored otherwise)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        if (!root) return;
        e.preventDefault();
        setCmdkOpen((open) => !open);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [root]);

  // Cmd+, opens Settings
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === ",") {
        e.preventDefault();
        setSettingsOpen((open) => !open);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Cmd+Shift+M flips between rendered and source view
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (
        (e.metaKey || e.ctrlKey) &&
        e.shiftKey &&
        e.key.toLowerCase() === "m"
      ) {
        e.preventDefault();
        toggleViewMode();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggleViewMode]);

  // "Open With FullMark" handler
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let disposed = false;
    void (async () => {
      await debugLogNow("app.open_files.effect_start");
      try {
        unlisten = await listen<string[]>("open-files", async (event) => {
          await debugLogNow("app.open_files.event", {
            paths: event.payload ?? [],
          });
          await openPendingFiles(event.payload ?? []);
        });
        await debugLogNow("app.open_files.listener_ready");
      } catch (e) {
        await debugLogNow("app.open_files.listener_error", {
          error: String(e),
        });
      }

      await debugLogNow("app.open_files.initial_drain");
      await openPendingFiles();

      if (disposed) unlisten?.();
    })();
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  if (!root) {
    return (
      <div className="app app-empty">
        <header className="app-titlebar" onMouseDown={startTitlebarDrag}>
          <span className="app-title">FullMark</span>
        </header>
        <Welcome />
      </div>
    );
  }

  // Always render the full structure. Reader mode is purely a CSS class on
  // the root element (set via the data-reader attribute on documentElement
  // above) — this keeps the editor mounted across mode switches so we don't
  // remount the ProseMirror instance, which froze the UI on large files.
  return (
    <div className={`app app-workspace${readerMode ? " app-reader" : ""}`}>
      <header className="app-titlebar" onMouseDown={startTitlebarDrag}>
        <div className="app-titlebar-left" />
        <span className="app-title">
          {activeTab ? stripExt(activeTab.name) : "FullMark"}
          {readerMode && (
            <span className="app-title-mode">
              {" "}
              · Reader
              {readerZoom !== 1 ? ` ${formatReaderZoom(readerZoom)}` : ""}
            </span>
          )}
          {!readerMode && activeTab?.dirty && (
            <span className="app-title-dirty" aria-label="unsaved">
              {" "}
              •
            </span>
          )}
        </span>
        <div className="app-titlebar-right">
          {activeTab && (
            <label
              className="editor-width-control"
              data-tauri-drag-region="false"
              title="Editor width"
            >
              <span className="editor-width-icon" aria-hidden="true">
                ↔
              </span>
              <input
                className="editor-width-slider"
                type="range"
                min={MIN_EDITOR_WIDTH_PERCENT}
                max={MAX_EDITOR_WIDTH_PERCENT}
                step={5}
                value={editorWidthPercent}
                onChange={(e) =>
                  setEditorWidthPercent(e.currentTarget.valueAsNumber)
                }
                aria-label="Editor width"
              />
              <span className="editor-width-value">
                {formatEditorWidth(editorWidthPercent)}
              </span>
            </label>
          )}
          {zoomEnabled && (
            <div
              className="reader-zoom-controls"
              role="group"
              aria-label="Reader zoom"
            >
              <button
                type="button"
                className="reader-zoom-btn"
                data-tauri-drag-region="false"
                onClick={zoomReaderOut}
                title="Zoom out"
                aria-label="Zoom out"
              >
                -
              </button>
              <button
                type="button"
                className="reader-zoom-value"
                data-tauri-drag-region="false"
                onClick={resetReaderZoom}
                title="Reset zoom"
                aria-label="Reset reader zoom"
              >
                <span className="reader-zoom-reset-icon" aria-hidden="true">
                  ↺
                </span>
                <span>{formatReaderZoom(readerZoom)}</span>
              </button>
              <button
                type="button"
                className="reader-zoom-btn"
                data-tauri-drag-region="false"
                onClick={zoomReaderIn}
                title="Zoom in"
                aria-label="Zoom in"
              >
                +
              </button>
            </div>
          )}
          {activeTab && !readerMode && <ViewToggle />}
        </div>
      </header>
      <div className="app-body">
        <Sidebar onOpenSettings={() => setSettingsOpen(true)} />
        <main className="app-main">
          <TabBar />
          <EditorPane />
        </main>
      </div>
      <footer className="app-statusbar">
        <span className="status-left">{activeTab ? activeTab.path : ""}</span>
        <span className="status-right">
          {activeTab && (
            <>
              <span>{activeTab.content.length} chars</span>
              <span>
                {activeTab.content.split(/\s+/).filter(Boolean).length} words
              </span>
              <span className={getSaveStatusClass(activeTab)}>
                {getSaveStatusLabel(activeTab)}
              </span>
            </>
          )}
          <span className="status-hint">⌘K Search</span>
          <span className="status-hint">⌘R Reader</span>
        </span>
      </footer>
      <QuickSwitcher open={cmdkOpen} onClose={() => setCmdkOpen(false)} />
      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
      />
    </div>
  );
}

function stripExt(name: string): string {
  const idx = name.lastIndexOf(".");
  if (idx <= 0) return name;
  const ext = name.slice(idx).toLowerCase();
  if (ext === ".md" || ext === ".mdx" || ext === ".markdown")
    return name.slice(0, idx);
  return name;
}

function getSaveStatusClass(tab: { dirty: boolean; externalChanged: boolean }) {
  if (tab.externalChanged) return "status-conflict";
  return tab.dirty ? "status-dirty" : "status-clean";
}

function getSaveStatusLabel(tab: { dirty: boolean; externalChanged: boolean }) {
  if (tab.externalChanged) return "External changes";
  return tab.dirty ? "Unsaved" : "Saved";
}

async function openFiles(paths: string[]): Promise<void> {
  if (paths.length === 0) return;
  await debugLogNow("app.open_files.begin", { paths });

  const ws = useWorkspaceStore.getState();
  if (!ws.root) {
    const firstPath = paths[0];
    const sep = Math.max(
      firstPath.lastIndexOf("/"),
      firstPath.lastIndexOf("\\"),
    );
    const parentDir = sep > 0 ? firstPath.slice(0, sep) : firstPath;
    try {
      await debugLogNow("app.open_files.open_workspace", {
        parentDir,
        firstPath,
      });
      await ws.openWorkspace(parentDir);
    } catch (e) {
      console.error("Failed to open workspace from file:", e);
      await debugLogNow("app.open_files.open_workspace_error", {
        parentDir,
        error: String(e),
      });
    }
  }

  const tabs = useTabsStore.getState();
  for (const path of paths) {
    try {
      await debugLogNow("app.open_files.open_tab", { path });
      await tabs.openFile(path);
    } catch (e) {
      console.error(`Failed to open ${path}:`, e);
      await debugLogNow("app.open_files.open_tab_error", {
        path,
        error: String(e),
      });
    }
  }
}

async function openPendingFiles(eventPaths: string[] = []): Promise<void> {
  try {
    const pendingPaths = await invoke<string[]>("take_pending_open_files");
    await debugLogNow("app.open_pending_files", { eventPaths, pendingPaths });
    await openFiles(dedupePaths([...eventPaths, ...pendingPaths]));
  } catch (e) {
    console.error("Failed to open pending files:", e);
    await debugLogNow("app.open_pending_files_error", {
      eventPaths,
      error: String(e),
    });
    await openFiles(dedupePaths(eventPaths));
  }
}

function dedupePaths(paths: string[]): string[] {
  return [...new Set(paths)];
}

function startTitlebarDrag(e: MouseEvent<HTMLElement>): void {
  if (e.button !== 0 || !isTitlebarDragTarget(e.target)) return;
  if (!("__TAURI_INTERNALS__" in window)) return;

  void getCurrentWindow()
    .startDragging()
    .catch((err) => {
      console.error("Failed to start window drag:", err);
    });
}

function isTitlebarDragTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;

  return !target.closest(
    [
      '[data-tauri-drag-region="false"]',
      "button",
      "a",
      "input",
      "textarea",
      "select",
      '[role="button"]',
      '[contenteditable="true"]',
    ].join(","),
  );
}

function isZoomInKey(e: KeyboardEvent): boolean {
  return e.code === "Equal" || e.code === "NumpadAdd" || e.key === "+";
}

function isZoomOutKey(e: KeyboardEvent): boolean {
  return e.code === "Minus" || e.code === "NumpadSubtract" || e.key === "-";
}

function isZoomResetKey(e: KeyboardEvent): boolean {
  return e.code === "Digit0" || e.code === "Numpad0" || e.key === "0";
}

function formatReaderZoom(zoom: number): string {
  return `${Math.round(zoom * 100)}%`;
}

function formatEditorWidth(widthPercent: number): string {
  return widthPercent >= MAX_EDITOR_WIDTH_PERCENT
    ? "Full"
    : `${widthPercent}%`;
}

/**
 * Horizontal tab bar. Shows open tabs with name, dirty marker, and close button.
 * Keyboard: Cmd+W close, Cmd+Shift+[/] navigate (registered in shortcuts service later).
 */

import { useState } from "react";
import { message } from "@tauri-apps/plugin-dialog";
import { useTabsStore } from "@/stores/tabs";

export function TabBar() {
  const tabs = useTabsStore((s) => s.tabs);
  const activePath = useTabsStore((s) => s.activePath);
  const switchTo = useTabsStore((s) => s.switchTo);
  const closeTab = useTabsStore((s) => s.closeTab);
  const save = useTabsStore((s) => s.save);
  const [closingPath, setClosingPath] = useState<string | null>(null);

  if (tabs.length === 0) return null;

  const requestClose = async (path: string) => {
    if (closingPath) return;

    const tab = useTabsStore.getState().tabs.find((t) => t.path === path);
    if (!tab) return;
    if (!tab.dirty) {
      closeTab(path);
      return;
    }

    setClosingPath(path);
    try {
      const result = await message(
        `Save changes to "${tab.name}" before closing?`,
        {
          title: "Unsaved changes",
          kind: "warning",
          buttons: {
            yes: "Save",
            no: "Discard",
            cancel: "Cancel",
          },
        },
      );

      if (result === "Cancel") return;
      if (result === "Discard") {
        closeTab(path);
        return;
      }
      if (result === "Save") {
        const saved = await save(path);
        if (saved) {
          closeTab(path);
        } else {
          await message(
            "FullMark could not save this file. The tab was kept open.",
            {
              title: "Save failed",
              kind: "error",
              buttons: { ok: "OK" },
            },
          );
        }
      }
    } finally {
      setClosingPath(null);
    }
  };

  return (
    <div className="tab-bar" role="tablist">
      {tabs.map((tab) => {
        const active = tab.path === activePath;
        return (
          <div
            key={tab.path}
            role="tab"
            aria-selected={active}
            className={`tab ${active ? "tab-active" : ""}`}
            onClick={() => switchTo(tab.path)}
            title={tab.path}
          >
            <span className="tab-name">{stripExt(tab.name)}</span>
            {tab.dirty && <span className="tab-dirty" aria-label="unsaved">●</span>}
            <button
              className="tab-close"
              onClick={(e) => {
                e.stopPropagation();
                void requestClose(tab.path);
              }}
              aria-label="Close tab"
              title="Close tab"
              disabled={closingPath === tab.path}
            >
              ×
            </button>
          </div>
        );
      })}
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

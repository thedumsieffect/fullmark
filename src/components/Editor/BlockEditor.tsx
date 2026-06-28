import { useEffect, useRef } from "react";
import { useEditor, EditorContent } from "@tiptap/react";
import { StarterKit } from "@tiptap/starter-kit";
import { Markdown } from "@tiptap/markdown";
import { Placeholder } from "@tiptap/extensions";
import { Table } from "@tiptap/extension-table";
import { TableCell } from "@tiptap/extension-table-cell";
import { TableHeader } from "@tiptap/extension-table-header";
import { TableRow } from "@tiptap/extension-table-row";
import { Typography } from "@tiptap/extension-typography";
import { TaskList } from "@tiptap/extension-task-list";
import { TaskItem } from "@tiptap/extension-task-item";
import { Wikilink } from "@/services/editor/extensions/wikilink";
import { CodeHighlight } from "@/services/editor/extensions/code-highlight";
import { SlashMenuExtension } from "@/services/editor/extensions/slash-menu";
import { debugLog, textDigest } from "@/services/debug-log";

export interface BlockEditorProps {
  /** Initial markdown content. Only read on mount — pass a `key` to remount on file switch. */
  initialMarkdown: string;
  onChange?: (markdown: string) => void;
  placeholder?: string;
  editable?: boolean;
}

export function BlockEditor({
  initialMarkdown,
  onChange,
  placeholder = "Type / for commands…",
  editable = true,
}: BlockEditorProps) {
  const mountedAtMs = useRef(Date.now());
  const sawUpdate = useRef(false);

  useEffect(() => {
    mountedAtMs.current = Date.now();
    sawUpdate.current = false;
    debugLog("block_editor.mount", {
      initialMarkdown: textDigest(initialMarkdown),
      editable,
    });
    return () => {
      debugLog("block_editor.unmount", {
        initialMarkdown: textDigest(initialMarkdown),
      });
    };
  }, [initialMarkdown, editable]);

  const editor = useEditor({
    extensions: [
      // Disable starter-kit's plain code block so we can supply the syntax-highlighted variant.
      StarterKit.configure({
        codeBlock: false,
      }),
      CodeHighlight,
      Typography,
      Table.configure({
        resizable: true,
      }),
      TableRow,
      TableHeader,
      TableCell,
      TaskList,
      TaskItem.configure({ nested: true }),
      Markdown.configure({
        indentation: { style: "space", size: 2 },
      }),
      Placeholder.configure({
        placeholder,
        emptyEditorClass: "is-editor-empty",
      }),
      Wikilink,
      SlashMenuExtension,
    ],
    content: initialMarkdown,
    contentType: "markdown",
    editorProps: {
      attributes: { class: "tiptap" },
    },
    onUpdate: ({ editor }) => {
      if (!onChange) return;
      const markdown = editor.getMarkdown();
      const ageMs = Date.now() - mountedAtMs.current;
      const firstUpdate = !sawUpdate.current;
      sawUpdate.current = true;

      if (firstUpdate && ageMs < 1000 && !editor.isFocused) {
        debugLog("block_editor.on_update_ignored_initial", {
          ageMs,
          isFocused: editor.isFocused,
          markdown: textDigest(markdown),
          initialMarkdown: textDigest(initialMarkdown),
          equalsInitialMarkdown: markdown === initialMarkdown,
        });
        return;
      }

      debugLog("block_editor.on_update", {
        ageMs,
        isFocused: editor.isFocused,
        markdown: textDigest(markdown),
        equalsInitialMarkdown: markdown === initialMarkdown,
      });
      onChange(markdown);
    },
    editable,
    immediatelyRender: false,
  });

  // Sync editable prop into the live editor (so reader-mode toggle takes effect
  // without remounting the editor).
  useEffect(() => {
    if (editor) editor.setEditable(editable);
  }, [editor, editable]);

  return <EditorContent editor={editor} />;
}

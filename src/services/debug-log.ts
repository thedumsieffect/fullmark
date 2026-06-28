import { invoke } from "@tauri-apps/api/core";

type DebugFields = Record<string, unknown>;

export function debugLog(event: string, fields: DebugFields = {}): void {
  void debugLogNow(event, fields);
}

export async function debugLogNow(
  event: string,
  fields: DebugFields = {},
): Promise<void> {
  try {
    await invoke("append_debug_log", {
      event,
      fields: enrichFields(fields),
    });
  } catch (e) {
    console.warn("Failed to append FullMark debug log:", e);
  }
}

export async function getDebugLogPath(): Promise<string> {
  return invoke<string>("get_debug_log_path");
}

export function textDigest(content: string): DebugFields {
  return {
    bytes: new TextEncoder().encode(content).length,
    chars: content.length,
    lines: content.split(/\r\n|\r|\n/).length,
    hash: fnv1a64Hex(content),
    preview: content.split(/\s+/).filter(Boolean).join(" ").slice(0, 120),
  };
}

function enrichFields(fields: DebugFields): DebugFields {
  return {
    ...fields,
    location: globalThis.location?.href,
    userAgent: globalThis.navigator?.userAgent,
  };
}

function fnv1a64Hex(content: string): string {
  let hash = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(content)) {
    hash ^= BigInt(byte);
    hash = BigInt.asUintN(64, hash * 0x100000001b3n);
  }
  return hash.toString(16).padStart(16, "0");
}

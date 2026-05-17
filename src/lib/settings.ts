import type { AppSettings, TranscriptEntry } from "../types";

const SETTINGS_KEY = "webgpu-whisper.settings.v1";
const HISTORY_KEY = "webgpu-whisper.history.v1";

export const DEFAULT_MODEL = "onnx-community/whisper-large-v3-turbo";

export const DEFAULT_SETTINGS: AppSettings = {
  hotkey: "F9",
  microphoneDeviceId: "default",
  model: DEFAULT_MODEL,
  inferenceMode: "auto",
  language: "ja",
  copyToClipboard: true,
  autoPaste: false,
  allowCpuFallback: true,
  maxRecordingSeconds: 20,
  historyRetentionDays: 7,
  dictionary: [
    {
      id: "default-github",
      source: "ギットハブ",
      target: "GitHub",
      enabled: true
    },
    {
      id: "default-openai",
      source: "オープンAI",
      target: "OpenAI",
      enabled: true
    },
    {
      id: "default-open-ai",
      source: "オープンエーアイ",
      target: "OpenAI",
      enabled: true
    }
  ]
};

export function loadSettings(): AppSettings {
  const raw = localStorage.getItem(SETTINGS_KEY);
  if (!raw) return DEFAULT_SETTINGS;

  try {
    return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function saveSettings(settings: AppSettings) {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}

export function loadHistory(): TranscriptEntry[] {
  const raw = localStorage.getItem(HISTORY_KEY);
  if (!raw) return [];

  try {
    return JSON.parse(raw) as TranscriptEntry[];
  } catch {
    return [];
  }
}

export function saveHistory(history: TranscriptEntry[]) {
  localStorage.setItem(HISTORY_KEY, JSON.stringify(history));
}

export function trimHistory(
  history: TranscriptEntry[],
  retentionDays: number
): TranscriptEntry[] {
  const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
  return history.filter((entry) => new Date(entry.createdAt).getTime() >= cutoff);
}

export type AppStatus =
  | "idle"
  | "loading-model"
  | "recording"
  | "transcribing"
  | "done"
  | "error";

export type InferenceMode = "auto" | "webgpu" | "wasm";
export type RuntimeBackend = "webgpu" | "wasm";
export type Language = "auto" | "ja" | "en";

export type DictionaryEntry = {
  id: string;
  source: string;
  target: string;
  enabled: boolean;
};

export type AppSettings = {
  hotkey: string;
  microphoneDeviceId: string;
  model: string;
  inferenceMode: InferenceMode;
  language: Language;
  copyToClipboard: boolean;
  autoPaste: boolean;
  allowCpuFallback: boolean;
  maxRecordingSeconds: number;
  historyRetentionDays: number;
  dictionary: DictionaryEntry[];
};

export type TranscriptEntry = {
  id: string;
  text: string;
  rawText?: string;
  createdAt: string;
  durationSec: number;
  inferenceSec: number;
  backend: RuntimeBackend;
  model: string;
  language?: string;
};

export type Diagnostics = {
  webgpuAvailable: boolean;
  adapterName: string;
  selectedBackend: RuntimeBackend | "unknown";
  modelLoadSec?: number;
  lastInferenceSec?: number;
  fallbackReason?: string;
};

export type TranscribeResult = {
  text: string;
  language?: string;
  durationSec: number;
  inferenceSec: number;
  backend: RuntimeBackend;
};

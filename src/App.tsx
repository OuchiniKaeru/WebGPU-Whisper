import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Clipboard,
  Cpu,
  Gauge,
  History,
  Loader2,
  Mic,
  Radio,
  Settings,
  Square,
  Trash2,
  Zap
} from "lucide-react";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { invoke } from "@tauri-apps/api/core";
import type {
  AppSettings,
  AppStatus,
  Diagnostics,
  InferenceMode,
  Language,
  TranscriptEntry,
  TranscribeResult
} from "./types";
import { detectWebGpu } from "./lib/diagnostics";
import { PushToTalkRecorder } from "./lib/audio";
import { registerPushToTalkHotkey } from "./lib/hotkeys";
import {
  DEFAULT_SETTINGS,
  loadHistory,
  loadSettings,
  saveHistory,
  saveSettings,
  trimHistory
} from "./lib/settings";
import { applyDictionary, createDictionaryEntry } from "./lib/dictionary";

type WorkerMessage =
  | { type: "ready"; backend: "webgpu" | "wasm"; modelLoadSec: number }
  | { type: "progress"; message: string; progress?: number }
  | { type: "result"; id: string; result: TranscribeResult }
  | { type: "error"; id?: string; message: string; fallbackReason?: string };

const MODEL_OPTIONS = [
  {
    id: "onnx-community/whisper-large-v3-turbo",
    label: "Whisper Large v3 Turbo",
    hint: "高精度。WebGPU 推奨。CPU ではかなり重い。"
  },
  {
    id: "onnx-community/whisper-base",
    label: "Whisper Base",
    hint: "軽め。GPU なしノート PC の確認用。"
  },
  {
    id: "onnx-community/whisper-tiny",
    label: "Whisper Tiny",
    hint: "最軽量。CPU fallback の初期検証向け。"
  }
];

export function App() {
  const [settings, setSettings] = useState<AppSettings>(() => loadSettings());
  const [history, setHistory] = useState<TranscriptEntry[]>(() =>
    trimHistory(loadHistory(), DEFAULT_SETTINGS.historyRetentionDays)
  );
  const [status, setStatus] = useState<AppStatus>("idle");
  const [level, setLevel] = useState(0);
  const [message, setMessage] = useState("起動中");
  const [latestText, setLatestText] = useState("");
  const [diagnostics, setDiagnostics] = useState<Diagnostics>({
    webgpuAvailable: false,
    adapterName: "Checking",
    selectedBackend: "unknown"
  });
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [settingsOpen, setSettingsOpen] = useState(true);
  const [localModelPath, setLocalModelPath] = useState<string | undefined>();

  const recorderRef = useRef<PushToTalkRecorder | null>(null);
  const workerRef = useRef<Worker | null>(null);
  const recordingTimeoutRef = useRef<number | null>(null);
  const transcribingIdRef = useRef<string | null>(null);
  const localModelUrlRef = useRef<string | undefined>();

  const selectedModel = useMemo(
    () => MODEL_OPTIONS.find((model) => model.id === settings.model) ?? MODEL_OPTIONS[0],
    [settings.model]
  );

  useEffect(() => {
    saveSettings(settings);
  }, [settings]);

  useEffect(() => {
    const trimmed = trimHistory(history, settings.historyRetentionDays);
    saveHistory(trimmed);
  }, [history, settings.historyRetentionDays]);

  useEffect(() => {
    detectWebGpu().then((result) => {
      setDiagnostics((current) => ({ ...current, ...result }));
      setMessage(result.webgpuAvailable ? "WebGPU を利用できます" : "WASM/CPU fallback で動作します");
    });

    navigator.mediaDevices
      ?.enumerateDevices()
      .then((items) => setDevices(items.filter((device) => device.kind === "audioinput")))
      .catch(() => setDevices([]));
  }, []);

  useEffect(() => {
    workerRef.current = new Worker(new URL("./workers/transcribe.worker.ts", import.meta.url), {
      type: "module"
    });

    workerRef.current.onmessage = async (event: MessageEvent<WorkerMessage>) => {
      const data = event.data;

      if (data.type === "ready") {
        setDiagnostics((current) => ({
          ...current,
          selectedBackend: data.backend,
          modelLoadSec: data.modelLoadSec
        }));
        setStatus("idle");
        setMessage(`モデル読み込み完了: ${data.backend}`);
        return;
      }

      if (data.type === "progress") {
        setMessage(data.message);
        return;
      }

      if (data.type === "error") {
        setDiagnostics((current) => ({
          ...current,
          fallbackReason: data.fallbackReason ?? current.fallbackReason
        }));
        if (!data.fallbackReason) {
          setStatus("error");
          setMessage(data.message);
        }
        return;
      }

      if (data.type === "result") {
        if (transcribingIdRef.current !== data.id) return;
        transcribingIdRef.current = null;
        await handleResult(data.result);
      }
    };

    return () => workerRef.current?.terminate();
  }, []);

  useEffect(() => {
    localModelUrlRef.current = undefined;
    setLocalModelPath(undefined);
  }, [diagnostics.webgpuAvailable, settings.inferenceMode, settings.model]);

  const ensureLocalModel = useCallback(async () => {
    if (localModelUrlRef.current) return localModelUrlRef.current;

    try {
      setStatus("loading-model");
      setMessage("モデルをアプリデータへ保存しています");
      const summary = await invoke<{
        model_dir: string;
        model_url: string;
        model_root_url: string;
        downloaded: string[];
        skipped: string[];
      }>("ensure_model_files", {
        modelId: settings.model,
        profile: modelProfile(settings.inferenceMode, diagnostics.webgpuAvailable)
      });
      const url = ensureTrailingSlash(summary.model_root_url);
      localModelUrlRef.current = url;
      setLocalModelPath(summary.model_dir);
      setMessage(
        summary.downloaded.length > 0
          ? `モデル保存完了: ${summary.downloaded.length} files`
          : "保存済みモデルを使用します"
      );
      return url;
    } catch (error) {
      console.warn("Falling back to Transformers.js remote/browser cache loading.", error);
      setMessage("Tauri モデル保存が使えないため標準読み込みに fallback します");
      return undefined;
    }
  }, [diagnostics.webgpuAvailable, settings.inferenceMode, settings.model]);

  const warmupModel = useCallback(() => {
    void ensureLocalModel().then((modelPath) => {
      setStatus("loading-model");
      setMessage("ローカルモデルを読み込んでいます");
      workerRef.current?.postMessage({
        type: "warmup",
        model: settings.model,
        modelPath,
        mode: settings.inferenceMode,
        allowCpuFallback: settings.allowCpuFallback
      });
    });
  }, [ensureLocalModel, settings.allowCpuFallback, settings.inferenceMode, settings.model]);

  const startRecording = useCallback(async () => {
    if (status === "recording" || status === "transcribing" || status === "loading-model") return;

    try {
      recorderRef.current = new PushToTalkRecorder(setLevel);
      await recorderRef.current.start(settings.microphoneDeviceId);
      setStatus("recording");
      setMessage(`${settings.hotkey} を離すと認識します`);

      recordingTimeoutRef.current = window.setTimeout(() => {
        stopRecording();
      }, settings.maxRecordingSeconds * 1000);
    } catch (error) {
      setStatus("error");
      setMessage(error instanceof Error ? error.message : "録音を開始できませんでした");
    }
  }, [settings.hotkey, settings.maxRecordingSeconds, settings.microphoneDeviceId, status]);

  const stopRecording = useCallback(async () => {
    if (!recorderRef.current) return;

    if (recordingTimeoutRef.current) {
      window.clearTimeout(recordingTimeoutRef.current);
      recordingTimeoutRef.current = null;
    }

    const result = await recorderRef.current.stop();
    recorderRef.current = null;

    if (!result || result.audio.length === 0) {
      setStatus("idle");
      setMessage("録音データがありません");
      return;
    }

    const id = crypto.randomUUID();
    transcribingIdRef.current = id;
    setStatus("transcribing");
    setMessage("ローカルモデルで認識中");
    const modelPath = await ensureLocalModel();

    workerRef.current?.postMessage({
      type: "transcribe",
      id,
      audio: result.audio,
      durationSec: result.durationSec,
      model: settings.model,
      modelPath,
      mode: settings.inferenceMode,
      language: settings.language,
      allowCpuFallback: settings.allowCpuFallback
    });
  }, [settings.allowCpuFallback, settings.inferenceMode, settings.language, settings.model]);

  useEffect(() => {
    let disposed = false;
    let unregister: (() => Promise<void> | void) | null = null;

    registerPushToTalkHotkey(settings.hotkey, {
      onPressed: () => void startRecording(),
      onReleased: () => void stopRecording()
    }).then((fn) => {
      if (disposed) void fn();
      else unregister = fn;
    });

    return () => {
      disposed = true;
      void unregister?.();
    };
  }, [settings.hotkey, startRecording, stopRecording]);

  async function handleResult(result: TranscribeResult) {
    const rawText = result.text || "認識結果が空でした";
    const text = applyDictionary(rawText, settings.dictionary);
    const entry: TranscriptEntry = {
      id: crypto.randomUUID(),
      text,
      rawText: rawText === text ? undefined : rawText,
      createdAt: new Date().toISOString(),
      durationSec: result.durationSec,
      inferenceSec: result.inferenceSec,
      backend: result.backend,
      model: settings.model,
      language: result.language
    };

    setLatestText(entry.text);
    setHistory((current) => [entry, ...current].slice(0, 100));
    setDiagnostics((current) => ({
      ...current,
      selectedBackend: result.backend,
      lastInferenceSec: result.inferenceSec
    }));
    setStatus("done");
    setMessage("認識完了");

    if (settings.copyToClipboard && entry.text) {
      await copyText(entry.text);
    }

    if (settings.autoPaste && entry.text) {
      try {
        await invoke("paste_to_active_window", { text: entry.text });
      } catch (error) {
        console.warn("Auto paste failed:", error);
      }
    }
  }

  async function copyText(text: string) {
    try {
      await writeText(text);
    } catch {
      await navigator.clipboard?.writeText(text);
    }
  }

  function updateSettings(patch: Partial<AppSettings>) {
    setSettings((current) => ({ ...current, ...patch }));
  }

  function updateDictionaryEntry(id: string, patch: Partial<AppSettings["dictionary"][number]>) {
    updateSettings({
      dictionary: settings.dictionary.map((entry) =>
        entry.id === id ? { ...entry, ...patch } : entry
      )
    });
  }

  function addDictionaryEntry() {
    updateSettings({ dictionary: [...settings.dictionary, createDictionaryEntry()] });
  }

  function removeDictionaryEntry(id: string) {
    updateSettings({ dictionary: settings.dictionary.filter((entry) => entry.id !== id) });
  }

  const isBusy = status === "recording" || status === "transcribing" || status === "loading-model";

  return (
    <main className="app-shell">
      <section className="topbar">
        <div>
          <h1>WebGPU Whisper</h1>
          <p>Push-to-talk local speech recognition</p>
        </div>
        <button className="icon-button" onClick={() => setSettingsOpen((open) => !open)} title="設定">
          <Settings size={20} />
        </button>
      </section>

      <section className={`status-band ${status}`}>
        <div className="status-copy">
          <span className="status-label">{statusLabel(status)}</span>
          <strong>{message}</strong>
          <span>{selectedModel.label}</span>
        </div>
        <div className="meter" aria-label="入力レベル">
          <span style={{ width: `${Math.round(level * 100)}%` }} />
        </div>
      </section>

      <section className="controls">
        <button
          className="primary-button"
          disabled={isBusy}
          onMouseDown={() => void startRecording()}
          onMouseUp={() => void stopRecording()}
          onMouseLeave={() => void stopRecording()}
        >
          <Mic size={18} />
          Hold to record
        </button>
        <button className="secondary-button" disabled={status === "recording"} onClick={warmupModel}>
          <Zap size={18} />
          Load model
        </button>
        <button className="secondary-button" disabled={status !== "recording"} onClick={() => void stopRecording()}>
          <Square size={18} />
          Stop
        </button>
      </section>

      <section className="content-grid">
        <article className="panel transcript-panel">
          <div className="panel-title">
            <Radio size={18} />
            <h2>Latest Transcript</h2>
          </div>
          <textarea value={latestText} onChange={(event) => setLatestText(event.target.value)} />
          <div className="panel-actions">
            <button className="secondary-button" disabled={!latestText} onClick={() => void copyText(latestText)}>
              <Clipboard size={16} />
              Copy
            </button>
          </div>
        </article>

        {settingsOpen && (
          <aside className="panel settings-panel">
            <div className="panel-title">
              <Settings size={18} />
              <h2>Settings</h2>
            </div>

            <label>
              Hotkey
              <input
                value={settings.hotkey}
                onChange={(event) => updateSettings({ hotkey: event.target.value.trim() || "F9" })}
              />
            </label>

            <label>
              Model
              <select value={settings.model} onChange={(event) => updateSettings({ model: event.target.value })}>
                {MODEL_OPTIONS.map((model) => (
                  <option key={model.id} value={model.id}>
                    {model.label}
                  </option>
                ))}
              </select>
              <small>{selectedModel.hint}</small>
            </label>

            <label>
              Inference
              <select
                value={settings.inferenceMode}
                onChange={(event) => updateSettings({ inferenceMode: event.target.value as InferenceMode })}
              >
                <option value="auto">Auto</option>
                <option value="webgpu">WebGPU</option>
                <option value="wasm">WASM/CPU</option>
              </select>
            </label>

            <label>
              Language
              <select
                value={settings.language}
                onChange={(event) => updateSettings({ language: event.target.value as Language })}
              >
                <option value="ja">Japanese</option>
                <option value="en">English</option>
                <option value="auto">Auto</option>
              </select>
            </label>

            <label>
              Microphone
              <select
                value={settings.microphoneDeviceId}
                onChange={(event) => updateSettings({ microphoneDeviceId: event.target.value })}
              >
                <option value="default">Default</option>
                {devices.map((device) => (
                  <option key={device.deviceId} value={device.deviceId}>
                    {device.label || `Microphone ${device.deviceId.slice(0, 6)}`}
                  </option>
                ))}
              </select>
            </label>

            <label>
              Max recording seconds
              <input
                type="number"
                min={3}
                max={60}
                value={settings.maxRecordingSeconds}
                onChange={(event) => updateSettings({ maxRecordingSeconds: Number(event.target.value) })}
              />
            </label>

            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={settings.copyToClipboard}
                onChange={(event) => updateSettings({ copyToClipboard: event.target.checked })}
              />
              Copy automatically
            </label>

            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={settings.autoPaste}
                onChange={(event) => updateSettings({ autoPaste: event.target.checked })}
              />
              Paste to active input
            </label>

            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={settings.allowCpuFallback}
                onChange={(event) => updateSettings({ allowCpuFallback: event.target.checked })}
              />
              Allow WASM/CPU fallback
            </label>

            <div className="dictionary-section">
              <div className="subsection-title">
                <h3>Dictionary</h3>
                <button className="secondary-button compact" onClick={addDictionaryEntry}>
                  Add
                </button>
              </div>
              <div className="dictionary-list">
                {settings.dictionary.map((entry) => (
                  <div className="dictionary-row" key={entry.id}>
                    <input
                      aria-label="変換前"
                      placeholder="ギットハブ"
                      value={entry.source}
                      onChange={(event) =>
                        updateDictionaryEntry(entry.id, { source: event.target.value })
                      }
                    />
                    <input
                      aria-label="変換後"
                      placeholder="GitHub"
                      value={entry.target}
                      onChange={(event) =>
                        updateDictionaryEntry(entry.id, { target: event.target.value })
                      }
                    />
                    <label className="mini-check" title="有効">
                      <input
                        type="checkbox"
                        checked={entry.enabled}
                        onChange={(event) =>
                          updateDictionaryEntry(entry.id, { enabled: event.target.checked })
                        }
                      />
                    </label>
                    <button
                      className="icon-button small"
                      onClick={() => removeDictionaryEntry(entry.id)}
                      title="削除"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </aside>
        )}
      </section>

      <section className="bottom-grid">
        <article className="panel diagnostics-panel">
          <div className="panel-title">
            <Gauge size={18} />
            <h2>Diagnostics</h2>
          </div>
          <dl>
            <dt>WebGPU</dt>
            <dd>{diagnostics.webgpuAvailable ? "available" : "unavailable"}</dd>
            <dt>Adapter</dt>
            <dd>{diagnostics.adapterName}</dd>
            <dt>Backend</dt>
            <dd>{diagnostics.selectedBackend}</dd>
            <dt>Model path</dt>
            <dd>{localModelPath ?? "not downloaded yet"}</dd>
            <dt>Model load</dt>
            <dd>{formatSeconds(diagnostics.modelLoadSec)}</dd>
            <dt>Last inference</dt>
            <dd>{formatSeconds(diagnostics.lastInferenceSec)}</dd>
            {diagnostics.fallbackReason && (
              <>
                <dt>Fallback</dt>
                <dd>{diagnostics.fallbackReason}</dd>
              </>
            )}
          </dl>
        </article>

        <article className="panel history-panel">
          <div className="panel-title">
            <History size={18} />
            <h2>History</h2>
            <button className="icon-button" onClick={() => setHistory([])} title="履歴を削除">
              <Trash2 size={16} />
            </button>
          </div>
          <div className="history-list">
            {history.length === 0 && <p className="empty">No transcripts yet.</p>}
            {history.map((entry) => (
              <button key={entry.id} className="history-item" onClick={() => setLatestText(entry.text)}>
                <span>{entry.text}</span>
                {entry.rawText && <em>Raw: {entry.rawText}</em>}
                <small>
                  <Cpu size={12} />
                  {entry.backend} · {formatSeconds(entry.inferenceSec)}
                </small>
              </button>
            ))}
          </div>
        </article>
      </section>
    </main>
  );
}

function statusLabel(status: AppStatus) {
  switch (status) {
    case "loading-model":
      return "Loading";
    case "recording":
      return "Recording";
    case "transcribing":
      return "Transcribing";
    case "done":
      return "Done";
    case "error":
      return "Error";
    default:
      return "Idle";
  }
}

function formatSeconds(value?: number) {
  if (value === undefined) return "-";
  return `${value.toFixed(2)}s`;
}

function modelProfile(mode: InferenceMode, webgpuAvailable: boolean) {
  if (mode === "webgpu") return "webgpu";
  if (mode === "wasm") return "wasm";
  return webgpuAvailable ? "webgpu" : "wasm";
}

function ensureTrailingSlash(value: string) {
  return value.endsWith("/") ? value : `${value}/`;
}

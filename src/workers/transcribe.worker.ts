/// <reference lib="WebWorker" />

import { env, pipeline } from "@huggingface/transformers";
import type { InferenceMode, Language, RuntimeBackend, TranscribeResult } from "../types";

type WorkerRequest =
  | {
      type: "transcribe";
      id: string;
      audio: Float32Array;
      durationSec: number;
      model: string;
      modelPath?: string;
      mode: InferenceMode;
      language: Language;
      allowCpuFallback: boolean;
    }
  | {
      type: "warmup";
      model: string;
      modelPath?: string;
      mode: InferenceMode;
      allowCpuFallback: boolean;
    };

type WorkerResponse =
  | { type: "ready"; backend: RuntimeBackend; modelLoadSec: number }
  | { type: "progress"; message: string; progress?: number }
  | { type: "result"; id: string; result: TranscribeResult }
  | { type: "error"; id?: string; message: string; fallbackReason?: string };

type PipelineInstance = {
  (audio: Float32Array, options: Record<string, unknown>): Promise<unknown>;
};

const createPipeline = pipeline as unknown as (
  task: string,
  model: string,
  options: Record<string, unknown>
) => Promise<PipelineInstance>;

let cached: {
  model: string;
  backend: RuntimeBackend;
  pipe: PipelineInstance;
  modelLoadSec: number;
} | null = null;

env.allowLocalModels = false;
env.allowRemoteModels = true;

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const request = event.data;

  try {
    if (request.type === "warmup") {
      const loaded = await getPipeline(
        request.model,
        request.modelPath,
        request.mode,
        request.allowCpuFallback
      );
      post({ type: "ready", backend: loaded.backend, modelLoadSec: loaded.modelLoadSec });
      return;
    }

    const loaded = await getPipeline(
      request.model,
      request.modelPath,
      request.mode,
      request.allowCpuFallback
    );
    const startedAt = performance.now();

    post({ type: "progress", message: "Transcribing audio" });

    const result = await loaded.pipe(request.audio, {
      language: request.language === "auto" ? undefined : request.language,
      task: "transcribe",
      chunk_length_s: 20,
      stride_length_s: 3,
      return_timestamps: false
    });

    const text = normalizePipelineText(result);
    const inferenceSec = (performance.now() - startedAt) / 1000;

    post({
      type: "result",
      id: request.id,
      result: {
        text,
        durationSec: request.durationSec,
        inferenceSec,
        backend: loaded.backend,
        language: request.language === "auto" ? undefined : request.language
      }
    });
  } catch (error) {
    post({
      type: "error",
      id: request.type === "transcribe" ? request.id : undefined,
      message: error instanceof Error ? error.message : "Transcription failed"
    });
  }
};

async function getPipeline(
  model: string,
  modelPath: string | undefined,
  mode: InferenceMode,
  allowCpuFallback: boolean
) {
  const preferredBackend = mode === "wasm" ? "wasm" : "webgpu";
  const modelSource = model;

  if (cached && cached.model === modelSource && cached.backend === preferredBackend) {
    return cached;
  }

  const startedAt = performance.now();

  try {
    configureModelSource(modelPath);
    post({ type: "progress", message: `Loading ${model} on ${preferredBackend}` });
    const pipe = await createPipeline("automatic-speech-recognition", modelSource, {
      device: preferredBackend,
      dtype: preferredBackend === "webgpu" ? "q4" : "q8",
      local_files_only: false
    });

    cached = {
      model: modelSource,
      backend: preferredBackend,
      pipe,
      modelLoadSec: (performance.now() - startedAt) / 1000
    };
    return cached;
  } catch (error) {
    if (preferredBackend === "wasm" || !allowCpuFallback) throw error;

    const fallbackStartedAt = performance.now();
    const fallbackReason = error instanceof Error ? error.message : "WebGPU load failed";
    post({
      type: "error",
      message: "WebGPU failed; falling back to WASM/CPU",
      fallbackReason
    });

    configureModelSource(modelPath);
    const pipe = await createPipeline("automatic-speech-recognition", modelSource, {
      device: "wasm",
      dtype: "q8",
      local_files_only: false
    });

    cached = {
      model: modelSource,
      backend: "wasm",
      pipe,
      modelLoadSec: (performance.now() - fallbackStartedAt) / 1000
    };
    return cached;
  }
}

function configureModelSource(modelPath: string | undefined) {
  if (modelPath) {
    env.allowLocalModels = true;
    env.allowRemoteModels = false;
    env.useBrowserCache = false;
    env.localModelPath = modelPath;
  } else {
    env.allowLocalModels = false;
    env.allowRemoteModels = true;
    env.useBrowserCache = true;
  }
}

function normalizePipelineText(result: unknown) {
  if (typeof result === "string") return result.trim();
  if (result && typeof result === "object" && "text" in result) {
    const text = (result as { text?: unknown }).text;
    return typeof text === "string" ? text.trim() : "";
  }
  return "";
}

function post(message: WorkerResponse) {
  self.postMessage(message);
}

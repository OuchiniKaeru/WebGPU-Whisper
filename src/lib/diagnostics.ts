import type { Diagnostics } from "../types";

type NavigatorGpu = Navigator & {
  gpu?: {
    requestAdapter: () => Promise<{ info?: { description?: string; vendor?: string; architecture?: string } } | null>;
  };
};

export async function detectWebGpu(): Promise<Pick<Diagnostics, "webgpuAvailable" | "adapterName">> {
  const gpu = (navigator as NavigatorGpu).gpu;
  if (!gpu) {
    return { webgpuAvailable: false, adapterName: "WebGPU unavailable" };
  }

  try {
    const adapter = await gpu.requestAdapter();
    if (!adapter) {
      return { webgpuAvailable: false, adapterName: "No WebGPU adapter" };
    }

    const info = adapter.info;
    const adapterName =
      info?.description ||
      [info?.vendor, info?.architecture].filter(Boolean).join(" ") ||
      "WebGPU adapter available";

    return { webgpuAvailable: true, adapterName };
  } catch (error) {
    return {
      webgpuAvailable: false,
      adapterName: error instanceof Error ? error.message : "WebGPU detection failed"
    };
  }
}

"use client";

import { useEffect, useRef, useState } from "react";
import type { OcrResult as PaddleOcrResult, OcrResultItem as PaddleOcrItem } from "@paddleocr/paddleocr-js";
import { reconstructBattingScorecard } from "../services/reconstruction/batting-reconstructor";
import type { ReconstructionResult } from "../services/reconstruction/batting-reconstructor";

type PaddleRunResult = {
  items: PaddleOcrItem[];
  metrics: PaddleOcrResult["metrics"];
  runtime: PaddleOcrResult["runtime"];
  image: PaddleOcrResult["image"];
  rawText: string;
  totalMs: number;
  reconstruction: ReconstructionResult;
};

type PaddleOcrInstance = {
  initialize: () => Promise<unknown>;
  predict: (input: unknown) => Promise<PaddleOcrResult[]>;
  dispose: () => Promise<void>;
};

type PaddleModelChoice = "small" | "tiny";
type PaddleBenchRow = {
  run: string;
  totalMs: number;
  detMs: number;
  recMs: number;
  detectedBoxes: number;
  recognizedCount: number;
  textLen: number;
};

type ImageStatus = "queued" | "processing" | "done" | "error";
type ImageEntry = {
  id: string;
  file: File;
  name: string;
  size: number;
  previewUrl: string;
  width?: number;
  height?: number;
  status: ImageStatus;
  error?: string;
  result?: PaddleRunResult;
  durationMs?: number;
};

const ACCEPTED = "image/png,image/jpeg,image/webp";
const ACCEPTED_EXT = [".png", ".jpg", ".jpeg", ".webp"];
const MAX_IMAGES = 8;
const PADDLE_SMALL = { label: "PP-OCRv6 Small (en)", lang: "en", ocrVersion: "PP-OCRv6" as const };
const PADDLE_TINY = {
  label: "PP-OCRv6 Tiny",
  textDetectionModelName: "PP-OCRv6_tiny_det",
  textRecognitionModelName: "PP-OCRv6_tiny_rec",
};

function nowMs() {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

function formatMs(ms: number) {
  return `${(ms / 1000).toFixed(2)}s`;
}

function formatMsShort(ms: number) {
  return `${ms.toFixed(0)}ms`;
}

async function loadImageDimensions(url: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () => reject(new Error("Failed to load image for dimension reading."));
    img.src = url;
  });
}

function formatError(e: unknown) {
  if (e instanceof Error) return `${e.name}: ${e.message}${e.stack ? `\n${e.stack}` : ""}`;
  return String(e);
}

function fileKey(f: File) {
  return `${f.name}::${f.size}::${f.lastModified}`;
}

function isAcceptedFile(file: File) {
  const type = (file.type || "").toLowerCase();
  if (ACCEPTED.split(",").includes(type)) return true;
  const lower = file.name.toLowerCase();
  return ACCEPTED_EXT.some((ext) => lower.endsWith(ext));
}

function makeId() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

export default function OcrTester() {
  const [images, setImages] = useState<ImageEntry[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [theme, setTheme] = useState<"dark" | "light">("dark");

  const [paddleStatus, setPaddleStatus] = useState<string>("Idle");
  const [paddleError, setPaddleError] = useState<string | null>(null);
  const [paddleRunning, setPaddleRunning] = useState(false);
  const [paddleReady, setPaddleReady] = useState(false);
  const [paddleInitMs, setPaddleInitMs] = useState<number | null>(null);
  const [paddleCopyLabel, setPaddleCopyLabel] = useState("Copy text");
  const [reconCopyLabel, setReconCopyLabel] = useState("Copy reconstructed text");
  const [showPaddleOverlay, setShowPaddleOverlay] = useState(true);
  const [displaySize, setDisplaySize] = useState<{ width: number; height: number } | null>(null);

  const [paddleModel, setPaddleModel] = useState<PaddleModelChoice>("small");
  const [recBatchSize, setRecBatchSize] = useState<number>(1);
  const [numThreads, setNumThreads] = useState<number>(1);
  const [isCrossOriginIsolated] = useState<boolean | null>(() =>
    typeof window !== "undefined" ? window.crossOriginIsolated === true : false,
  );
  const [paddleBenchRows, setPaddleBenchRows] = useState<PaddleBenchRow[]>([]);
  const [paddleConfigLabel, setPaddleConfigLabel] = useState<string>("");

  const [batchCurrent, setBatchCurrent] = useState(0);
  const [batchTotal, setBatchTotal] = useState(0);
  const [batchCurrentName, setBatchCurrentName] = useState<string>("");
  const [batchTotalMs, setBatchTotalMs] = useState<number | null>(null);
  const [batchErrors, setBatchErrors] = useState<string[]>([]);

  const imagesRef = useRef<ImageEntry[]>([]);
  const paddleRef = useRef<PaddleOcrInstance | null>(null);
  const paddleInitPromiseRef = useRef<Promise<PaddleOcrInstance> | null>(null);
  const paddleRunIdRef = useRef(0);
  const paddleFirstInferenceDoneRef = useRef(false);
  const paddlePredictInFlightRef = useRef(false);
  const imageRef = useRef<HTMLImageElement | null>(null);
  const paddleConfigKeyRef = useRef<string>("");

  useEffect(() => { imagesRef.current = images; }, [images]);

  useEffect(() => {
    const saved = window.localStorage.getItem("scorelens-ocr-theme");
    if (saved === "light" || saved === "dark") {
      document.documentElement.dataset.theme = saved;
      // eslint-disable-next-line react-hooks/set-state-in-effect -- hydrate theme from localStorage after mount
      setTheme(saved);
    }
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    window.localStorage.setItem("scorelens-ocr-theme", theme);
  }, [theme]);

  useEffect(() => {
    return () => {
      for (const img of imagesRef.current) URL.revokeObjectURL(img.previewUrl);
    };
  }, []);

  useEffect(() => {
    return () => {
      paddleRunIdRef.current += 1;
      const inst = paddleRef.current;
      paddleRef.current = null;
      paddleInitPromiseRef.current = null;
      if (inst) {
        void inst.dispose().catch((e) => {
          console.error("[paddle] dispose failed", e);
        });
      }
    };
  }, []);



  const updateImage = (id: string, patch: Partial<ImageEntry>) => {
    setImages((prev) => prev.map((img) => (img.id === id ? { ...img, ...patch } : img)));
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(e.target.files ?? []);
    if (picked.length === 0) return;
    setPaddleError(null);
    setBatchErrors([]);

    const current = imagesRef.current;
    const existingKeys = new Set(current.map((img) => fileKey(img.file)));
    const next: ImageEntry[] = [];
    const errors: string[] = [];

    for (const file of picked) {
      if (!isAcceptedFile(file)) {
        errors.push(`Unsupported format: ${file.name}`);
        continue;
      }
      const key = fileKey(file);
      if (existingKeys.has(key)) {
        errors.push(`Duplicate skipped: ${file.name}`);
        continue;
      }
      if (current.length + next.length >= MAX_IMAGES) {
        errors.push(`Max ${MAX_IMAGES} images allowed. Extra files were not added.`);
        break;
      }
      existingKeys.add(key);
      const url = URL.createObjectURL(file);
      next.push({
        id: makeId(),
        file,
        name: file.name,
        size: file.size,
        previewUrl: url,
        status: "queued",
      });
    }

    if (errors.length) setPaddleError(errors.join(" | "));

    if (next.length > 0) {
      setImages((prev) => [...prev, ...next]);
      if (!selectedId) setSelectedId(next[0].id);
      // load dimensions async per image
      for (const entry of next) {
        void loadImageDimensions(entry.previewUrl)
          .then((d) => updateImage(entry.id, { width: d.width, height: d.height }))
          .catch((err) => {
            console.error("[paddle] preview dimension read failed", entry.name, err);
            updateImage(entry.id, { error: "Failed to read image dimensions." });
          });
      }
      setPaddleStatus(paddleReady ? "Images loaded. Ready to process." : "Images loaded. Ready to initialize.");
    }

    // reset input so same files can be re-selected after removal
    e.target.value = "";
  };

  const removeImage = (id: string) => {
    const target = imagesRef.current.find((img) => img.id === id);
    if (target) URL.revokeObjectURL(target.previewUrl);
    setImages((prev) => {
      const next = prev.filter((img) => img.id !== id);
      if (selectedId === id) {
        const idx = prev.findIndex((img) => img.id === id);
        const fallback = next[idx] ?? next[idx - 1] ?? null;
        setSelectedId(fallback ? fallback.id : null);
      }
      return next;
    });
  };

  const clearAll = () => {
    paddleRunIdRef.current += 1;
    for (const img of imagesRef.current) URL.revokeObjectURL(img.previewUrl);
    setImages([]);
    setSelectedId(null);
    setPaddleError(null);
    setBatchErrors([]);
    setPaddleCopyLabel("Copy text");
    setDisplaySize(null);
    setBatchCurrent(0);
    setBatchTotal(0);
    setBatchCurrentName("");
    setBatchTotalMs(null);
    setPaddleBenchRows([]);
    setPaddleStatus(paddleReady ? `Ready${paddleInitMs ? ` (init ${(paddleInitMs / 1000).toFixed(2)}s)` : ""}` : "Idle");
    const input = document.getElementById("ocr-file-input") as HTMLInputElement | null;
    if (input) input.value = "";
    console.log("[paddle] cleared all");
  };
  const currentPaddleConfigKey = () =>
    JSON.stringify({ model: paddleModel, recBatchSize, numThreads });

  const disposePaddleInstance = async () => {
    const inst = paddleRef.current;
    paddleRef.current = null;
    paddleInitPromiseRef.current = null;
    paddleConfigKeyRef.current = "";
    setPaddleReady(false);
    if (inst) {
      try {
        await inst.dispose();
      } catch (e) {
        console.error("[paddle] dispose failed", e);
      }
    }
  };

  const ensurePaddle = async (forceReinit = false): Promise<PaddleOcrInstance> => {
    const key = currentPaddleConfigKey();
    if (!forceReinit && paddleRef.current && paddleConfigKeyRef.current === key) return paddleRef.current;
    if (!forceReinit && paddleInitPromiseRef.current && paddleConfigKeyRef.current === key) return paddleInitPromiseRef.current;
    if (paddleRef.current || paddleInitPromiseRef.current) {
      await disposePaddleInstance();
    }

    const modelOpts = paddleModel === "tiny" ? PADDLE_TINY : PADDLE_SMALL;
    const modelLabel = paddleModel === "tiny" ? PADDLE_TINY.label : PADDLE_SMALL.label;
    const coi = typeof window !== "undefined" ? window.crossOriginIsolated === true : false;
    const effectiveThreads = numThreads > 1 && !coi ? 1 : numThreads;
    if (numThreads > 1 && !coi) {
      console.warn("[paddle] numThreads>1 requested but crossOriginIsolated is false; falling back to numThreads=1. COOP/COEP headers are required for WASM multithreading.");
      setPaddleError("Note: numThreads=2 requires crossOriginIsolated=true (COOP/COEP). Fell back to numThreads=1 for this init.");
    }
    const p = (async () => {
      const started = nowMs();
      setPaddleStatus(`Loading PaddleOCR module... (${modelLabel})`);
      setPaddleError(null);
      console.log("[paddle] init: importing module");
      const mod = await import("@paddleocr/paddleocr-js");
      const configLog = {
        ...modelOpts,
        worker: true,
        ortOptions: { backend: "wasm", wasmPaths: "https://cdn.jsdelivr.net/npm/onnxruntime-web/dist/", numThreads: effectiveThreads, simd: true },
        textRecognitionBatchSize: recBatchSize,
        crossOriginIsolated: typeof window !== "undefined" ? window.crossOriginIsolated : undefined,
        requestedNumThreads: numThreads,
        effectiveNumThreads: effectiveThreads,
      };
      console.log("[paddle] init: creating instance", configLog);
      setPaddleStatus(`Initializing PaddleOCR (${modelLabel}, recBatch=${recBatchSize}, threads=${effectiveThreads})...`);
      const instance = (await mod.PaddleOCR.create({
        ...modelOpts,
        worker: true,
        ortOptions: {
          backend: "wasm",
          wasmPaths: "https://cdn.jsdelivr.net/npm/onnxruntime-web/dist/",
          numThreads: effectiveThreads,
          simd: true,
        },
        textRecognitionBatchSize: recBatchSize,
      })) as unknown as PaddleOcrInstance;
      const initMs = nowMs() - started;
      paddleRef.current = instance;
      paddleConfigKeyRef.current = key;
      paddleFirstInferenceDoneRef.current = false;
      setPaddleReady(true);
      setPaddleInitMs(initMs);
      setPaddleConfigLabel(`${modelLabel} | recBatch=${recBatchSize} | threads=${effectiveThreads} | wasm+worker`);
      setPaddleStatus(`Ready (init ${(initMs / 1000).toFixed(2)}s)`);
      console.log("[paddle] init: ready", { initMs, config: configLog });
      return instance;
    })();

    paddleInitPromiseRef.current = p;
    p.catch((e) => {
      const msg = formatError(e);
      console.error("[paddle] init failed", e);
      setPaddleError(`PaddleOCR init failed: ${msg}`);
      setPaddleStatus("Init error");
      setPaddleReady(false);
      paddleRef.current = null;
      paddleInitPromiseRef.current = null;
      paddleConfigKeyRef.current = "";
    });
    return p;
  };

  const handleInitPaddle = async () => {
    try {
      await ensurePaddle();
    } catch {
      // error state handled in ensurePaddle
    }
  };

  const runPaddleOnce = async (paddle: PaddleOcrInstance, source: File, label: string) => {
    const started = nowMs();
    const results = await paddle.predict(source);
    const totalMs = nowMs() - started;
    const first = Array.isArray(results) ? results[0] : undefined;
    if (!first) throw new Error("PaddleOCR returned no result.");
    const rawText = (first.items ?? []).map((it) => it.text).join("\n");
    const reconstruction = reconstructBattingScorecard((first.items ?? []).map((it) => ({ text: it.text, score: it.score, poly: it.poly as [number, number][] })), first.image?.width ?? 0, first.image?.height ?? 0, Number(label.startsWith('batch-') ? label.split('-')[1] : (label === 'manual-first' || label === 'manual-subsequent' ? 1 : NaN)) || undefined);
    const row: PaddleBenchRow = {
      run: label,
      totalMs,
      detMs: first.metrics?.detMs ?? 0,
      recMs: first.metrics?.recMs ?? 0,
      detectedBoxes: first.metrics?.detectedBoxes ?? 0,
      recognizedCount: first.metrics?.recognizedCount ?? 0,
      textLen: rawText.length,
    };
    return { first, rawText, totalMs, row, reconstruction };
  };

  const handleRunPaddle = async () => {
    const queue = imagesRef.current;
    console.log("[paddle] batch run click", { count: queue.length, paddleRunning, paddleModel, recBatchSize, numThreads });
    if (queue.length === 0) { setPaddleError("Add at least one image before processing."); return; }
    if (queue.length > MAX_IMAGES) { setPaddleError(`Maximum ${MAX_IMAGES} images allowed.`); return; }
    if (paddleRunning || paddlePredictInFlightRef.current) return;

    paddlePredictInFlightRef.current = true;
    setPaddleRunning(true);
    setPaddleError(null);
    setBatchErrors([]);
    setBatchTotalMs(null);
    setPaddleCopyLabel("Copy text");
    const runId = ++paddleRunIdRef.current;

    // reset statuses/results for a fresh batch run
    setImages((prev) => prev.map((img) => ({ ...img, status: "queued", error: undefined, result: undefined, durationMs: undefined })));
    setBatchTotal(queue.length);
    setBatchCurrent(0);
    setBatchCurrentName("");

    const batchStarted = nowMs();
    const errors: string[] = [];
    let paddle: PaddleOcrInstance;
    try {
      paddle = await ensurePaddle(); // init once (or reuse)
    } catch (e) {
      const msg = formatError(e);
      setPaddleError(`PaddleOCR init failed: ${msg}`);
      setPaddleStatus("Init error");
      setPaddleRunning(false);
      paddlePredictInFlightRef.current = false;
      return;
    }
    if (runId !== paddleRunIdRef.current) { setPaddleRunning(false); paddlePredictInFlightRef.current = false; return; }

    for (let i = 0; i < queue.length; i++) {
      if (runId !== paddleRunIdRef.current) break;
      const entry = queue[i];
      setBatchCurrent(i + 1);
      setBatchCurrentName(entry.name);
      setSelectedId(entry.id);
      updateImage(entry.id, { status: "processing", error: undefined });
      setPaddleStatus(`Processing image ${i + 1} of ${queue.length}: ${entry.name}`);
      console.log("[paddle] processing image", { index: i + 1, total: queue.length, name: entry.name, size: entry.size });

      try {
        const { first, rawText, totalMs, reconstruction } = await runPaddleOnce(paddle, entry.file, `batch-${i + 1}-${entry.name}`);
        if (runId !== paddleRunIdRef.current) break;
        const result: PaddleRunResult = { items: first.items ?? [], metrics: first.metrics, runtime: first.runtime, image: first.image, rawText, totalMs, reconstruction };
        updateImage(entry.id, { status: "done", result, durationMs: totalMs, error: undefined });
        if (!paddleFirstInferenceDoneRef.current) {
          paddleFirstInferenceDoneRef.current = true;
          console.log("[paddle] first inference (batch)", { name: entry.name, totalMs, metrics: first.metrics });
        } else {
          console.log("[paddle] subsequent inference (batch)", { name: entry.name, totalMs, metrics: first.metrics });
        }
      } catch (e) {
        if (runId !== paddleRunIdRef.current) break;
        const msg = formatError(e);
        console.error("[paddle] image failed", { name: entry.name, error: e });
        updateImage(entry.id, { status: "error", error: msg, durationMs: undefined });
        errors.push(`${entry.name}: ${msg.split("\n")[0]}`);
        // continue with remaining images
      }
    }

    const totalMs = nowMs() - batchStarted;
    if (runId === paddleRunIdRef.current) {
      setBatchTotalMs(totalMs);
      setBatchErrors(errors);
      const doneCount = queue.length - errors.length;
      setPaddleStatus(errors.length ? `Batch finished with errors (${doneCount}/${queue.length} succeeded)` : `Batch complete (${queue.length}/${queue.length})`);
      if (errors.length) setPaddleError(`Some images failed (${errors.length}/${queue.length}). See per-image status below.`);
      console.log("[paddle] batch summary", { totalImages: queue.length, succeeded: doneCount, failed: errors.length, totalMs, errors });
      setPaddleRunning(false);
      paddlePredictInFlightRef.current = false;
    }
  };

  const handleBenchPaddle = async () => {
    const target = selectedImage;
    console.log("[paddle] bench click", { hasFile: !!target, name: target?.name, paddleModel, recBatchSize, numThreads });
    if (!target) { setPaddleError("Select an image first."); return; }
    if (paddleRunning || paddlePredictInFlightRef.current) return;

    paddlePredictInFlightRef.current = true;
    setPaddleRunning(true);
    setPaddleError(null);
    setPaddleBenchRows([]);
    const runId = ++paddleRunIdRef.current;
    const rows: PaddleBenchRow[] = [];

    try {
      const paddle = await ensurePaddle();
      if (runId !== paddleRunIdRef.current) return;

      for (let i = 1; i <= 3; i++) {
        setPaddleStatus(`Benchmarking ${target.name} (${i}/3)...`);
        const label = !paddleFirstInferenceDoneRef.current && i === 1 ? "first" : `subsequent-${rows.filter(r => r.run.startsWith("subsequent")).length + 1}`;
        const { first, rawText, totalMs, row, reconstruction } = await runPaddleOnce(paddle, target.file, label);
        if (runId !== paddleRunIdRef.current) return;
        rows.push(row);
        setPaddleBenchRows([...rows]);
        updateImage(target.id, { status: "done", durationMs: totalMs, error: undefined, result: { items: first.items ?? [], metrics: first.metrics, runtime: first.runtime, image: first.image, rawText, totalMs, reconstruction } });
        if (!paddleFirstInferenceDoneRef.current) paddleFirstInferenceDoneRef.current = true;
        console.log("[paddle] bench run", row);
      }
      console.log("[paddle] bench summary", { config: paddleConfigLabel, rows });
      setPaddleStatus("Benchmark done (3 runs)");
    } catch (e) {
      if (runId !== paddleRunIdRef.current) return;
      const msg = formatError(e);
      console.error("[paddle] bench failed", e);
      setPaddleError(`PaddleOCR benchmark failed: ${msg}`);
      setPaddleStatus("Error");
      updateImage(target.id, { status: "error", error: msg });
    } finally {
      if (runId === paddleRunIdRef.current) setPaddleRunning(false);
      paddlePredictInFlightRef.current = false;
    }
  };

  const handleCopyPaddle = async () => {
    const text = selectedImage?.result?.rawText;
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setPaddleCopyLabel("Copied");
      setTimeout(() => setPaddleCopyLabel("Copy text"), 1500);
    } catch {
      setPaddleCopyLabel("Copy failed");
      setTimeout(() => setPaddleCopyLabel("Copy text"), 1500);
    }
  };

  const handleCopyReconstruction = async () => {
    const text = selectedImage?.result?.reconstruction?.plainText;
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setReconCopyLabel("Copied");
      setTimeout(() => setReconCopyLabel("Copy reconstructed text"), 1500);
    } catch {
      setReconCopyLabel("Copy failed");
      setTimeout(() => setReconCopyLabel("Copy reconstructed text"), 1500);
    }
  };
  const selectedImage = images.find((img) => img.id === selectedId) ?? images[0] ?? null;
  const selectedPreviewUrl = selectedImage?.previewUrl ?? null;
  const selectedResult = selectedImage?.result ?? null;

  const overlayItems = showPaddleOverlay ? (selectedResult?.items ?? []) : [];
  const overlayBase = selectedResult?.image ?? (selectedImage?.width && selectedImage?.height ? { width: selectedImage.width, height: selectedImage.height } : null);
  const canShowOverlay = !!selectedPreviewUrl && !!overlayBase && !!displaySize && overlayBase.width > 0 && overlayBase.height > 0;

  const doneCount = images.filter((img) => img.status === "done").length;
  const errorCount = images.filter((img) => img.status === "error").length;
  useEffect(() => {
    const img = imageRef.current;
    if (!img) return;
    const update = () => {
      const rect = img.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setDisplaySize({ width: rect.width, height: rect.height });
      }
    };
    update();
    const ro = new ResizeObserver(() => update());
    ro.observe(img);
    window.addEventListener("resize", update);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", update);
    };
  }, [selectedPreviewUrl, selectedResult, showPaddleOverlay]);
  const overallPct = batchTotal > 0 ? Math.round((Math.max(0, batchCurrent - (paddleRunning ? 1 : 0)) / batchTotal) * 100) : (images.length > 0 && doneCount + errorCount === images.length ? 100 : 0);
  const progressPct = paddleRunning ? Math.max(5, overallPct) : (images.length > 0 && (doneCount + errorCount) > 0 ? 100 : paddleReady ? 10 : 0);
  const progressLabel = paddleRunning
    ? `Processing ${batchCurrent} of ${batchTotal}`
    : images.length > 0 && (doneCount + errorCount) === images.length && batchTotal > 0
      ? (errorCount > 0 ? `Finished with ${errorCount} error(s)` : "Complete")
      : paddleReady ? "Ready" : "Idle";

  return (
    <div className="min-h-full bg-background text-foreground">
      <main className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-4 py-6 sm:px-6 sm:py-8">
        <header className="border-b border-border pb-4">
          <div className="flex items-start justify-between gap-4">
            <div>
              <p className="text-xs font-bold uppercase tracking-[0.2em] text-muted">ScoreLens</p>
              <h1 className="mt-2 text-2xl font-bold tracking-tight text-foreground sm:text-3xl">ScoreLens OCR Lab</h1>
              <p className="mt-2 max-w-3xl text-sm leading-6 text-muted">
                Local browser PaddleOCR testing. Screenshots stay on-device; model/runtime assets may be downloaded.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
              className="shrink-0 rounded border border-border bg-card px-3 py-2 text-xs font-bold text-foreground hover:border-accent"
              aria-label="Toggle theme"
              title="Toggle theme"
            >
              {theme === "dark" ? "Light mode" : "Dark mode"}
            </button>
          </div>
        </header>

        <section className="rounded border border-border bg-card p-4">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
            <div className="min-w-0 flex-1">
              <label htmlFor="ocr-file-input" className="block text-sm font-bold text-foreground">
                Screenshot upload (multiple)
              </label>
              <p className="mt-1 text-xs text-muted">PNG, JPG, JPEG, WebP. Select multiple images (max {MAX_IMAGES} per batch).</p>
              <input
                id="ocr-file-input"
                type="file"
                accept={ACCEPTED}
                multiple
                onChange={handleFileChange}
                className="mt-3 block w-full max-w-full text-sm text-muted file:mr-3 file:cursor-pointer file:rounded file:border file:border-border file:bg-background file:px-3 file:py-2 file:text-sm file:font-bold file:text-foreground hover:file:border-accent"
              />
              <p className="mt-2 text-xs text-muted">
                {images.length} / {MAX_IMAGES} images selected
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={handleInitPaddle} disabled={paddleRunning} className="rounded border border-border bg-background px-4 py-2 text-sm font-bold text-foreground transition-colors hover:border-accent disabled:cursor-not-allowed disabled:opacity-40">
                {paddleReady ? "Re-init PaddleOCR" : "Init PaddleOCR"}
              </button>
              <button type="button" onClick={handleRunPaddle} disabled={images.length === 0 || paddleRunning} className="rounded border border-accent bg-accent px-4 py-2 text-sm font-bold text-background transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:border-border disabled:bg-[#303030] disabled:text-muted">
                {paddleRunning ? "Processing..." : "Process Images"}
              </button>
              <button type="button" onClick={handleBenchPaddle} disabled={!selectedImage || paddleRunning} className="rounded border border-border bg-transparent px-4 py-2 text-sm font-bold text-foreground transition-colors hover:border-accent disabled:cursor-not-allowed disabled:opacity-40">
                {paddleRunning ? "Running..." : "Benchmark x3 (selected)"}
              </button>
              <button type="button" onClick={clearAll} disabled={paddleRunning} className="rounded border border-border bg-transparent px-4 py-2 text-sm font-bold text-muted transition-colors hover:border-accent hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40">
                Clear All
              </button>
            </div>
          </div>

          {images.length > 0 && (
            <div className="mt-4 border-t border-border pt-4">
              <p className="text-xs font-bold uppercase tracking-wide text-muted">Batch queue</p>
              <div className="mt-2 grid gap-2 sm:grid-cols-2">
                {images.map((img, idx) => (
                  <div key={img.id} className={`flex items-start gap-2 rounded border p-2 ${selectedImage?.id === img.id ? "border-accent bg-background" : "border-border bg-card-alt"}`}>
                    <button type="button" onClick={() => setSelectedId(img.id)} className="min-w-0 flex-1 text-left">
                      <p className="truncate text-xs font-bold text-foreground">{idx + 1}. {img.name}</p>
                      <p className="mt-1 text-[11px] text-muted">
                        {Math.round(img.size / 1024)} KB{img.width && img.height ? ` | ${img.width}x${img.height}px` : ""}
                      </p>
                      <p className="mt-1 text-[11px]">
                        <span className={img.status === "error" ? "text-error" : img.status === "done" ? "text-foreground" : "text-muted"}>
                          {img.status === "queued" ? "Queued" : img.status === "processing" ? "Processing..." : img.status === "done" ? "Completed" : "Failed"}
                        </span>
                        {img.durationMs != null && <span className="text-muted"> | {formatMs(img.durationMs)}</span>}
                      </p>
                    </button>
                    <button type="button" onClick={() => removeImage(img.id)} disabled={paddleRunning} className="shrink-0 rounded border border-border px-2 py-1 text-[11px] text-muted hover:border-[#FF5555] hover:text-error disabled:opacity-40" aria-label={`Remove ${img.name}`}>
                      Remove
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="mt-4 grid gap-3 border-t border-border pt-4 md:grid-cols-2 xl:grid-cols-4">
            <label className="block text-xs text-muted">
              <span className="mb-1 block font-bold text-foreground">Paddle model</span>
              <select value={paddleModel} onChange={(e) => setPaddleModel(e.target.value as PaddleModelChoice)} className="w-full rounded border border-border bg-background px-2 py-2 text-sm text-foreground outline-none focus:border-accent">
                <option value="small">PP-OCRv6 Small (en) [baseline]</option>
                <option value="tiny">PP-OCRv6 Tiny (compare)</option>
              </select>
            </label>
            <label className="block text-xs text-muted">
              <span className="mb-1 block font-bold text-foreground">textRecognitionBatchSize</span>
              <select value={String(recBatchSize)} onChange={(e) => setRecBatchSize(Number(e.target.value))} className="w-full rounded border border-border bg-background px-2 py-2 text-sm text-foreground outline-none focus:border-accent">
                <option value="1">1 (baseline)</option>
                <option value="4">4</option>
                <option value="8">8</option>
              </select>
            </label>
            <label className="block text-xs text-muted">
              <span className="mb-1 block font-bold text-foreground">WASM numThreads</span>
              <select value={String(numThreads)} onChange={(e) => setNumThreads(Number(e.target.value))} className="w-full rounded border border-border bg-background px-2 py-2 text-sm text-foreground outline-none focus:border-accent">
                <option value="1">1 (default)</option>
                <option value="2">2 (requires crossOriginIsolated)</option>
              </select>
            </label>
            <div className="text-xs text-muted">
              <span className="mb-1 block font-bold text-foreground">Cross-origin isolation</span>
              <div className="rounded border border-border bg-background px-2 py-2 text-sm text-foreground">
                {isCrossOriginIsolated === null ? "checking..." : isCrossOriginIsolated ? "true (multithread allowed)" : "false (use 1 thread)"}
              </div>
            </div>
          </div>
          <p className="mt-3 text-xs text-muted">Config changes apply on next init/run (instance re-initialized when config changes). COOP/COEP not added.</p>
          <p className="mt-2 break-all text-xs text-muted">
            Debug: images={images.length} | paddleReady={String(paddleReady)} | config={paddleConfigLabel || "(not initialized)"}
          </p>
        </section>
        <div className="grid gap-4 lg:grid-cols-2">
          <section className="min-w-0 rounded border border-border bg-card p-4">
            <div className="flex flex-wrap items-baseline justify-between gap-3">
              <div>
                <h2 className="text-base font-bold text-foreground">Uploaded screenshot preview</h2>
                <p className="mt-1 text-xs text-muted">
                  {selectedImage ? `${selectedImage.name} (${selectedImage.width && selectedImage.height ? `${selectedImage.width} x ${selectedImage.height}px` : "dimensions pending"})` : "No image selected"}
                </p>
              </div>
              <label className="flex items-center gap-2 text-xs text-muted">
                <input type="checkbox" checked={showPaddleOverlay} onChange={(e) => setShowPaddleOverlay(e.target.checked)} className="accent-accent" />
                Show PaddleOCR polygons
              </label>
            </div>
            <div className="mt-3 flex min-h-[260px] items-center justify-center overflow-auto rounded border border-dashed border-border bg-background p-2">
              {selectedPreviewUrl ? (
                <div className="relative inline-block max-w-full">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    ref={imageRef}
                    src={selectedPreviewUrl}
                    alt={selectedImage ? `Preview of ${selectedImage.name}` : "Selected screenshot preview"}
                    className="max-h-[60vh] w-auto max-w-full object-contain"
                    onLoad={(e) => {
                      const img = e.currentTarget;
                      setDisplaySize({ width: img.clientWidth, height: img.clientHeight });
                      if (selectedImage && (!selectedImage.width || !selectedImage.height) && img.naturalWidth > 0) {
                        updateImage(selectedImage.id, { width: img.naturalWidth, height: img.naturalHeight });
                      }
                    }}
                  />
                  {canShowOverlay && overlayItems.length > 0 && (
                    <svg
                      className="pointer-events-none absolute left-0 top-0"
                      width={displaySize!.width}
                      height={displaySize!.height}
                      viewBox={`0 0 ${overlayBase!.width} ${overlayBase!.height}`}
                      preserveAspectRatio="none"
                    >
                      {overlayItems.map((item, idx) => {
                        const points = (item.poly ?? []).map((p) => `${p[0]},${p[1]}`).join(" ");
                        if (!points) return null;
                        return (
                          <g key={idx}>
                            <polygon points={points} fill="var(--overlay-fill)" stroke="var(--accent)" strokeWidth="2" vectorEffect="non-scaling-stroke" />
                          </g>
                        );
                      })}
                    </svg>
                  )}
                </div>
              ) : (
                <p className="text-sm text-muted">No image selected.</p>
              )}
            </div>
            <p className="mt-2 text-xs text-muted">Polygon overlay is scaled to the displayed image size. Showing selected image result.</p>
          </section>

          <section className="min-w-0 rounded border border-border bg-card p-4">
            <h2 className="text-base font-bold text-foreground">PaddleOCR status</h2>
            <div className="mt-3 space-y-3">
              <div className="rounded border border-border bg-background p-3">
                <div className="flex items-center justify-between gap-3">
                  <p className="text-xs font-bold uppercase tracking-wide text-muted">Initialization</p>
                  <span className={`text-xs font-bold ${paddleReady ? "text-foreground" : "text-muted"}`}>{paddleReady ? "READY" : "NOT READY"}</span>
                </div>
                <p className="mt-2 text-sm text-foreground">{paddleReady ? `Initialized${paddleInitMs != null ? ` in ${formatMs(paddleInitMs)}` : ""}` : "PaddleOCR not initialized."}</p>
                <p className="mt-1 break-all text-xs text-muted">{paddleConfigLabel || "No active config"}</p>
              </div>

              <div className="rounded border border-border bg-background p-3">
                <div className="flex items-center justify-between gap-3">
                  <p className="text-xs font-bold uppercase tracking-wide text-muted">Processing status &amp; progress</p>
                  <span className="text-xs text-muted">{progressLabel}</span>
                </div>
                <p className="mt-2 text-sm text-foreground">{paddleStatus}</p>
                <p className="mt-1 text-xs text-muted">
                  Image {batchTotal > 0 ? Math.min(batchCurrent, batchTotal) : (images.length > 0 ? doneCount + errorCount : 0)} of {batchTotal > 0 ? batchTotal : images.length}
                  {batchCurrentName ? ` | Current: ${batchCurrentName}` : selectedImage ? ` | Selected: ${selectedImage.name}` : ""}
                </p>
                <div className="mt-3 h-2 w-full overflow-hidden rounded border border-border bg-card" aria-label="OCR progress">
                  <div className={`h-full bg-accent transition-all duration-300 ${paddleRunning ? "animate-pulse" : ""}`} style={{ width: `${progressPct}%` }} />
                </div>
                <p className="mt-2 text-xs text-muted">{progressPct}% overall{batchTotalMs != null ? ` | Batch total: ${formatMs(batchTotalMs)}` : ""}</p>
                <p className="mt-1 text-xs text-muted">Done: {doneCount} | Failed: {errorCount} | Queued/other: {Math.max(0, images.length - doneCount - errorCount)}</p>
              </div>

              <div className="rounded border border-border bg-background p-3">
                <p className="text-xs font-bold uppercase tracking-wide text-muted">Selected image metrics</p>
                <div className="mt-2 grid grid-cols-2 gap-x-4 gap-y-2 text-xs sm:grid-cols-3">
                  <div><p className="text-muted">Init</p><p className="text-foreground">{paddleInitMs != null ? formatMs(paddleInitMs) : "-"}</p></div>
                  <div><p className="text-muted">Total</p><p className="text-foreground">{selectedResult ? formatMs(selectedResult.totalMs) : "-"}</p></div>
                  <div><p className="text-muted">Detection</p><p className="text-foreground">{selectedResult ? formatMs(selectedResult.metrics.detMs) : "-"}</p></div>
                  <div><p className="text-muted">Recognition</p><p className="text-foreground">{selectedResult ? formatMs(selectedResult.metrics.recMs) : "-"}</p></div>
                  <div><p className="text-muted">Boxes</p><p className="text-foreground">{selectedResult ? selectedResult.metrics.detectedBoxes : "-"}</p></div>
                  <div><p className="text-muted">Lines</p><p className="text-foreground">{selectedResult ? selectedResult.metrics.recognizedCount : "-"}</p></div>
                </div>
                <p className="mt-2 text-xs text-muted">Per-image duration: {selectedImage?.durationMs != null ? formatMs(selectedImage.durationMs) : selectedResult ? formatMs(selectedResult.totalMs) : "-"}</p>
              </div>

              {(paddleError || batchErrors.length > 0 || selectedImage?.error) && (
                <div className="rounded border border-error bg-background p-3">
                  <p className="text-xs font-bold uppercase tracking-wide text-error">Error / warnings</p>
                  {paddleError && <pre className="mt-2 whitespace-pre-wrap break-words text-xs text-error">{paddleError}</pre>}
                  {selectedImage?.error && <pre className="mt-2 whitespace-pre-wrap break-words text-xs text-error">Selected image: {selectedImage.error}</pre>}
                  {batchErrors.length > 0 && (
                    <div className="mt-2 space-y-1">
                      {batchErrors.map((err, i) => (
                        <p key={i} className="break-words text-xs text-error">{err}</p>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          </section>
        </div>
        <section className="min-w-0 rounded border border-border bg-card p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-foreground">Original raw OCR text (selected image)</h2>
              <p className="mt-1 text-xs text-muted">{selectedImage ? selectedImage.name : "No image selected"}</p>
            </div>
            <button type="button" onClick={handleCopyPaddle} disabled={!selectedResult?.rawText} className="rounded border border-border bg-background px-3 py-1.5 text-xs font-bold text-foreground hover:border-accent disabled:cursor-not-allowed disabled:opacity-40">{paddleCopyLabel}</button>
          </div>
          <textarea readOnly value={selectedResult?.rawText ?? ""} placeholder="PaddleOCR recognized text for the selected image..." className="mt-3 min-h-[220px] w-full resize-y rounded border border-border bg-background p-3 font-mono text-xs leading-5 text-foreground outline-none placeholder:text-muted" spellCheck={false} />
        </section>

        <section className="min-w-0 rounded border border-border bg-card p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-foreground">Reconstructed batting scorecard (selected image)</h2>
              <p className="mt-1 text-xs text-muted">Built from existing OCR items + polygon coordinates (no OCR re-run).</p>
            </div>
            <button type="button" onClick={handleCopyReconstruction} disabled={!selectedResult?.reconstruction?.plainText} className="rounded border border-border bg-background px-3 py-1.5 text-xs font-bold text-foreground hover:border-accent disabled:cursor-not-allowed disabled:opacity-40">{reconCopyLabel}</button>
          </div>
          <textarea readOnly value={selectedResult?.reconstruction?.plainText ?? ""} placeholder="Reconstructed batting scorecard plain text..." className="mt-3 min-h-[280px] w-full resize-y rounded border border-border bg-background p-3 font-mono text-xs leading-5 text-foreground outline-none placeholder:text-muted" spellCheck={false} />

          <div className="mt-4 grid gap-4 lg:grid-cols-2">
            <div className="min-w-0">
              <p className="text-xs font-bold uppercase tracking-wide text-muted">Reconstruction warnings</p>
              <div className="mt-2 rounded border border-border bg-background p-3">
                {selectedResult?.reconstruction?.warnings?.length ? (
                  <ul className="space-y-1 text-xs text-error">
                    {selectedResult.reconstruction.warnings.map((w, i) => <li key={i} className="break-words">- {w}</li>)}
                  </ul>
                ) : (
                  <p className="text-xs text-muted">{selectedResult ? "No warnings." : "No reconstruction yet."}</p>
                )}
              </div>
            </div>
            <div className="min-w-0">
              <p className="text-xs font-bold uppercase tracking-wide text-muted">Unassigned OCR items</p>
              <div className="mt-2 max-h-[180px] overflow-auto rounded border border-border bg-background p-3">
                {selectedResult?.reconstruction?.unassigned?.length ? (
                  <ul className="space-y-1 text-xs text-muted">
                    {selectedResult.reconstruction.unassigned.map((u) => (
                      <li key={u.index} className="break-words">
                        <span className="text-foreground">{u.text}</span>
                        <span> | conf: {u.score == null ? "-" : `${(u.score * 100).toFixed(1)}%`}</span>
                        <span> | x:{u.normX.toFixed(3)} y:{u.normY.toFixed(3)}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-xs text-muted">{selectedResult ? "No unassigned items." : "No reconstruction yet."}</p>
                )}
              </div>
            </div>
          </div>
        </section>

        <section className="min-w-0 rounded border border-border bg-card p-4">
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-foreground">Per-image batch results</h2>
              <p className="mt-1 text-xs text-muted">Each screenshot is processed and stored separately (sequential queue). Click a row/button to inspect.</p>
            </div>
            <p className="text-xs text-muted">{images.length ? `${images.length} image(s)` : "-"}</p>
          </div>
          <div className="mt-3 overflow-x-auto rounded border border-border">
            <table className="min-w-full border-collapse text-left text-xs">
              <thead className="bg-background text-muted">
                <tr>
                  <th className="border-b border-border px-2 py-2 font-bold">#</th>
                  <th className="border-b border-border px-2 py-2 font-bold">File</th>
                  <th className="border-b border-border px-2 py-2 font-bold">Status</th>
                  <th className="border-b border-border px-2 py-2 font-bold">Total</th>
                  <th className="border-b border-border px-2 py-2 font-bold">Det</th>
                  <th className="border-b border-border px-2 py-2 font-bold">Rec</th>
                  <th className="border-b border-border px-2 py-2 font-bold">Boxes</th>
                  <th className="border-b border-border px-2 py-2 font-bold">Lines</th>
                  <th className="border-b border-border px-2 py-2 font-bold">Action</th>
                </tr>
              </thead>
              <tbody>
                {images.length ? images.map((img, i) => (
                  <tr key={img.id} className={`border-b border-border last:border-b-0 ${selectedImage?.id === img.id ? "bg-card-alt" : ""}`}>
                    <td className="px-2 py-2 text-muted">{i + 1}</td>
                    <td className="min-w-[180px] px-2 py-2 text-foreground">
                      <div className="break-all">{img.name}</div>
                      <div className="mt-1 text-[11px] text-muted">{img.width && img.height ? `${img.width}x${img.height}px` : "dims pending"} | {Math.round(img.size / 1024)} KB</div>
                    </td>
                    <td className={`px-2 py-2 ${img.status === "error" ? "text-error" : img.status === "done" ? "text-foreground" : "text-muted"}`}>
                      {img.status}
                      {img.error && <div className="mt-1 max-w-[260px] break-words text-[11px] text-error">{img.error.split("\n")[0]}</div>}
                    </td>
                    <td className="px-2 py-2 font-mono text-foreground">{img.durationMs != null ? formatMsShort(img.durationMs) : "-"}</td>
                    <td className="px-2 py-2 font-mono text-foreground">{img.result ? formatMsShort(img.result.metrics.detMs) : "-"}</td>
                    <td className="px-2 py-2 font-mono text-foreground">{img.result ? formatMsShort(img.result.metrics.recMs) : "-"}</td>
                    <td className="px-2 py-2 text-foreground">{img.result ? img.result.metrics.detectedBoxes : "-"}</td>
                    <td className="px-2 py-2 text-foreground">{img.result ? img.result.metrics.recognizedCount : "-"}</td>
                    <td className="px-2 py-2">
                      <button type="button" onClick={() => setSelectedId(img.id)} className="rounded border border-border px-2 py-1 text-[11px] text-foreground hover:border-accent">View</button>
                    </td>
                  </tr>
                )) : (
                  <tr><td colSpan={9} className="px-2 py-6 text-center text-muted">No images in batch.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </section>

        <section className="min-w-0 rounded border border-border bg-card p-4">
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-foreground">Benchmark runs (selected image)</h2>
              <p className="mt-1 text-xs text-muted">Same image/config. Init time excluded from per-run prediction times.</p>
            </div>
            <p className="text-xs text-muted">{paddleBenchRows.length ? `${paddleBenchRows.length} run(s)` : "-"}</p>
          </div>
          <div className="mt-3 overflow-x-auto rounded border border-border">
            <table className="min-w-full border-collapse text-left text-xs">
              <thead className="bg-background text-muted">
                <tr>
                  <th className="border-b border-border px-2 py-2 font-bold">Run</th>
                  <th className="border-b border-border px-2 py-2 font-bold">Total (ms)</th>
                  <th className="border-b border-border px-2 py-2 font-bold">Det (ms)</th>
                  <th className="border-b border-border px-2 py-2 font-bold">Rec (ms)</th>
                  <th className="border-b border-border px-2 py-2 font-bold">Boxes</th>
                  <th className="border-b border-border px-2 py-2 font-bold">Lines</th>
                  <th className="border-b border-border px-2 py-2 font-bold">Text chars</th>
                </tr>
              </thead>
              <tbody>
                {paddleBenchRows.length ? paddleBenchRows.map((r, i) => (
                  <tr key={i} className="border-b border-border last:border-b-0">
                    <td className="px-2 py-2 text-foreground">{r.run}</td>
                    <td className="px-2 py-2 font-mono text-foreground">{r.totalMs.toFixed(1)}</td>
                    <td className="px-2 py-2 font-mono text-foreground">{r.detMs.toFixed(1)}</td>
                    <td className="px-2 py-2 font-mono text-foreground">{r.recMs.toFixed(1)}</td>
                    <td className="px-2 py-2 text-foreground">{r.detectedBoxes}</td>
                    <td className="px-2 py-2 text-foreground">{r.recognizedCount}</td>
                    <td className="px-2 py-2 text-foreground">{r.textLen}</td>
                  </tr>
                )) : (
                  <tr><td colSpan={7} className="px-2 py-6 text-center text-muted">Use &quot;Benchmark x3 (selected)&quot; to record 3 runs for the current config.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </section>

        <section className="min-w-0 rounded border border-border bg-card p-4">
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-foreground">Confidence scores &amp; polygon coordinates (selected image)</h2>
              <p className="mt-1 text-xs text-muted">Per-line recognition confidence and polygon points for the selected image.</p>
            </div>
            <p className="text-xs text-muted">{selectedResult ? `${selectedResult.items.length} line(s)` : "-"}</p>
          </div>
          <div className="mt-3 overflow-x-auto rounded border border-border">
            <table className="min-w-full border-collapse text-left text-xs">
              <thead className="bg-background text-muted">
                <tr>
                  <th className="border-b border-border px-2 py-2 font-bold">#</th>
                  <th className="border-b border-border px-2 py-2 font-bold">Text</th>
                  <th className="border-b border-border px-2 py-2 font-bold">Confidence</th>
                  <th className="border-b border-border px-2 py-2 font-bold">Polygon (x,y points)</th>
                </tr>
              </thead>
              <tbody>
                {selectedResult?.items.length ? (
                  selectedResult.items.map((item, index) => (
                    <tr key={`${index}-${item.text}`} className="border-b border-border align-top last:border-b-0">
                      <td className="px-2 py-2 text-muted">{index + 1}</td>
                      <td className="max-w-[280px] break-words px-2 py-2 font-mono text-foreground">{item.text || <span className="text-muted">(empty)</span>}</td>
                      <td className="whitespace-nowrap px-2 py-2 text-foreground">{(item.score * 100).toFixed(2)}%</td>
                      <td className="min-w-[240px] break-all px-2 py-2 font-mono text-muted">{JSON.stringify(item.poly)}</td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td colSpan={4} className="px-2 py-6 text-center text-muted">{selectedImage ? (selectedImage.status === "error" ? "This image failed." : "No result yet for this image.") : "Add images and run processing."}</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>

        <footer className="border-t border-border pt-4 text-xs text-muted">
          Runs locally in your browser. PaddleOCR.js (PP-OCRv6) + ONNX Runtime Web (WASM) worker. Model/runtime assets may be downloaded; screenshots are not uploaded.
        </footer>
      </main>
    </div>
  );
}
















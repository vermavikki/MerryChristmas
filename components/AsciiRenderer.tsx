"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

export type VideoRotation = 0 | 90 | 180 | 270;

export interface AsciiRendererProps {
  src: string;
  cols?: number;
  fontSize?: number;
  introSeconds?: number;
  ramp?: string;
  bg?: string;
  ink?: string;
  hideBlackouts?: boolean;
  fit?: "cover" | "contain";
  cropY?: number;
  gamma?: number;
  contrastLowPct?: number;
  contrastHighPct?: number;
  sharpen?: number;
  showStatus?: boolean;
  invert?: boolean;
  color?: boolean;
  rotate?: VideoRotation;
}

interface LetterboxBounds {
  topFrac: number;
  bottomFrac: number;
  locked: boolean;
}

const FONT_STACK = 'Consolas, Menlo, "DejaVu Sans Mono", monospace';
const SUBSCRIBE_NOOP = () => () => {};

function subscribeTuneQuery(onStoreChange: () => void): () => void {
  window.addEventListener("popstate", onStoreChange);
  return () => window.removeEventListener("popstate", onStoreChange);
}

function getTuneQuerySnapshot(): boolean {
  return new URLSearchParams(window.location.search).get("tune") === "1";
}

function getTuneServerSnapshot(): boolean {
  return false;
}

/**
 * Deterministic 32-bit PRNG (matching seeded cell-reveal threshold generation).
 */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildRevealThresholds(count: number, seed = 7): Float32Array {
  const thresholds = new Float32Array(count);
  const rng = mulberry32(seed);
  for (let i = 0; i < count; i++) {
    thresholds[i] = rng();
  }
  return thresholds;
}

function computeMedian(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) * 0.5
    : sorted[mid];
}

function buildGlyphSprites(
  ramp: string,
  cw: number,
  ch: number,
  dpr: number,
  fontStr: string,
  fillColor: string
): HTMLCanvasElement[] {
  return Array.from(ramp, (char) => {
    const sprite = document.createElement("canvas");
    sprite.width = Math.max(1, Math.round(cw * dpr));
    sprite.height = Math.max(1, Math.round(ch * dpr));
    const sCtx = sprite.getContext("2d");
    if (sCtx && char !== " ") {
      sCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      sCtx.font = fontStr;
      sCtx.fillStyle = fillColor;
      sCtx.textAlign = "center";
      sCtx.textBaseline = "middle";
      sCtx.fillText(char, cw / 2, ch / 2 + 0.5);
    }
    return sprite;
  });
}

function detectLetterboxFromProbe(
  video: HTMLVideoElement,
  probeCanvas: HTMLCanvasElement,
  probeCtx: CanvasRenderingContext2D
): { topFrac: number; bottomFrac: number } | null {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (vw <= 0 || vh <= 0) return null;

  const pw = 106;
  const ph = Math.max(24, Math.round((pw * vh) / vw));
  if (probeCanvas.width !== pw || probeCanvas.height !== ph) {
    probeCanvas.width = pw;
    probeCanvas.height = ph;
  }

  probeCtx.drawImage(video, 0, 0, vw, vh, 0, 0, pw, ph);
  const data = probeCtx.getImageData(0, 0, pw, ph).data;

  const xStart = Math.floor(pw * 0.08);
  const xEnd = Math.ceil(pw * 0.92);
  const rowMax = new Float32Array(ph);
  let totalLum = 0;

  for (let y = 0; y < ph; y++) {
    let maxVal = 0;
    const rowOff = y * pw * 4;
    for (let x = xStart; x < xEnd; x++) {
      const p = rowOff + x * 4;
      const lum = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
      totalLum += lum;
      if (lum > maxVal) maxVal = lum;
    }
    rowMax[y] = maxVal;
  }

  const avgLum = totalLum / (ph * Math.max(1, xEnd - xStart));
  // Wait for a non-black frame before locking letterbox bounds.
  if (avgLum < 16) return null;

  const maxTrim = Math.floor(ph * 0.25);
  const barThreshold = 22;

  let topRow = 0;
  while (topRow < maxTrim && rowMax[topRow] < barThreshold) {
    topRow++;
  }

  let bottomRow = ph - 1;
  while (bottomRow > ph - 1 - maxTrim && rowMax[bottomRow] < barThreshold) {
    bottomRow--;
  }

  const topFrac = topRow >= 2 ? topRow / ph : 0;
  const trimmedBottom = ph - 1 - bottomRow;
  const bottomFrac = trimmedBottom >= 2 ? trimmedBottom / ph : 0;
  return { topFrac, bottomFrac };
}

function computeSourceCrop(
  vw: number,
  vh: number,
  boxW: number,
  boxH: number,
  fit: "cover" | "contain",
  cropY: number,
  letterbox: LetterboxBounds,
  rotate: VideoRotation
): {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  effW: number;
  effH: number;
} {
  const isSideways = rotate === 90 || rotate === 270;

  if (fit === "contain" || boxW <= 0 || boxH <= 0) {
    return {
      sx: 0,
      sy: 0,
      sw: vw,
      sh: vh,
      effW: isSideways ? vh : vw,
      effH: isSideways ? vw : vh,
    };
  }

  const topY = Math.round(vh * letterbox.topFrac);
  const bottomY = Math.round(vh * (1 - letterbox.bottomFrac));
  const activeH = Math.max(16, bottomY - topY);
  const activeW = vw;

  const effTotalW = isSideways ? activeH : activeW;
  const effTotalH = isSideways ? activeW : activeH;
  const effAR = effTotalW / effTotalH;

  const rawBoxAR = boxW / boxH;
  // For wide landscape clips on tall phones, preserve enough width so hands stay visible.
  const targetAR = effAR >= 1.2 ? Math.max(rawBoxAR, 0.96) : rawBoxAR;

  if (effAR > targetAR) {
    const effSw = Math.max(16, effTotalH * targetAR);
    if (!isSideways) {
      const sx = (activeW - effSw) * 0.5;
      return { sx, sy: topY, sw: effSw, sh: activeH, effW: effSw, effH: activeH };
    }
    const sh = effSw;
    const sy = topY + (activeH - sh) * Math.min(1, Math.max(0, cropY));
    return { sx: 0, sy, sw: activeW, sh, effW: effSw, effH: activeW };
  }

  const effSh = Math.max(16, effTotalW / targetAR);
  if (!isSideways) {
    const sh = effSh;
    const sy = topY + (activeH - sh) * Math.min(1, Math.max(0, cropY));
    return { sx: 0, sy, sw: activeW, sh, effW: activeW, effH: sh };
  }

  const sw = effSh;
  const sx = (activeW - sw) * 0.5;
  return { sx, sy: topY, sw, sh: activeH, effW: activeH, effH: sw };
}

function drawSampledFrame(
  video: HTMLVideoElement,
  sampleCtx: CanvasRenderingContext2D,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  cols: number,
  rows: number,
  rotate: VideoRotation
) {
  if (rotate === 0) {
    sampleCtx.drawImage(video, sx, sy, sw, sh, 0, 0, cols, rows);
    return;
  }

  sampleCtx.save();
  sampleCtx.translate(cols * 0.5, rows * 0.5);
  sampleCtx.rotate((rotate * Math.PI) / 180);
  if (rotate === 180) {
    sampleCtx.drawImage(video, sx, sy, sw, sh, -cols * 0.5, -rows * 0.5, cols, rows);
  } else {
    sampleCtx.drawImage(video, sx, sy, sw, sh, -rows * 0.5, -cols * 0.5, rows, cols);
  }
  sampleCtx.restore();
}

export default function AsciiRenderer({
  src,
  cols: defaultCols = 110,
  fontSize = 11,
  introSeconds = 5.0,
  ramp = " .:-=+*#%@",
  bg = "#050514",
  ink = "#f0dccd",
  hideBlackouts = true,
  fit: defaultFit = "cover",
  cropY: defaultCropY = 0.35,
  gamma: defaultGamma = 1.0,
  contrastLowPct: defaultContrastLowPct = 2,
  contrastHighPct: defaultContrastHighPct = 98,
  sharpen: defaultSharpen = 0.35,
  showStatus = true,
  invert: defaultInvert = false,
  color: defaultColor = true,
  rotate: defaultRotate = 0,
}: AsciiRendererProps) {
  const isTuneMode = useSyncExternalStore(
    typeof window === "undefined" ? SUBSCRIBE_NOOP : subscribeTuneQuery,
    getTuneQuerySnapshot,
    getTuneServerSnapshot
  );

  const [tuneOpen, setTuneOpen] = useState(true);
  const [tuneCols, setTuneCols] = useState<number | null>(null);
  const [tuneGamma, setTuneGamma] = useState<number | null>(null);
  const [tuneSharpen, setTuneSharpen] = useState<number | null>(null);
  const [tuneLowPct, setTuneLowPct] = useState<number | null>(null);
  const [tuneHighPct, setTuneHighPct] = useState<number | null>(null);
  const [tuneCropY, setTuneCropY] = useState<number | null>(null);
  const [tuneFit, setTuneFit] = useState<"cover" | "contain" | null>(null);
  const [tuneInvert, setTuneInvert] = useState<boolean | null>(null);
  const [colorOverride, setColorOverride] = useState<boolean | null>(null);
  const [rotateOverride, setRotateOverride] = useState<VideoRotation | null>(
    null
  );
  const [copiedProps, setCopiedProps] = useState(false);

  const activeCols = isTuneMode && tuneCols !== null ? tuneCols : defaultCols;
  const activeGamma =
    isTuneMode && tuneGamma !== null ? tuneGamma : defaultGamma;
  const activeSharpen =
    isTuneMode && tuneSharpen !== null ? tuneSharpen : defaultSharpen;
  const activeLowPct =
    isTuneMode && tuneLowPct !== null ? tuneLowPct : defaultContrastLowPct;
  const activeHighPct =
    isTuneMode && tuneHighPct !== null ? tuneHighPct : defaultContrastHighPct;
  const activeCropY =
    isTuneMode && tuneCropY !== null ? tuneCropY : defaultCropY;
  const activeFit = isTuneMode && tuneFit !== null ? tuneFit : defaultFit;
  const activeInvert =
    isTuneMode && tuneInvert !== null ? tuneInvert : defaultInvert;
  const activeColor = colorOverride !== null ? colorOverride : defaultColor;
  const activeRotate = rotateOverride !== null ? rotateOverride : defaultRotate;

  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const objectUrlRef = useRef<string | null>(null);

  const [customSrc, setCustomSrc] = useState<{ url: string; name: string } | null>(
    null
  );
  const [isDragging, setIsDragging] = useState(false);

  const activeSrc = customSrc ? customSrc.url : src;
  const activeLabel = customSrc
    ? customSrc.name
    : src.startsWith("/")
      ? `public${src}`
      : src;

  const [videoState, setVideoState] = useState<"loading" | "ready" | "error">(
    "loading"
  );
  const [isPlaying, setIsPlaying] = useState(true);
  const [isMuted, setIsMuted] = useState(true);
  const [fps, setFps] = useState(0);

  const introStartRef = useRef<number | null>(null);
  const frameCountRef = useRef(0);
  const smoothLowRef = useRef<number | null>(null);
  const smoothHighRef = useRef<number | null>(null);
  const lumHistoryRef = useRef<number[]>([]);
  const letterboxRef = useRef<LetterboxBounds>({
    topFrac: 0,
    bottomFrac: 0,
    locked: false,
  });
  const boxSizeRef = useRef({ width: 560, height: 640 });
  const prevIndicesRef = useRef<Uint8Array | null>(null);
  const thresholdsRef = useRef<Float32Array | null>(null);
  const gridMetaRef = useRef({ cols: 0, rows: 0 });
  const lastVideoTimeRef = useRef(-1);

  const settingsRef = useRef({
    cols: activeCols,
    fontSize,
    introSeconds,
    ramp,
    bg,
    ink,
    hideBlackouts,
    fit: activeFit,
    cropY: activeCropY,
    gamma: activeGamma,
    contrastLowPct: activeLowPct,
    contrastHighPct: activeHighPct,
    sharpen: activeSharpen,
    invert: activeInvert,
    color: activeColor,
    rotate: activeRotate,
  });

  useEffect(() => {
    settingsRef.current = {
      cols: activeCols,
      fontSize,
      introSeconds,
      ramp,
      bg,
      ink,
      hideBlackouts,
      fit: activeFit,
      cropY: activeCropY,
      gamma: activeGamma,
      contrastLowPct: activeLowPct,
      contrastHighPct: activeHighPct,
      sharpen: activeSharpen,
      invert: activeInvert,
      color: activeColor,
      rotate: activeRotate,
    };
  }, [
    activeCols,
    fontSize,
    introSeconds,
    ramp,
    bg,
    ink,
    hideBlackouts,
    activeFit,
    activeCropY,
    activeGamma,
    activeLowPct,
    activeHighPct,
    activeSharpen,
    activeInvert,
    activeColor,
    activeRotate,
  ]);

  const effectiveRamp = useMemo(() => {
    const base = ramp.length > 0 ? ramp : " .:-=+*#%@";
    return activeInvert ? Array.from(base).reverse().join("") : base;
  }, [ramp, activeInvert]);

  const spritesRef = useRef<{
    inkSprites: HTMLCanvasElement[];
    whiteSprites: HTMLCanvasElement[];
    cw: number;
    ch: number;
    dpr: number;
    rampKey: string;
  } | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const updateRect = () => {
      const rect = container.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        boxSizeRef.current = { width: rect.width, height: rect.height };
      }
    };

    updateRect();
    const observer = new ResizeObserver(updateRect);
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    letterboxRef.current = { topFrac: 0, bottomFrac: 0, locked: false };
    smoothLowRef.current = null;
    smoothHighRef.current = null;
    lumHistoryRef.current = [];
    prevIndicesRef.current = null;
    introStartRef.current = null;
  }, [activeSrc]);

  useEffect(() => {
    return () => {
      if (objectUrlRef.current) {
        URL.revokeObjectURL(objectUrlRef.current);
        objectUrlRef.current = null;
      }
    };
  }, []);

  // Build DPR-scaled monochrome and white-mask glyph sprites immediately and after fonts settle.
  useEffect(() => {
    let cancelled = false;

    const buildSpritesSync = () => {
      const probe = document.createElement("canvas");
      const pCtx = probe.getContext("2d");
      if (!pCtx) return;

      const fontStr = `${fontSize}px ${FONT_STACK}`;
      pCtx.font = fontStr;
      const cw = Math.max(1, Math.ceil(pCtx.measureText("M").width));
      const ch = Math.max(1, Math.ceil(fontSize * 1.15));
      const dpr = Math.min(window.devicePixelRatio || 1, 2);

      const prev = spritesRef.current;
      if (
        prev &&
        prev.cw === cw &&
        prev.ch === ch &&
        prev.dpr === dpr &&
        prev.rampKey === effectiveRamp
      ) {
        return;
      }

      spritesRef.current = {
        inkSprites: buildGlyphSprites(effectiveRamp, cw, ch, dpr, fontStr, ink),
        whiteSprites: buildGlyphSprites(
          effectiveRamp,
          cw,
          ch,
          dpr,
          fontStr,
          "#ffffff"
        ),
        cw,
        ch,
        dpr,
        rampKey: effectiveRamp,
      };
    };

    buildSpritesSync();

    if (document.fonts?.ready) {
      void document.fonts.ready.then(() => {
        if (!cancelled) buildSpritesSync();
      });
    }

    return () => {
      cancelled = true;
    };
  }, [effectiveRamp, fontSize, ink]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      const count = frameCountRef.current;
      frameCountRef.current = 0;
      setFps(count);
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas) return;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const sampleCanvas = document.createElement("canvas");
    const sampleCtx = sampleCanvas.getContext("2d", {
      willReadFrequently: true,
    });
    const probeCanvas = document.createElement("canvas");
    const probeCtx = probeCanvas.getContext("2d", {
      willReadFrequently: true,
    });
    const colorCanvas = document.createElement("canvas");
    const colorCtx = colorCanvas.getContext("2d");
    const maskCanvas = document.createElement("canvas");
    const maskCtx = maskCanvas.getContext("2d");
    if (!sampleCtx || !probeCtx || !colorCtx || !maskCtx) return;

    let bufSize = 0;
    let lumBuf = new Float32Array(0);
    let sharpBuf = new Float32Array(0);
    let indicesBuf = new Uint8Array(0);
    let colorImgData: ImageData | null = null;
    let prevColorData: Uint8ClampedArray | null = null;
    const hist = new Uint32Array(256);

    let disposed = false;
    let rvfcId: number | null = null;
    let rafId: number | null = null;

    const renderFrame = (nowMs: number, countFrame: boolean) => {
      if (disposed) return;
      const spriteCache = spritesRef.current;
      if (!spriteCache || video.readyState < 2) return;

      const vw = video.videoWidth;
      const vh = video.videoHeight;
      if (vw <= 0 || vh <= 0) return;

      const cfg = settingsRef.current;
      const { cw, ch, dpr, inkSprites, whiteSprites, rampKey } = spriteCache;
      const cols = Math.max(24, Math.round(cfg.cols));

      if (cfg.fit === "cover" && !letterboxRef.current.locked) {
        const detected = detectLetterboxFromProbe(video, probeCanvas, probeCtx);
        if (detected) {
          letterboxRef.current = {
            topFrac: detected.topFrac,
            bottomFrac: detected.bottomFrac,
            locked: true,
          };
        }
      }

      const { width: boxW, height: boxH } = boxSizeRef.current;
      const { sx, sy, sw, sh, effW, effH } = computeSourceCrop(
        vw,
        vh,
        boxW,
        boxH,
        cfg.fit,
        cfg.cropY,
        letterboxRef.current,
        cfg.rotate
      );

      const rows = Math.max(12, Math.round(cols * (effH / effW) * (cw / ch)));
      const cellCount = cols * rows;

      if (
        gridMetaRef.current.cols !== cols ||
        gridMetaRef.current.rows !== rows ||
        thresholdsRef.current === null ||
        thresholdsRef.current.length !== cellCount
      ) {
        gridMetaRef.current = { cols, rows };
        thresholdsRef.current = buildRevealThresholds(cellCount, 7);
        prevIndicesRef.current = null;
        prevColorData = null;
      }

      if (bufSize !== cellCount) {
        bufSize = cellCount;
        lumBuf = new Float32Array(cellCount);
        sharpBuf = new Float32Array(cellCount);
        indicesBuf = new Uint8Array(cellCount);
        colorImgData = colorCtx.createImageData(cols, rows);
        prevColorData = new Uint8ClampedArray(cellCount * 4);
      }

      if (sampleCanvas.width !== cols || sampleCanvas.height !== rows) {
        sampleCanvas.width = cols;
        sampleCanvas.height = rows;
        colorCanvas.width = cols;
        colorCanvas.height = rows;
      }

      drawSampledFrame(
        video,
        sampleCtx,
        sx,
        sy,
        sw,
        sh,
        cols,
        rows,
        cfg.rotate
      );
      const rgba = sampleCtx.getImageData(0, 0, cols, rows).data;

      let lumSum = 0;
      for (let i = 0; i < cellCount; i++) {
        const p = i * 4;
        const l = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
        lumBuf[i] = l;
        lumSum += l;
      }
      const avgLum = lumSum / cellCount;

      const medianLum = computeMedian(lumHistoryRef.current);
      const isBlackout =
        cfg.hideBlackouts &&
        prevIndicesRef.current !== null &&
        (avgLum < 10 || (medianLum > 20 && avgLum < medianLum * 0.4));

      let activeIndices: Uint8Array;
      if (isBlackout && prevIndicesRef.current) {
        activeIndices = prevIndicesRef.current;
        if (cfg.color && colorImgData && prevColorData) {
          colorImgData.data.set(prevColorData);
        }
      } else {
        lumHistoryRef.current.push(avgLum);
        if (lumHistoryRef.current.length > 30) {
          lumHistoryRef.current.shift();
        }

        const sharpStrength = cfg.sharpen * 1.65;
        if (sharpStrength > 0.001) {
          for (let r = 0; r < rows; r++) {
            const rUp = r > 0 ? r - 1 : 0;
            const rDn = r < rows - 1 ? r + 1 : rows - 1;
            const rowOff = r * cols;
            const upOff = rUp * cols;
            const dnOff = rDn * cols;
            for (let c = 0; c < cols; c++) {
              const cL = c > 0 ? c - 1 : 0;
              const cR = c < cols - 1 ? c + 1 : cols - 1;
              const center = lumBuf[rowOff + c];
              const blur =
                (lumBuf[upOff + cL] +
                  2 * lumBuf[upOff + c] +
                  lumBuf[upOff + cR] +
                  2 * lumBuf[rowOff + cL] +
                  4 * center +
                  2 * lumBuf[rowOff + cR] +
                  lumBuf[dnOff + cL] +
                  2 * lumBuf[dnOff + c] +
                  lumBuf[dnOff + cR]) *
                0.0625;
              const val = center + sharpStrength * (center - blur);
              sharpBuf[rowOff + c] = val < 0 ? 0 : val > 255 ? 255 : val;
            }
          }
        } else {
          sharpBuf.set(lumBuf);
        }

        hist.fill(0);
        for (let i = 0; i < cellCount; i++) {
          const bin = Math.min(255, Math.max(0, Math.round(sharpBuf[i])));
          hist[bin]++;
        }

        const lowTarget = Math.max(
          1,
          Math.floor((Math.min(cfg.contrastLowPct, 45) / 100) * cellCount)
        );
        const highTarget = Math.min(
          cellCount,
          Math.ceil((Math.max(cfg.contrastHighPct, 55) / 100) * cellCount)
        );

        let acc = 0;
        let pLow = 0;
        let pHigh = 255;
        let foundLow = false;
        for (let b = 0; b < 256; b++) {
          acc += hist[b];
          if (!foundLow && acc >= lowTarget) {
            pLow = b;
            foundLow = true;
          }
          if (acc >= highTarget) {
            pHigh = b;
            break;
          }
        }

        if (smoothLowRef.current === null || smoothHighRef.current === null) {
          smoothLowRef.current = pLow;
          smoothHighRef.current = pHigh;
        } else {
          const alpha = 0.12;
          smoothLowRef.current += alpha * (pLow - smoothLowRef.current);
          smoothHighRef.current += alpha * (pHigh - smoothHighRef.current);
        }

        const low = smoothLowRef.current;
        const span = Math.max(24, smoothHighRef.current - low);
        const rampMax = rampKey.length - 1;
        const gamma = cfg.gamma;
        const colorOut = cfg.color && colorImgData ? colorImgData.data : null;

        for (let i = 0; i < cellCount; i++) {
          let norm = (sharpBuf[i] - low) / span;
          if (norm <= 0) norm = 0;
          else if (norm >= 1) norm = 1;
          if (gamma !== 1) norm = Math.pow(norm, gamma);
          indicesBuf[i] = Math.round(norm * rampMax);

          if (colorOut) {
            const p = i * 4;
            const r = rgba[p];
            const g = rgba[p + 1];
            const b = rgba[p + 2];
            // Lift dark hue brightness so colored glyphs remain readable on #050514.
            const luma = Math.max(24, 0.299 * r + 0.587 * g + 0.114 * b);
            const targetLuma = 78 + norm * 177;
            const scale = Math.min(2.6, targetLuma / luma);
            let cr = r * scale;
            let cg = g * scale;
            let cb = b * scale;
            const mean = (cr + cg + cb) / 3;
            cr = mean + (cr - mean) * 1.15;
            cg = mean + (cg - mean) * 1.15;
            cb = mean + (cb - mean) * 1.15;
            colorOut[p] = cr < 0 ? 0 : cr > 255 ? 255 : cr;
            colorOut[p + 1] = cg < 0 ? 0 : cg > 255 ? 255 : cg;
            colorOut[p + 2] = cb < 0 ? 0 : cb > 255 ? 255 : cb;
            colorOut[p + 3] = 255;
          }
        }

        if (
          !prevIndicesRef.current ||
          prevIndicesRef.current.length !== cellCount
        ) {
          prevIndicesRef.current = new Uint8Array(cellCount);
        }
        prevIndicesRef.current.set(indicesBuf);
        if (colorOut && prevColorData) {
          prevColorData.set(colorOut);
        }
        activeIndices = indicesBuf;
      }

      if (introStartRef.current === null) {
        introStartRef.current = nowMs;
      }
      const revealProgress =
        cfg.introSeconds <= 0
          ? 1
          : Math.min(
              1,
              Math.max(0, (nowMs - introStartRef.current) / (cfg.introSeconds * 1000))
            );

      const gridPixelW = cols * cw;
      const gridPixelH = rows * ch;
      const targetBitmapW = Math.round(gridPixelW * dpr);
      const targetBitmapH = Math.round(gridPixelH * dpr);
      if (canvas.width !== targetBitmapW || canvas.height !== targetBitmapH) {
        canvas.width = targetBitmapW;
        canvas.height = targetBitmapH;
      }
      if (
        maskCanvas.width !== targetBitmapW ||
        maskCanvas.height !== targetBitmapH
      ) {
        maskCanvas.width = targetBitmapW;
        maskCanvas.height = targetBitmapH;
      }

      const fitScale = Math.min(boxW / gridPixelW, boxH / gridPixelH);
      const cssW = Math.max(1, Math.floor(gridPixelW * fitScale));
      const cssH = Math.max(1, Math.floor(gridPixelH * fitScale));
      canvas.style.width = `${cssW}px`;
      canvas.style.height = `${cssH}px`;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = cfg.bg;
      ctx.fillRect(0, 0, gridPixelW, gridPixelH);

      const thresholds = thresholdsRef.current;
      if (thresholds) {
        if (cfg.color && colorImgData) {
          colorCtx.putImageData(colorImgData, 0, 0);
          maskCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
          maskCtx.globalCompositeOperation = "source-over";
          maskCtx.clearRect(0, 0, gridPixelW, gridPixelH);

          for (let r = 0; r < rows; r++) {
            const rowOff = r * cols;
            const dy = r * ch;
            for (let c = 0; c < cols; c++) {
              const idx = rowOff + c;
              if (revealProgress < 1 && thresholds[idx] > revealProgress) {
                continue;
              }
              const glyphIndex = activeIndices[idx];
              if (rampKey[glyphIndex] === " ") continue;
              maskCtx.drawImage(whiteSprites[glyphIndex], c * cw, dy, cw, ch);
            }
          }

          maskCtx.globalCompositeOperation = "source-in";
          maskCtx.imageSmoothingEnabled = false;
          maskCtx.drawImage(
            colorCanvas,
            0,
            0,
            cols,
            rows,
            0,
            0,
            gridPixelW,
            gridPixelH
          );
          maskCtx.globalCompositeOperation = "source-over";

          ctx.drawImage(
            maskCanvas,
            0,
            0,
            targetBitmapW,
            targetBitmapH,
            0,
            0,
            gridPixelW,
            gridPixelH
          );
        } else {
          for (let r = 0; r < rows; r++) {
            const rowOff = r * cols;
            const dy = r * ch;
            for (let c = 0; c < cols; c++) {
              const idx = rowOff + c;
              if (revealProgress < 1 && thresholds[idx] > revealProgress) {
                continue;
              }
              const glyphIndex = activeIndices[idx];
              if (rampKey[glyphIndex] === " ") continue;
              ctx.drawImage(inkSprites[glyphIndex], c * cw, dy, cw, ch);
            }
          }
        }
      }

      if (countFrame) {
        frameCountRef.current += 1;
      }
    };

    const scheduleNext = () => {
      if (disposed) return;
      if (typeof video.requestVideoFrameCallback === "function") {
        rvfcId = video.requestVideoFrameCallback((now) => {
          renderFrame(now, true);
          scheduleNext();
        });
      } else {
        rafId = window.requestAnimationFrame((now) => {
          const timeChanged = video.currentTime !== lastVideoTimeRef.current;
          if (timeChanged) {
            lastVideoTimeRef.current = video.currentTime;
          }
          const inIntro =
            introStartRef.current === null ||
            now - introStartRef.current < settingsRef.current.introSeconds * 1000;
          if (timeChanged || inIntro) {
            renderFrame(now, timeChanged);
          }
          scheduleNext();
        });
      }
    };

    const handleFirstFrame = () => {
      setVideoState("ready");
      renderFrame(performance.now(), false);
    };

    video.addEventListener("loadeddata", handleFirstFrame);
    video.addEventListener("canplay", handleFirstFrame);
    scheduleNext();

    video.play().catch(() => {
      setIsPlaying(false);
    });

    return () => {
      disposed = true;
      video.removeEventListener("loadeddata", handleFirstFrame);
      video.removeEventListener("canplay", handleFirstFrame);
      if (
        rvfcId !== null &&
        typeof video.cancelVideoFrameCallback === "function"
      ) {
        video.cancelVideoFrameCallback(rvfcId);
      }
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [activeSrc]);

  const handleReplayIntro = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    introStartRef.current = performance.now();
    video.currentTime = 0;
    video
      .play()
      .then(() => setIsPlaying(true))
      .catch(() => setIsPlaying(false));
  }, []);

  const handleTogglePlay = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      video
        .play()
        .then(() => setIsPlaying(true))
        .catch(() => setIsPlaying(false));
    } else {
      video.pause();
      setIsPlaying(false);
    }
  }, []);

  const handleToggleSound = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    const nextMuted = !video.muted;
    video.muted = nextMuted;
    setIsMuted(nextMuted);
  }, []);

  const handleToggleColor = useCallback(() => {
    setColorOverride((prev) => !(prev ?? defaultColor));
  }, [defaultColor]);

  const handleCycleRotate = useCallback(() => {
    setRotateOverride((prev) => {
      const current = prev ?? defaultRotate;
      return ((current + 90) % 360) as VideoRotation;
    });
  }, [defaultRotate]);

  const loadVideoFile = useCallback((file: File | undefined) => {
    if (!file) return;
    if (objectUrlRef.current) {
      URL.revokeObjectURL(objectUrlRef.current);
    }
    const nextUrl = URL.createObjectURL(file);
    objectUrlRef.current = nextUrl;
    setVideoState("loading");
    setCustomSrc({ url: nextUrl, name: file.name });
  }, []);

  const handleFileChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      loadVideoFile(e.target.files?.[0]);
      e.target.value = "";
    },
    [loadVideoFile]
  );

  const handleDrop = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      setIsDragging(false);
      const file = e.dataTransfer.files?.[0];
      if (file && (file.type.startsWith("video/") || /\.(mp4|webm|mov|m4v|mkv|ogg|avi)$/i.test(file.name))) {
        loadVideoFile(file);
      }
    },
    [loadVideoFile]
  );

  const handleRetry = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    setVideoState("loading");
    video.load();
    video
      .play()
      .then(() => setIsPlaying(true))
      .catch(() => setIsPlaying(false));
  }, []);

  const handleCopyProps = useCallback(() => {
    const snippet = [
      `<AsciiRenderer`,
      `  src="${src}"`,
      `  cols={${activeCols}}`,
      `  fontSize={${fontSize}}`,
      `  ramp="${ramp}"`,
      `  bg="${bg}"`,
      `  ink="${ink}"`,
      `  introSeconds={${introSeconds.toFixed(1)}}`,
      `  fit="${activeFit}"`,
      `  cropY={${activeCropY}}`,
      `  gamma={${activeGamma}}`,
      `  contrastLowPct={${activeLowPct}}`,
      `  contrastHighPct={${activeHighPct}}`,
      `  sharpen={${activeSharpen}}`,
      `  color={${activeColor}}`,
      activeRotate !== 0 ? `  rotate={${activeRotate}}` : null,
      activeInvert ? `  invert` : null,
      `/>`,
    ]
      .filter(Boolean)
      .join("\n");

    navigator.clipboard?.writeText(snippet).then(() => {
      setCopiedProps(true);
      window.setTimeout(() => setCopiedProps(false), 1800);
    });
  }, [
    src,
    activeCols,
    fontSize,
    ramp,
    bg,
    ink,
    introSeconds,
    activeFit,
    activeCropY,
    activeGamma,
    activeLowPct,
    activeHighPct,
    activeSharpen,
    activeColor,
    activeRotate,
    activeInvert,
  ]);

  return (
    <div
      ref={containerRef}
      style={{ backgroundColor: bg }}
      onDragOver={(e) => {
        e.preventDefault();
        setIsDragging(true);
      }}
      onDragLeave={() => setIsDragging(false)}
      onDrop={handleDrop}
      className="group relative flex h-full w-full items-center justify-center overflow-hidden select-none"
    >
      <input
        ref={fileInputRef}
        type="file"
        accept="video/*"
        onChange={handleFileChange}
        className="hidden"
      />

      {/* Hidden offscreen video keeps hardware decoding active without display:none stalls */}
      <video
        ref={videoRef}
        src={activeSrc}
        autoPlay
        loop
        muted
        playsInline
        preload="auto"
        onPlay={() => setIsPlaying(true)}
        onPause={() => setIsPlaying(false)}
        onError={() => setVideoState("error")}
        className="pointer-events-none absolute h-px w-px opacity-0"
      />

      <canvas
        ref={canvasRef}
        aria-label="Live ASCII video player"
        className="block"
      />

      {videoState === "loading" && (
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 font-mono text-xs text-[#f0dccd]/70">
          <span className="inline-block h-2 w-2 animate-ping rounded-full bg-[#f0dccd]/80" />
          <span>Decoding live video stream…</span>
        </div>
      )}

      {videoState === "error" && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-[#050514]/95 px-6 text-center font-mono text-xs text-[#f0dccd]">
          <p className="text-sm font-medium">Unable to load {activeLabel}</p>
          <p className="text-[#f0dccd]/65">
            Verify the video format is supported by your browser or choose another file.
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleRetry}
              className="rounded border border-[#f0dccd]/30 bg-[#f0dccd]/10 px-3 py-1.5 text-xs transition hover:bg-[#f0dccd]/20"
            >
              Retry stream
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="rounded border border-white/20 bg-white/10 px-3 py-1.5 text-xs transition hover:bg-white/20"
            >
              Choose video
            </button>
          </div>
        </div>
      )}

      {isDragging && (
        <div className="pointer-events-none absolute inset-3 z-30 flex items-center justify-center rounded-xl border-2 border-dashed border-[#f0dccd]/60 bg-[#050514]/80 font-mono text-xs text-[#f0dccd] backdrop-blur-xs">
          Drop any video file to play in ASCII
        </div>
      )}

      {/* Subtle top-right frosted controls */}
      <div className="absolute top-2.5 right-2.5 z-20 flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#050514]/65 p-1 opacity-75 backdrop-blur-md transition-opacity duration-200 focus-within:opacity-100 group-hover:opacity-100">
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          title="Open any video file"
          aria-label="Open any video file"
          className="flex h-7 w-7 items-center justify-center rounded-md text-[#f0dccd]/80 transition hover:bg-white/10 hover:text-[#f0dccd]"
        >
          <svg
            viewBox="0 0 16 16"
            className="h-3.5 w-3.5 fill-none stroke-current"
            strokeWidth="1.4"
          >
            <path d="M2.5 4.5a1 1 0 0 1 1-1h3l1.2 1.5h4.8a1 1 0 0 1 1 1v5.5a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-7Z" />
          </svg>
        </button>
        <button
          type="button"
          onClick={handleToggleColor}
          title={activeColor ? "Switch to Monochrome" : "Switch to Color ASCII"}
          aria-label={
            activeColor ? "Switch to Monochrome" : "Switch to Color ASCII"
          }
          className={`flex h-7 items-center gap-1 rounded-md px-2 font-mono text-[10px] font-medium transition ${
            activeColor
              ? "bg-gradient-to-r from-rose-400/25 via-amber-300/25 to-sky-400/25 text-[#f0dccd] ring-1 ring-white/20"
              : "text-[#f0dccd]/75 hover:bg-white/10 hover:text-[#f0dccd]"
          }`}
        >
          <span
            className={`h-2 w-2 rounded-full ${
              activeColor
                ? "bg-gradient-to-tr from-rose-400 via-amber-300 to-cyan-400"
                : "bg-[#f0dccd]/60"
            }`}
          />
          <span>{activeColor ? "RGB" : "MONO"}</span>
        </button>

        <button
          type="button"
          onClick={handleCycleRotate}
          title={`Rotate video (${activeRotate}°)`}
          aria-label={`Rotate video (${activeRotate} degrees)`}
          className="flex h-7 w-7 items-center justify-center rounded-md text-[#f0dccd]/80 transition hover:bg-white/10 hover:text-[#f0dccd]"
        >
          <svg
            viewBox="0 0 16 16"
            className="h-3.5 w-3.5 fill-none stroke-current"
            strokeWidth="1.4"
          >
            <path d="M13 8a5 5 0 1 1-1.46-3.54" />
            <path d="M13 2.5v2.75h-2.75" />
          </svg>
        </button>

        <button
          type="button"
          onClick={handleReplayIntro}
          title="Replay Intro"
          aria-label="Replay Intro"
          className="flex h-7 w-7 items-center justify-center rounded-md text-[#f0dccd]/80 transition hover:bg-white/10 hover:text-[#f0dccd]"
        >
          <svg
            viewBox="0 0 16 16"
            className="h-3.5 w-3.5 fill-none stroke-current"
            strokeWidth="1.5"
          >
            <path d="M2.75 7.5a5.25 5.25 0 1 1 1.54 3.71" />
            <path d="M2.75 3.75v3.75h3.75" />
          </svg>
        </button>

        <button
          type="button"
          onClick={handleTogglePlay}
          title={isPlaying ? "Pause" : "Play"}
          aria-label={isPlaying ? "Pause" : "Play"}
          className="flex h-7 w-7 items-center justify-center rounded-md text-[#f0dccd]/80 transition hover:bg-white/10 hover:text-[#f0dccd]"
        >
          {isPlaying ? (
            <svg viewBox="0 0 16 16" className="h-3.5 w-3.5 fill-current">
              <rect x="4" y="3.2" width="2.6" height="9.6" rx="0.6" />
              <rect x="9.4" y="3.2" width="2.6" height="9.6" rx="0.6" />
            </svg>
          ) : (
            <svg viewBox="0 0 16 16" className="h-3.5 w-3.5 fill-current">
              <path d="M4.5 3.2 12.6 8l-8.1 4.8V3.2Z" />
            </svg>
          )}
        </button>

        <button
          type="button"
          onClick={handleToggleSound}
          title={isMuted ? "Sound On" : "Sound Off"}
          aria-label={isMuted ? "Sound On" : "Sound Off"}
          className="flex h-7 w-7 items-center justify-center rounded-md text-[#f0dccd]/80 transition hover:bg-white/10 hover:text-[#f0dccd]"
        >
          {isMuted ? (
            <svg
              viewBox="0 0 16 16"
              className="h-3.5 w-3.5 fill-none stroke-current"
              strokeWidth="1.4"
            >
              <path d="M2.5 6.3h2.3l3-2.6v8.6l-3-2.6H2.5V6.3Z" />
              <path d="m10.8 6 2.8 4m0-4-2.8 4" />
            </svg>
          ) : (
            <svg
              viewBox="0 0 16 16"
              className="h-3.5 w-3.5 fill-none stroke-current"
              strokeWidth="1.4"
            >
              <path d="M2.5 6.3h2.3l3-2.6v8.6l-3-2.6H2.5V6.3Z" />
              <path d="M10.4 5.5a3.5 3.5 0 0 1 0 5" />
              <path d="M12.2 3.8a5.9 5.9 0 0 1 0 8.4" />
            </svg>
          )}
        </button>
      </div>

      {/* Bottom-left subtle status pill */}
      {showStatus && (
        <div className="pointer-events-none absolute bottom-2.5 left-2.5 z-10 flex max-w-[calc(100%-1.25rem)] items-center gap-1.5 truncate rounded-md border border-white/10 bg-[#050514]/80 px-2.5 py-1 font-mono text-[10px] tracking-tight text-[#f0dccd]/85 backdrop-blur-md">
          <span
            className={`h-1.5 w-1.5 shrink-0 rounded-full ${
              isPlaying ? "bg-emerald-400" : "bg-amber-400"
            }`}
          />
          <span className="truncate">
            ASCII PLAYER: {activeLabel} | {activeCols} cols | {fps} fps
          </span>
        </div>
      )}

      {/* Zero-clutter floating tuning panel (?tune=1 only) */}
      {isTuneMode && (
        <div className="absolute top-12 right-2.5 z-30 w-56 rounded-lg border border-white/15 bg-[#0c0e22]/92 p-2.5 font-mono text-[10px] text-[#f0dccd] shadow-xl backdrop-blur-md">
          <div className="mb-1.5 flex items-center justify-between">
            <span className="font-semibold tracking-wider text-[#f0dccd]/90 uppercase">
              ASCII Tuner
            </span>
            <button
              type="button"
              onClick={() => setTuneOpen((prev) => !prev)}
              className="rounded border border-white/15 px-1.5 py-0.5 text-[9px] hover:bg-white/10"
            >
              {tuneOpen ? "Hide" : "Show"}
            </button>
          </div>

          {tuneOpen && (
            <div className="space-y-1.5">
              <label className="flex items-center justify-between gap-2">
                <span>cols ({activeCols})</span>
                <input
                  type="range"
                  min={80}
                  max={160}
                  step={2}
                  value={activeCols}
                  onChange={(e) => setTuneCols(Number(e.target.value))}
                  className="w-24 accent-[#f0dccd]"
                />
              </label>

              <label className="flex items-center justify-between gap-2">
                <span>gamma ({activeGamma.toFixed(2)})</span>
                <input
                  type="range"
                  min={0.6}
                  max={1.6}
                  step={0.05}
                  value={activeGamma}
                  onChange={(e) => setTuneGamma(Number(e.target.value))}
                  className="w-24 accent-[#f0dccd]"
                />
              </label>

              <label className="flex items-center justify-between gap-2">
                <span>sharpen ({activeSharpen.toFixed(2)})</span>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={activeSharpen}
                  onChange={(e) => setTuneSharpen(Number(e.target.value))}
                  className="w-24 accent-[#f0dccd]"
                />
              </label>

              <label className="flex items-center justify-between gap-2">
                <span>lowPct ({activeLowPct}%)</span>
                <input
                  type="range"
                  min={0}
                  max={25}
                  step={1}
                  value={activeLowPct}
                  onChange={(e) => setTuneLowPct(Number(e.target.value))}
                  className="w-24 accent-[#f0dccd]"
                />
              </label>

              <label className="flex items-center justify-between gap-2">
                <span>highPct ({activeHighPct}%)</span>
                <input
                  type="range"
                  min={75}
                  max={100}
                  step={1}
                  value={activeHighPct}
                  onChange={(e) => setTuneHighPct(Number(e.target.value))}
                  className="w-24 accent-[#f0dccd]"
                />
              </label>

              <label className="flex items-center justify-between gap-2">
                <span>cropY ({activeCropY.toFixed(2)})</span>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={activeCropY}
                  onChange={(e) => setTuneCropY(Number(e.target.value))}
                  className="w-24 accent-[#f0dccd]"
                />
              </label>

              <div className="flex flex-wrap items-center justify-between gap-1.5 pt-0.5">
                <button
                  type="button"
                  onClick={() =>
                    setTuneFit(activeFit === "cover" ? "contain" : "cover")
                  }
                  className="rounded border border-white/15 bg-white/5 px-2 py-0.5 hover:bg-white/15"
                >
                  fit: {activeFit}
                </button>
                <button
                  type="button"
                  onClick={() => setTuneInvert(!activeInvert)}
                  className="rounded border border-white/15 bg-white/5 px-2 py-0.5 hover:bg-white/15"
                >
                  invert: {activeInvert ? "on" : "off"}
                </button>
                <button
                  type="button"
                  onClick={handleToggleColor}
                  className="rounded border border-white/15 bg-white/5 px-2 py-0.5 hover:bg-white/15"
                >
                  color: {activeColor ? "on" : "off"}
                </button>
                <button
                  type="button"
                  onClick={handleCycleRotate}
                  className="rounded border border-white/15 bg-white/5 px-2 py-0.5 hover:bg-white/15"
                >
                  rot: {activeRotate}°
                </button>
              </div>

              <button
                type="button"
                onClick={handleCopyProps}
                className="mt-1 w-full rounded border border-[#f0dccd]/30 bg-[#f0dccd]/15 py-1 text-center font-medium hover:bg-[#f0dccd]/25"
              >
                {copiedProps ? "Copied Props!" : "Copy Props"}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

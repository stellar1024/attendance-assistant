/**
 * 本地 OCR：加载随项目分发的 Tesseract.js（WASM + 语言包），所有识别都在浏览器完成
 */
let scriptPromise = null;
let workerPromise = null;
let activeProgress = null;

function baseUrl() {
  return new URL('../vendor/tesseract/', import.meta.url).href;
}

function loadScript() {
  if (globalThis.Tesseract) return Promise.resolve(globalThis.Tesseract);
  if (scriptPromise) return scriptPromise;
  scriptPromise = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = new URL('../vendor/tesseract/tesseract.min.js', import.meta.url).href;
    s.async = true;
    s.onload = () => globalThis.Tesseract ? resolve(globalThis.Tesseract) : reject(new Error('Tesseract missing'));
    s.onerror = () => reject(new Error('Failed to load Tesseract.js'));
    document.head.appendChild(s);
  }).catch((err) => {
    scriptPromise = null;
    throw err;
  });
  return scriptPromise;
}

export function ocrAvailable() {
  return typeof Worker !== 'undefined' && typeof WebAssembly !== 'undefined';
}

async function getWorker() {
  if (workerPromise) return workerPromise;
  workerPromise = (async () => {
    const Tesseract = await loadScript();
    const base = baseUrl();
    const worker = await Tesseract.createWorker(['chi_sim', 'eng'], 1, {
      workerPath: `${base}worker.min.js`,
      corePath: base,
      langPath: `${base}lang`,
      workerBlobURL: true,
      logger: (m) => { try { activeProgress?.(m); } catch { /* ignore */ } },
      errorHandler: (e) => console.warn('[ocr]', e),
    });
    try {
      await worker.setParameters({
        tessedit_pageseg_mode: '6',
        preserve_interword_spaces: '1',
      });
    } catch { /* parameters are best-effort */ }
    return worker;
  })().catch((err) => {
    workerPromise = null;
    throw err;
  });
  return workerPromise;
}

/**
 * 预处理截图：按尺寸缩放、灰度、自动反色（深色模式截图）、增强对比度
 * @param {Blob|File} file
 * @param {(status:string, progress:number)=>void} onProgress
 * @returns {Promise<HTMLCanvasElement>}
 */
export async function preprocessImage(file, onProgress) {
  onProgress?.('decode', 0.05);
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    bitmap = await new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('decode failed')); };
      img.src = url;
    });
  }
  const srcW = bitmap.width || bitmap.naturalWidth;
  const srcH = bitmap.height || bitmap.naturalHeight;
  if (!srcW || !srcH) throw new Error('empty image');
  const maxSide = 2200;
  const minWidth = 1000;
  let scale = 1;
  if (Math.max(srcW, srcH) > maxSide) scale = maxSide / Math.max(srcW, srcH);
  else if (srcW < minWidth) scale = Math.min(2.5, minWidth / srcW);
  const w = Math.max(1, Math.round(srcW * scale));
  const h = Math.max(1, Math.round(srcH * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, w, h);
  try { bitmap.close?.(); } catch { /* ignore */ }
  onProgress?.('enhance', 0.35);
  const imageData = ctx.getImageData(0, 0, w, h);
  const d = imageData.data;
  // 估计平均亮度，判断是否为深色底截图
  let sum = 0;
  const step = Math.max(4, Math.floor(d.length / 4 / 4000) * 4);
  let count = 0;
  for (let i = 0; i < d.length; i += step) {
    sum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    count += 1;
  }
  const avg = count ? sum / count : 255;
  const invert = avg < 105;
  const contrast = 1.28;
  for (let i = 0; i < d.length; i += 4) {
    let g = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    if (invert) g = 255 - g;
    g = (g - 128) * contrast + 128;
    g = g < 0 ? 0 : g > 255 ? 255 : g;
    d[i] = d[i + 1] = d[i + 2] = g;
    d[i + 3] = 255;
  }
  ctx.putImageData(imageData, 0, 0);
  onProgress?.('enhance', 0.55);
  return canvas;
}

/**
 * 识别单张图片
 * @param {Blob|File} file
 * @param {(status:string, progress:number)=>void} onProgress
 * @returns {Promise<{text:string, confidence:number, canvas:HTMLCanvasElement}>}
 */
export async function recognizeImage(file, onProgress) {
  if (!ocrAvailable()) throw new Error('OCR is not supported in this browser');
  onProgress?.('engine', 0.02);
  const worker = await getWorker();
  onProgress?.('preprocess', 0.08);
  activeProgress = (m) => {
    // Tesseract 的进度按阶段推进，这里映射到整体 0.1–1.0
    if (m.status === 'recognizing text') onProgress?.('recognize', 0.15 + (m.progress || 0) * 0.85);
    else if (m.status === 'loading language traineddata') onProgress?.('engine', 0.02 + (m.progress || 0) * 0.05);
    else onProgress?.(m.status || 'recognize', 0.1);
  };
  try {
    const canvas = await preprocessImage(file, (st, p) => onProgress?.(st, 0.05 + p * 0.08));
    onProgress?.('recognize', 0.15);
    const { data } = await worker.recognize(canvas);
    onProgress?.('recognize', 1);
    return {
      text: String(data?.text || ''),
      confidence: Number(data?.confidence) || 0,
      canvas,
    };
  } finally {
    activeProgress = null;
  }
}

/** 仅供测试或内存清理使用 */
export async function disposeOcrWorker() {
  if (!workerPromise) return;
  try {
    const worker = await workerPromise;
    await worker.terminate();
  } catch { /* ignore */ }
  workerPromise = null;
}

/**
 * 菜品图片的客户端预处理。
 *
 * - 仅接受 JPG/JPEG、PNG、WebP；
 * - 原图最大 8 MB；解码后最长边压到 1600px；
 * - 最终 data URL 解码后必须不超过 2.5 MB（与后端上限一致）；
 * - 不依赖任何第三方库，全部用浏览器 Canvas API。
 */

export type PreparedImage = string;

export const IMAGE_ACCEPT = 'image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp';
export const IMAGE_MAX_SOURCE_BYTES = 8 * 1024 * 1024;
export const IMAGE_MAX_DECODED_BYTES = Math.floor(2.5 * 1024 * 1024);
export const IMAGE_MAX_EDGE = 1600;
export const IMAGE_MAX_SOURCE_EDGE = 10000;
export const IMAGE_MAX_SOURCE_PIXELS = 80_000_000;

type ImageMime = 'image/jpeg' | 'image/png' | 'image/webp';

const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp'
]);
const ALLOWED_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp']);
const ALLOWED_DATA_URL = /^data:image\/(?:jpeg|png|webp);base64,/i;

export class ImagePrepareError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ImagePrepareError';
  }
}

interface LoadedSource {
  source: CanvasImageSource;
  width: number;
  height: number;
  release: () => void;
}

function extensionOf(filename: string): string {
  const dot = filename.lastIndexOf('.');
  if (dot < 0) return '';
  return filename.slice(dot + 1).toLowerCase();
}

function detectInputMime(file: File): ImageMime | null {
  const type = (file.type || '').toLowerCase();
  if (type === 'image/jpeg' || type === 'image/jpg') return 'image/jpeg';
  if (type === 'image/png') return 'image/png';
  if (type === 'image/webp') return 'image/webp';
  if (type) return null;

  const extension = extensionOf(file.name);
  if (extension === 'jpg' || extension === 'jpeg') return 'image/jpeg';
  if (extension === 'png') return 'image/png';
  if (extension === 'webp') return 'image/webp';
  return null;
}

function validateFile(file: File): ImageMime {
  const type = (file.type || '').toLowerCase();
  if (type) {
    if (!ALLOWED_MIME_TYPES.has(type)) {
      throw new ImagePrepareError('只支持 JPG、PNG 或 WebP 图片，请重新选择。');
    }
  } else if (!ALLOWED_EXTENSIONS.has(extensionOf(file.name))) {
    throw new ImagePrepareError('只支持 JPG、PNG 或 WebP 图片，请重新选择。');
  }

  if (file.size > IMAGE_MAX_SOURCE_BYTES) {
    throw new ImagePrepareError('原图不能超过 8MB，请压缩或换一张图片后再试。');
  }

  const mime = detectInputMime(file);
  if (!mime) {
    throw new ImagePrepareError('只支持 JPG、PNG 或 WebP 图片，请重新选择。');
  }
  return mime;
}

async function loadSource(file: File): Promise<LoadedSource> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        release: () => bitmap.close()
      };
    } catch {
      // 某些浏览器对个别图片解码失败，再尝试 <img> 路径。
    }
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(new Error('decode failed'));
      element.src = objectUrl;
    });
    return {
      source: image,
      width: image.naturalWidth,
      height: image.naturalHeight,
      release: () => URL.revokeObjectURL(objectUrl)
    };
  } catch {
    URL.revokeObjectURL(objectUrl);
    throw new ImagePrepareError('图片读取失败，请换一张图片再试。');
  }
}

function fitWithin(
  width: number,
  height: number,
  maxEdge: number
): { width: number; height: number } {
  const ratio = Math.min(1, maxEdge / width, maxEdge / height);
  return {
    width: Math.max(1, Math.round(width * ratio)),
    height: Math.max(1, Math.round(height * ratio))
  };
}

function renderCandidate(
  source: CanvasImageSource,
  width: number,
  height: number,
  mime: ImageMime,
  quality: number | undefined
): string {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) {
    throw new ImagePrepareError('当前浏览器无法处理图片，请换一个浏览器再试。');
  }

  try {
    // JPEG 不支持透明，导出前先铺白底，避免透明区域变黑。
    if (mime === 'image/jpeg') {
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, width, height);
    }
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
    context.drawImage(source, 0, 0, width, height);
    return canvas.toDataURL(mime, quality);
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

function decodedDataUrlBytes(dataUrl: string): number {
  const comma = dataUrl.indexOf(',');
  if (comma < 0) return 0;
  const base64 = dataUrl.slice(comma + 1);
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((base64.length * 3) / 4) - padding);
}

interface Candidate {
  mime: ImageMime;
  quality?: number;
}

function buildCandidates(inputMime: ImageMime): Candidate[] {
  const candidates: Candidate[] = [];
  if (inputMime === 'image/png') {
    candidates.push({ mime: 'image/png' });
  } else if (inputMime === 'image/webp') {
    candidates.push(
      { mime: 'image/webp', quality: 0.86 },
      { mime: 'image/webp', quality: 0.74 },
      { mime: 'image/webp', quality: 0.62 }
    );
  } else {
    candidates.push(
      { mime: 'image/jpeg', quality: 0.86 },
      { mime: 'image/jpeg', quality: 0.74 },
      { mime: 'image/jpeg', quality: 0.62 }
    );
  }

  // PNG/WebP 压不下来，或浏览器不支持对应编码时，统一退回 JPEG。
  candidates.push(
    { mime: 'image/jpeg', quality: 0.8 },
    { mime: 'image/jpeg', quality: 0.65 },
    { mime: 'image/jpeg', quality: 0.5 },
    { mime: 'image/jpeg', quality: 0.38 }
  );
  return candidates;
}

/**
 * 把用户选择的图片压缩为可提交给 PUT/POST 菜品接口的 data URL。
 * 失败时抛出 ImagePrepareError，message 可以直接展示。
 */
export async function prepareDishImage(file: File): Promise<PreparedImage> {
  const inputMime = validateFile(file);
  let loaded: LoadedSource | null = null;

  try {
    loaded = await loadSource(file);
    const { width, height } = loaded;

    if (!width || !height) {
      throw new ImagePrepareError('图片尺寸不正确，请换一张图片再试。');
    }
    if (
      Math.max(width, height) > IMAGE_MAX_SOURCE_EDGE ||
      width * height > IMAGE_MAX_SOURCE_PIXELS
    ) {
      throw new ImagePrepareError('图片尺寸太大，请换一张尺寸小一些的图片。');
    }

    const target = fitWithin(width, height, IMAGE_MAX_EDGE);
    for (const candidate of buildCandidates(inputMime)) {
      const dataUrl = renderCandidate(
        loaded.source,
        target.width,
        target.height,
        candidate.mime,
        candidate.quality
      );
      if (!ALLOWED_DATA_URL.test(dataUrl)) continue;
      if (decodedDataUrlBytes(dataUrl) <= IMAGE_MAX_DECODED_BYTES) {
        return dataUrl;
      }
    }

    throw new ImagePrepareError('图片压缩后仍然超过 2.5MB，请换一张更小的图片再试。');
  } finally {
    loaded?.release();
  }
}

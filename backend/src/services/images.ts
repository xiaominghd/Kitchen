import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Pool } from 'pg';
import { httpError } from '../errors';
import type { Logger } from '../logger';

export const MAX_IMAGE_BYTES = Math.floor(2.5 * 1024 * 1024);
export const DISH_IMAGE_URL_PREFIX = '/uploads/dishes/';

export type ImageExtension = 'jpg' | 'png' | 'webp';
export type ImageMime = 'image/jpeg' | 'image/png' | 'image/webp';

export interface ParsedImage {
  buffer: Buffer;
  extension: ImageExtension;
  mime: ImageMime;
}

const DATA_URL_PATTERN = /^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/i;
const IMAGE_FILE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*\.(?:jpg|jpeg|png|webp)$/i;

const MIME_BY_EXTENSION: Record<string, ImageMime> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp'
};

function canonicalBase64(value: string): string {
  return Buffer.from(value, 'base64').toString('base64');
}

export function detectImageType(buffer: Buffer): { extension: ImageExtension; mime: ImageMime } | null {
  if (
    buffer.length >= 3 &&
    buffer[0] === 0xff &&
    buffer[1] === 0xd8 &&
    buffer[2] === 0xff
  ) {
    return { extension: 'jpg', mime: 'image/jpeg' };
  }

  const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (buffer.length >= pngSignature.length && buffer.subarray(0, pngSignature.length).equals(pngSignature)) {
    return { extension: 'png', mime: 'image/png' };
  }

  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { extension: 'webp', mime: 'image/webp' };
  }

  return null;
}

/**
 * 只接受服务器端解析得到的 data URL，并根据真实字节判断格式。
 * 不读取、不信任客户端声明的扩展名或 MIME。
 */
export function parseImageDataUrl(value: unknown): ParsedImage {
  if (typeof value !== 'string') {
    throw httpError(400, '图片数据格式不正确。', 'BAD_IMAGE_DATA');
  }

  const match = DATA_URL_PATTERN.exec(value.trim());
  if (!match) {
    throw httpError(400, '图片数据格式不正确，只支持 JPEG、PNG、WebP。', 'BAD_IMAGE_DATA');
  }

  const declared = match[1].toLowerCase();
  const base64 = match[2];
  if (base64.length === 0 || base64.length % 4 !== 0) {
    throw httpError(400, '图片数据不是有效的 Base64。', 'BAD_IMAGE_DATA');
  }

  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  const decodedLength = (base64.length / 4) * 3 - padding;
  if (decodedLength > MAX_IMAGE_BYTES) {
    throw httpError(413, '图片不能超过 2.5 MB。', 'IMAGE_TOO_LARGE');
  }

  const buffer = Buffer.from(base64, 'base64');
  if (buffer.length === 0 || buffer.length > MAX_IMAGE_BYTES) {
    throw httpError(413, '图片不能超过 2.5 MB。', 'IMAGE_TOO_LARGE');
  }
  if (canonicalBase64(base64) !== base64) {
    throw httpError(400, '图片数据不是有效的 Base64。', 'BAD_IMAGE_DATA');
  }

  const detected = detectImageType(buffer);
  if (!detected) {
    throw httpError(400, '只支持 JPEG、PNG、WebP 图片。', 'IMAGE_UNSUPPORTED');
  }

  const declaredMime =
    declared === 'jpg' || declared === 'jpeg'
      ? 'image/jpeg'
      : declared === 'png'
        ? 'image/png'
        : 'image/webp';
  if (declaredMime !== detected.mime) {
    throw httpError(400, '图片内容与声明的格式不一致。', 'IMAGE_TYPE_MISMATCH');
  }

  return { buffer, extension: detected.extension, mime: detected.mime };
}

export function buildDishImageUrl(filename: string): string {
  return `${DISH_IMAGE_URL_PREFIX}${filename}`;
}

export function dishImageFilenameFromUrl(imageUrl: string): string | null {
  if (typeof imageUrl !== 'string' || !imageUrl.startsWith(DISH_IMAGE_URL_PREFIX)) return null;
  const filename = imageUrl.slice(DISH_IMAGE_URL_PREFIX.length);
  if (filename !== path.basename(filename)) return null;
  if (!IMAGE_FILE_PATTERN.test(filename)) return null;
  return filename;
}

export function isValidDishImageFilename(filename: string): boolean {
  return filename === path.basename(filename) && IMAGE_FILE_PATTERN.test(filename);
}

export function imageFilePath(uploadDir: string, imageUrl: string): string | null {
  const filename = dishImageFilenameFromUrl(imageUrl);
  if (!filename) return null;
  return path.resolve(uploadDir, 'dishes', filename);
}

export function imageFilenamePath(uploadDir: string, filename: string): string | null {
  if (!isValidDishImageFilename(filename)) return null;
  return path.resolve(uploadDir, 'dishes', filename);
}

export function contentTypeForImageFilename(filename: string): ImageMime | null {
  return MIME_BY_EXTENSION[path.extname(filename).toLowerCase()] ?? null;
}

export async function ensureUploadDirs(uploadDir: string): Promise<void> {
  await fs.promises.mkdir(path.join(uploadDir, 'dishes'), { recursive: true });
  await fs.promises.mkdir(path.join(uploadDir, 'orders'), { recursive: true });
}

export async function saveDishImage(uploadDir: string, image: ParsedImage): Promise<string> {
  await ensureUploadDirs(uploadDir);
  const filename = `img_${crypto.randomUUID()}.${image.extension}`;
  const filePath = path.resolve(uploadDir, 'dishes', filename);
  await fs.promises.writeFile(filePath, image.buffer, { flag: 'wx' });
  return buildDishImageUrl(filename);
}

export function isValidOrderPhotoFilename(filename: string): boolean {
  return filename === path.basename(filename) && IMAGE_FILE_PATTERN.test(filename);
}

export function orderPhotoFilePath(uploadDir: string, filename: string): string | null {
  if (!isValidOrderPhotoFilename(filename)) return null;
  return path.resolve(uploadDir, 'orders', filename);
}

export async function saveOrderPhoto(uploadDir: string, image: ParsedImage): Promise<string> {
  await ensureUploadDirs(uploadDir);
  const filename = `photo_${crypto.randomUUID()}.${image.extension}`;
  const filePath = path.resolve(uploadDir, 'orders', filename);
  await fs.promises.writeFile(filePath, image.buffer, { flag: 'wx' });
  return filename;
}

export async function readOrderPhotoFile(
  uploadDir: string,
  filename: string
): Promise<DishImageFile | null> {
  if (!isValidOrderPhotoFilename(filename)) return null;

  const ordersDir = path.resolve(uploadDir, 'orders');
  const candidate = path.resolve(ordersDir, filename);
  if (path.dirname(candidate) !== ordersDir) return null;

  try {
    const realCandidate = await fs.promises.realpath(candidate);
    const realOrdersDir = await fs.promises.realpath(ordersDir);
    const relative = path.relative(realOrdersDir, realCandidate);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return null;
    if (relative.includes(path.sep) || relative.includes('/') || relative.includes('\\')) return null;

    const stat = await fs.promises.stat(realCandidate);
    if (!stat.isFile()) return null;
    const mime = contentTypeForImageFilename(filename);
    if (!mime) return null;
    const buffer = await fs.promises.readFile(realCandidate);
    return { buffer, mime };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

export async function removeOrderPhotoFileBestEffort(
  uploadDir: string,
  filename: string,
  logger: Logger,
  context: string
): Promise<void> {
  const filePath = orderPhotoFilePath(uploadDir, filename);
  if (!filePath) {
    logger.warn(`[图片] ${context}跳过无法识别的用餐照片路径。`);
    return;
  }
  await removeFileBestEffort(filePath, logger, context);
}

export async function removeFileBestEffort(filePath: string, logger: Logger, context: string): Promise<void> {
  try {
    await fs.promises.unlink(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      logger.error(`[图片] ${context}清理失败（文件仍可能残留，但不影响菜单数据）。`);
    }
  }
}

export async function removeImageUrlBestEffort(
  uploadDir: string,
  imageUrl: string,
  logger: Logger,
  context: string
): Promise<void> {
  const filePath = imageFilePath(uploadDir, imageUrl);
  if (!filePath) {
    logger.warn(`[图片] ${context}跳过无法识别的图片路径。`);
    return;
  }
  await removeFileBestEffort(filePath, logger, context);
}

export async function cleanupUnreferencedImage(
  pool: Pool,
  uploadDir: string,
  imageUrl: string | null,
  logger: Logger,
  context: string
): Promise<void> {
  if (!imageUrl) return;
  try {
    const result = await pool.query(
      'SELECT 1 FROM dishes WHERE image = $1 LIMIT 1',
      [imageUrl]
    );
    if ((result.rowCount ?? 0) > 0) return;
    await removeImageUrlBestEffort(uploadDir, imageUrl, logger, context);
  } catch {
    logger.error(`[图片] ${context}无法确认图片是否仍被引用，保留文件，菜单数据不受影响。`);
  }
}

export interface DishImageFile {
  buffer: Buffer;
  mime: ImageMime;
}

/**
 * 读取上传目录中的图片。realpath 检查用于额外防止符号链接逃逸；
 * 文件名格式限制由调用方负责拒绝目录列举和路径穿越。
 */
export async function readDishImageFile(uploadDir: string, filename: string): Promise<DishImageFile | null> {
  if (!isValidDishImageFilename(filename)) return null;

  const dishesDir = path.resolve(uploadDir, 'dishes');
  const candidate = path.resolve(dishesDir, filename);
  if (path.dirname(candidate) !== dishesDir) return null;

  try {
    const realCandidate = await fs.promises.realpath(candidate);
    const realDishesDir = await fs.promises.realpath(dishesDir);
    const relative = path.relative(realDishesDir, realCandidate);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return null;
    if (relative.includes(path.sep) || relative.includes('/') || relative.includes('\\')) return null;

    const stat = await fs.promises.stat(realCandidate);
    if (!stat.isFile()) return null;
    const mime = contentTypeForImageFilename(filename);
    if (!mime) return null;
    const buffer = await fs.promises.readFile(realCandidate);
    return { buffer, mime };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

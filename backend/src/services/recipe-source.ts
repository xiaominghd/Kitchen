import { lookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { TextDecoder } from 'node:util';
import zlib from 'node:zlib';
import { HttpError, httpError } from '../errors';
import { assertWellFormedText, sanitizeText } from '../validation';

const MAX_SOURCE_INPUT = 2000;
const MAX_USER_NOTE = 300;
const MAX_URL_LENGTH = 2048;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const MAX_DECOMPRESSED_BYTES = 8 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const FETCH_TIMEOUT_MS = 12000;
const MAX_SHARE_HINT = 1000;
const MAX_PAGE_TEXT = 10000;
const MAX_STRUCTURED_TEXT = 5000;
const MAX_META_DESCRIPTION = 1000;

type ResolvedAddress = { address: string; family: 4 | 6 };

export interface ParsedRecipeSource {
  url: string;
  shareHint: string;
  note: string;
}

export interface ExtractedRecipePage {
  title: string;
  description: string;
  structuredRecipe: string;
  bodyText: string;
}

export interface FetchedRecipePage extends ExtractedRecipePage {
  finalUrl: string;
  site: string;
  /** 页面正文太短或像是需要登录时的轻量提示；最终是否采用兜底由调用方决定。 */
  thinContent: boolean;
}

interface RawResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  buffer: Buffer;
}

// Node 的 BlockList 在用 IPv4 地址检查时，会把地址映射成 IPv6；
// 如果把 ::ffff:0:0/96 和 IPv4 网段放在同一个 BlockList 里，所有 IPv4 都会被判断成被屏蔽。
// 因此 IPv4 与 IPv6 各用一张表检查。
const blockedIPv4Addresses = new net.BlockList();
const blockedIPv6Addresses = new net.BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4]
] as const) {
  blockedIPv4Addresses.addSubnet(network, prefix, 'ipv4');
}
for (const [network, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['::ffff:0:0', 96],
  ['64:ff9b:1::', 48],
  ['100::', 64],
  ['2001::', 32],
  ['2001:10::', 28],
  ['2001:20::', 28],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8]
] as const) {
  blockedIPv6Addresses.addSubnet(network, prefix, 'ipv6');
}

const SITE_LABELS: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /(^|\.)(xiaohongshu\.com|xhslink\.com)$/i, label: '小红书' },
  { pattern: /(^|\.)(douyin\.com|iesdouyin\.com)$/i, label: '抖音' },
  { pattern: /(^|\.)xiachufang\.com$/i, label: '下厨房' },
  { pattern: /(^|\.)meishichina\.com$/i, label: '美食天下' },
  { pattern: /(^|\.)bilibili\.com$/i, label: '哔哩哔哩' },
  { pattern: /(^|\.)(weixin\.qq\.com|mp\.weixin\.qq\.com)$/i, label: '微信公众号' }
];

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  hellip: '…',
  mdash: '—',
  ndash: '–',
  middot: '·',
  ldquo: '“',
  rdquo: '”',
  lsquo: '‘',
  rsquo: '’'
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function stripTrailingPunctuation(value: string): string {
  return value.replace(/[.,;:!?)\]}>，。；：！？、）】》]+$/u, '');
}

function extractUrlCandidate(text: string): string | null {
  const withScheme = /https?:\/\/[^\s<>"'，。；！？、）】》]+/gi;
  for (const match of text.matchAll(withScheme)) {
    const candidate = stripTrailingPunctuation(match[0]);
    if (candidate) return candidate;
  }
  // 用户偶尔会漏掉 https://，这里只补最常见的 www. 开头链接。
  const withoutScheme = /(?:^|[\s(（【\[])(www\.[^\s<>"'，。；！？、）】》]+)/i;
  const match = text.match(withoutScheme);
  if (match?.[1]) return `https://${stripTrailingPunctuation(match[1])}`;
  return null;
}

function normalizeUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw httpError(400, '没有识别到有效的网页链接。', 'BAD_RECIPE_URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw httpError(400, '只支持 http 或 https 的网页链接。', 'BAD_RECIPE_URL');
  }
  if (url.username || url.password) {
    throw httpError(400, '链接里不能带用户名或密码。', 'BAD_RECIPE_URL');
  }
  if (url.port && url.port !== '80' && url.port !== '443') {
    throw httpError(400, '只支持读取 80 或 443 端口的网页。', 'BAD_RECIPE_URL');
  }
  if (!url.hostname) {
    throw httpError(400, '没有识别到有效的网页链接。', 'BAD_RECIPE_URL');
  }
  if (url.toString().length > MAX_URL_LENGTH) {
    throw httpError(400, '链接太长了。', 'BAD_RECIPE_URL');
  }
  return url.toString();
}

function stripUrlFromShareText(text: string): string {
  const withoutScheme = text.replace(/https?:\/\/[^\s<>"'，。；！？、）】》]+/gi, ' ');
  const withoutWww = withoutScheme.replace(
    /(?:^|[\s(（【\[])(www\.[^\s<>"'，。；！？、）】》]+)/gi,
    ' '
  );
  return withoutWww
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, MAX_SHARE_HINT);
}

export function parseRecipeSourceInput(input: unknown): ParsedRecipeSource {
  if (!isPlainObject(input)) {
    throw httpError(400, '请求格式不正确。', 'BAD_RECIPE_SOURCE');
  }
  if (typeof input.source !== 'string') {
    throw httpError(400, '请粘贴食谱链接或 App 里的分享文字。', 'BAD_RECIPE_SOURCE');
  }
  const source = input.source.trim();
  assertWellFormedText(source, '分享内容', 'BAD_RECIPE_SOURCE');
  if (!source) {
    throw httpError(400, '请粘贴食谱链接或 App 里的分享文字。', 'BAD_RECIPE_SOURCE');
  }
  if (source.length > MAX_SOURCE_INPUT) {
    throw httpError(400, `分享内容最多 ${MAX_SOURCE_INPUT} 个字。`, 'BAD_RECIPE_SOURCE');
  }

  const candidate = extractUrlCandidate(source);
  if (!candidate) {
    throw httpError(
      400,
      '没有找到网页链接。请把小红书或抖音里的分享内容整段粘贴过来。',
      'BAD_RECIPE_URL'
    );
  }

  let note = '';
  if (input.note !== undefined && input.note !== null) {
    if (typeof input.note !== 'string') {
      throw httpError(400, '补充说明格式不正确。', 'BAD_RECIPE_NOTE');
    }
    note = input.note.trim();
    assertWellFormedText(note, '补充说明', 'BAD_RECIPE_NOTE');
    if (note.length > MAX_USER_NOTE) {
      throw httpError(400, `补充说明最多 ${MAX_USER_NOTE} 个字。`, 'BAD_RECIPE_NOTE');
    }
  }

  return {
    url: normalizeUrl(candidate),
    shareHint: stripUrlFromShareText(source),
    note
  };
}

/** 从分享文字里找一个粗略标题，供页面读不到时给 AI 一个菜名线索。 */
export function shareTitleFromHint(shareHint: string): string {
  const bracket = shareHint.match(/【([^】]{2,120})】/);
  if (bracket?.[1]) return bracket[1].replace(/\s+/g, ' ').trim().slice(0, 200);
  const line = shareHint
    .split(/\r?\n/)
    .map((item) => item.replace(/\s+/g, ' ').trim())
    .find((item) => item.length >= 2);
  return (line ?? '').slice(0, 200);
}

export function isBlockedAddress(address: string): boolean {
  const family = net.isIP(address);
  if (family === 4) return blockedIPv4Addresses.check(address, 'ipv4');
  if (family === 6) return blockedIPv6Addresses.check(address, 'ipv6');
  return true;
}

async function resolvePublicAddress(hostname: string): Promise<ResolvedAddress> {
  const bareHost = hostname.replace(/^\[|\]$/g, '');
  if (bareHost.includes('%')) {
    throw httpError(400, '链接里的地址格式不支持。', 'BAD_RECIPE_URL');
  }

  const literalFamily = net.isIP(bareHost);
  if (literalFamily === 4 || literalFamily === 6) {
    if (isBlockedAddress(bareHost)) {
      throw httpError(400, '这个链接指向的地址不允许读取。', 'SOURCE_UNSAFE_URL');
    }
    return { address: bareHost, family: literalFamily };
  }

  let results: Array<{ address: string; family: number }>;
  try {
    results = await lookup(bareHost, { all: true, verbatim: true });
  } catch {
    throw httpError(422, '没有找到这个网页，请检查链接是否正确。', 'SOURCE_NOT_FOUND');
  }
  if (results.length === 0) {
    throw httpError(422, '没有找到这个网页，请检查链接是否正确。', 'SOURCE_NOT_FOUND');
  }
  // 只要有一个解析结果落在内网，就整体拒绝，避免 DNS 结果不一致带来 SSRF 风险。
  for (const result of results) {
    if (isBlockedAddress(result.address)) {
      throw httpError(400, '这个链接指向的地址不允许读取。', 'SOURCE_UNSAFE_URL');
    }
  }
  const first = results[0];
  if (first.family !== 4 && first.family !== 6) {
    throw httpError(422, '这个网页的地址格式无法读取。', 'SOURCE_FETCH_FAILED');
  }
  return { address: first.address, family: first.family };
}

function userAgentFor(hostname: string): string {
  const bareHost = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const mobile =
    /(^|\.)(xiaohongshu\.com|xhslink\.com|douyin\.com|iesdouyin\.com|bilibili\.com)$/.test(
      bareHost
    );
  if (mobile) {
    return 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
  }
  return 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
}

function decodeHeaderValue(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function charsetFromContentType(contentType: string | undefined): string {
  if (!contentType) return '';
  const match = /charset\s*=\s*["']?([^;"'\s]+)/i.exec(contentType);
  return match?.[1]?.trim() ?? '';
}

function normalizeCharset(charset: string): string {
  const normalized = charset.trim().toLowerCase();
  if (!normalized) return 'utf-8';
  if (normalized === 'gb2312' || normalized === 'gbk') return 'gb18030';
  if (normalized === 'utf8') return 'utf-8';
  return normalized;
}

function sniffCharset(buffer: Buffer): string {
  const head = buffer.subarray(0, 4096).toString('latin1');
  const direct = /<meta[^>]+charset\s*=\s*["']?\s*([^"'>\s/]+)/i.exec(head);
  if (direct?.[1]) return direct[1].trim();
  const equiv = /<meta[^>]+content\s*=\s*["'][^"']*charset\s*=\s*([^;"'\s>]+)/i.exec(head);
  return equiv?.[1]?.trim() ?? '';
}

function decodeHtmlBuffer(buffer: Buffer, contentType: string | undefined): string {
  const charset = normalizeCharset(
    charsetFromContentType(contentType) || sniffCharset(buffer) || 'utf-8'
  );
  try {
    return new TextDecoder(charset).decode(buffer);
  } catch {
    return new TextDecoder('utf-8').decode(buffer);
  }
}

function decompressWithLimit(
  method: 'gunzip' | 'inflate' | 'inflateRaw' | 'brotliDecompress',
  buffer: Buffer
): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    const callback = (error: Error | null, result: Buffer) => {
      if (error) {
        if ((error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE') {
          reject(httpError(422, '这个网页内容太大了，无法读取。', 'SOURCE_TOO_LARGE'));
          return;
        }
        reject(error);
        return;
      }
      resolve(result);
    };
    const options = { maxOutputLength: MAX_DECOMPRESSED_BYTES };
    if (method === 'gunzip') zlib.gunzip(buffer, options, callback);
    else if (method === 'brotliDecompress') zlib.brotliDecompress(buffer, options, callback);
    else if (method === 'inflate') zlib.inflate(buffer, options, callback);
    else zlib.inflateRaw(buffer, options, callback);
  });
}

async function decompressBuffer(
  buffer: Buffer,
  contentEncoding: string | undefined
): Promise<Buffer> {
  const encoding = (contentEncoding ?? '').trim().toLowerCase();
  if (!encoding || encoding === 'identity') return buffer;
  let result: Buffer;
  if (encoding.includes('br')) {
    result = await decompressWithLimit('brotliDecompress', buffer);
  } else if (encoding.includes('gzip')) {
    result = await decompressWithLimit('gunzip', buffer);
  } else if (encoding.includes('deflate')) {
    try {
      result = await decompressWithLimit('inflate', buffer);
    } catch (error) {
      if (error instanceof HttpError) throw error;
      result = await decompressWithLimit('inflateRaw', buffer);
    }
  } else {
    throw httpError(422, '这个网页使用了不支持的压缩格式。', 'SOURCE_FETCH_FAILED');
  }
  if (result.length > MAX_DECOMPRESSED_BYTES) {
    throw httpError(422, '这个网页内容太大了，无法读取。', 'SOURCE_TOO_LARGE');
  }
  return result;
}

async function requestOnce(
  url: URL,
  resolved: ResolvedAddress,
  timeoutMs: number
): Promise<RawResponse> {
  const port = url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80;
  const isHttps = url.protocol === 'https:';
  const bareHost = url.hostname.replace(/^\[|\]$/g, '');
  const requestOptions: https.RequestOptions = {
    host: resolved.address,
    port,
    path: `${url.pathname}${url.search}`,
    method: 'GET',
    family: resolved.family,
    headers: {
      Host: url.host,
      'User-Agent': userAgentFor(bareHost),
      Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.6',
      'Accept-Encoding': 'gzip, deflate, br',
      Connection: 'close'
    }
  };
  if (isHttps && net.isIP(bareHost) === 0) {
    requestOptions.servername = bareHost;
  }

  return new Promise<RawResponse>((resolve, reject) => {
    let settled = false;
    const finishError = (error: unknown) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    const transport = isHttps ? https : http;
    let response: http.IncomingMessage | null = null;
    let timer: NodeJS.Timeout | null = null;
    const request = transport.request(requestOptions, (res) => {
      response = res;
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400) {
        res.resume();
        finishSuccess({ status, headers: res.headers, buffer: Buffer.alloc(0) });
        return;
      }
      if (status < 200 || status >= 300) {
        res.resume();
        if (status === 401 || status === 403 || status === 429) {
          finishError(
            httpError(422, '这个链接需要登录或暂时不允许自动读取。', 'SOURCE_BLOCKED')
          );
        } else if (status === 404) {
          finishError(httpError(422, '这个网页不存在，请检查链接。', 'SOURCE_NOT_FOUND'));
        } else {
          finishError(
            httpError(422, `这个网页暂时打不开（HTTP ${status}）。`, 'SOURCE_FETCH_FAILED')
          );
        }
        return;
      }

      const contentType = String(res.headers['content-type'] ?? '');
      if (
        contentType &&
        !contentType.toLowerCase().includes('text/html') &&
        !contentType.toLowerCase().includes('application/xhtml+xml')
      ) {
        res.resume();
        finishError(httpError(422, '这个链接不是一张网页，无法整理成菜谱。', 'SOURCE_NOT_HTML'));
        return;
      }

      const chunks: Buffer[] = [];
      let total = 0;
      res.on('data', (chunk: Buffer) => {
        total += chunk.length;
        if (total > MAX_RESPONSE_BYTES) {
          res.destroy();
          finishError(httpError(422, '这个网页内容太大了，无法读取。', 'SOURCE_TOO_LARGE'));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => {
        finishSuccess({ status, headers: res.headers, buffer: Buffer.concat(chunks) });
      });
      res.on('error', (error) => finishError(error));
      res.on('aborted', () => {
        finishError(new Error('response aborted'));
      });
    });

    function finishSuccess(value: RawResponse): void {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(value);
    }

    request.on('error', (error) => {
      if (settled) return;
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOTFOUND') {
        finishError(httpError(422, '没有找到这个网页，请检查链接。', 'SOURCE_NOT_FOUND'));
      } else if (code === 'ECONNREFUSED') {
        finishError(httpError(422, '这个网页拒绝连接。', 'SOURCE_FETCH_FAILED'));
      } else {
        finishError(httpError(422, '这个网页暂时连不上，请稍后再试。', 'SOURCE_FETCH_FAILED'));
      }
    });

    timer = setTimeout(() => {
      const error = httpError(422, '这个网页读取超时，请稍后再试或粘贴分享文字。', 'SOURCE_TIMEOUT');
      request.destroy();
      finishError(error);
      response?.destroy();
    }, Math.max(1, timeoutMs));
    request.end();
  });
}

export async function fetchRecipePage(
  inputUrl: string,
  options: { timeoutMs?: number } = {}
): Promise<FetchedRecipePage> {
  const deadline = Date.now() + (options.timeoutMs ?? FETCH_TIMEOUT_MS);
  let current = new URL(inputUrl);

  for (let redirect = 0; redirect <= MAX_REDIRECTS; redirect += 1) {
    current = new URL(normalizeUrl(current.toString()));
    if (!current.hostname) {
      throw httpError(400, '没有识别到有效的网页链接。', 'BAD_RECIPE_URL');
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      throw httpError(422, '这个网页读取超时，请稍后再试或粘贴分享文字。', 'SOURCE_TIMEOUT');
    }
    const resolved = await resolvePublicAddress(current.hostname);
    let raw: RawResponse;
    try {
      raw = await requestOnce(current, resolved, remaining);
    } catch (error) {
      if (error instanceof Error && error.name === 'TimeoutError') {
        throw httpError(422, '这个网页读取超时，请稍后再试或粘贴分享文字。', 'SOURCE_TIMEOUT');
      }
      throw error;
    }

    if (raw.status >= 300 && raw.status < 400) {
      const location = raw.headers.location;
      if (!location || Array.isArray(location)) {
        throw httpError(422, '这个网页跳转地址不完整，无法读取。', 'SOURCE_FETCH_FAILED');
      }
      if (redirect === MAX_REDIRECTS) {
        throw httpError(422, '这个网页跳转次数太多，无法读取。', 'SOURCE_FETCH_FAILED');
      }
      const next = new URL(location, current);
      normalizeUrl(next.toString());
      current = next;
      continue;
    }

    let buffer: Buffer;
    try {
      buffer = await decompressBuffer(
        raw.buffer,
        Array.isArray(raw.headers['content-encoding'])
          ? raw.headers['content-encoding'].join(',')
          : raw.headers['content-encoding']
      );
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw httpError(422, '这个网页内容解压失败，无法读取。', 'SOURCE_FETCH_FAILED');
    }

    if (buffer.length === 0) {
      throw httpError(422, '这个网页没有返回内容。', 'SOURCE_EMPTY');
    }

    const html = decodeHtmlBuffer(
      buffer,
      Array.isArray(raw.headers['content-type'])
        ? raw.headers['content-type'].join(',')
        : raw.headers['content-type']
    );
    const extracted = extractRecipePage(html);
    const site = siteLabel(current.toString());
    const noteId = xiaohongshuNoteIdFromUrl(current);
    if (noteId && site === '小红书') {
      const note = extractXiaohongshuNote(html, noteId);
      if (note) {
        if (note.title) extracted.title = note.title;
        if (note.desc) extracted.bodyText = note.desc;
      }
    }
    return {
      ...extracted,
      finalUrl: current.toString(),
      site,
      thinContent:
        extracted.bodyText.length < 120 &&
        !extracted.structuredRecipe &&
        extracted.description.trim().length < 20
    };
  }

  throw httpError(422, '这个网页跳转次数太多，无法读取。', 'SOURCE_FETCH_FAILED');
}

function decodeEntities(value: string): string {
  return value.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]+);/g, (entity, code: string) => {
    const lower = code.toLowerCase();
    if (lower.startsWith('#x')) {
      const numeric = Number.parseInt(lower.slice(2), 16);
      return Number.isFinite(numeric) && numeric > 0 && numeric <= 0x10ffff
        ? String.fromCodePoint(numeric)
        : entity;
    }
    if (lower.startsWith('#')) {
      const numeric = Number.parseInt(lower.slice(1), 10);
      return Number.isFinite(numeric) && numeric > 0 && numeric <= 0x10ffff
        ? String.fromCodePoint(numeric)
        : entity;
    }
    return NAMED_ENTITIES[lower] ?? entity;
  });
}

function stripHtmlToText(html: string): string {
  const withoutHidden = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|template|canvas|iframe)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/?(?:p|div|section|article|main|header|footer|aside|h[1-6]|li|tr|td|th|br|blockquote|pre)\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  return decodeEntities(withoutHidden)
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t\u00a0]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n')
    .slice(0, MAX_PAGE_TEXT)
    .trim();
}

function parseAttributes(attributeText: string): Record<string, string> {
  const result: Record<string, string> = {};
  const pattern = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  for (const match of attributeText.matchAll(pattern)) {
    const key = match[1].toLowerCase();
    result[key] = decodeEntities(match[2] ?? match[3] ?? match[4] ?? '');
  }
  return result;
}

function metaValue(metaTags: string[], key: string): string {
  const wanted = key.toLowerCase();
  for (const tag of metaTags) {
    const attrs = parseAttributes(tag.replace(/^<meta\b/i, '').replace(/\/?>$/i, ''));
    const name = (attrs.property || attrs.name || attrs.itemprop || '').toLowerCase();
    if (name === wanted) return decodeHeaderValue(attrs.content || '');
  }
  return '';
}

function htmlTitle(html: string): string {
  const match = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  return match?.[1] ? decodeHeaderValue(decodeEntities(match[1])) : '';
}

function isText(value: unknown): value is string {
  return typeof value === 'string';
}

function isoDurationToMinutes(value: unknown): number | null {
  if (!isText(value)) return null;
  const match = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i.exec(value.trim());
  if (!match) return null;
  const days = Number(match[1] || 0);
  const hours = Number(match[2] || 0);
  const minutes = Number(match[3] || 0);
  const seconds = Number(match[4] || 0);
  const total = days * 1440 + hours * 60 + minutes + Math.round(seconds / 60);
  return total > 0 ? total : null;
}

function collectInstructionTexts(value: unknown, output: string[]): void {
  if (isText(value)) {
    const text = decodeEntities(value).trim();
    if (!text) return;
    const lines = text
      .split(/\r?\n+/)
      .map((line) => line.trim())
      .filter(Boolean);
    for (const line of lines) output.push(line);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectInstructionTexts(item, output);
    return;
  }
  if (!isPlainObject(value)) return;
  if (isText(value.text)) {
    collectInstructionTexts(value.text, output);
    return;
  }
  if (value.itemListElement !== undefined) {
    collectInstructionTexts(value.itemListElement, output);
    return;
  }
  if (isText(value.name)) {
    collectInstructionTexts(value.name, output);
  }
}

function findRecipeNode(value: unknown): Record<string, unknown> | null {
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findRecipeNode(item);
      if (found) return found;
    }
    return null;
  }
  if (!isPlainObject(value)) return null;
  const type = value['@type'];
  const types = Array.isArray(type) ? type : [type];
  if (types.some((item) => isText(item) && item.toLowerCase() === 'recipe')) {
    return value;
  }
  if (value['@graph'] !== undefined) return findRecipeNode(value['@graph']);
  if (value.mainEntity !== undefined) return findRecipeNode(value.mainEntity);
  return null;
}

function formatStructuredRecipe(node: Record<string, unknown>): string {
  const lines: string[] = [];
  if (isText(node.name) && node.name.trim()) lines.push(`菜名：${decodeEntities(node.name.trim())}`);
  if (isText(node.description) && node.description.trim()) {
    lines.push(`描述：${decodeHeaderValue(decodeEntities(node.description))}`);
  }
  if (isText(node.recipeCategory) && node.recipeCategory.trim()) {
    lines.push(`类别：${decodeHeaderValue(decodeEntities(node.recipeCategory))}`);
  }
  const keywords = Array.isArray(node.keywords)
    ? node.keywords.filter(isText).join('、')
    : isText(node.keywords)
      ? node.keywords
      : '';
  if (keywords.trim()) lines.push(`关键词：${decodeHeaderValue(decodeEntities(keywords))}`);
  const totalMinutes =
    isoDurationToMinutes(node.totalTime) ??
    isoDurationToMinutes(node.cookTime) ??
    isoDurationToMinutes(node.prepTime);
  if (totalMinutes) lines.push(`时间：约 ${totalMinutes} 分钟`);
  if (node.recipeYield !== undefined) {
    const yieldText = Array.isArray(node.recipeYield)
      ? node.recipeYield.filter(isText).join('、')
      : isText(node.recipeYield)
        ? node.recipeYield
        : '';
    if (yieldText.trim()) lines.push(`份量：${decodeHeaderValue(decodeEntities(yieldText))}`);
  }
  const ingredients = Array.isArray(node.recipeIngredient)
    ? node.recipeIngredient.filter(isText)
    : isText(node.recipeIngredient)
      ? [node.recipeIngredient]
      : [];
  if (ingredients.length > 0) {
    lines.push('食材：');
    for (const ingredient of ingredients) {
      const text = decodeEntities(ingredient).trim();
      if (text) lines.push(`- ${text}`);
    }
  }
  const steps: string[] = [];
  collectInstructionTexts(node.recipeInstructions, steps);
  if (steps.length > 0) {
    lines.push('步骤：');
    steps.forEach((step, index) => lines.push(`${index + 1}. ${step}`));
  }
  return lines.join('\n').slice(0, MAX_STRUCTURED_TEXT).trim();
}

/** 纯函数：从 HTML 提取标题、摘要、JSON-LD 菜谱与可读正文。 */
export function extractRecipePage(html: string): ExtractedRecipePage {
  const metaTags = html.match(/<meta\b[^>]*>/gi) ?? [];
  const ogTitle = metaValue(metaTags, 'og:title');
  const twitterTitle = metaValue(metaTags, 'twitter:title');
  const metaDescription =
    metaValue(metaTags, 'og:description') ||
    metaValue(metaTags, 'twitter:description') ||
    metaValue(metaTags, 'description');

  let structuredRecipe = '';
  const jsonLdPattern = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  for (const match of html.matchAll(jsonLdPattern)) {
    const attrs = match[1] ?? '';
    if (!/application\/ld\+json/i.test(attrs)) continue;
    const raw = (match[2] ?? '').trim();
    if (!raw) continue;
    try {
      const parsed: unknown = JSON.parse(raw);
      const recipe = findRecipeNode(parsed);
      if (recipe) {
        structuredRecipe = formatStructuredRecipe(recipe);
        if (structuredRecipe) break;
      }
    } catch {
      // 页面里的 JSON-LD 可能被截断或不是合法 JSON；继续尝试其他块。
    }
  }

  const pageTitle = htmlTitle(html);
  let structuredName = '';
  if (!ogTitle && structuredRecipe) {
    const nameLine = structuredRecipe.split('\n')[0];
    if (nameLine.startsWith('菜名：')) structuredName = nameLine.slice(3).trim();
  }

  return {
    title:
      decodeHeaderValue(ogTitle || twitterTitle || structuredName || pageTitle).slice(0, 300),
    description: decodeHeaderValue(metaDescription).slice(0, MAX_META_DESCRIPTION),
    structuredRecipe,
    bodyText: stripHtmlToText(html)
  };
}

export function siteLabel(url: string): string {
  let hostname = '';
  try {
    hostname = new URL(url).hostname.replace(/^www\./i, '').toLowerCase();
  } catch {
    return '';
  }
  for (const item of SITE_LABELS) {
    if (item.pattern.test(hostname)) return item.label;
  }
  return hostname.slice(0, 60);
}

function xiaohongshuNoteIdFromUrl(url: URL): string | null {
  const match = /\/(?:discovery\/item|explore|item)\/([0-9a-f]{24})(?:\/|$)/i.exec(url.pathname);
  return match?.[1] ?? null;
}

/**
 * 小红书详情页是先渲染 SPA 再补元信息的页面，普通 HTML 文本提取拿不到笔记正文。
 * 页面里仍然带着 window.__INITIAL_STATE__ 的数组/对象字面量；这里只做只读 JSON 修复，
 * 不执行页面脚本，再按 URL 里的笔记 id 找到目标笔记的标题和正文。
 */
function repairStateLiterals(source: string): string {
  let output = '';
  let inString = false;
  let escaped = false;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (inString) {
      output += char;
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      output += char;
      continue;
    }
    if (
      source.startsWith('undefined', index) &&
      !/[A-Za-z0-9_$]/.test(source[index - 1] ?? '') &&
      !/[A-Za-z0-9_$]/.test(source[index + 9] ?? '')
    ) {
      output += 'null';
      index += 8;
      continue;
    }
    output += char;
  }
  return output;
}

function readInitialState(html: string): unknown | null {
  const marker = /window\.__INITIAL_STATE__\s*=\s*/.exec(html);
  if (!marker) return null;
  const start = marker.index + marker[0].length;
  const end = html.indexOf('</script>', start);
  if (end < 0) return null;
  const raw = html.slice(start, end).trim().replace(/;$/, '');
  if (!raw.startsWith('{')) return null;
  try {
    return JSON.parse(repairStateLiterals(raw));
  } catch {
    return null;
  }
}

function findXiaohongshuNote(
  state: unknown,
  noteId: string
): { title: string; desc: string } | null {
  let visited = 0;
  const stack: Array<{ value: unknown; depth: number }> = [{ value: state, depth: 0 }];
  while (stack.length > 0 && visited < 50000) {
    const current = stack.pop();
    if (!current) break;
    visited += 1;
    if (current.depth > 24) continue;
    const value = current.value;
    if (Array.isArray(value)) {
      for (const item of value) stack.push({ value: item, depth: current.depth + 1 });
      continue;
    }
    if (!isPlainObject(value)) continue;
    if (value.noteId === noteId && (typeof value.title === 'string' || typeof value.desc === 'string')) {
      return {
        title: typeof value.title === 'string' ? value.title : '',
        desc: typeof value.desc === 'string' ? value.desc : ''
      };
    }
    for (const child of Object.values(value)) {
      stack.push({ value: child, depth: current.depth + 1 });
    }
  }
  return null;
}

/** 抽取小红书公开详情页内嵌的笔记标题与正文；不读取视频画面/字幕。 */
export function extractXiaohongshuNote(
  html: string,
  noteId: string
): { title: string; desc: string } | null {
  if (!/^[0-9a-f]{24}$/i.test(noteId)) return null;
  const state = readInitialState(html);
  if (!state) return null;
  const note = findXiaohongshuNote(state, noteId);
  if (!note) return null;
  const title = sanitizeText(note.title).trim().slice(0, 300);
  const desc = sanitizeText(note.desc).trim().slice(0, MAX_PAGE_TEXT);
  if (!title && !desc) return null;
  return { title, desc };
}

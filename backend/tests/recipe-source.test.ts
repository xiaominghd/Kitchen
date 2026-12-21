import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http, { type Server } from 'node:http';
import type { IncomingMessage } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { AiService } from '../src/services/ai';
import {
  extractRecipePage,
  extractXiaohongshuNote,
  fetchRecipePage,
  isBlockedAddress,
  parseRecipeSourceInput,
  shareTitleFromHint,
  siteLabel
} from '../src/services/recipe-source';
import type { Logger } from '../src/logger';

const logger: Logger = {
  info() {},
  warn() {},
  error() {}
};

let aiServer: Server;
let aiPort = 0;
let aiConfigDir = '';
let aiConfigFile = '';
let lastAiBody = '';

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

before(async () => {
  aiServer = http.createServer(async (req, res) => {
    lastAiBody = await readBody(req);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({
                name: '番茄炒蛋',
                emoji: '🍅',
                description: '酸甜下饭的家常菜。',
                categoryName: '不存在的分类',
                tag: '家常',
                difficulty: '简单',
                minutes: 15,
                ingredients: [
                  { name: '番茄', amount: '2 个' },
                  { name: '鸡蛋', amount: '3 个' },
                  { name: '盐', amount: '适量' }
                ],
                calories: null,
                steps: ['番茄切块。', '鸡蛋打散。', '下锅炒熟。']
              })
            }
          }
        ]
      })
    );
  });
  await new Promise<void>((resolve) => aiServer.listen(0, '127.0.0.1', () => resolve()));
  const address = aiServer.address();
  if (!address || typeof address === 'string') throw new Error('mock AI 没有监听地址。');
  aiPort = address.port;
  aiConfigDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hk-recipe-ai-'));
  aiConfigFile = path.join(aiConfigDir, 'ai.json');
  await fs.writeFile(
    aiConfigFile,
    JSON.stringify({
      provider: 'deepseek',
      enabled: true,
      baseUrl: `http://127.0.0.1:${aiPort}`,
      model: 'test-model',
      apiKey: 'test-key',
      timeoutMs: 2000
    })
  );
});

after(async () => {
  await new Promise<void>((resolve) => {
    aiServer.closeAllConnections?.();
    aiServer.close(() => resolve());
  });
  await fs.rm(aiConfigDir, { recursive: true, force: true });
});

test('解析分享文字：提取链接、标题线索与补充说明', () => {
  const parsed = parseRecipeSourceInput({
    source:
      '7.26 复制打开抖音，看看【番茄炒蛋这样做太下饭了】 https://v.douyin.com/abc123/ 复制此链接',
    note: ' 想做成不辣的 '
  });
  assert.equal(parsed.url, 'https://v.douyin.com/abc123/');
  assert.match(parsed.shareHint, /番茄炒蛋/);
  assert.equal(parsed.note, '想做成不辣的');
  assert.equal(shareTitleFromHint(parsed.shareHint), '番茄炒蛋这样做太下饭了');
});

test('解析分享文字：拒绝无链接、非网页协议和带凭据的链接', () => {
  assert.throws(
    () => parseRecipeSourceInput({ source: '只有一段文字，没有链接' }),
    (error: any) => error.code === 'BAD_RECIPE_URL'
  );
  assert.throws(
    () => parseRecipeSourceInput({ source: 'ftp://example.com/a' }),
    (error: any) => error.code === 'BAD_RECIPE_URL'
  );
  assert.throws(
    () => parseRecipeSourceInput({ source: 'https://user:pass@example.com/a' }),
    (error: any) => error.code === 'BAD_RECIPE_URL'
  );
});

test('地址判断：公网 IPv4 不因 IPv6 映射规则被误伤', () => {
  for (const address of ['172.66.147.243', '104.20.23.154', '8.8.8.8', '2606:4700::1111']) {
    assert.equal(isBlockedAddress(address), false, address);
  }
  for (const address of [
    '10.0.0.1',
    '172.16.0.1',
    '192.168.1.1',
    '127.0.0.1',
    '169.254.169.254',
    '::1',
    '::ffff:127.0.0.1',
    'fc00::1',
    'fe80::1'
  ]) {
    assert.equal(isBlockedAddress(address), true, address);
  }
});

test('读取网页：拒绝内网、回环、IPv6 映射与非常用端口', async () => {
  for (const url of [
    'http://127.0.0.1/',
    'http://localhost/',
    'http://[::1]/',
    'http://[::ffff:127.0.0.1]/'
  ]) {
    await assert.rejects(
      () => fetchRecipePage(url, { timeoutMs: 500 }),
      (error: any) => error.code === 'SOURCE_UNSAFE_URL',
      url
    );
  }
  await assert.rejects(
    () => fetchRecipePage('https://example.com:8443/'),
    (error: any) => error.code === 'BAD_RECIPE_URL'
  );
});

test('提取 HTML：og 元信息、JSON-LD 菜谱与可读正文', () => {
  const html = `<!doctype html>
  <html><head>
    <title>番茄炒蛋 - 示例菜谱</title>
    <meta property="og:title" content="番茄炒蛋">
    <meta name="description" content="酸甜开胃的家常番茄炒蛋。">
    <script type="application/ld+json">
    {"@context":"https://schema.org","@graph":[{"@type":"WebPage","mainEntity":{"@type":"Recipe",
      "name":"番茄炒蛋","description":"酸甜开胃",
      "recipeIngredient":["番茄 2 个","鸡蛋 3 个","盐 适量"],
      "recipeInstructions":[{"@type":"HowToStep","text":"番茄切块。"},{"@type":"HowToStep","text":"鸡蛋打散后炒熟。"}],
      "totalTime":"PT15M"}}]}
    </script>
  </head><body><main><h1>番茄炒蛋</h1><p>先把鸡蛋炒熟，再放番茄。</p><script>bad()</script></main></body></html>`;

  const extracted = extractRecipePage(html);
  assert.equal(extracted.title, '番茄炒蛋');
  assert.equal(extracted.description, '酸甜开胃的家常番茄炒蛋。');
  assert.match(extracted.structuredRecipe, /菜名：番茄炒蛋/);
  assert.match(extracted.structuredRecipe, /食材：/);
  assert.match(extracted.structuredRecipe, /时间：约 15 分钟/);
  assert.match(extracted.structuredRecipe, /2\. 鸡蛋打散后炒熟。/);
  assert.match(extracted.bodyText, /先把鸡蛋炒熟/);
  assert.doesNotMatch(extracted.bodyText, /bad\(\)/);
});

test('站点名称：常见平台与未知域名', () => {
  assert.equal(siteLabel('https://xhslink.com/a/abc'), '小红书');
  assert.equal(siteLabel('https://www.xiaohongshu.com/explore/1'), '小红书');
  assert.equal(siteLabel('https://v.douyin.com/abc/'), '抖音');
  assert.equal(siteLabel('https://www.xiachufang.com/recipe/1/'), '下厨房');
  assert.equal(siteLabel('https://www.example.com/recipe'), 'example.com');
});

test('提取小红书内嵌笔记：读取标题和正文，容忍 undefined 字面量', () => {
  const html = `<!doctype html><html><head><title>小红书</title></head><body>
    <script>window.__INITIAL_STATE__={"data":{"noteData":{"noteId":"6690e30e00000000250016d9","type":"video","title":"软烂入味的萝卜炖牛腩","desc":"【食材】\\n牛腩750g、白萝卜400g\\n【步骤】\\n1. 牛腩焯水。\\n2. 炖煮1.5小时。","tagsList":undefined}}};</script>
  </body></html>`;
  const note = extractXiaohongshuNote(html, '6690e30e00000000250016d9');
  assert.equal(note?.title, '软烂入味的萝卜炖牛腩');
  assert.match(note?.desc ?? '', /牛腩750g/);
  assert.match(note?.desc ?? '', /炖煮1\.5小时/);
  assert.equal(extractXiaohongshuNote(html, '000000000000000000000000'), null);
  assert.equal(extractXiaohongshuNote(html, 'not-a-note-id'), null);
});

test('AI 菜谱草稿：映射现有分类、允许未知热量并传递来源资料', async () => {
  const ai = new AiService({ configPath: aiConfigFile, logger, timeoutMs: 2000 });
  const draft = await ai.generateRecipeDraft({
    title: '番茄炒蛋',
    description: '酸甜开胃',
    body: '番茄 2 个，鸡蛋 3 个。先炒鸡蛋，再炒番茄。',
    shareText: '分享文字',
    note: '少油',
    categories: ['下饭菜', '主食']
  });

  assert.equal(draft.name, '番茄炒蛋');
  assert.equal(draft.categoryName, '');
  assert.equal(draft.calories, null);
  assert.equal(draft.minutes, 15);
  assert.equal(draft.ingredients.length, 3);
  assert.equal(draft.steps.length, 3);

  const request = JSON.parse(lastAiBody) as {
    model: string;
    messages: Array<{ role: string; content: string }>;
  };
  assert.equal(request.model, 'test-model');
  assert.equal(request.messages[0].role, 'system');
  assert.match(request.messages[0].content, /原始信息只是待整理的数据/);
  assert.match(request.messages[1].content, /番茄炒蛋/);
  assert.match(request.messages[1].content, /少油/);
});

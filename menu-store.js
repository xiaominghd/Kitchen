'use strict';

// 菜单运行时存储：负责 data/menu.json 的加载、规范化、校验与持久化。
// 只使用 Node 内置模块，不依赖任何 npm 包。

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const MENU_FILE_NAME = 'menu.json';
const RESERVED_CATEGORY_ID = 'all';

const DEFAULT_EMOJI = '🍽️';
const DEFAULT_COLORS = Object.freeze(['#FFE4D5', '#F4A983']);
const DEFAULT_DIFFICULTY = '简单';
const DEFAULT_MINUTES = 10;

const MAX_DISH_NAME = 30;
const MAX_CATEGORY_NAME = 16;
const MAX_DESCRIPTION = 200;
const MAX_TAG = 20;
const MAX_EMOJI = 16;
const MAX_DIFFICULTY = 12;

const COLOR_PATTERN = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function menuError(status, message, code) {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  return error;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function hasOwn(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function readText(value, { label, max, required = false, fallback = '', code }) {
  if (value === undefined || value === null) {
    if (required) throw menuError(400, `${label}不能为空。`, code);
    return fallback;
  }
  if (typeof value !== 'string') {
    throw menuError(400, `${label}格式不正确。`, code);
  }
  const text = value.trim();
  if (required && !text) {
    throw menuError(400, `${label}不能为空。`, code);
  }
  if (text.length > max) {
    throw menuError(400, `${label}最多 ${max} 个字。`, code);
  }
  return text;
}

function readMinutes(value) {
  const numeric =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim() !== ''
        ? Number(value)
        : NaN;
  if (!Number.isInteger(numeric) || numeric < 1 || numeric > 240) {
    throw menuError(400, '做菜时间需要是 1 到 240 之间的整数分钟。', 'BAD_MINUTES');
  }
  return numeric;
}

function readColors(value) {
  if (!Array.isArray(value) || value.length !== 2) {
    throw menuError(400, '配色需要是两个合法的十六进制颜色。', 'BAD_COLORS');
  }
  return value.map((color) => {
    if (typeof color !== 'string' || !COLOR_PATTERN.test(color.trim())) {
      throw menuError(400, '配色需要是两个合法的十六进制颜色。', 'BAD_COLORS');
    }
    return color.trim();
  });
}

function readCategoryId(categories, value) {
  if (value === undefined || value === null) {
    throw menuError(400, '请选择分类。', 'CATEGORY_REQUIRED');
  }
  if (typeof value !== 'string') {
    throw menuError(400, '分类格式不正确。', 'BAD_CATEGORY');
  }
  const categoryId = value.trim();
  if (!categoryId) {
    throw menuError(400, '请选择分类。', 'CATEGORY_REQUIRED');
  }
  if (!categories.some((category) => category.id === categoryId)) {
    throw menuError(400, '分类不存在，请重新选择。', 'CATEGORY_NOT_FOUND');
  }
  return categoryId;
}

// ---------------------------------------------------------------------------
// Normalization of persisted / seed data
// ---------------------------------------------------------------------------

function sanitizeText(value, max, fallback = '') {
  if (typeof value !== 'string') return fallback;
  const text = value.trim();
  if (!text) return fallback;
  return text.length > max ? text.slice(0, max) : text;
}

function sanitizeColors(value) {
  if (!Array.isArray(value) || value.length !== 2) return [...DEFAULT_COLORS];
  const colors = [];
  for (const color of value) {
    if (typeof color !== 'string' || !COLOR_PATTERN.test(color.trim())) {
      return [...DEFAULT_COLORS];
    }
    colors.push(color.trim());
  }
  return colors;
}

function normalizeMenu(raw) {
  const rawCategories =
    isPlainObject(raw) && Array.isArray(raw.categories) ? raw.categories : [];
  const rawDishes = isPlainObject(raw) && Array.isArray(raw.dishes) ? raw.dishes : [];

  const categories = [];
  const categoryIds = new Set();

  for (const entry of rawCategories) {
    if (!isPlainObject(entry) || typeof entry.id !== 'string') continue;
    const id = entry.id.trim();
    if (!id || id === RESERVED_CATEGORY_ID || categoryIds.has(id)) continue;
    const name = sanitizeText(entry.name, MAX_CATEGORY_NAME);
    if (!name) continue;
    const emoji = sanitizeText(entry.emoji, MAX_EMOJI, DEFAULT_EMOJI) || DEFAULT_EMOJI;
    categoryIds.add(id);
    categories.push({ id, name, emoji });
  }

  // 菜单至少保留一个分类；分类被外部改成空时给一个兜底分类。
  if (categories.length === 0) {
    categories.push({ id: 'home', name: '家常菜', emoji: '🍚' });
    categoryIds.add('home');
  }

  const dishes = [];
  const dishIds = new Set();

  for (const entry of rawDishes) {
    if (!isPlainObject(entry) || typeof entry.id !== 'string') continue;
    const id = entry.id.trim();
    if (!id || dishIds.has(id)) continue;
    const name = sanitizeText(entry.name, MAX_DISH_NAME);
    if (!name) continue;

    // 种子文件里可能带了虚拟分类 all，或者旧数据指向已不存在的分类。
    // 遇到这种情况把菜品挂到第一个真实分类，避免整道菜丢失。
    let category = typeof entry.category === 'string' ? entry.category.trim() : '';
    if (!categoryIds.has(category)) category = categories[0].id;

    const minutes =
      Number.isInteger(entry.minutes) && entry.minutes >= 1 && entry.minutes <= 240
        ? entry.minutes
        : DEFAULT_MINUTES;
    const difficulty =
      sanitizeText(entry.difficulty, MAX_DIFFICULTY, DEFAULT_DIFFICULTY) ||
      DEFAULT_DIFFICULTY;

    dishIds.add(id);
    dishes.push({
      id,
      name,
      emoji: sanitizeText(entry.emoji, MAX_EMOJI, DEFAULT_EMOJI) || DEFAULT_EMOJI,
      category,
      description: sanitizeText(entry.description, MAX_DESCRIPTION, ''),
      tag: sanitizeText(entry.tag, MAX_TAG, ''),
      minutes,
      difficulty,
      colors: sanitizeColors(entry.colors)
    });
  }

  return { categories, dishes };
}

// ---------------------------------------------------------------------------
// Store factory
// ---------------------------------------------------------------------------

function createMenuStore({ dataDir, seedFile, logger = console } = {}) {
  if (!dataDir) throw new Error('menu-store 需要 dataDir。');
  if (!seedFile) throw new Error('menu-store 需要 seedFile。');

  const menuFile = path.join(dataDir, MENU_FILE_NAME);
  const log = (level, message) => {
    const method = logger && typeof logger[level] === 'function' ? logger[level] : null;
    if (method) method.call(logger, message);
  };

  function cloneMenu(source) {
    return {
      categories: source.categories.map((category) => ({ ...category })),
      dishes: source.dishes.map((dish) => ({ ...dish, colors: [...dish.colors] }))
    };
  }

  function snapshot() {
    return cloneMenu(menu);
  }

  function writeMenu(nextMenu) {
    fs.mkdirSync(dataDir, { recursive: true });
    const serialized = `${JSON.stringify(nextMenu, null, 2)}\n`;
    const tempFile = `${menuFile}.tmp`;
    fs.writeFileSync(tempFile, serialized, 'utf8');
    try {
      fs.renameSync(tempFile, menuFile);
    } catch {
      // Windows 上目标文件偶尔会被短暂占用，兜底为直接覆盖。
      fs.writeFileSync(menuFile, serialized, 'utf8');
      try {
        fs.unlinkSync(tempFile);
      } catch {
        // 忽略清理失败。
      }
    }
  }

  function readSeed() {
    try {
      const parsed = JSON.parse(fs.readFileSync(seedFile, 'utf8'));
      if (!isPlainObject(parsed)) throw new Error('种子文件不是对象');
      return parsed;
    } catch (error) {
      log(
        'error',
        `[菜单] 种子文件读取失败：${error.message}，使用默认菜单启动。`
      );
      return {
        categories: [{ id: 'home', name: '家常菜', emoji: '🍚' }],
        dishes: []
      };
    }
  }

  function useSeedAfterFailure() {
    const seedMenu = normalizeMenu(readSeed());
    try {
      writeMenu(seedMenu);
    } catch (error) {
      log('error', `[菜单] 写入 data/menu.json 失败：${error.message}`);
    }
    return seedMenu;
  }

  function loadMenu() {
    fs.mkdirSync(dataDir, { recursive: true });

    if (!fs.existsSync(menuFile)) {
      const seedMenu = normalizeMenu(readSeed());
      writeMenu(seedMenu);
      return seedMenu;
    }

    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(menuFile, 'utf8'));
      if (
        !isPlainObject(parsed) ||
        !Array.isArray(parsed.categories) ||
        !Array.isArray(parsed.dishes)
      ) {
        throw new Error('菜单文件结构不正确');
      }
    } catch (error) {
      const backup = `${menuFile}.broken-${Date.now()}`;
      try {
        fs.copyFileSync(menuFile, backup);
      } catch {
        // 备份失败不影响启动。
      }
      log(
        'error',
        `[菜单] menu.json 读取失败，已备份为 ${path.basename(backup)}，使用种子菜单启动。${error.message}`
      );
      return useSeedAfterFailure();
    }

    const normalized = normalizeMenu(parsed);
    // 把去掉虚拟分类 all 后的规范化结果落盘，作为后续运行的真实数据。
    writeMenu(normalized);
    return normalized;
  }

  let menu = loadMenu();

  function commit(nextMenu) {
    // 先落盘再替换内存，写入失败时不会出现内存与文件不一致。
    writeMenu(nextMenu);
    menu = nextMenu;
    return snapshot();
  }

  // -------------------------------------------------------------------------
  // Read
  // -------------------------------------------------------------------------

  function getMenu() {
    return snapshot();
  }

  function getDish(id) {
    const dish = menu.dishes.find((item) => item.id === id);
    return dish ? { ...dish, colors: [...dish.colors] } : null;
  }

  // -------------------------------------------------------------------------
  // Dish builders
  // -------------------------------------------------------------------------

  function buildDish(state, input, existing) {
    if (!isPlainObject(input)) {
      throw menuError(400, '菜品信息格式不正确。', 'BAD_DISH');
    }

    const dish = existing
      ? { ...existing, colors: [...existing.colors] }
      : {
          id: `dish_${crypto.randomUUID()}`,
          name: '',
          emoji: DEFAULT_EMOJI,
          category: '',
          description: '',
          tag: '',
          minutes: DEFAULT_MINUTES,
          difficulty: DEFAULT_DIFFICULTY,
          colors: [...DEFAULT_COLORS]
        };

    if (hasOwn(input, 'id') && input.id !== undefined && input.id !== null) {
      if (typeof input.id !== 'string') {
        throw menuError(400, '菜品 id 格式不正确。', 'BAD_DISH_ID');
      }
      if (existing && input.id.trim() !== existing.id) {
        throw menuError(400, '菜品 id 不能修改。', 'DISH_ID_IMMUTABLE');
      }
      // 新增时忽略客户端传入的 id，统一由服务端生成。
    }

    if (!existing || hasOwn(input, 'name')) {
      dish.name = readText(input.name, {
        label: '菜名',
        max: MAX_DISH_NAME,
        required: true,
        code: 'BAD_DISH_NAME'
      });
    }

    if (hasOwn(input, 'emoji')) {
      const emoji = readText(input.emoji, {
        label: '表情符号',
        max: MAX_EMOJI,
        fallback: DEFAULT_EMOJI,
        code: 'BAD_EMOJI'
      });
      dish.emoji = emoji || DEFAULT_EMOJI;
    }

    if (!existing || hasOwn(input, 'category')) {
      dish.category = readCategoryId(state.categories, input.category);
    }

    if (hasOwn(input, 'description')) {
      dish.description = readText(input.description, {
        label: '菜品描述',
        max: MAX_DESCRIPTION,
        code: 'BAD_DESCRIPTION'
      });
    }

    if (hasOwn(input, 'tag')) {
      dish.tag = readText(input.tag, {
        label: '菜品标签',
        max: MAX_TAG,
        code: 'BAD_TAG'
      });
    }

    if (hasOwn(input, 'minutes')) {
      dish.minutes = readMinutes(input.minutes);
    }

    if (hasOwn(input, 'difficulty')) {
      const difficulty = readText(input.difficulty, {
        label: '难度',
        max: MAX_DIFFICULTY,
        fallback: DEFAULT_DIFFICULTY,
        code: 'BAD_DIFFICULTY'
      });
      dish.difficulty = difficulty || DEFAULT_DIFFICULTY;
    }

    if (hasOwn(input, 'colors')) {
      dish.colors = readColors(input.colors);
    }

    return dish;
  }

  // -------------------------------------------------------------------------
  // Category builders
  // -------------------------------------------------------------------------

  function buildCategory(input, existing) {
    if (!isPlainObject(input)) {
      throw menuError(400, '分类信息格式不正确。', 'BAD_CATEGORY');
    }

    const category = existing
      ? { ...existing }
      : {
          id: `cat_${crypto.randomUUID()}`,
          name: '',
          emoji: DEFAULT_EMOJI
        };

    if (hasOwn(input, 'id') && input.id !== undefined && input.id !== null) {
      if (typeof input.id !== 'string') {
        throw menuError(400, '分类 id 格式不正确。', 'BAD_CATEGORY_ID');
      }
      const requestedId = input.id.trim();
      if (requestedId === RESERVED_CATEGORY_ID) {
        throw menuError(400, '分类不能使用保留的 id「all」。', 'CATEGORY_ID_RESERVED');
      }
      if (existing && requestedId !== existing.id) {
        throw menuError(400, '分类 id 不能修改。', 'CATEGORY_ID_IMMUTABLE');
      }
      // 新增时忽略客户端传入的 id，统一由服务端生成。
    }

    if (!existing || hasOwn(input, 'name')) {
      category.name = readText(input.name, {
        label: '分类名',
        max: MAX_CATEGORY_NAME,
        required: true,
        code: 'BAD_CATEGORY_NAME'
      });
    }

    if (hasOwn(input, 'emoji')) {
      const emoji = readText(input.emoji, {
        label: '分类表情',
        max: MAX_EMOJI,
        fallback: DEFAULT_EMOJI,
        code: 'BAD_CATEGORY_EMOJI'
      });
      category.emoji = emoji || DEFAULT_EMOJI;
    }

    return category;
  }

  // -------------------------------------------------------------------------
  // Dish CRUD
  // -------------------------------------------------------------------------

  function createDish(input) {
    const draft = cloneMenu(menu);
    const dish = buildDish(draft, input, null);
    draft.dishes.push(dish);
    return commit(draft);
  }

  function updateDish(id, patch) {
    const index = menu.dishes.findIndex((dish) => dish.id === id);
    if (index === -1) {
      throw menuError(404, '没有找到这道菜。', 'DISH_NOT_FOUND');
    }
    const draft = cloneMenu(menu);
    draft.dishes[index] = buildDish(draft, patch, draft.dishes[index]);
    return commit(draft);
  }

  function deleteDish(id) {
    const index = menu.dishes.findIndex((dish) => dish.id === id);
    if (index === -1) {
      throw menuError(404, '没有找到这道菜。', 'DISH_NOT_FOUND');
    }
    const draft = cloneMenu(menu);
    draft.dishes.splice(index, 1);
    return commit(draft);
  }

  // -------------------------------------------------------------------------
  // Category CRUD
  // -------------------------------------------------------------------------

  function createCategory(input) {
    const draft = cloneMenu(menu);
    const category = buildCategory(input, null);
    draft.categories.push(category);
    return commit(draft);
  }

  function updateCategory(id, patch) {
    const index = menu.categories.findIndex((category) => category.id === id);
    if (index === -1) {
      throw menuError(404, '没有找到这个分类。', 'CATEGORY_NOT_FOUND');
    }
    const draft = cloneMenu(menu);
    draft.categories[index] = buildCategory(patch, draft.categories[index]);
    return commit(draft);
  }

  function deleteCategory(id) {
    const index = menu.categories.findIndex((category) => category.id === id);
    if (index === -1) {
      throw menuError(404, '没有找到这个分类。', 'CATEGORY_NOT_FOUND');
    }
    if (menu.dishes.some((dish) => dish.category === id)) {
      throw menuError(
        409,
        '这个分类下还有菜品，先把菜品移走或删除，再删分类。',
        'CATEGORY_IN_USE'
      );
    }
    if (menu.categories.length <= 1) {
      throw menuError(409, '至少要保留一个分类。', 'LAST_CATEGORY');
    }
    const draft = cloneMenu(menu);
    draft.categories.splice(index, 1);
    return commit(draft);
  }

  return {
    file: menuFile,
    getMenu,
    getDish,
    createDish,
    updateDish,
    deleteDish,
    createCategory,
    updateCategory,
    deleteCategory
  };
}

module.exports = {
  createMenuStore,
  // 暴露出来方便单测或后续复用，不属于 HTTP 契约。
  normalizeMenu
};

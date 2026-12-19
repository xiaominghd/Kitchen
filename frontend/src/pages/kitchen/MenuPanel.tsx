import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../lib/api';
import type { Category, Dish, MenuSnapshot } from '../../types';
import { MENU_CATEGORY_ALL } from './constants';
import { describeError, isMissingOrConflictError } from './format';
import { DishThumb } from './DishThumb';
import { Icon } from './icons';
import type { ConfirmOptions, ToastType } from './types';

export interface MenuPanelProps {
  menu: MenuSnapshot;
  hidden?: boolean;
  onMenuApplied: (menu: MenuSnapshot, serverTime?: string) => void;
  onSyncMenu: () => void;
  askConfirm: (options: ConfirmOptions) => Promise<boolean>;
  pushToast: (message: string, type?: ToastType) => void;
  onAddDish: () => void;
  onEditDish: (dish: Dish) => void;
  onAddCategory: () => void;
  onEditCategory: (category: Category) => void;
}

export function MenuPanel({
  menu,
  hidden = false,
  onMenuApplied,
  onSyncMenu,
  askConfirm,
  pushToast,
  onAddDish,
  onEditDish,
  onAddCategory,
  onEditCategory
}: MenuPanelProps) {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState(MENU_CATEGORY_ALL);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const busyRef = useRef<string | null>(null);
  const busy = busyId !== null;

  const categoryMap = useMemo(() => {
    const map = new Map<string, Category>();
    for (const category of menu.categories) map.set(category.id, category);
    return map;
  }, [menu.categories]);

  const counts = useMemo(() => {
    const map = new Map<string, number>();
    for (const dish of menu.dishes) {
      map.set(dish.category, (map.get(dish.category) ?? 0) + 1);
    }
    return map;
  }, [menu.dishes]);

  useEffect(() => {
    if (
      filter !== MENU_CATEGORY_ALL &&
      !menu.categories.some((category) => category.id === filter)
    ) {
      setFilter(MENU_CATEGORY_ALL);
    }
  }, [filter, menu.categories]);

  const filteredDishes = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    return menu.dishes.filter((dish) => {
      if (filter !== MENU_CATEGORY_ALL && dish.category !== filter) return false;
      if (!keyword) return true;
      const category = categoryMap.get(dish.category);
      const haystack = [
        dish.name,
        dish.tag,
        dish.description,
        dish.difficulty,
        dish.emoji,
        category ? category.name : ''
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(keyword);
    });
  }, [categoryMap, filter, menu.dishes, search]);

  const filtering = filter !== MENU_CATEGORY_ALL || search.trim() !== '';
  let dishSummary: string;
  if (menu.dishes.length === 0) {
    dishSummary = '菜单里还没有菜品，点右上角「新增菜品」加第一道菜。';
  } else if (filtering) {
    dishSummary = `找到 ${filteredDishes.length} 道菜（共 ${menu.dishes.length} 道）。`;
  } else {
    dishSummary = `共 ${menu.dishes.length} 道菜 · ${menu.categories.length} 个分类。`;
  }

  const clearFilters = () => {
    setSearch('');
    setFilter(MENU_CATEGORY_ALL);
  };

  const handleAddDish = () => {
    if (busyRef.current) return;
    if (menu.categories.length === 0) {
      pushToast('还没有分类，请先新增一个分类。', 'error');
      return;
    }
    setNotice('');
    onAddDish();
  };

  const handleAddCategory = () => {
    if (busyRef.current) return;
    setNotice('');
    onAddCategory();
  };

  const handleEditDish = (dish: Dish) => {
    if (busyRef.current) return;
    setNotice('');
    onEditDish(dish);
  };

  const handleEditCategory = (category: Category) => {
    if (busyRef.current) return;
    setNotice('');
    onEditCategory(category);
  };

  const handleDeleteDish = async (dish: Dish) => {
    if (busyRef.current) return;
    const confirmed = await askConfirm({
      title: '删除这道菜？',
      text: `「${dish.name}」会从菜单和点餐页同时消失，删除后没法恢复。`,
      okText: '删除菜品',
      cancelText: '再想想',
      danger: true
    });
    if (!confirmed || busyRef.current) return;

    const key = `dish:${dish.id}`;
    busyRef.current = key;
    setBusyId(key);
    try {
      const result = await api.deleteDish(dish.id);
      onMenuApplied(result, result.serverTime);
      setNotice('');
      pushToast(`已删除：${dish.name}`, 'success');
    } catch (error) {
      const message = describeError(error, '删除菜品失败，请再试一次。');
      setNotice(message);
      pushToast(message, 'error');
      if (isMissingOrConflictError(error)) onSyncMenu();
    } finally {
      busyRef.current = null;
      setBusyId(null);
    }
  };

  const handleDeleteCategory = async (category: Category) => {
    if (busyRef.current) return;
    const count = counts.get(category.id) ?? 0;
    let text = `「${category.name}」会从菜单和点餐页同时消失。`;
    if (count > 0) {
      text = `「${category.name}」下面还有 ${count} 道菜。有菜品的分类服务端不会允许删除，需要先把这些菜移到别的分类或删除。`;
    } else if (menu.categories.length <= 1) {
      text = '这是菜单里最后一个分类。服务端要求至少保留一个分类，所以删除会被拒绝。';
    }

    const confirmed = await askConfirm({
      title: '删除这个分类？',
      text,
      okText: '删除分类',
      cancelText: '再想想',
      danger: true
    });
    if (!confirmed || busyRef.current) return;

    const key = `category:${category.id}`;
    busyRef.current = key;
    setBusyId(key);
    try {
      const result = await api.deleteCategory(category.id);
      onMenuApplied(result, result.serverTime);
      setNotice('');
      pushToast(`已删除分类：${category.name}`, 'success');
    } catch (error) {
      const message = describeError(error, '删除分类失败，请再试一次。');
      setNotice(message);
      pushToast(message, 'error');
      if (isMissingOrConflictError(error)) onSyncMenu();
    } finally {
      busyRef.current = null;
      setBusyId(null);
    }
  };

  return (
    <section
      id="panelMenu"
      className="k-panel"
      role="tabpanel"
      aria-labelledby="tabMenu"
      hidden={hidden}
      data-testid="menu-panel"
    >
      <div className="k-panel-inner">
        {notice ? (
          <div className="k-notice" id="menuNotice" role="alert" data-testid="menu-notice">
            <span>{notice}</span>
            <button
              className="k-notice-close"
              type="button"
              onClick={() => setNotice('')}
              aria-label="关闭提示"
              data-action="dismiss-notice"
              data-testid="dismiss-notice"
            >
              ×
            </button>
          </div>
        ) : null}

        <div className="k-menu-intro">
          <div>
            <h2>菜单管理</h2>
            <p>改动会立即同步到点餐页，不用重启服务。</p>
          </div>
          <button
            className="k-btn k-btn-primary"
            type="button"
            onClick={handleAddDish}
            disabled={busy}
            data-action="add-dish"
            data-testid="add-dish"
          >
            <Icon name="plus" /> 新增菜品
          </button>
        </div>

        <section className="k-block" aria-labelledby="categoryTitle">
          <div className="k-block-head">
            <div>
              <h2 id="categoryTitle">分类</h2>
              <p>还有菜品的分类，或最后一个分类，都不能删除。</p>
            </div>
            <button
              className="k-btn k-btn-ghost k-btn-sm"
              type="button"
              onClick={handleAddCategory}
              disabled={busy}
              data-action="add-category"
              data-testid="add-category"
            >
              <Icon name="plus" /> 新增分类
            </button>
          </div>

          <div className="k-categories">
            {menu.categories.length === 0 ? (
              <div className="k-empty k-empty--slim">
                <h3>还没有分类</h3>
                <p>先新增一个分类，再把菜品放进去。</p>
              </div>
            ) : (
              menu.categories.map((category) => {
                const count = counts.get(category.id) ?? 0;
                const itemBusy = busyId === `category:${category.id}`;
                return (
                  <article
                    className="k-category"
                    key={category.id}
                    aria-busy={itemBusy || undefined}
                    data-testid={`category-card-${category.id}`}
                  >
                    <span className="k-category-emoji" aria-hidden="true">
                      {category.emoji || '🍽️'}
                    </span>
                    <div className="k-category-main">
                      <div className="k-category-name">{category.name}</div>
                      <div className="k-category-count">
                        {count > 0 ? `${count} 道菜` : '暂无菜品'}
                      </div>
                    </div>
                    <div className="k-category-actions">
                      <button
                        className="k-btn k-btn-ghost k-btn-xs"
                        type="button"
                        onClick={() => handleEditCategory(category)}
                        aria-label={`编辑分类 ${category.name}`}
                        disabled={busy}
                        data-action="edit-category"
                        data-id={category.id}
                        data-testid={`edit-category-${category.id}`}
                      >
                        <Icon name="edit" /> 编辑
                      </button>
                      <button
                        className="k-btn k-btn-danger-ghost k-btn-xs"
                        type="button"
                        onClick={() => void handleDeleteCategory(category)}
                        aria-label={`删除分类 ${category.name}`}
                        disabled={busy}
                        data-action="delete-category"
                        data-id={category.id}
                        data-testid={`delete-category-${category.id}`}
                      >
                        <Icon name="trash" /> {itemBusy ? '删除中…' : '删除'}
                      </button>
                    </div>
                  </article>
                );
              })
            )}
          </div>
        </section>

        <section className="k-block" aria-labelledby="dishTitle">
          <div className="k-block-head">
            <div>
              <h2 id="dishTitle">菜品</h2>
              <p id="dishSummary">{dishSummary}</p>
            </div>
          </div>

          <div className="k-toolbar">
            <label className="k-search" htmlFor="dishSearch">
              <Icon name="search" />
              <span className="k-sr-only">搜索菜品</span>
              <input
                type="search"
                id="dishSearch"
                placeholder="搜菜名、标签、描述…"
                autoComplete="off"
                maxLength={40}
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                data-testid="dish-search"
              />
            </label>
            <div
              className="k-filter-chips"
              role="group"
              aria-label="按分类筛选菜品"
            >
              <button
                className={`k-chip${filter === MENU_CATEGORY_ALL ? ' is-active' : ''}`}
                type="button"
                onClick={() => setFilter(MENU_CATEGORY_ALL)}
                aria-pressed={filter === MENU_CATEGORY_ALL}
                data-action="filter-category"
                data-category={MENU_CATEGORY_ALL}
                data-testid="category-filter-all"
              >
                <span>全部</span>
                <span className="k-chip-count">{menu.dishes.length}</span>
              </button>
              {menu.categories.map((category) => {
                const active = filter === category.id;
                return (
                  <button
                    className={`k-chip${active ? ' is-active' : ''}`}
                    key={category.id}
                    type="button"
                    onClick={() => setFilter(category.id)}
                    aria-pressed={active}
                    data-action="filter-category"
                    data-category={category.id}
                    data-testid={`category-filter-${category.id}`}
                  >
                    <span aria-hidden="true">{category.emoji || '🍽️'}</span>
                    <span>{category.name}</span>
                    <span className="k-chip-count">{counts.get(category.id) ?? 0}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="k-dish-grid">
            {menu.dishes.length === 0 ? (
              <div className="k-empty">
                <span className="k-empty-art" aria-hidden="true">
                  🍽️
                </span>
                <h3>菜单还是空的</h3>
                <p>点「新增菜品」加第一道菜，点餐页马上就能看到。</p>
              </div>
            ) : filteredDishes.length === 0 ? (
              <div className="k-empty">
                <span className="k-empty-art" aria-hidden="true">
                  🔎
                </span>
                <h3>没有找到匹配的菜品</h3>
                <p>换个关键词，或者清空当前筛选。</p>
                <button
                  className="k-btn k-btn-ghost k-btn-sm"
                  type="button"
                  onClick={clearFilters}
                  data-action="clear-filters"
                  data-testid="clear-filters"
                >
                  清空筛选
                </button>
              </div>
            ) : (
              filteredDishes.map((dish) => {
                const category = categoryMap.get(dish.category);
                const itemBusy = busyId === `dish:${dish.id}`;
                return (
                  <article
                    className="k-dish"
                    key={dish.id}
                    aria-busy={itemBusy || undefined}
                    data-testid={`dish-card-${dish.id}`}
                  >
                    <DishThumb dish={dish} />
                    <div className="k-dish-body">
                      <div className="k-dish-top">
                        <h3 className="k-dish-name">{dish.name}</h3>
                        <span className="k-dish-cat">
                          {category
                            ? `${category.emoji || '🍽️'} ${category.name}`
                            : '未分类'}
                        </span>
                      </div>
                      {dish.tag ? <span className="k-dish-tag">{dish.tag}</span> : null}
                      {dish.description ? (
                        <p className="k-dish-desc">{dish.description}</p>
                      ) : null}
                      <div className="k-dish-meta">
                        <span className="k-dish-meta-item">
                          <Icon name="clock" /> {Number(dish.minutes) || 10} 分钟
                        </span>
                        <span className="k-dish-meta-item">
                          {dish.difficulty || '简单'}
                        </span>
                        {dish.calories !== null && dish.calories !== undefined ? (
                          <span className="k-dish-meta-item">
                            约 {dish.calories} 千卡/份
                          </span>
                        ) : null}
                        {dish.ingredients.length > 0 ? (
                          <span className="k-dish-meta-item">
                            {dish.ingredients.length} 项配料
                          </span>
                        ) : null}
                        {dish.steps.length > 0 ? (
                          <span className="k-dish-meta-item">
                            {dish.steps.length} 步做法
                          </span>
                        ) : null}
                      </div>
                      <div className="k-dish-actions">
                        <button
                          className="k-btn k-btn-ghost k-btn-xs"
                          type="button"
                          onClick={() => handleEditDish(dish)}
                          aria-label={`编辑菜品 ${dish.name}`}
                          disabled={busy}
                          data-action="edit-dish"
                          data-id={dish.id}
                          data-testid={`edit-dish-${dish.id}`}
                        >
                          <Icon name="edit" /> 编辑
                        </button>
                        <button
                          className="k-btn k-btn-danger-ghost k-btn-xs"
                          type="button"
                          onClick={() => void handleDeleteDish(dish)}
                          aria-label={`删除菜品 ${dish.name}`}
                          disabled={busy}
                          data-action="delete-dish"
                          data-id={dish.id}
                          data-testid={`delete-dish-${dish.id}`}
                        >
                          <Icon name="trash" /> {itemBusy ? '删除中…' : '删除'}
                        </button>
                      </div>
                    </div>
                  </article>
                );
              })
            )}
          </div>
        </section>
      </div>
    </section>
  );
}

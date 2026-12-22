import { useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api';
import type { Category, KitchenDish } from '../../types';
import { describeError } from './format';
import { trapTabKey, useDialogMount, useEscapeKey } from './hooks';
import { Icon } from './icons';

export interface KitchenDishDetailSheetProps {
  dishId: string;
  fallbackName: string;
  categories: Category[];
  onClose: () => void;
  onEdit: (dish: KitchenDish) => void;
  /** 只有主理人能编辑菜品；普通后厨只看做法。 */
  canEdit?: boolean;
}

/** 后厨只读菜品详情：做法、配料、简介和热量；点餐端不显示这些内容。 */
export function KitchenDishDetailSheet({
  dishId,
  fallbackName,
  categories,
  onClose,
  onEdit,
  canEdit = true
}: KitchenDishDetailSheetProps) {
  const overlayRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const overlayPointerDownRef = useRef(false);
  const overlayPointerUpRef = useRef(false);
  const [dish, setDish] = useState<KitchenDish | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reloadToken, setReloadToken] = useState(0);

  useDialogMount(dialogRef);
  useEscapeKey(true, (event) => {
    event.preventDefault();
    event.stopPropagation();
    onClose();
  });

  useEffect(() => {
    const controller = new AbortController();
    let alive = true;
    setLoading(true);
    setError('');
    api
      .getKitchenDish(dishId, { signal: controller.signal })
      .then((result) => {
        if (!alive) return;
        setDish(result.dish);
        setLoading(false);
      })
      .catch((requestError) => {
        if (!alive || controller.signal.aborted) return;
        setError(describeError(requestError, '读取菜品失败，请再试一次。'));
        setLoading(false);
      });
    return () => {
      alive = false;
      controller.abort();
    };
  }, [dishId, reloadToken]);

  const categoryName = dish
    ? categories.find((category) => category.id === dish.category)?.name || ''
    : '';

  return (
    <div
      className="k-sheet-overlay"
      ref={overlayRef}
      onMouseDown={(event) => {
        overlayPointerDownRef.current = event.target === overlayRef.current;
      }}
      onMouseUp={(event) => {
        overlayPointerUpRef.current = event.target === overlayRef.current;
      }}
      onClick={(event) => {
        const closeFromBackdrop =
          overlayPointerDownRef.current &&
          overlayPointerUpRef.current &&
          event.target === overlayRef.current;
        overlayPointerDownRef.current = false;
        overlayPointerUpRef.current = false;
        if (closeFromBackdrop) onClose();
      }}
    >
      <div
        className="k-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="kitchenDishTitle"
        tabIndex={-1}
        ref={dialogRef}
        onKeyDown={(event) => trapTabKey(event, dialogRef.current)}
        data-testid="kitchen-dish-detail"
      >
        <div className="k-sheet-head">
          <div>
            <h2 id="kitchenDishTitle">{dish?.name || fallbackName || '菜品详情'}</h2>
          </div>
          <button
            className="k-sheet-close"
            type="button"
            onClick={onClose}
            aria-label="关闭菜品详情"
            data-testid="kitchen-dish-detail-close"
          >
            <Icon name="close" />
          </button>
        </div>

        <div className="k-sheet-body">
          {loading ? (
            <p className="k-dish-detail-loading" role="status">
              正在读取…
            </p>
          ) : error ? (
            <div className="k-dish-detail-error" role="alert">
              <p>{error}</p>
              <button
                className="k-btn k-btn-ghost k-btn-sm"
                type="button"
                onClick={() => setReloadToken((value) => value + 1)}
                data-testid="kitchen-dish-detail-retry"
              >
                再试一次
              </button>
            </div>
          ) : dish ? (
            <div className="k-dish-detail">
              <div className="k-dish-detail-top">
                <span className="k-dish-detail-emoji" aria-hidden="true">
                  {dish.emoji || '🍽️'}
                </span>
                <div className="k-dish-detail-meta">
                  {dish.tag ? <span>{dish.tag}</span> : null}
                  <span>约 {dish.minutes} 分钟</span>
                  <span>{dish.difficulty || '简单'}</span>
                  {categoryName ? <span>{categoryName}</span> : null}
                </div>
              </div>

              <section className="k-dish-detail-section" aria-labelledby="kitchenDishStepsTitle">
                <h3 id="kitchenDishStepsTitle">做法</h3>
                {dish.steps.length > 0 ? (
                  <ol className="k-dish-steps">
                    {dish.steps.map((step, index) => (
                      <li key={index}>
                        <span className="k-dish-step-index" aria-hidden="true">
                          {index + 1}
                        </span>
                        <span>{step}</span>
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p className="k-dish-detail-empty">还没有做法</p>
                )}
              </section>

              {dish.ingredients.length > 0 ? (
                <section className="k-dish-detail-section" aria-labelledby="kitchenDishIngredientsTitle">
                  <h3 id="kitchenDishIngredientsTitle">配料</h3>
                  <ul className="k-dish-ingredient-list">
                    {dish.ingredients.map((ingredient, index) => (
                      <li key={`${ingredient.name}-${index}`}>
                        <span>{ingredient.name}</span>
                        {ingredient.amount ? <em>{ingredient.amount}</em> : null}
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}

              {dish.description ? (
                <section className="k-dish-detail-section" aria-labelledby="kitchenDishDescriptionTitle">
                  <h3 id="kitchenDishDescriptionTitle">简介</h3>
                  <p className="k-dish-detail-desc">{dish.description}</p>
                </section>
              ) : null}

              {dish.calories !== null ? (
                <section className="k-dish-detail-section" aria-labelledby="kitchenDishCaloriesTitle">
                  <h3 id="kitchenDishCaloriesTitle">热量</h3>
                  <p className="k-dish-detail-calories">{dish.calories} 千卡/份</p>
                </section>
              ) : null}
            </div>
          ) : null}
        </div>

        <div className="k-sheet-foot">
          {dish && canEdit ? (
            <button
              className="k-btn k-btn-primary"
              type="button"
              onClick={() => onEdit(dish)}
              data-testid="kitchen-dish-detail-edit"
            >
              <Icon name="edit" /> 编辑菜品
            </button>
          ) : null}
          <button className="k-btn k-btn-ghost" type="button" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}

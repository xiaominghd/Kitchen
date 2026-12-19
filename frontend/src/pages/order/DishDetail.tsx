import { useRef, useState } from 'react';
import type { Dish } from '../../types';
import { artStyle } from './utils';
import { DishArtView, useDishImage } from './DishArt';
import { Icon } from './Icons';
import { useModalLayer } from './useModalLayer';

export interface DishDetailProps {
  dish: Dish;
  categoryName: string;
  cartQuantity: number;
  activeOrderNumber: number | null;
  onClose: () => void;
  onAdd: (quantity: number) => void;
}

/**
 * 菜品详情弹层：桌面居中弹窗、手机底部抽屉。
 * 图片/配料/热量/步骤都来自同一份菜单数据，菜单 SSE 更新时详情同步刷新。
 */
export default function DishDetail({
  dish,
  categoryName,
  cartQuantity,
  activeOrderNumber,
  onClose,
  onAdd
}: DishDetailProps) {
  const [quantity, setQuantity] = useState(1);
  const panelRef = useRef<HTMLDivElement>(null);
  const image = useDishImage(dish.image);
  const style = artStyle(dish.colors);
  const ingredients = Array.isArray(dish.ingredients) ? dish.ingredients : [];
  const steps = Array.isArray(dish.steps) ? dish.steps : [];
  const calories = dish.calories;
  const minutes = Number(dish.minutes) || 10;

  useModalLayer({
    active: true,
    panelRef,
    onEscape: onClose,
    fallbackFocusSelector: '#menuTitle'
  });

  return (
    <div className="dish-detail-layer">
      <div
        className="layer-backdrop"
        aria-hidden="true"
        onClick={onClose}
      />
      <div
        className="dish-detail-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="dish-detail-title"
        tabIndex={-1}
        ref={panelRef}
        data-testid="dish-detail"
      >
        <button
          className="icon-btn dish-detail-close"
          type="button"
          aria-label="关闭菜品详情"
          onClick={onClose}
          data-testid="dish-detail-close"
        >
          <Icon name="close" />
        </button>

        <div
          className="dish-detail-scroll"
          role="region"
          aria-label="菜品详情内容"
          tabIndex={0}
        >
          <div
            className={`dish-detail-media${
              image.showImage ? ' has-image' : ''
            }`}
            style={style}
          >
            <DishArtView
              dish={dish}
              variant="detail"
              src={image.src}
              showImage={image.showImage}
              onError={image.onError}
            />
          </div>

          <div className="dish-detail-content">
            <div className="dish-detail-heading">
              <div className="dish-detail-heading-main">
                <h2 id="dish-detail-title" data-testid="dish-detail-title">
                  {dish.name}
                </h2>
              </div>
              {dish.tag ? (
                <span className="dish-tag dish-detail-tag">{dish.tag}</span>
              ) : null}
            </div>

            <div className="dish-detail-meta">
              <span className="dish-detail-meta-chip">
                <Icon name="clock" /> 约 {minutes} 分钟
              </span>
              <span className="dish-detail-meta-chip">
                <Icon name="sparkles" /> {dish.difficulty || '简单'}
              </span>
            </div>

            {dish.description ? (
              <p className="dish-detail-desc">{dish.description}</p>
            ) : (
              <p className="dish-detail-desc dish-detail-desc-empty">
                这道菜还没有写介绍，先看看配料和做法吧。
              </p>
            )}

            <section
              className="dish-detail-section"
              aria-labelledby="dish-detail-calories-title"
              data-testid="dish-detail-calories"
            >
              <h3 id="dish-detail-calories-title">热量</h3>
              {calories != null && Number.isFinite(Number(calories)) ? (
                <p className="dish-detail-calories-value">
                  约 <strong>{calories}</strong> 千卡/份
                </p>
              ) : (
                <p className="dish-detail-empty">热量待补充（未填写）</p>
              )}
            </section>

            <section
              className="dish-detail-section"
              aria-labelledby="dish-detail-ingredients-title"
              data-testid="dish-detail-ingredients"
            >
              <h3 id="dish-detail-ingredients-title">配料</h3>
              {ingredients.length > 0 ? (
                <ul className="ingredient-list">
                  {ingredients.map((ingredient, index) => (
                    <li
                      className="ingredient-item"
                      key={`${ingredient.name}-${index}`}
                    >
                      <span className="ingredient-name">
                        {ingredient.name}
                      </span>
                      {ingredient.amount ? (
                        <span className="ingredient-amount">
                          {ingredient.amount}
                        </span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="dish-detail-empty">配料信息还没有补充</p>
              )}
            </section>

            <section
              className="dish-detail-section"
              aria-labelledby="dish-detail-steps-title"
              data-testid="dish-detail-steps"
            >
              <h3 id="dish-detail-steps-title">制作方法</h3>
              {steps.length > 0 ? (
                <ol className="step-list">
                  {steps.map((step, index) => (
                    <li className="step-item" key={index}>
                      {step}
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="dish-detail-empty">制作方法还没有补充</p>
              )}
            </section>

            {categoryName ? (
              <p className="dish-detail-category">
                所属分类：{categoryName}
              </p>
            ) : null}
          </div>
        </div>

        <footer className="dish-detail-foot">
          <div className="dish-detail-summary">
            <span
              className="dish-detail-cart-count"
              data-testid="dish-detail-cart-count"
            >
              购物车里已有 <strong>{cartQuantity}</strong> 份
            </span>
            <span className="dish-detail-hint">
              {activeOrderNumber
                ? `确认后会并进订单 #${activeOrderNumber}`
                : '每道最多 9 份'}
            </span>
          </div>
          <div className="dish-detail-actions">
            <div
              className="stepper dish-detail-stepper"
              role="group"
              aria-label={`${dish.name} 份数`}
            >
              <button
                className="stepper-btn"
                type="button"
                aria-label="减少一份"
                disabled={quantity <= 1}
                onClick={() => setQuantity((value) => Math.max(1, value - 1))}
                data-testid="dish-detail-qty-minus"
              >
                <Icon name="minus" />
              </button>
              <span
                className="stepper-qty"
                aria-live="polite"
                data-testid="dish-detail-qty-value"
              >
                {quantity}
              </span>
              <button
                className="stepper-btn"
                type="button"
                aria-label="增加一份"
                disabled={quantity >= 9}
                onClick={() => setQuantity((value) => Math.min(9, value + 1))}
                data-testid="dish-detail-qty-plus"
              >
                <Icon name="plus" />
              </button>
            </div>
            <button
              className="btn btn-primary dish-detail-add"
              type="button"
              onClick={() => onAdd(quantity)}
              data-testid="dish-detail-add-button"
            >
              <Icon name="plus" />
              {activeOrderNumber ? '加菜' : '加入购物车'}
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}

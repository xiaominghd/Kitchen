import type { Dish } from '../../types';
import { artStyle } from './utils';
import { DishArtView, useDishImage } from './DishArt';
import { Icon } from './Icons';

export interface DishCardProps {
  dish: Dish;
  qty: number;
  favorited: boolean;
  picked: boolean;
  onOpen: (dishId: string) => void;
  onAdd: (dishId: string) => void;
  onDecrement: (dishId: string) => void;
  onToggleFavorite: (dishId: string) => void;
}

/**
 * 菜品卡片。
 * 卡片主体用一个透明的覆盖按钮打开详情；爱心、加减按钮在更高层级，
 * 点击它们不会误触详情。
 */
export default function DishCard({
  dish,
  qty,
  favorited,
  picked,
  onOpen,
  onAdd,
  onDecrement,
  onToggleFavorite
}: DishCardProps) {
  const image = useDishImage(dish.image);
  const minutes = Number(dish.minutes) || 10;

  return (
    <article
      className={`dish-card${qty > 0 ? ' is-chosen' : ''}${
        picked ? ' is-picked' : ''
      }`}
      id={`dish-card-${dish.id}`}
      data-dish-id={dish.id}
      data-testid={`dish-card-${dish.id}`}
      style={artStyle(dish.colors)}
    >
      <button
        className="dish-card-open"
        type="button"
        aria-label={`查看菜品详情：${dish.name}`}
        onClick={() => onOpen(dish.id)}
        data-testid={`dish-open-${dish.id}`}
      />

      <div className={`dish-art${image.showImage ? ' has-image' : ''}`}>
        <DishArtView
          dish={dish}
          variant="card"
          src={image.src}
          showImage={image.showImage}
          onError={image.onError}
        />
        <button
          className={`fav-btn${favorited ? ' is-active' : ''}`}
          type="button"
          aria-pressed={favorited}
          aria-label={`${favorited ? '取消收藏' : '收藏'}菜品：${dish.name}`}
          onClick={() => onToggleFavorite(dish.id)}
          data-testid={`fav-button-${dish.id}`}
        >
          <Icon name="heart" />
        </button>
      </div>

      <div className="dish-info">
        <div className="dish-meta">
          {dish.tag ? <span className="dish-tag">{dish.tag}</span> : null}
          <span className="dish-difficulty">{dish.difficulty || '简单'}</span>
        </div>
        <h3 className="dish-name">{dish.name}</h3>
        {dish.description ? (
          <p className="dish-desc">{dish.description}</p>
        ) : null}
        <div className="dish-foot">
          <span className="dish-time">
            <Icon name="clock" /> 约 {minutes} 分钟
          </span>
          {qty > 0 ? (
            <div
              className="stepper"
              role="group"
              aria-label={`${dish.name} 数量`}
            >
              <button
                className="stepper-btn"
                type="button"
                aria-label={`减少一份${dish.name}`}
                onClick={() => onDecrement(dish.id)}
                data-testid={`dish-dec-${dish.id}`}
              >
                <Icon name="minus" />
              </button>
              <span
                className="stepper-qty"
                aria-live="polite"
                data-testid={`dish-qty-${dish.id}`}
              >
                {qty}
              </span>
              <button
                className="stepper-btn"
                type="button"
                aria-label={`再加一份${dish.name}`}
                onClick={() => onAdd(dish.id)}
                data-testid={`dish-add-${dish.id}`}
              >
                <Icon name="plus" />
              </button>
            </div>
          ) : (
            <button
              className="add-btn"
              type="button"
              aria-label={`把${dish.name}加入这一桌`}
              onClick={() => onAdd(dish.id)}
              data-testid={`dish-add-${dish.id}`}
            >
              <Icon name="plus" />
              <span>加入</span>
            </button>
          )}
        </div>
      </div>
    </article>
  );
}

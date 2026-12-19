import { useEffect, useState } from 'react';
import type { Dish } from '../../types';
import { DefaultDishCover } from './DefaultDishCover';

/**
 * 菜单列表里的菜品缩略图：有上传图显示上传图；
 * 没有图或图片加载失败时回退到默认 Logo 封面。
 */
export function DishThumb({ dish }: { dish: Dish }) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [dish.image]);

  return (
    <div className="k-dish-thumb">
      {dish.image && !failed ? (
        <img
          src={dish.image}
          alt={dish.name}
          loading="lazy"
          onError={() => setFailed(true)}
        />
      ) : (
        <DefaultDishCover
          emoji={dish.emoji}
          colors={dish.colors}
          alt={`${dish.name} 的默认封面`}
        />
      )}
    </div>
  );
}

import { useCallback, useState } from 'react';
import type { Dish } from '../../types';
import { BrandMark } from './Icons';

/**
 * 菜品图片加载状态：上传图片失败时自动回退到默认 Logo 封面。
 * 图片路径变更为新的 URL 后会重新尝试加载。
 */
export function useDishImage(image: string | null): {
  src: string | null;
  showImage: boolean;
  onError: () => void;
} {
  const [failedImage, setFailedImage] = useState<string | null>(null);
  const src = image && image.trim() ? image.trim() : null;
  const showImage = Boolean(src && failedImage !== src);
  const onError = useCallback(() => {
    if (src) setFailedImage(src);
  }, [src]);

  return { src, showImage, onError };
}

export interface DishArtViewProps {
  dish: Pick<Dish, 'name' | 'emoji' | 'image'>;
  variant: 'card' | 'detail';
  src: string | null;
  showImage: boolean;
  onError: () => void;
}

/**
 * 图片区域的内容：优先上传图片；没有图片或图片加载失败时显示
 * 品牌 Logo + 菜品 emoji 的默认封面。
 */
export function DishArtView({
  dish,
  variant,
  src,
  showImage,
  onError
}: DishArtViewProps) {
  if (showImage && src) {
    return (
      <img
        className={`dish-art-img dish-art-img-${variant}`}
        src={src}
        alt={dish.name}
        loading={variant === 'card' ? 'lazy' : 'eager'}
        decoding="async"
        draggable={false}
        onError={onError}
        data-testid={
          variant === 'detail' ? 'dish-image-detail' : 'dish-image-card'
        }
      />
    );
  }

  return (
    <>
      <span
        className={`dish-logo-badge dish-logo-badge-${variant}`}
        aria-hidden="true"
      >
        <BrandMark className="dish-logo-svg" />
      </span>
      <span
        className={
          variant === 'detail' ? 'dish-detail-emoji' : 'dish-emoji'
        }
        aria-hidden="true"
      >
        {dish.emoji || '🍽️'}
      </span>
    </>
  );
}

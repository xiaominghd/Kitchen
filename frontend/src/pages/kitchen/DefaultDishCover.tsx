import type { CSSProperties } from 'react';
import { safeColors } from './format';
import { BrandMark } from './icons';

export interface DefaultDishCoverProps {
  emoji: string;
  colors: [string, string];
  /** 给屏幕阅读器的说明，例如「番茄牛腩的默认封面」。 */
  alt: string;
  className?: string;
}

/**
 * 没有上传图片（或图片加载失败）时使用的默认 Logo 封面：
 * 沿用菜品配色渐变 + 品牌 Logo + 菜品 emoji。
 */
export function DefaultDishCover({ emoji, colors, alt, className }: DefaultDishCoverProps) {
  const [from, to] = safeColors(colors);
  const style = {
    '--dish-a': from,
    '--dish-b': to
  } as CSSProperties;

  return (
    <span
      className={className ? `k-default-cover ${className}` : 'k-default-cover'}
      style={style}
      role="img"
      aria-label={alt}
    >
      <span className="k-default-cover-brand" aria-hidden="true">
        <BrandMark />
      </span>
      <span className="k-default-cover-emoji" aria-hidden="true">
        {emoji || '🍽️'}
      </span>
    </span>
  );
}

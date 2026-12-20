import { useEffect, useState } from 'react';

export interface PhotoWithRetryProps {
  src: string;
  alt: string;
  className?: string;
  fallbackClassName?: string;
  loading?: 'eager' | 'lazy';
}

/**
 * 受保护照片的展示组件：正常时渲染普通 img，加载失败时显示可点击重试的占位。
 * 默认懒加载；调用方通过 class 控制图片和失败占位的尺寸。
 */
export function PhotoWithRetry({
  src,
  alt,
  className,
  fallbackClassName,
  loading = 'lazy'
}: PhotoWithRetryProps) {
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    setFailed(false);
    setAttempt(0);
  }, [src]);

  if (failed) {
    return (
      <button
        className={fallbackClassName}
        type="button"
        aria-label={`${alt}加载失败，点击重试`}
        onClick={() => {
          setFailed(false);
          setAttempt((value) => value + 1);
        }}
      >
        <span>照片加载失败</span>
        <span>点击重试</span>
      </button>
    );
  }

  return (
    <img
      key={attempt}
      className={className}
      src={src}
      alt={alt}
      loading={loading}
      onError={() => setFailed(true)}
    />
  );
}

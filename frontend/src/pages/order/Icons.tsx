import type { ReactNode } from 'react';

/**
 * 点餐页用到的小图标与品牌标记。
 * 全部为内联 SVG，不依赖远程字体/图标库。
 */

const ICONS = {
  plus: <path d="M12 5v14M5 12h14" />,
  minus: <path d="M5 12h14" />,
  heart: (
    <path d="M12 20s-7-4.4-7-9.3A3.9 3.9 0 0 1 12 8a3.9 3.9 0 0 1 7 2.7C19 15.6 12 20 12 20Z" />
  ),
  close: <path d="M6 6l12 12M18 6 6 18" />,
  clock: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3.1 1.9" />
    </>
  ),
  bell: (
    <>
      <path d="M6.5 16.5h11l-1.2-1.7V10a4.3 4.3 0 0 0-8.6 0v4.8l-1.2 1.7Z" />
      <path d="M10 19.5a2 2 0 0 0 4 0" />
    </>
  ),
  refresh: (
    <path d="M20 12a8 8 0 1 1-2.3-5.6L20 8.5M20 4v4.5h-4.5" />
  ),
  message: (
    <path d="M20 11.5a7.5 7.5 0 0 1-8 7.5 9 9 0 0 1-3.2-.6L4 20l1.4-4A7.2 7.2 0 0 1 4.5 12a7.5 7.5 0 0 1 8-7.5 7.5 7.5 0 0 1 7.5 7Z" />
  ),
  camera: (
    <>
      <path d="M4 8.5h3L8.2 6h7.6L17 8.5h3v10.5H4V8.5Z" />
      <circle cx="12" cy="13.5" r="3.2" />
    </>
  ),
  star: (
    <path d="M12 3.5l2.7 5.5 6 .9-4.3 4.2 1 6-5.4-2.9-5.4 2.9 1-6L3.3 9.9l6-.9L12 3.5Z" />
  ),
  info: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 11v5M12 7.8h.01" />
    </>
  ),
  check: <path d="M5 12.5l4.5 4.5L19 7" />,
  sparkles: (
    <>
      <path d="M12 3l1.6 4.4L18 9l-4.4 1.6L12 15l-1.6-4.4L6 9l4.4-1.6L12 3Z" />
      <path d="M18.5 15l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8.8-2.2Z" />
    </>
  ),
  arrowLeft: <path d="M19 12H6M11 6l-6 6 6 6" />,
  arrowRight: <path d="M5 12h13M13 6l6 6-6 6" />,
  chevronDown: <path d="M6 9l6 6 6-6" />,
  search: (
    <>
      <circle cx="10.8" cy="10.8" r="6.3" />
      <path d="M15.6 15.6 20 20" />
    </>
  ),
  trash: (
    <>
      <path d="M4 7h16" />
      <path d="M9 7V5h6v2" />
      <path d="M7 7l1 13h8l1-13" />
      <path d="M10 11v6M14 11v6" />
    </>
  ),
  dice: (
    <>
      <rect x="4" y="4" width="16" height="16" rx="4" />
      <circle cx="8.6" cy="8.6" r=".85" fill="currentColor" stroke="none" />
      <circle cx="15.4" cy="8.6" r=".85" fill="currentColor" stroke="none" />
      <circle cx="12" cy="12" r=".85" fill="currentColor" stroke="none" />
      <circle cx="8.6" cy="15.4" r=".85" fill="currentColor" stroke="none" />
      <circle cx="15.4" cy="15.4" r=".85" fill="currentColor" stroke="none" />
    </>
  ),
  list: (
    <>
      <path d="M8 6.5h12M8 12h12M8 17.5h12" />
      <path d="M4 6.5h.01M4 12h.01M4 17.5h.01" />
    </>
  ),
  history: (
    <>
      <path d="M4 12a8 8 0 1 0 2.3-5.6L4 8.5" />
      <path d="M4 4v4.5h4.5" />
      <path d="M12 8v4l2.7 1.6" />
    </>
  )
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof ICONS;

export function Icon({
  name,
  className = ''
}: {
  name: IconName;
  className?: string;
}) {
  return (
    <svg
      className={`icon ${className}`.trim()}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {ICONS[name]}
    </svg>
  );
}

/** AI 帮我选的小标记：一碗热饭 + 一点星芒。 */
export function AiMark({ className = '' }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <path
        d="M7 15h18c-.6 5.2-3.9 8.7-9 8.7S7.6 20.2 7 15Z"
        fill="currentColor"
      />
      <path
        d="M11.5 11.5c-1-1.1.9-1.7 0-2.9M16 11.5c-1-1.1.9-1.7 0-2.9M20.5 11.5c-1-1.1.9-1.7 0-2.9"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        opacity=".68"
      />
      <path
        d="M24.5 4.5l1.1 2.6 2.6 1.1-2.6 1.1-1.1 2.6-1.1-2.6-2.6-1.1 2.6-1.1Z"
        fill="currentColor"
      />
    </svg>
  );
}

/** 小两口食堂的品牌标记（碗与爱心），沿用旧点餐页的形状。 */
export function BrandMark({ className = '' }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 40 40"
      aria-hidden="true"
      focusable="false"
    >
      <path
        d="M15.5 13.4c-1.4-1.4 1.4-2.1 0-3.6M21.5 13.8c-1.4-1.4 1.4-2.1 0-3.6"
        fill="none"
        stroke="#FFF6E8"
        strokeWidth="1.5"
        strokeLinecap="round"
        opacity=".85"
      />
      <path
        d="M9.6 19.8h20.8c-.5 6.4-4.5 11-10.4 11s-9.9-4.6-10.4-11Z"
        fill="#FFF6E8"
      />
      <path
        d="M15.2 25.4c-1.8-1.2-2.9-2.1-2.9-3.3a1.5 1.5 0 0 1 2.9-.7 1.5 1.5 0 0 1 2.9.7c0 1.2-1.1 2.1-2.9 3.3Z"
        fill="#D96138"
      />
    </svg>
  );
}

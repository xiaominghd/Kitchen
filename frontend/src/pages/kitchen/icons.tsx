import type { ReactNode } from 'react';

export type IconName =
  | 'plus'
  | 'minus'
  | 'check'
  | 'flame'
  | 'bell'
  | 'close'
  | 'clock'
  | 'cart'
  | 'edit'
  | 'trash'
  | 'info'
  | 'sparkles'
  | 'image'
  | 'upload'
  | 'search'
  | 'arrowRight'
  | 'receipt'
  | 'book'
  | 'inbox'
  | 'camera'
  | 'key'
  | 'users'
  | 'logout'
  | 'up'
  | 'down'
  | 'star';

/**
 * 后厨页使用的线条图标。
 * 不使用 dangerouslySetInnerHTML，全部是真实的 React 元素。
 */
function iconPaths(name: IconName): ReactNode {
  switch (name) {
    case 'plus':
      return <path d="M12 5v14M5 12h14" />;
    case 'minus':
      return <path d="M5 12h14" />;
    case 'check':
      return <path d="M5 12.5l4.5 4.5L19 7" />;
    case 'flame':
      return (
        <path d="M12 3c1 3.2-3.6 4.6-3.6 9.2A3.6 3.6 0 0 0 12 16a3.6 3.6 0 0 0 3.6-3.8c0-2.7-1.9-4.1-2.3-6.2-.9 1.5-1.4 2.2-2.2 3.2C11.2 8 11.5 5.4 12 3Z" />
      );
    case 'bell':
      return (
        <>
          <path d="M6.5 16.5h11l-1.2-1.7V10a4.3 4.3 0 0 0-8.6 0v4.8l-1.2 1.7Z" />
          <path d="M10 19.5a2 2 0 0 0 4 0" />
        </>
      );
    case 'close':
      return <path d="M6 6l12 12M18 6L6 18" />;
    case 'clock':
      return (
        <>
          <circle cx="12" cy="12" r="8.5" />
          <path d="M12 7.5V12l3.1 1.9" />
        </>
      );
    case 'cart':
      return (
        <>
          <path d="M3.5 5h2l2 9.4a2 2 0 0 0 2 1.6h7a2 2 0 0 0 1.9-1.4L20 7.2H6.2" />
          <circle cx="9.2" cy="19.5" r="1.2" />
          <circle cx="17" cy="19.5" r="1.2" />
        </>
      );
    case 'edit':
      return (
        <>
          <path d="M4.5 19.5l4.3-.9L19 8.5 15.5 5 5.4 15.2 4.5 19.5Z" />
          <path d="M13.5 7l3.5 3.5" />
        </>
      );
    case 'trash':
      return <path d="M4 7h16M9 7V4.5h6V7M6.5 7l.8 12.5h9.4L17.5 7M10 11v5M14 11v5" />;
    case 'info':
      return (
        <>
          <circle cx="12" cy="12" r="8.5" />
          <path d="M12 11v5M12 7.8h.01" />
        </>
      );
    case 'sparkles':
      return (
        <>
          <path d="M12 3.5l1.7 4.7 4.8 1.7-4.8 1.7L12 16.3l-1.7-4.7-4.8-1.7 4.8-1.7L12 3.5Z" />
          <path d="M18.6 14.2l.8 2.1 2.1.8-2.1.8-.8 2.1-.8-2.1-2.1-.8 2.1-.8.8-2.1Z" />
        </>
      );
    case 'image':
      return (
        <>
          <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
          <circle cx="8.5" cy="9.5" r="1.5" />
          <path d="M4.5 17l4.6-4.3 3.2 2.8 2.6-2.3 4.6 3.8" />
        </>
      );
    case 'upload':
      return <path d="M12 16V5M7.5 9.5L12 5l4.5 4.5M5 19h14" />;
    case 'search':
      return (
        <>
          <circle cx="11" cy="11" r="6.5" />
          <path d="M16 16l4.5 4.5" />
        </>
      );
    case 'arrowRight':
      return <path d="M5 12h13M13 6l6 6-6 6" />;
    case 'receipt':
      return (
        <>
          <path d="M6 3.5h12v17l-2.2-1.4-1.9 1.4-1.9-1.4-1.9 1.4-1.9-1.4L6 20.5Z" />
          <path d="M9 8h6M9 12h6M9 16h3.5" />
        </>
      );
    case 'book':
      return (
        <>
          <path d="M5 5.5A1.5 1.5 0 0 1 6.5 4H19v16H6.5A1.5 1.5 0 0 1 5 18.5Z" />
          <path d="M9 8h6M9 12h4M5 16.5h5" />
        </>
      );
    case 'camera':
      return (
        <>
          <path d="M4 8.5h3L8.2 6h7.6L17 8.5h3v10.5H4V8.5Z" />
          <circle cx="12" cy="13.5" r="3.2" />
        </>
      );
    case 'inbox':
      return (
        <>
          <path d="M4 13.5 6.2 5h11.6L20 13.5v5H4v-5Z" />
          <path d="M4 13.5h4.5l1.2 2h4.6l1.2-2H20" />
        </>
      );
    case 'key':
      return (
        <>
          <circle cx="8" cy="12" r="3.5" />
          <path d="M11.5 12H21M17 12v3.5M20 12v2.5" />
        </>
      );
    case 'users':
      return (
        <>
          <circle cx="9" cy="8.5" r="3" />
          <path d="M3.8 19c.4-3 2.4-4.8 5.2-4.8s4.8 1.8 5.2 4.8" />
          <path d="M15.4 6.1a2.9 2.9 0 0 1 0 5.6M16.4 14.6c2 .5 3.4 2 3.8 4.4" />
        </>
      );
    case 'logout':
      return (
        <>
          <path d="M10 5H6.5A1.5 1.5 0 0 0 5 6.5v11A1.5 1.5 0 0 0 6.5 19H10" />
          <path d="M14 8l4 4-4 4M18 12H9" />
        </>
      );
    case 'up':
      return <path d="M6 14l6-6 6 6" />;
    case 'down':
      return <path d="M6 10l6 6 6-6" />;
    case 'star':
      return (
        <path d="M12 3.5l2.7 5.5 6 .9-4.3 4.2 1 6-5.4-2.9-5.4 2.9 1-6L3.3 9.9l6-.9L12 3.5Z" />
      );
    default:
      return null;
  }
}

export function Icon({ name, className }: { name: IconName; className?: string }) {
  return (
    <svg
      className={className ? `k-icon ${className}` : 'k-icon'}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {iconPaths(name)}
    </svg>
  );
}

/** 后厨品牌 Logo（沿用 v2 的锅 + 爱心 + 热气图形）。 */
export function BrandMark({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 48 48"
      aria-hidden="true"
      focusable="false"
    >
      <rect width="48" height="48" rx="14" fill="#E7633C" />
      <path
        d="M17.5 14c-2-2 2-3 0-5M24 15c-2-2 2-3 0-5M30.5 14c-2-2 2-3 0-5"
        fill="none"
        stroke="#FFF6E8"
        strokeWidth="2"
        strokeLinecap="round"
        opacity=".9"
      />
      <path d="M10.5 23h27c-.5 7-5.5 12.5-13.5 12.5S11 30 10.5 23Z" fill="#FFF6E8" />
      <path
        d="M21.4 28.7c-2.2-1.4-3.5-2.6-3.5-4a1.85 1.85 0 0 1 3.5-.75 1.85 1.85 0 0 1 3.5.75c0 1.4-1.3 2.6-3.5 4Z"
        fill="#E7633C"
      />
    </svg>
  );
}

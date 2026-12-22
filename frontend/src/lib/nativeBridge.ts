type NativeBridgeWindow = Window & {
  ReactNativeWebView?: {
    postMessage: (message: string) => void;
  };
};

type BackHandler = (event: KeyboardEvent) => void;

interface BackEntry {
  id: symbol;
  handleBack: BackHandler;
}

const BACK_EVENT = 'hellokitchen:back';
const entries: BackEntry[] = [];
let lastSentOpen: boolean | null = null;

function postModalState(): void {
  if (typeof window === 'undefined') return;
  const open = entries.length > 0;
  if (open === lastSentOpen) return;
  lastSentOpen = open;
  (window as NativeBridgeWindow).ReactNativeWebView?.postMessage(
    JSON.stringify({ type: 'hellokitchen:modal-state', open })
  );
}

function handleNativeBack(): void {
  const top = entries[entries.length - 1];
  if (!top) return;
  top.handleBack(
    new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true
    })
  );
}

if (typeof window !== 'undefined') {
  window.addEventListener(BACK_EVENT, handleNativeBack);
}

/**
 * 注册从安卓壳发来的返回键。
 *
 * 安卓 WebView 的返回键先问 H5：如果有打开的弹层，就关掉最上层弹层，
 * 没有弹层时才交还给 WebView 做历史后退。H5 同时把“当前是否有弹层”
 * 通过 ReactNativeWebView.postMessage 告诉壳。
 */
export function registerNativeBack(handleBack: BackHandler): () => void {
  const entry: BackEntry = { id: Symbol('native-back'), handleBack };
  entries.push(entry);
  postModalState();
  return () => {
    const index = entries.findIndex((item) => item.id === entry.id);
    if (index !== -1) entries.splice(index, 1);
    postModalState();
  };
}

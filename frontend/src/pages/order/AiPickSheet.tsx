import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { api, ApiError } from '../../lib/api';
import type { AiRecommendResponse } from '../../types';
import { AiMark, Icon } from './Icons';
import { useModalLayer } from './useModalLayer';

export interface AiPickSheetProps {
  onClose: () => void;
  onPicked: (payload: AiRecommendResponse) => void;
}

const EXAMPLES = [
  '低卡的简餐',
  '清淡一点，不想吃太油的',
  '下饭一点，想吃辣的',
  '两个人吃，有荤有素'
];

function friendlyError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === 'AI_NOT_CONFIGURED' || error.code === 'AI_DISABLED') {
      return 'AI 暂时不可用，先自己挑几道吧。';
    }
    if (error.code === 'AI_RATE_LIMITED') {
      return '问得有点频繁，过一会儿再试。';
    }
    if (error.code === 'AI_TIMEOUT') {
      return 'AI 想得有点久，稍后再试一次。';
    }
    return error.message || 'AI 没有选出来，再试一次吧。';
  }
  if (error instanceof Error) return error.message || 'AI 没有选出来，再试一次吧。';
  return 'AI 没有选出来，再试一次吧。';
}

/**
 * 点餐端「AI 帮我选」：输入要求，AI 从当前菜单里推荐菜品。
 * 推荐成功后由订单页直接把菜放进购物车并打开下单确认页。
 */
export default function AiPickSheet({ onClose, onPicked }: AiPickSheetProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const [requirements, setRequirements] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const trimmed = requirements.trim();

  useModalLayer({
    active: true,
    panelRef,
    onEscape: onClose,
    initialFocusSelector: '#aiPickInput',
    fallbackFocusSelector: '#menuTitle'
  });

  useEffect(
    () => () => {
      abortRef.current?.abort();
      abortRef.current = null;
    },
    []
  );

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy || !trimmed) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy(true);
    setError('');
    try {
      const payload = await api.recommendDishes(trimmed, {
        signal: controller.signal
      });
      if (abortRef.current !== controller) return;
      abortRef.current = null;
      setBusy(false);
      onPicked(payload);
    } catch (requestError) {
      if (controller.signal.aborted) return;
      if (abortRef.current !== controller) return;
      abortRef.current = null;
      setBusy(false);
      setError(friendlyError(requestError));
    }
  };

  return (
    <div
      className="ai-pick-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="ai-pick-sheet"
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="aiPickTitle"
        aria-busy={busy}
        tabIndex={-1}
        data-testid="ai-pick-sheet"
      >
        <header className="ai-pick-head">
          <div className="ai-pick-title-wrap">
            <span className="ai-pick-mark" aria-hidden="true">
              <AiMark />
            </span>
            <div>
              <p className="ai-pick-kicker">AI 帮我选</p>
              <h2 id="aiPickTitle">想吃点什么？</h2>
            </div>
          </div>
          <button
            className="ai-pick-close"
            type="button"
            onClick={onClose}
            aria-label="关闭 AI 帮我选"
            data-testid="ai-pick-close"
          >
            <Icon name="close" />
          </button>
        </header>

        <p className="ai-pick-lead">
          说出你的要求，AI 从今天的菜单里帮你挑。选好后会自动放进购物车，并打开下单页。
        </p>

        <form className="ai-pick-form" onSubmit={handleSubmit}>
          <label className="ai-pick-label" htmlFor="aiPickInput">
            你的要求
          </label>
          <textarea
            id="aiPickInput"
            className="ai-pick-input"
            name="aiPickInput"
            rows={3}
            maxLength={200}
            placeholder="比如：想吃低卡的简餐 / 清淡一点 / 两个人吃"
            value={requirements}
            onChange={(event) => {
              setRequirements(event.target.value);
              setError('');
            }}
            disabled={busy}
            data-testid="ai-pick-input"
          />
          <div className="ai-pick-count" aria-hidden="true">
            {requirements.length}/200
          </div>

          <div className="ai-pick-examples" aria-label="试试这些要求">
            {EXAMPLES.map((example, index) => (
              <button
                key={example}
                className="ai-pick-example"
                type="button"
                disabled={busy}
                onClick={() => {
                  setRequirements(example);
                  setError('');
                }}
                data-testid={`ai-pick-example-${index}`}
              >
                {example}
              </button>
            ))}
          </div>

          {error ? (
            <p className="ai-pick-error" role="alert" data-testid="ai-pick-error">
              {error}
            </p>
          ) : null}

          <button
            className="btn btn-primary ai-pick-submit"
            type="submit"
            disabled={busy || !trimmed}
            data-testid="ai-pick-submit"
          >
            {busy ? (
              <>
                <span className="spinner" aria-hidden="true" /> AI 正在看菜单…
              </>
            ) : (
              <>
                <Icon name="sparkles" /> 帮我选
              </>
            )}
          </button>
        </form>

        <p className="ai-pick-note">
          AI 只会从当前菜单里推荐，不会编造菜品。推荐结果放进购物车后，你仍可以加减份数再下单。
        </p>
      </div>
    </div>
  );
}

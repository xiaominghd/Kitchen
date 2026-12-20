import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { api, ApiError } from '../../lib/api';
import type { AiRecommendResponse, Dish } from '../../types';
import { AiMark, Icon } from './Icons';
import { useModalLayer } from './useModalLayer';

interface ResolvedPickItem {
  dishId: string;
  name: string;
  emoji: string;
  minutes: number;
  calories: number | null;
  reason: string;
}

interface PickResult {
  payload: AiRecommendResponse;
  summary: string;
  items: ResolvedPickItem[];
}

export interface AiPickSheetProps {
  onClose: () => void;
  onApply: (payload: AiRecommendResponse) => void;
  dishes: ReadonlyArray<Dish>;
  cartItemsCount: number;
  cartDishNames: ReadonlyArray<string>;
  activeOrderNumber: number | null;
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
 * 点餐端「AI 帮我选」：输入要求后先展示推荐结果；
 * 用户确认是否替换购物车，确认后才由订单页放进购物车并打开下单确认页。
 */
export default function AiPickSheet({
  onClose,
  onApply,
  dishes,
  cartItemsCount,
  cartDishNames,
  activeOrderNumber
}: AiPickSheetProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const applyButtonRef = useRef<HTMLButtonElement>(null);
  const [requirements, setRequirements] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<PickResult | null>(null);
  const trimmed = requirements.trim();
  const hasCart = cartDishNames.length > 0;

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

  useEffect(() => {
    if (!result) return;
    if (panelRef.current) panelRef.current.scrollTop = 0;
    applyButtonRef.current?.focus();
  }, [result]);

  const resetToForm = () => {
    setResult(null);
    setError('');
    requestAnimationFrame(() => inputRef.current?.focus());
  };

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

      const items: ResolvedPickItem[] = [];
      for (const recommendation of payload.recommendations) {
        const dish = dishes.find((entry) => entry.id === recommendation.dishId);
        if (!dish) continue;
        items.push({
          dishId: dish.id,
          name: dish.name,
          emoji: dish.emoji || '🍽️',
          minutes: Math.max(1, Math.floor(Number(dish.minutes) || 10)),
          calories:
            typeof dish.calories === 'number' && Number.isFinite(dish.calories)
              ? dish.calories
              : null,
          reason: recommendation.reason
        });
      }

      if (items.length === 0) {
        setError('AI 推荐的菜现在菜单里找不到了，请再试一次。');
        return;
      }

      setResult({
        payload: {
          ...payload,
          recommendations: items.map((item) => ({
            dishId: item.dishId,
            reason: item.reason
          }))
        },
        summary:
          payload.summary.trim() || `从今天的菜单里给你挑了 ${items.length} 道菜。`,
        items
      });
    } catch (requestError) {
      if (controller.signal.aborted) return;
      if (abortRef.current !== controller) return;
      abortRef.current = null;
      setBusy(false);
      setError(friendlyError(requestError));
    }
  };

  const handleApply = () => {
    if (result) onApply(result.payload);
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
              <h2 id="aiPickTitle">{result ? 'AI 选好了' : '想吃点什么？'}</h2>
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

        {result ? (
          <div className="ai-result" data-testid="ai-result">
            <div className="ai-result-head">
              <span className="ai-result-label">推荐结果</span>
              {hasCart ? (
                <button
                  className="ai-result-retry"
                  type="button"
                  onClick={resetToForm}
                  data-testid="ai-result-retry"
                >
                  重新选
                </button>
              ) : null}
            </div>
            <p
              className="ai-result-summary"
              data-testid="ai-result-summary"
            >
              {result.summary}
            </p>
            {activeOrderNumber != null ? (
              <p className="ai-result-target" data-testid="ai-result-target">
                {hasCart ? '替换已选后，菜会加入' : '这些菜会加入'}正在进行的订单{' '}
                <strong>#{activeOrderNumber}</strong>
              </p>
            ) : null}

            <ul className="ai-result-list" aria-label="AI 推荐结果">
              {result.items.map((item) => (
                <li
                  className="ai-result-item"
                  key={item.dishId}
                  data-testid={`ai-result-${item.dishId}`}
                >
                  <span className="ai-result-emoji" aria-hidden="true">
                    {item.emoji}
                  </span>
                  <div className="ai-result-info">
                    <div className="ai-result-name">
                      <strong>{item.name}</strong>
                      <span>
                        约 {item.minutes} 分钟
                        {item.calories !== null ? ` · ${item.calories} 千卡` : ''}
                        {' '}· ×1
                      </span>
                    </div>
                    <p>{item.reason}</p>
                  </div>
                </li>
              ))}
            </ul>

            {hasCart ? (
              <div
                className="ai-replace-confirm"
                role="group"
                aria-label="是否替换已选的菜"
                data-testid="ai-replace-confirm"
              >
                <strong>要替换已选的菜吗？</strong>
                <p>
                  已经选了 {cartDishNames.length} 道菜
                  {cartItemsCount > 0 ? `（共 ${cartItemsCount} 份）` : ''}
                  ：{cartDishNames.join('、')}。
                </p>
              </div>
            ) : null}

            <div className="ai-result-actions">
              <button
                className="btn btn-quiet"
                type="button"
                onClick={hasCart ? onClose : resetToForm}
                data-testid="ai-result-secondary"
              >
                {hasCart ? '保留原来的菜' : '重新选'}
              </button>
              <button
                className="btn btn-primary"
                type="button"
                ref={applyButtonRef}
                onClick={handleApply}
                data-testid="ai-apply-button"
              >
                {activeOrderNumber != null
                  ? hasCart
                    ? `替换已选并加入 #${activeOrderNumber}`
                    : `加入 #${activeOrderNumber} 并去确认`
                  : hasCart
                    ? '替换已选并去下单'
                    : '就用这些去下单'}
              </button>
            </div>
          </div>
        ) : (
          <>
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
                ref={inputRef}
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
          </>
        )}

      </div>
    </div>
  );
}

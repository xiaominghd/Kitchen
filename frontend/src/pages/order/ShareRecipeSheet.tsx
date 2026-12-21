import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { api, ApiError } from '../../lib/api';
import type {
  RecipeSubmission,
  RecipeSubmissionStatus
} from '../../types';
import { formatDateTime } from './utils';
import { Icon } from './Icons';
import { useModalLayer } from './useModalLayer';

export interface ShareRecipeSheetProps {
  onClose: () => void;
}

const STATUS_LABEL: Record<RecipeSubmissionStatus, string> = {
  pending_review: '等大厨审核',
  published: '已上架',
  rejected: '未通过'
};

const BUSY_STAGES = [
  '正在读取这个网页…',
  '正在整理食材和做法…',
  '正在保存菜谱草稿…'
];

const MAX_SOURCE = 2000;
const MAX_NOTE = 300;

function friendlyError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === 'RECIPE_IMPORT_RATE_LIMITED') {
      return '分享得有点频繁，过一会儿再试。';
    }
    if (error.code === 'AI_TIMEOUT') {
      return '这次整理得有点久，请稍后再试一次。';
    }
    if (error.code === 'AI_NOT_CONFIGURED' || error.code === 'AI_DISABLED') {
      return '菜谱生成暂时不可用，请稍后再试。';
    }
    return error.message || '没有生成成功，请稍后再试。';
  }
  if (error instanceof Error) {
    return error.message || '没有生成成功，请稍后再试。';
  }
  return '没有生成成功，请稍后再试。';
}

/**
 * 点餐端“分享菜谱”：粘贴小红书 / 抖音 / 其他网页链接，
 * 服务端读取公开内容并生成草稿，后厨审核后才会出现在菜单里。
 */
export default function ShareRecipeSheet({ onClose }: ShareRecipeSheetProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const aliveRef = useRef(true);
  const [source, setSource] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [busyStage, setBusyStage] = useState(0);
  const [error, setError] = useState('');
  const [submissions, setSubmissions] = useState<RecipeSubmission[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [created, setCreated] = useState<RecipeSubmission | null>(null);

  const trimmedSource = source.trim();

  useModalLayer({
    active: true,
    panelRef,
    onEscape: onClose,
    initialFocusSelector: '#recipeShareSource',
    fallbackFocusSelector: '#shareRecipeButton'
  });

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!busy) {
      setBusyStage(0);
      return undefined;
    }
    const timer = window.setInterval(() => {
      setBusyStage((stage) =>
        Math.min(stage + 1, BUSY_STAGES.length - 1)
      );
    }, 2800);
    return () => window.clearInterval(timer);
  }, [busy]);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const payload = await api.getRecipeSubmissions();
      if (!aliveRef.current) return;
      setSubmissions(Array.isArray(payload.submissions) ? payload.submissions : []);
    } catch (requestError) {
      if (!aliveRef.current) return;
      setLoadError(
        requestError instanceof Error
          ? requestError.message
          : '读取分享记录失败。'
      );
    } finally {
      if (aliveRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    if (!trimmedSource) {
      setError('先粘贴一个食谱链接。');
      inputRef.current?.focus();
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy(true);
    setBusyStage(0);
    setError('');

    try {
      const payload = await api.createRecipeSubmission(
        {
          source: trimmedSource,
          note: note.trim() || undefined
        },
        { signal: controller.signal }
      );
      if (!aliveRef.current || abortRef.current !== controller) return;
      abortRef.current = null;
      setBusy(false);
      setCreated(payload.submission);
      setSubmissions((previous) => [
        payload.submission,
        ...previous.filter((item) => item.id !== payload.submission.id)
      ]);
      setSource('');
      setNote('');
    } catch (requestError) {
      if (!aliveRef.current || controller.signal.aborted) return;
      if (abortRef.current !== controller) return;
      abortRef.current = null;
      setBusy(false);
      setError(friendlyError(requestError));
    }
  };

  return (
    <div
      className="recipe-share-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="recipe-share-sheet"
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="recipeShareTitle"
        tabIndex={-1}
        data-testid="recipe-share-sheet"
      >
        <header className="recipe-share-head">
          <div>
            <p className="recipe-share-kicker">分享菜谱</p>
            <h2 id="recipeShareTitle">发现一道新菜？</h2>
          </div>
          <button
            className="recipe-share-close"
            type="button"
            onClick={onClose}
            aria-label="关闭分享菜谱"
            data-testid="recipe-share-close"
          >
            <Icon name="close" />
          </button>
        </header>

        <p className="recipe-share-lead">
          把小红书、抖音或其他网页的食谱链接粘贴过来。整理成菜谱后，大厨审核通过才会出现在今日菜单。
        </p>

        <form className="recipe-share-form" onSubmit={handleSubmit}>
          <label htmlFor="recipeShareSource">食谱链接或分享文字</label>
          <textarea
            id="recipeShareSource"
            className="recipe-share-input"
            name="recipeShareSource"
            rows={3}
            maxLength={MAX_SOURCE}
            placeholder="粘贴链接，或 App 里复制出来的整段分享文字"
            value={source}
            onChange={(event) => {
              setSource(event.target.value);
              setError('');
            }}
            disabled={busy}
            ref={inputRef}
            data-testid="recipe-share-source"
          />
          <span className="recipe-share-count" aria-hidden="true">
            {source.length}/{MAX_SOURCE}
          </span>

          <label htmlFor="recipeShareNote">给大厨的一句话（可选）</label>
          <input
            id="recipeShareNote"
            className="recipe-share-note"
            name="recipeShareNote"
            type="text"
            maxLength={MAX_NOTE}
            placeholder="比如：想做成不辣的 / 这是番茄炒蛋"
            value={note}
            onChange={(event) => setNote(event.target.value)}
            disabled={busy}
            data-testid="recipe-share-note"
          />

          <p className="recipe-share-hint">
            <Icon name="info" />
            <span>
              只读取公开网页文字，不解析视频画面和字幕；读不到时，会结合整段分享文字和你的补充说明。
            </span>
          </p>

          {error ? (
            <p className="recipe-share-error" role="alert" data-testid="recipe-share-error">
              {error}
            </p>
          ) : null}

          {busy ? (
            <p
              className="recipe-share-progress"
              role="status"
              aria-live="polite"
              data-testid="recipe-share-progress"
            >
              <span className="spinner" aria-hidden="true" />
              {BUSY_STAGES[busyStage]}
            </p>
          ) : null}

          <button
            className="btn btn-primary recipe-share-submit"
            type="submit"
            disabled={busy || !trimmedSource}
            data-testid="recipe-share-submit"
          >
            <Icon name="sparkles" />
            {busy ? '正在整理…' : '生成菜谱'}
          </button>
        </form>

        {created ? (
          <section
            className="recipe-share-created"
            aria-live="polite"
            data-testid="recipe-share-created"
          >
            <span className="recipe-share-created-mark" aria-hidden="true">
              <Icon name="check" />
            </span>
            <div>
              <strong>已经生成《{created.name}》，交给大厨审核了。</strong>
              <p>大厨确认并上架后，这道菜才会出现在今日菜单里。</p>
              {created.importWarning ? (
                <small>{created.importWarning}</small>
              ) : null}
            </div>
          </section>
        ) : null}

        <section className="recipe-share-list" aria-labelledby="recipeShareListTitle">
          <div className="recipe-share-list-head">
            <h3 id="recipeShareListTitle">我分享过的</h3>
            <button
              className="recipe-share-refresh"
              type="button"
              onClick={() => void load()}
              disabled={loading || busy}
              data-testid="recipe-share-refresh"
            >
              {loading ? '读取中…' : '刷新'}
            </button>
          </div>

          {loadError ? (
            <p className="recipe-share-load-error" role="alert">
              {loadError}
            </p>
          ) : loading ? (
            <p className="recipe-share-empty">正在读取分享记录…</p>
          ) : submissions.length === 0 ? (
            <p className="recipe-share-empty">还没有分享过菜谱。</p>
          ) : (
            <ul className="recipe-share-items">
              {submissions.map((item) => (
                <li
                  className={`recipe-share-item is-${item.status}`}
                  key={item.id}
                  data-testid={`recipe-share-item-${item.id}`}
                >
                  <div className="recipe-share-item-head">
                    <span className="recipe-share-item-emoji" aria-hidden="true">
                      {item.emoji || '🍽️'}
                    </span>
                    <div className="recipe-share-item-copy">
                      <strong>{item.name}</strong>
                      <span>
                        {item.sourceSite || '网页'} · {formatDateTime(item.createdAt)}
                      </span>
                    </div>
                    <span
                      className={`recipe-share-status is-${item.status}`}
                      data-testid={`recipe-share-status-${item.id}`}
                    >
                      {STATUS_LABEL[item.status]}
                    </span>
                  </div>

                  {item.status === 'rejected' && item.reviewNote ? (
                    <p className="recipe-share-review-note">
                      大厨说：{item.reviewNote}
                    </p>
                  ) : null}

                  <details className="recipe-share-details">
                    <summary>
                      {item.status === 'pending_review'
                        ? '查看生成草稿'
                        : '查看分享内容'}
                    </summary>
                    <div className="recipe-share-details-body">
                      {item.importWarning ? (
                        <p className="recipe-share-warning">
                          {item.importWarning}
                        </p>
                      ) : null}
                      {item.description ? <p>{item.description}</p> : null}
                      {item.ingredients.length > 0 ? (
                        <div>
                          <h4>配料</h4>
                          <ul className="recipe-share-ingredients">
                            {item.ingredients.map((ingredient, index) => (
                              <li key={`${ingredient.name}-${index}`}>
                                <span>{ingredient.name}</span>
                                {ingredient.amount ? (
                                  <em>{ingredient.amount}</em>
                                ) : null}
                              </li>
                            ))}
                          </ul>
                        </div>
                      ) : null}
                      {item.steps.length > 0 ? (
                        <div>
                          <h4>做法</h4>
                          <ol className="recipe-share-steps">
                            {item.steps.map((step, index) => (
                              <li key={index}>{step}</li>
                            ))}
                          </ol>
                        </div>
                      ) : null}
                      <a
                        className="recipe-share-source-link"
                        href={item.sourceUrl}
                        target="_blank"
                        rel="noreferrer noopener"
                      >
                        打开原链接
                        <Icon name="arrowRight" />
                      </a>
                    </div>
                  </details>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

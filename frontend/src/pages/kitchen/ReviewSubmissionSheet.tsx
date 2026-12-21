import { useEffect, useRef, useState } from 'react';
import type { Category, RecipeSubmission } from '../../types';
import { describeError, formatDateTime } from './format';
import { trapTabKey, useDialogMount, useEscapeKey } from './hooks';
import { Icon } from './icons';

export interface ReviewSubmissionSheetProps {
  submission: RecipeSubmission;
  categories: Category[];
  onClose: () => void;
  onEdit: () => void;
  /** 返回 true 表示已经退回；false 表示用户在确认框里取消了。 */
  onReject: (note: string) => Promise<boolean>;
}

const MAX_REVIEW_NOTE = 300;

/** 审核分享菜谱：只读查看链接来源和生成草稿，之后可编辑上架或退回。 */
export function ReviewSubmissionSheet({
  submission,
  categories,
  onClose,
  onEdit,
  onReject
}: ReviewSubmissionSheetProps) {
  const overlayRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const overlayPointerDownRef = useRef(false);
  const overlayPointerUpRef = useRef(false);
  const aliveRef = useRef(true);
  const busyRef = useRef(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const categoryName =
    categories.find((category) => category.id === submission.category)?.name || '未分类';

  useDialogMount(dialogRef);
  useEscapeKey(true, (event) => {
    if (busyRef.current) return;
    event.preventDefault();
    event.stopPropagation();
    onClose();
  });

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const handleReject = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError('');
    try {
      const handled = await onReject(note.trim());
      if (!aliveRef.current) return;
      if (!handled) {
        busyRef.current = false;
        setBusy(false);
      }
    } catch (rejectError) {
      if (!aliveRef.current) return;
      busyRef.current = false;
      setBusy(false);
      setError(describeError(rejectError, '退回失败，请再试一次。'));
    }
  };

  const requestEdit = () => {
    if (busyRef.current) return;
    onEdit();
  };

  const close = () => {
    if (busyRef.current) return;
    onClose();
  };

  return (
    <div
      className="k-sheet-overlay"
      ref={overlayRef}
      onMouseDown={(event) => {
        overlayPointerDownRef.current = event.target === overlayRef.current;
      }}
      onMouseUp={(event) => {
        overlayPointerUpRef.current = event.target === overlayRef.current;
      }}
      onClick={(event) => {
        const closeFromBackdrop =
          overlayPointerDownRef.current &&
          overlayPointerUpRef.current &&
          event.target === overlayRef.current;
        overlayPointerDownRef.current = false;
        overlayPointerUpRef.current = false;
        if (closeFromBackdrop) close();
      }}
    >
      <div
        className="k-sheet k-review-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="reviewSubmissionTitle"
        aria-busy={busy}
        tabIndex={-1}
        ref={dialogRef}
        onKeyDown={(event) => trapTabKey(event, dialogRef.current)}
        data-testid="review-submission-sheet"
      >
        <div className="k-sheet-head">
          <div>
            <h2 id="reviewSubmissionTitle">{submission.name}</h2>
            <p>
              {submission.tableName} 分享 · {formatDateTime(submission.createdAt)}
            </p>
          </div>
          <button
            className="k-sheet-close"
            type="button"
            onClick={close}
            aria-label="关闭菜谱审核"
            disabled={busy}
            data-testid="review-submission-close"
          >
            <Icon name="close" />
          </button>
        </div>

        <div className="k-sheet-body">
          {submission.importWarning ? (
            <div className="k-review-banner" role="note">
              <Icon name="info" />
              <span>{submission.importWarning}</span>
            </div>
          ) : null}

          <div className="k-dish-detail k-review-detail">
            <div className="k-dish-detail-top">
              <span className="k-dish-detail-emoji" aria-hidden="true">
                {submission.emoji || '🍽️'}
              </span>
              <div className="k-dish-detail-meta">
                {submission.tag ? <span>{submission.tag}</span> : null}
                <span>约 {submission.minutes} 分钟</span>
                <span>{submission.difficulty || '简单'}</span>
                <span>{categoryName}</span>
              </div>
            </div>

            {submission.description ? (
              <section className="k-dish-detail-section" aria-labelledby="reviewDescTitle">
                <h3 id="reviewDescTitle">简介</h3>
                <p className="k-dish-detail-desc">{submission.description}</p>
              </section>
            ) : null}

            <section className="k-dish-detail-section" aria-labelledby="reviewIngredientsTitle">
              <h3 id="reviewIngredientsTitle">配料</h3>
              {submission.ingredients.length > 0 ? (
                <ul className="k-dish-ingredient-list">
                  {submission.ingredients.map((ingredient, index) => (
                    <li key={`${ingredient.name}-${index}`}>
                      <span>{ingredient.name}</span>
                      {ingredient.amount ? <em>{ingredient.amount}</em> : null}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="k-dish-detail-empty">还没有配料</p>
              )}
            </section>

            <section className="k-dish-detail-section" aria-labelledby="reviewStepsTitle">
              <h3 id="reviewStepsTitle">做法</h3>
              {submission.steps.length > 0 ? (
                <ol className="k-dish-steps">
                  {submission.steps.map((step, index) => (
                    <li key={index}>
                      <span className="k-dish-step-index" aria-hidden="true">
                        {index + 1}
                      </span>
                      <span>{step}</span>
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="k-dish-detail-empty">还没有做法</p>
              )}
            </section>

            <section className="k-dish-detail-section" aria-labelledby="reviewCaloriesTitle">
              <h3 id="reviewCaloriesTitle">热量</h3>
              <p className="k-dish-detail-calories">
                {submission.calories !== null
                  ? `${submission.calories} 千卡/份`
                  : '还没估算'}
              </p>
            </section>
          </div>

          <section className="k-review-source" aria-labelledby="reviewSourceTitle">
            <h3 id="reviewSourceTitle">来源和补充说明</h3>
            <dl>
              <div>
                <dt>来源</dt>
                <dd>
                  {submission.sourceSite || '网页'}
                  {submission.sourceTitle ? ` · ${submission.sourceTitle}` : ''}
                </dd>
              </div>
              {submission.userNote ? (
                <div>
                  <dt>点餐方备注</dt>
                  <dd>{submission.userNote}</dd>
                </div>
              ) : null}
              <div>
                <dt>原链接</dt>
                <dd>
                  <a
                    href={submission.sourceUrl}
                    target="_blank"
                    rel="noreferrer noopener"
                  >
                    打开原网页
                    <Icon name="arrowRight" />
                  </a>
                </dd>
              </div>
            </dl>
            {submission.sourceExcerpt ? (
              <details className="k-review-excerpt">
                <summary>查看读取到的来源摘录</summary>
                <pre>{submission.sourceExcerpt}</pre>
              </details>
            ) : null}
          </section>

          <div className="k-review-reject">
            <label className="k-label" htmlFor="reviewRejectNote">
              退回说明（可选）
            </label>
            <textarea
              className="k-input k-review-reject-input"
              id="reviewRejectNote"
              rows={2}
              maxLength={MAX_REVIEW_NOTE}
              placeholder="比如：这道菜食材太少见，先不上了"
              value={note}
              onChange={(event) => {
                setNote(event.target.value);
                setError('');
              }}
              disabled={busy}
              data-testid="review-reject-note"
            />
          </div>

          {error ? (
            <div className="k-form-error" role="alert" data-testid="review-reject-error">
              {error}
            </div>
          ) : null}
        </div>

        <div className="k-sheet-foot">
          <button
            className="k-btn k-btn-danger-ghost"
            type="button"
            onClick={() => void handleReject()}
            disabled={busy}
            data-testid="review-reject"
          >
            <Icon name="close" /> {busy ? '处理中…' : '退回'}
          </button>
          <button
            className="k-btn k-btn-primary"
            type="button"
            onClick={requestEdit}
            disabled={busy}
            data-testid="review-edit-publish"
          >
            <Icon name="edit" /> 编辑并上架
          </button>
        </div>
      </div>
    </div>
  );
}

import { useState } from 'react';
import type { RecipeSubmission } from '../../types';
import { formatDateTime } from './format';
import { Icon } from './icons';

export interface ReviewPanelProps {
  submissions: RecipeSubmission[];
  hidden?: boolean;
  loading: boolean;
  error: string;
  onRefresh: () => void;
  onReview: (submission: RecipeSubmission) => void;
}

type ReviewView = 'pending' | 'processed';

const STATUS_LABEL = {
  pending_review: '待审核',
  published: '已上架',
  rejected: '未通过'
} as const;

/** 后厨“菜谱审核”：链接分享生成的草稿先到这里，审核通过后才会进入菜单。 */
export function ReviewPanel({
  submissions,
  hidden = false,
  loading,
  error,
  onRefresh,
  onReview
}: ReviewPanelProps) {
  const [view, setView] = useState<ReviewView>('pending');
  const pending = submissions.filter((item) => item.status === 'pending_review');
  const processed = submissions.filter((item) => item.status !== 'pending_review');
  const visible = view === 'pending' ? pending : processed;
  const refreshing = loading && submissions.length > 0;

  let summary = '';
  if (submissions.length === 0) {
    summary = '还没有人分享菜谱。';
  } else if (pending.length > 0) {
    summary = `${pending.length} 道菜等你看，审核上架后才会出现在菜单。`;
  } else {
    summary = '分享的菜谱都已经处理过了。';
  }

  return (
    <section
      id="panelReview"
      className="k-panel"
      role="tabpanel"
      aria-labelledby="tabReview"
      hidden={hidden}
      data-testid="review-panel"
    >
      <div className="k-panel-inner">
        <header className="k-menu-intro">
          <div>
            <h2>菜谱审核</h2>
            <p>{summary}</p>
          </div>
          <button
            className="k-btn k-btn-ghost k-btn-sm"
            type="button"
            onClick={onRefresh}
            disabled={loading}
            data-testid="review-refresh"
          >
            {refreshing ? '读取中…' : '刷新'}
          </button>
        </header>

        {error ? (
          <div className="k-notice k-review-notice" role="alert">
            <Icon name="info" />
            <span>{error}</span>
            <button
              className="k-btn k-btn-ghost k-btn-xs"
              type="button"
              onClick={onRefresh}
              disabled={loading}
            >
              再试一次
            </button>
          </div>
        ) : null}

        <section className="k-block" aria-labelledby="reviewListTitle">
          <div className="k-block-head">
            <div>
              <h2 id="reviewListTitle">
                {view === 'pending' ? '待审核' : '已处理'}
              </h2>
              <p>
                {view === 'pending'
                  ? '打开后可以看完整菜谱，编辑食材、做法和分类，再上架。'
                  : '已上架或退回的分享会留在这里。'}
              </p>
            </div>
          </div>

          <div
            className="k-filter-chips k-review-filter"
            role="group"
            aria-label="筛选菜谱分享"
          >
            <button
              className={`k-chip${view === 'pending' ? ' is-active' : ''}`}
              type="button"
              aria-pressed={view === 'pending'}
              onClick={() => setView('pending')}
              data-testid="review-filter-pending"
            >
              <span>待审核</span>
              <span className="k-chip-count">{pending.length}</span>
            </button>
            <button
              className={`k-chip${view === 'processed' ? ' is-active' : ''}`}
              type="button"
              aria-pressed={view === 'processed'}
              onClick={() => setView('processed')}
              data-testid="review-filter-processed"
            >
              <span>已处理</span>
              <span className="k-chip-count">{processed.length}</span>
            </button>
          </div>

          {loading && submissions.length === 0 ? (
            <div className="k-empty" role="status">
              <span className="k-spinner" aria-hidden="true" />
              <h3>正在读取分享的菜谱…</h3>
            </div>
          ) : visible.length === 0 ? (
            <div className="k-empty" data-testid="review-empty">
              <span className="k-empty-art" aria-hidden="true">
                {view === 'pending' ? '📥' : '🍽️'}
              </span>
              <h3>
                {view === 'pending' ? '暂时没有待审核的菜谱' : '还没有处理过的分享'}
              </h3>
              <p>
                {view === 'pending'
                  ? '点餐端把链接发过来后，会先出现在这里。'
                  : '审核上架或退回后，记录会放到这里。'}
              </p>
            </div>
          ) : (
            <div className="k-review-grid">
              {visible.map((item) => {
                const isPending = item.status === 'pending_review';
                return (
                  <article
                    className={`k-review-card${isPending ? '' : ' is-processed'}`}
                    key={item.id}
                    data-testid={`review-card-${item.id}`}
                  >
                    <div className="k-review-card-head">
                      <span className="k-review-card-emoji" aria-hidden="true">
                        {item.emoji || '🍽️'}
                      </span>
                      <div className="k-review-card-copy">
                        <h3>{item.name}</h3>
                        <p>
                          {item.tableName} · {formatDateTime(item.createdAt)}
                        </p>
                      </div>
                      <span className={`k-review-status is-${item.status}`}>
                        {STATUS_LABEL[item.status]}
                      </span>
                    </div>

                    <p className="k-review-card-source">
                      {item.sourceSite || '网页'}
                      {item.sourceTitle ? ` · ${item.sourceTitle}` : ''}
                    </p>

                    {item.userNote ? (
                      <p className="k-review-card-note">
                        <span>点餐方备注</span>
                        {item.userNote}
                      </p>
                    ) : null}

                    {isPending && item.importWarning ? (
                      <p className="k-review-card-warning">
                        <Icon name="info" /> {item.importWarning}
                      </p>
                    ) : null}

                    {!isPending && item.status === 'rejected' && item.reviewNote ? (
                      <p className="k-review-card-note">
                        <span>退回说明</span>
                        {item.reviewNote}
                      </p>
                    ) : null}

                    <div className="k-review-card-foot">
                      <span className="k-review-card-meta">
                        {item.ingredients.length} 种配料 · {item.steps.length} 步 · 约{' '}
                        {item.minutes} 分钟
                      </span>
                      {isPending ? (
                        <button
                          className="k-btn k-btn-primary k-btn-sm"
                          type="button"
                          onClick={() => onReview(item)}
                          data-testid={`review-open-${item.id}`}
                        >
                          <Icon name="edit" /> 查看并审核
                        </button>
                      ) : (
                        <span className="k-review-card-date">
                          {formatDateTime(item.reviewedAt || item.updatedAt)}
                        </span>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </section>
  );
}

import { useEffect, useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import { api } from '../../lib/api';
import {
  MAX_ORDER_PHOTOS,
  MAX_ORDER_REVIEW,
  MAX_ORDER_TITLE,
  orderPhotos
} from '../../lib/orderRecord';
import type { Order, OrderPhoto } from '../../types';
import { PhotoWithRetry } from '../../components/PhotoWithRetry';
import { IMAGE_ACCEPT, prepareDishImage } from '../kitchen/image';
import { Icon } from './Icons';
import { ConfirmDialog } from './Overlays';
import type { ConfirmRequest } from './Overlays';
import { useModalLayer } from './useModalLayer';

interface DraftPhoto {
  key: string;
  id?: string;
  url: string;
  dataUrl?: string;
}

export interface MealRecordSheetProps {
  order: Order;
  onClose: () => void;
  onOrderUpdated: (order: Order) => void;
  onSaved?: (order: Order) => void;
  fallbackFocusSelector?: string;
}

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}

/**
 * 点餐方填写用餐记录：订单名称、评分、简短文字和最多 6 张照片。
 * 照片和文字都在点“保存记录”时写入服务器；中途关闭不会改动已保存内容。
 */
export default function MealRecordSheet({
  order,
  onClose,
  onOrderUpdated,
  onSaved,
  fallbackFocusSelector
}: MealRecordSheetProps) {
  const panelRef = useRef<HTMLElement>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const aiButtonRef = useRef<HTMLButtonElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const savingRef = useRef(false);
  const imageBusyRef = useRef(false);
  const mountedRef = useRef(true);
  const photoKeyRef = useRef(0);

  const [title, setTitle] = useState(order.title || '');
  const [rating, setRating] = useState<number | null>(order.rating ?? null);
  const [review, setReview] = useState(order.review || '');
  const [draftPhotos, setDraftPhotos] = useState<DraftPhoto[]>(() =>
    orderPhotos(order).map((photo) => ({
      key: photo.id,
      id: photo.id,
      url: photo.url
    }))
  );
  const [savedPhotos, setSavedPhotos] = useState<OrderPhoto[]>(() =>
    orderPhotos(order)
  );
  const [saving, setSaving] = useState(false);
  const [imageBusy, setImageBusy] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmRequest, setConfirmRequest] = useState<ConfirmRequest | null>(null);
  const [aiAnnouncement, setAiAnnouncement] = useState('');

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const savedPhotoIds = new Set(orderPhotos(order).map((photo) => photo.id));
  const draftPhotoIds = new Set(
    draftPhotos
      .map((photo) => photo.id)
      .filter((id): id is string => typeof id === 'string')
  );
  const photosDirty =
    draftPhotos.some((photo) => !photo.id) ||
    [...savedPhotoIds].some((id) => !draftPhotoIds.has(id));
  const dirty =
    title.trim() !== (order.title || '') ||
    rating !== (order.rating ?? null) ||
    review.trim() !== (order.review || '') ||
    photosDirty;
  const dishSummary = (Array.isArray(order.items) ? order.items : [])
    .map(
      (item) =>
        `${item.name}${Number(item.qty) > 1 ? ` ×${Number(item.qty)}` : ''}`
    )
    .join('、');

  const canClose = () => !savingRef.current && !imageBusyRef.current;
  const handleClose = () => {
    if (!canClose()) return;
    if (dirty) {
      setConfirmRequest({
        title: '放弃未保存的用餐记录？',
        text: '照片、评分和文字还没有保存。',
        okText: '放弃修改',
        cancelText: '继续编辑',
        danger: true,
        onOk: onClose
      });
      return;
    }
    onClose();
  };

  useModalLayer({
    active: true,
    panelRef,
    onEscape: handleClose,
    initialFocusSelector: '#meal-record-title',
    fallbackFocusSelector
  });

  const runAiTitle = async () => {
    if (savingRef.current || imageBusyRef.current || aiBusy) return;
    setAiBusy(true);
    setError('');
    setAiAnnouncement('');
    try {
      const result = await api.suggestOrderTitle(order.id);
      if (!mountedRef.current) return;
      setTitle(result.title);
      setAiAnnouncement(`AI 已生成订单名称：${result.title}`);
    } catch (requestError) {
      if (mountedRef.current) {
        setError(errorMessage(requestError, 'AI 起名失败，请手动填写。'));
      }
    } finally {
      if (mountedRef.current) {
        setAiBusy(false);
        window.requestAnimationFrame(() => {
          if (!mountedRef.current) return;
          const active = document.activeElement;
          if (
            !active ||
            active === document.body ||
            active === aiButtonRef.current
          ) {
            titleInputRef.current?.focus({ preventScroll: true });
          }
        });
      }
    }
  };

  const handleAiTitle = () => {
    if (savingRef.current || imageBusyRef.current || aiBusy) return;
    const currentTitle = title.trim();
    if (currentTitle) {
      setConfirmRequest({
        title: '用 AI 的名字替换当前名称？',
        text: `现在叫「${currentTitle}」。`,
        okText: '让 AI 起名',
        cancelText: '保留当前',
        danger: false,
        onOk: () => {
          void runAiTitle();
        }
      });
      return;
    }
    void runAiTitle();
  };

  const handlePhotoFiles = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const files = Array.from(input.files ?? []);
    input.value = '';
    if (
      files.length === 0 ||
      savingRef.current ||
      imageBusyRef.current
    ) {
      return;
    }

    const remaining = MAX_ORDER_PHOTOS - draftPhotos.length;
    if (files.length > remaining) {
      setError(
        remaining > 0
          ? `每单最多 ${MAX_ORDER_PHOTOS} 张照片，还可以加 ${remaining} 张。`
          : `每单最多 ${MAX_ORDER_PHOTOS} 张照片。`
      );
      return;
    }

    imageBusyRef.current = true;
    setImageBusy(true);
    setError('');
    try {
      const prepared: DraftPhoto[] = [];
      for (const file of files) {
        const dataUrl = await prepareDishImage(file);
        prepared.push({
          key: `new-${photoKeyRef.current}`,
          url: dataUrl,
          dataUrl
        });
        photoKeyRef.current += 1;
      }
      if (!mountedRef.current) return;
      setDraftPhotos((current) => [...current, ...prepared]);
    } catch (photoError) {
      if (mountedRef.current) {
        setError(errorMessage(photoError, '这张照片处理失败，请换一张图片。'));
      }
    } finally {
      imageBusyRef.current = false;
      if (mountedRef.current) setImageBusy(false);
    }
  };

  const handleRemovePhoto = (key: string) => {
    if (savingRef.current) return;
    setDraftPhotos((current) => current.filter((photo) => photo.key !== key));
  };

  const handleSave = async () => {
    if (savingRef.current || imageBusyRef.current) return;

    const trimmedTitle = title.trim();
    if (trimmedTitle.length > MAX_ORDER_TITLE) {
      setError(`订单名称最多 ${MAX_ORDER_TITLE} 个字。`);
      return;
    }
    const trimmedReview = review.trim();
    if (trimmedReview.length > MAX_ORDER_REVIEW) {
      setError(`用餐记录最多 ${MAX_ORDER_REVIEW} 个字。`);
      return;
    }

    savingRef.current = true;
    setSaving(true);
    setError('');

    let currentSavedPhotos = savedPhotos;
    try {
      const keptIds = new Set(
        draftPhotos
          .map((photo) => photo.id)
          .filter((id): id is string => typeof id === 'string')
      );
      const photosToDelete = currentSavedPhotos.filter(
        (photo) => !keptIds.has(photo.id)
      );
      for (const photo of photosToDelete) {
        const result = await api.deleteOrderPhoto(order.id, photo.id);
        if (!mountedRef.current) return;
        currentSavedPhotos = orderPhotos(result.order);
        setSavedPhotos(currentSavedPhotos);
        onOrderUpdated(result.order);
      }

      const pendingNew = draftPhotos.filter(
        (photo) => !photo.id && photo.dataUrl
      );
      for (const pending of pendingNew) {
        const result = await api.addOrderPhoto(order.id, pending.dataUrl as string);
        if (!mountedRef.current) return;
        const previousIds = new Set(currentSavedPhotos.map((photo) => photo.id));
        const added =
          orderPhotos(result.order).find((photo) => !previousIds.has(photo.id)) ??
          orderPhotos(result.order)[orderPhotos(result.order).length - 1];
        currentSavedPhotos = orderPhotos(result.order);
        setSavedPhotos(currentSavedPhotos);
        if (added) {
          setDraftPhotos((current) =>
            current.map((photo) =>
              photo.key === pending.key
                ? { key: photo.key, id: added.id, url: added.url }
                : photo
            )
          );
        }
        onOrderUpdated(result.order);
      }

      const result = await api.updateOrderRecord(order.id, {
        title: trimmedTitle,
        rating,
        review: trimmedReview
      });
      if (!mountedRef.current) return;
      onOrderUpdated(result.order);
      onSaved?.(result.order);
      onClose();
    } catch (saveError) {
      if (mountedRef.current) {
        setError(errorMessage(saveError, '保存用餐记录失败，请再试一次。'));
      }
    } finally {
      savingRef.current = false;
      if (mountedRef.current) setSaving(false);
    }
  };

  return (
    <>
      <div className="sheet-layer">
        <div
          className="layer-backdrop"
          aria-hidden="true"
          onClick={handleClose}
        />
        <section
          className="order-sheet meal-record-sheet"
          role="dialog"
          aria-modal="true"
          aria-labelledby="mealRecordTitle"
          aria-busy={saving || imageBusy || aiBusy}
          data-swipe-disabled={dirty ? 'true' : undefined}
          tabIndex={-1}
          ref={panelRef}
          data-testid="meal-record-sheet"
        >
          <div className="sheet-grip" aria-hidden="true" />
          <header className="sheet-head">
            <div>
              <h2 id="mealRecordTitle">用餐记录</h2>
            </div>
            <button
              className="icon-btn"
              type="button"
              aria-label="关闭用餐记录"
              disabled={saving || imageBusy}
              onClick={handleClose}
              data-testid="meal-record-close"
            >
              <Icon name="close" />
            </button>
          </header>

          <div className="sheet-body">
            <p className="meal-record-ref">
              订单 <strong>#{order.number}</strong>
              {Array.isArray(order.items) && order.items.length > 0
                ? ` · ${order.items.length} 道菜`
                : ''}
            </p>
            {dishSummary ? (
              <p className="meal-record-items" title={dishSummary}>
                {dishSummary}
              </p>
            ) : null}

            <div className="sheet-field">
              <div className="meal-title-head">
                <label className="field-label" htmlFor="meal-record-title">
                  订单名称
                </label>
                <button
                  className="btn btn-soft btn-sm meal-ai-title-btn"
                  type="button"
                  ref={aiButtonRef}
                  onClick={handleAiTitle}
                  disabled={saving || imageBusy || aiBusy}
                  aria-busy={aiBusy}
                  data-testid="meal-ai-title"
                >
                  {aiBusy ? (
                    <span className="meal-ai-spinner" aria-hidden="true" />
                  ) : (
                    <Icon name="sparkles" />
                  )}
                  {aiBusy ? '起名中…' : 'AI 起名'}
                </button>
              </div>
              <input
                ref={titleInputRef}
                className="meal-title-input"
                id="meal-record-title"
                type="text"
                maxLength={MAX_ORDER_TITLE}
                autoComplete="off"
                placeholder="给这一顿起个名字"
                value={title}
                disabled={saving || aiBusy}
                onChange={(event) => setTitle(event.target.value)}
                data-testid="meal-title-input"
              />
            </div>

          <div className="sheet-field">
            <span className="field-label">这顿吃得怎么样</span>
            <div
              className="meal-rating"
              role="group"
              aria-label="评分"
              data-testid="meal-rating"
            >
              {[1, 2, 3, 4, 5].map((value) => (
                <button
                  className={`meal-rating-star${
                    rating != null && value <= rating ? ' is-on' : ''
                  }`}
                  key={value}
                  type="button"
                  aria-label={`${value} 星`}
                  aria-pressed={rating === value}
                  title={rating === value ? '再点一次清空评分' : `评 ${value} 星`}
                  disabled={saving}
                  onClick={() =>
                    setRating((current) => (current === value ? null : value))
                  }
                  data-testid={`meal-rating-${value}`}
                >
                  <Icon name="star" />
                </button>
              ))}
            </div>
          </div>

          <div className="sheet-field">
            <label className="field-label" htmlFor="meal-record-review">
              记录一下
            </label>
            <textarea
              className="note-input"
              id="meal-record-review"
              rows={3}
              maxLength={MAX_ORDER_REVIEW}
              placeholder="这一顿吃得怎么样？"
              value={review}
              disabled={saving}
              onChange={(event) => setReview(event.target.value)}
              data-testid="meal-review-input"
            />
            <div className="char-count">
              <span>{review.length}</span>/{MAX_ORDER_REVIEW}
            </div>
          </div>

          <div className="sheet-field">
            <div className="meal-photo-head">
              <span className="field-label">照片</span>
              <span className="meal-photo-count">
                {draftPhotos.length}/{MAX_ORDER_PHOTOS}
              </span>
            </div>
            <div className="meal-photo-grid" data-testid="meal-photo-grid">
              {draftPhotos.map((photo, index) => (
                <div className="meal-photo-tile" key={photo.key}>
                  <PhotoWithRetry
                    src={photo.url}
                    alt="用餐照片"
                    fallbackClassName="meal-photo-fallback"
                  />
                  <button
                    className="meal-photo-remove"
                    type="button"
                    aria-label={`删除第 ${index + 1} 张照片（共 ${draftPhotos.length} 张）`}
                    disabled={saving}
                    onClick={() => handleRemovePhoto(photo.key)}
                    data-testid={`meal-photo-remove-${photo.key}`}
                  >
                    <Icon name="close" />
                  </button>
                </div>
              ))}
            </div>
            <input
              ref={fileInputRef}
              type="file"
              accept={IMAGE_ACCEPT}
              multiple
              hidden
              onChange={(event) => void handlePhotoFiles(event)}
            />
            <button
              className="btn btn-soft btn-sm meal-photo-add"
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={
                draftPhotos.length >= MAX_ORDER_PHOTOS ||
                saving ||
                imageBusy
              }
              data-testid="meal-photo-add"
            >
              {imageBusy ? (
                <span className="meal-ai-spinner" aria-hidden="true" />
              ) : (
                <Icon name="camera" />
              )}
              {imageBusy ? '处理中…' : '添加照片'}
            </button>
          </div>

          </div>

          {error ? (
            <div
              className="form-error meal-record-error"
              role="alert"
              data-testid="meal-record-error"
            >
              <Icon name="info" />
              <span>{error}</span>
            </div>
          ) : null}

          <footer className="sheet-foot meal-record-foot">
            <button
              className="btn btn-quiet"
              type="button"
              disabled={saving || imageBusy}
              onClick={handleClose}
              data-testid="meal-record-cancel"
            >
              取消
            </button>
            <button
              className="btn btn-primary sheet-submit"
              type="button"
              disabled={saving || imageBusy || aiBusy}
              onClick={() => void handleSave()}
              data-testid="meal-record-save"
            >
              {saving ? '保存中…' : '保存记录'}
            </button>
          </footer>
        </section>
      </div>

      {confirmRequest ? (
        <ConfirmDialog
          request={confirmRequest}
          onClose={() => setConfirmRequest(null)}
        />
      ) : null}

      <p className="sr-only" role="status" aria-live="polite">
        {aiAnnouncement}
      </p>
    </>
  );
}

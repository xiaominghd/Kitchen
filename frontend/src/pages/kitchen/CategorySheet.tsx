import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { api } from '../../lib/api';
import type { Category, MenuSnapshot } from '../../types';
import { CATEGORY_EMOJI, MAX_CATEGORY_NAME, MAX_DISH_EMOJI } from './constants';
import { describeError, isMissingOrConflictError } from './format';
import { trapTabKey, useDialogMount, useEscapeKey } from './hooks';
import { Icon } from './icons';

export interface CategorySheetProps {
  category: Category | null;
  onClose: () => void;
  onSaved: (
    menu: MenuSnapshot,
    name: string,
    wasEdit: boolean,
    serverTime?: string
  ) => void;
  onSyncMenu: () => void;
}

export function CategorySheet({ category, onClose, onSaved, onSyncMenu }: CategorySheetProps) {
  const isEdit = category !== null;
  const [name, setName] = useState(category?.name ?? '');
  const [emoji, setEmoji] = useState(category?.emoji ?? '');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const overlayRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const overlayPointerDownRef = useRef(false);
  const overlayPointerUpRef = useRef(false);
  const submittingRef = useRef(false);

  useDialogMount(dialogRef);
  useEscapeKey(true, (event) => {
    if (submittingRef.current) return;
    event.preventDefault();
    event.stopPropagation();
    onClose();
  });

  useEffect(
    () => () => {
      submittingRef.current = false;
    },
    []
  );

  const close = () => {
    if (submittingRef.current) return;
    onClose();
  };

  const fail = (message: string, fieldId?: string) => {
    setError(message);
    if (fieldId) {
      const element = document.getElementById(fieldId);
      if (element) element.focus();
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submittingRef.current) return;

    const trimmedName = name.trim();
    if (!trimmedName) return fail('请填写分类名称。', 'categoryName');
    if (trimmedName.length > MAX_CATEGORY_NAME) {
      return fail(`分类名称最多 ${MAX_CATEGORY_NAME} 个字。`, 'categoryName');
    }

    const trimmedEmoji = emoji.trim();
    if (trimmedEmoji.length > MAX_DISH_EMOJI) {
      return fail(`分类表情最多 ${MAX_DISH_EMOJI} 个字。`, 'categoryEmoji');
    }

    submittingRef.current = true;
    setSubmitting(true);
    setError('');

    try {
      const payload = { name: trimmedName, emoji: trimmedEmoji };
      const result =
        isEdit && category
          ? await api.updateCategory(category.id, payload)
          : await api.createCategory(payload);
      onSaved(result, trimmedName, isEdit, result.serverTime);
    } catch (submitError) {
      submittingRef.current = false;
      setSubmitting(false);
      setError(describeError(submitError, '保存失败，请再试一次。'));
      if (isMissingOrConflictError(submitError)) onSyncMenu();
    }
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
        className="k-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="sheetTitle"
        tabIndex={-1}
        ref={dialogRef}
        onKeyDown={(event) => trapTabKey(event, dialogRef.current)}
        data-testid="category-sheet"
      >
        <div className="k-sheet-head">
          <div>
            <h2 id="sheetTitle">{isEdit ? '编辑分类' : '新增分类'}</h2>
            <p>
              {isEdit
                ? '改名或换表情后，点餐页的分类筛选会同步更新。'
                : '新分类会出现在点餐页的分类筛选里。'}
            </p>
          </div>
          <button
            className="k-sheet-close"
            type="button"
            onClick={close}
            aria-label="关闭"
            disabled={submitting}
            data-action="close-sheet"
            data-testid="category-sheet-close"
          >
            <Icon name="close" />
          </button>
        </div>

        <form
          className="k-sheet-form"
          id="categoryForm"
          onSubmit={handleSubmit}
          noValidate
          aria-busy={submitting}
          data-testid="category-form"
        >
          <div className="k-sheet-body">
            <div className="k-field">
              <label className="k-label" htmlFor="categoryName">
                分类名称 <small>必填，最多 {MAX_CATEGORY_NAME} 字</small>
              </label>
              <input
                className="k-input"
                id="categoryName"
                name="name"
                type="text"
                maxLength={MAX_CATEGORY_NAME}
                required
                autoComplete="off"
                placeholder="比如：下饭菜"
                value={name}
                onChange={(event) => setName(event.target.value)}
                disabled={submitting}
                data-testid="category-name-input"
              />
            </div>

            <div className="k-field">
              <label className="k-label" htmlFor="categoryEmoji">
                分类表情 <small>可选</small>
              </label>
              <input
                className="k-input"
                id="categoryEmoji"
                name="emoji"
                type="text"
                maxLength={MAX_DISH_EMOJI}
                autoComplete="off"
                placeholder="🍚"
                value={emoji}
                onChange={(event) => setEmoji(event.target.value)}
                disabled={submitting}
                data-testid="category-emoji-input"
              />
              <div className="k-emoji-quick" role="group" aria-label="常用表情">
                {CATEGORY_EMOJI.map((item, index) => (
                  <button
                    className="k-emoji-chip"
                    key={item}
                    type="button"
                    onClick={() => setEmoji(item)}
                    aria-label={`使用表情 ${item}`}
                    disabled={submitting}
                    data-action="pick-emoji"
                    data-emoji={item}
                    data-testid={`category-emoji-quick-${index}`}
                  >
                    {item}
                  </button>
                ))}
              </div>
            </div>

            <p className="k-hint">
              分类 id 由系统生成，不能修改；改名不会影响已经归类到这里的菜品。
            </p>

            {error ? (
              <div
                className="k-form-error"
                id="sheetError"
                role="alert"
                data-testid="category-form-error"
              >
                {error}
              </div>
            ) : null}
          </div>

          <div className="k-sheet-foot">
            <button
              className="k-btn k-btn-ghost"
              type="button"
              onClick={close}
              disabled={submitting}
              data-action="close-sheet"
              data-testid="category-sheet-cancel"
            >
              取消
            </button>
            <button
              className="k-btn k-btn-primary"
              type="submit"
              disabled={submitting}
              data-sheet-submit
              data-testid="category-sheet-submit"
            >
              {submitting ? '保存中…' : isEdit ? '保存修改' : '添加分类'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

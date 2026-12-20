import { useRef } from 'react';
import type { Order } from '../../types';
import { orderPhotos } from '../../lib/orderRecord';
import { PhotoWithRetry } from '../../components/PhotoWithRetry';
import { trapTabKey, useDialogMount, useEscapeKey } from './hooks';
import { Icon } from './icons';

export interface KitchenOrderRecordSheetProps {
  order: Order;
  onClose: () => void;
}

/** 后厨只读查看客人写的用餐记录。 */
export function KitchenOrderRecordSheet({
  order,
  onClose
}: KitchenOrderRecordSheetProps) {
  const overlayRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const overlayPointerDownRef = useRef(false);
  const overlayPointerUpRef = useRef(false);
  const photos = orderPhotos(order);
  const items = Array.isArray(order.items) ? order.items : [];
  const dishes = items
    .map((item) => `${item.name}${Number(item.qty) > 1 ? ` ×${Number(item.qty)}` : ''}`)
    .join('、');

  useDialogMount(dialogRef);
  useEscapeKey(true, (event) => {
    event.preventDefault();
    event.stopPropagation();
    onClose();
  });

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
        if (closeFromBackdrop) onClose();
      }}
    >
      <div
        className="k-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="kitchenRecordTitle"
        tabIndex={-1}
        ref={dialogRef}
        onKeyDown={(event) => trapTabKey(event, dialogRef.current)}
        data-testid="kitchen-order-record"
      >
        <div className="k-sheet-head">
          <div>
            <h2 id="kitchenRecordTitle">用餐记录</h2>
          </div>
          <button
            className="k-sheet-close"
            type="button"
            onClick={onClose}
            aria-label="关闭用餐记录"
            data-testid="kitchen-order-record-close"
          >
            <Icon name="close" />
          </button>
        </div>

        <div className="k-sheet-body">
          <div className="k-record-head">
            <span className="k-record-kicker">订单名称</span>
            <h3 className="k-record-name">
              {order.title || `订单 #${order.number}`}
            </h3>
            <span className="k-record-meta">
              #{order.number}
              {order.tableName ? ` · ${order.tableName}` : ''}
            </span>
          </div>

          {order.rating != null ? (
            <div
              className="k-record-rating"
              aria-label={`评分 ${order.rating} 星`}
              data-testid="kitchen-order-record-rating"
            >
              {[1, 2, 3, 4, 5].map((value) => (
                <Icon
                  key={value}
                  name="star"
                  className={value <= (order.rating ?? 0) ? 'is-on' : ''}
                />
              ))}
              <span>{order.rating}/5</span>
            </div>
          ) : null}

          {order.review ? (
            <p className="k-record-review" data-testid="kitchen-order-record-review">
              {order.review}
            </p>
          ) : null}

          {photos.length > 0 ? (
            <div
              className={`k-record-photos${photos.length === 2 ? ' is-two-up' : ''}`}
              aria-label="用餐照片"
            >
              {photos.map((photo) => (
                <PhotoWithRetry
                  key={photo.id}
                  src={photo.url}
                  alt="用餐照片"
                  fallbackClassName="k-record-photo-fallback"
                />
              ))}
            </div>
          ) : null}

          {dishes ? (
            <p className="k-record-dishes">
              <Icon name="receipt" /> {dishes}
            </p>
          ) : null}

          {!order.title &&
          order.rating == null &&
          !order.review &&
          photos.length === 0 ? (
            <p className="k-record-empty">还没有用餐记录</p>
          ) : null}
        </div>

        <div className="k-sheet-foot">
          <button className="k-btn k-btn-ghost" type="button" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}

import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { api, formatAccessCode } from '../../lib/api';
import { copyToClipboard } from '../../lib/clipboard';
import type { AccessCodeInfo } from '../../types';
import { formatDateTime } from './utils';
import { Icon } from './Icons';
import { useModalLayer } from './useModalLayer';

export interface InviteSheetProps {
  onClose: () => void;
}

/**
 * 长期码持有人派临时码：默认 24 小时，可按次调整；临时码只给这一桌点餐用。
 */
export default function InviteSheet({ onClose }: InviteSheetProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const [codes, setCodes] = useState<AccessCodeInfo[]>([]);
  const [defaultHours, setDefaultHours] = useState(24);
  const [label, setLabel] = useState('');
  const [hours, setHours] = useState('24');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [created, setCreated] = useState<AccessCodeInfo | null>(null);
  const [pendingRevokeId, setPendingRevokeId] = useState<string | null>(null);

  useModalLayer({
    active: true,
    panelRef,
    onEscape: onClose,
    initialFocusSelector: '#inviteLabel',
    fallbackFocusSelector: '#invite-button'
  });

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const payload = await api.getMyCodes();
      setCodes(Array.isArray(payload.codes) ? payload.codes : []);
      setDefaultHours(payload.settings.tempCodeDefaultHours);
      setHours(String(payload.settings.tempCodeDefaultHours));
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : '读取临时码失败。'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleCreate = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    const duration = Number(hours);
    if (!Number.isInteger(duration) || duration < 1 || duration > 720) {
      setError('时长需要是 1 到 720 之间的整数小时。');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const payload = await api.createMyCode({
        label: label.trim() || undefined,
        durationHours: duration
      });
      setCreated(payload.code);
      setLabel('');
      setHours(String(defaultHours));
      await load();
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : '没有生成成功，请再试一次。'
      );
    } finally {
      setBusy(false);
    }
  };

  const handleCopy = async (code: string) => {
    const ok = await copyToClipboard(formatAccessCode(code));
    setError(ok ? '' : '复制失败，请手动记下这个码。');
  };

  const handleRevoke = async (codeId: string) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await api.deleteMyCode(codeId);
      setPendingRevokeId(null);
      if (created?.id === codeId) setCreated(null);
      await load();
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : '撤销失败，请再试一次。'
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="invite-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="invite-sheet"
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="inviteTitle"
        tabIndex={-1}
      >
        <header className="invite-head">
          <div>
            <p className="invite-kicker">邀请</p>
            <h2 id="inviteTitle">叫朋友来这一桌</h2>
          </div>
          <button
            className="invite-close"
            type="button"
            onClick={onClose}
            aria-label="关闭邀请面板"
          >
            <Icon name="close" />
          </button>
        </header>

        <p className="invite-lead">
          临时码默认 {defaultHours} 小时，也可以现在改；发出去以后到期自动失效。
        </p>

        <form className="invite-form" onSubmit={handleCreate}>
          <label htmlFor="inviteLabel">备注（可不填）</label>
          <input
            id="inviteLabel"
            type="text"
            value={label}
            maxLength={30}
            placeholder="例如：周末来的朋友"
            onChange={(event) => setLabel(event.target.value)}
          />
          <label htmlFor="inviteHours">有效时长（小时）</label>
          <input
            id="inviteHours"
            type="number"
            min={1}
            max={720}
            step={1}
            value={hours}
            onChange={(event) => setHours(event.target.value)}
          />
          <button className="btn btn-primary" type="submit" disabled={busy}>
            <Icon name="plus" /> {busy ? '生成中…' : '生成临时码'}
          </button>
        </form>

        {created ? (
          <div className="invite-created" role="status">
            <div>
              <span>刚生成的临时码</span>
              <strong>{formatAccessCode(created.code)}</strong>
              <small>
                {created.expiresAt
                  ? `有效至 ${formatDateTime(created.expiresAt)}`
                  : '到期自动失效'}
              </small>
            </div>
            <button
              className="invite-copy"
              type="button"
              onClick={() => void handleCopy(created.code)}
            >
              复制
            </button>
          </div>
        ) : null}

        {error ? (
          <p className="invite-error" role="alert">
            {error}
          </p>
        ) : null}

        <section className="invite-list" aria-labelledby="inviteListTitle">
          <h3 id="inviteListTitle">已经派出的临时码</h3>
          {loading ? (
            <p className="invite-empty" role="status">
              正在读取…
            </p>
          ) : codes.length === 0 ? (
            <p className="invite-empty">还没有派过临时码。</p>
          ) : (
            <ul>
              {codes.map((code) => (
                <li
                  key={code.id}
                  className={code.expired ? 'is-expired' : ''}
                >
                  <div className="invite-code">
                    <strong>{formatAccessCode(code.code)}</strong>
                    <span>
                      {code.label || '临时码'}
                      {code.expired
                        ? ' · 已过期'
                        : code.expiresAt
                          ? ` · 有效至 ${formatDateTime(code.expiresAt)}`
                          : ''}
                    </span>
                  </div>
                  <div className="invite-code-actions">
                    <button
                      type="button"
                      onClick={() => void handleCopy(code.code)}
                    >
                      复制
                    </button>
                    {pendingRevokeId === code.id ? (
                      <>
                        <button
                          type="button"
                          className="is-danger"
                          onClick={() => void handleRevoke(code.id)}
                          disabled={busy}
                        >
                          确认撤销
                        </button>
                        <button
                          type="button"
                          onClick={() => setPendingRevokeId(null)}
                        >
                          算了
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="is-danger"
                        onClick={() => setPendingRevokeId(code.id)}
                        disabled={busy}
                      >
                        撤销
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

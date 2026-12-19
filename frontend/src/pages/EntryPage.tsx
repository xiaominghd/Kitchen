import { useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import type { AccessTable } from '../types';
import { BrandMark } from './order/Icons';
import '../styles/access.css';

function codeInputValue(value: string): string {
  const normalized = value
    .replace(/[^A-Za-z0-9]/g, '')
    .toUpperCase()
    .slice(0, 8);
  if (normalized.length <= 4) return normalized;
  return `${normalized.slice(0, 4)}-${normalized.slice(4)}`;
}

export interface EntryPageProps {
  onEntered: () => void | Promise<void>;
}

/**
 * 点餐入口：先选在哪一桌吃，再输入长期码或临时码。
 * 入口只展示桌名和图标，不暴露菜谱与订单数据。
 */
export default function EntryPage({ onEntered }: EntryPageProps) {
  const [tables, setTables] = useState<AccessTable[]>([]);
  const [tablesError, setTablesError] = useState('');
  const [loadingTables, setLoadingTables] = useState(true);
  const [selectedTable, setSelectedTable] = useState<string>('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    setLoadingTables(true);
    api
      .getEntryTables()
      .then((payload) => {
        if (!active) return;
        const list = Array.isArray(payload.tables) ? payload.tables : [];
        setTables(list);
        setSelectedTable((current) => current || list[0]?.id || '');
        setTablesError('');
      })
      .catch((requestError) => {
        if (!active) return;
        setTablesError(
          requestError instanceof Error
            ? requestError.message
            : '读取点餐的地方失败。'
        );
      })
      .finally(() => {
        if (active) setLoadingTables(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    document.title = '点餐入口 · 小两口食堂';
  }, []);

  const selected = useMemo(
    () => tables.find((table) => table.id === selectedTable) || null,
    [selectedTable, tables]
  );

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    if (!selectedTable) {
      setError('请先选择在哪一桌吃。');
      return;
    }
    if (code.replace(/[^A-Za-z0-9]/g, '').length !== 8) {
      setError('访问码一共 8 位，请检查一下。');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await api.redeemCode(selectedTable, code);
      await onEntered();
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : '访问码不对或已经失效。'
      );
    } finally {
      setBusy(false);
    }
  };

  const retryTables = () => {
    setLoadingTables(true);
    setTablesError('');
    api
      .getEntryTables()
      .then((payload) => {
        const list = Array.isArray(payload.tables) ? payload.tables : [];
        setTables(list);
        setSelectedTable((current) => current || list[0]?.id || '');
      })
      .catch((requestError) => {
        setTablesError(
          requestError instanceof Error
            ? requestError.message
            : '读取点餐的地方失败。'
        );
      })
      .finally(() => setLoadingTables(false));
  };

  return (
    <div className="entry-page">
      <div className="entry-card">
        <div className="entry-brand">
          <span className="entry-brand-mark" aria-hidden="true">
            <BrandMark />
          </span>
          <div>
            <strong>小两口食堂</strong>
            <span>点菜的地方</span>
          </div>
        </div>

        <h1>今天在哪一桌吃？</h1>
        <p className="entry-lead">
          选好地方，输入别人给你的访问码就能点菜。长期码可以一直用，临时码到时间就失效。
        </p>

        {loadingTables ? (
          <p className="entry-status" role="status">
            正在看看今天有哪些桌子…
          </p>
        ) : tablesError ? (
          <div className="entry-status is-error" role="alert">
            <p>{tablesError}</p>
            <button
              className="entry-btn entry-btn-ghost"
              type="button"
              onClick={retryTables}
            >
              再试一次
            </button>
          </div>
        ) : tables.length === 0 ? (
          <p className="entry-status" role="status">
            还没有点餐的地方，先去后厨建一个吧。
          </p>
        ) : (
          <form className="entry-form" onSubmit={handleSubmit}>
            <div
              className="entry-tables"
              role="group"
              aria-label="选择点餐的地方"
            >
              {tables.map((table) => {
                const active = table.id === selectedTable;
                return (
                  <button
                    key={table.id}
                    className={`entry-table${active ? ' is-active' : ''}`}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      setSelectedTable(table.id);
                      setError('');
                    }}
                  >
                    <span className="entry-table-emoji" aria-hidden="true">
                      {table.emoji || '🍚'}
                    </span>
                    <span className="entry-table-name">{table.name}</span>
                  </button>
                );
              })}
            </div>

            <label className="entry-label" htmlFor="accessCode">
              访问码
              {selected ? <span>进入「{selected.name}」</span> : null}
            </label>
            <input
              id="accessCode"
              className="entry-input"
              type="text"
              name="accessCode"
              inputMode="text"
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              placeholder="ABCD-EFGH"
              maxLength={9}
              value={code}
              onChange={(event) => {
                setCode(codeInputValue(event.target.value));
                setError('');
              }}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? 'entry-error' : undefined}
              autoFocus
            />

            {error ? (
              <p id="entry-error" className="entry-error" role="alert">
                {error}
              </p>
            ) : null}

            <button
              className="entry-btn entry-btn-primary"
              type="submit"
              disabled={busy || !selectedTable}
            >
              {busy ? '正在进入…' : '进入这一桌'}
            </button>
          </form>
        )}

        <div className="entry-footer">
          <Link to="/kitchen">我是后厨，去管理端</Link>
          <span>长期码和临时码都在后厨发放</span>
        </div>
      </div>
    </div>
  );
}

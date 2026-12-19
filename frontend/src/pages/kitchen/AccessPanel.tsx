import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { api, formatAccessCode } from '../../lib/api';
import { copyToClipboard } from '../../lib/clipboard';
import type {
  AccessCodeInfo,
  AccessCodeKind,
  AccessOverviewResponse,
  AccessTable
} from '../../types';
import { formatDateTime } from './format';
import { Icon } from './icons';
import type { ConfirmOptions, ToastType } from './types';
import '../../styles/access-panel.css';

type CodeDraft = { kind: AccessCodeKind | null; label: string; hours: string };

const EMPTY_DRAFT: CodeDraft = { kind: null, label: '', hours: '' };

function defaultExpiryNotice(expiresAt: string | null): string {
  if (!expiresAt) return '永久有效';
  return `有效至 ${formatDateTime(expiresAt)}`;
}

type TableWithCodes = AccessTable & { codes: AccessCodeInfo[] };

export interface AccessPanelProps {
  hidden?: boolean;
  askConfirm: (options: ConfirmOptions) => Promise<boolean>;
  pushToast: (message: string, type?: ToastType) => void;
}

export function AccessPanel({
  hidden = false,
  askConfirm,
  pushToast
}: AccessPanelProps) {
  const [overview, setOverview] = useState<AccessOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [defaultHours, setDefaultHours] = useState('24');
  const [savingHours, setSavingHours] = useState(false);

  const [newTableName, setNewTableName] = useState('');
  const [newTableEmoji, setNewTableEmoji] = useState('🍚');
  const [creatingTable, setCreatingTable] = useState(false);

  const [editingTableId, setEditingTableId] = useState<string | null>(null);
  const [editTableName, setEditTableName] = useState('');
  const [editTableEmoji, setEditTableEmoji] = useState('');

  const [codeDrafts, setCodeDrafts] = useState<Record<string, CodeDraft>>({});
  const [creatingCodeFor, setCreatingCodeFor] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const payload = await api.getAccessOverview();
      setOverview(payload);
      setDefaultHours(String(payload.settings.tempCodeDefaultHours));
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : '读取访问码失败。'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const updateTable = (tableId: string, patch: Partial<TableWithCodes>) => {
    setOverview((current) =>
      current
        ? {
            ...current,
            tables: current.tables.map((table) =>
              table.id === tableId ? { ...table, ...patch } : table
            )
          }
        : current
    );
  };

  const removeCodeFromList = (codeId: string) => {
    setOverview((current) =>
      current
        ? {
            ...current,
            tables: current.tables.map((table) => ({
              ...table,
              codes: table.codes.filter((code) => code.id !== codeId)
            }))
          }
        : current
    );
  };

  const handleSaveHours = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (savingHours) return;
    const hours = Number(defaultHours);
    if (!Number.isInteger(hours) || hours < 1 || hours > 720) {
      pushToast('默认时长需要是 1 到 720 之间的整数小时。', 'error');
      return;
    }
    setSavingHours(true);
    try {
      const payload = await api.updateAccessSettings(hours);
      setOverview((current) =>
        current ? { ...current, settings: payload.settings } : current
      );
      setDefaultHours(String(payload.settings.tempCodeDefaultHours));
      pushToast(`临时码默认时长已改成 ${payload.settings.tempCodeDefaultHours} 小时。`, 'success');
    } catch (requestError) {
      pushToast(
        requestError instanceof Error ? requestError.message : '保存失败，请再试一次。',
        'error'
      );
    } finally {
      setSavingHours(false);
    }
  };

  const handleCreateTable = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (creatingTable) return;
    const name = newTableName.trim();
    if (!name) {
      pushToast('给这个地方起个名字。', 'error');
      return;
    }
    setCreatingTable(true);
    try {
      const payload = await api.createAccessTable({
        name,
        emoji: newTableEmoji.trim() || '🍚'
      });
      pushToast(`已新增「${payload.table.name}」。`, 'success');
      setNewTableName('');
      setNewTableEmoji('🍚');
      await load();
    } catch (requestError) {
      pushToast(
        requestError instanceof Error ? requestError.message : '新增失败，请再试一次。',
        'error'
      );
    } finally {
      setCreatingTable(false);
    }
  };

  const handleSaveTable = async (tableId: string) => {
    if (busyKey) return;
    const name = editTableName.trim();
    if (!name) {
      pushToast('名字不能为空。', 'error');
      return;
    }
    setBusyKey(`table:${tableId}`);
    try {
      const payload = await api.updateAccessTable(tableId, {
        name,
        emoji: editTableEmoji.trim() || '🍚'
      });
      updateTable(tableId, { name: payload.table.name, emoji: payload.table.emoji });
      pushToast('地方信息已保存。', 'success');
      setEditingTableId(null);
    } catch (requestError) {
      pushToast(
        requestError instanceof Error ? requestError.message : '保存失败，请再试一次。',
        'error'
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteTable = async (table: TableWithCodes) => {
    if (busyKey) return;
    const confirmed = await askConfirm({
      title: `删除「${table.name}」？`,
      text: '这个地方和它名下的访问码都会失效；已经有订单记录的地方不能删除。',
      okText: '删除',
      cancelText: '再想想',
      danger: true
    });
    if (!confirmed) return;
    setBusyKey(`table:${table.id}`);
    try {
      await api.deleteAccessTable(table.id);
      pushToast(`已删除「${table.name}」。`, 'success');
      await load();
    } catch (requestError) {
      pushToast(
        requestError instanceof Error ? requestError.message : '删除失败，请再试一次。',
        'error'
      );
    } finally {
      setBusyKey(null);
    }
  };

  const draftFor = (tableId: string): CodeDraft => {
    const draft = codeDrafts[tableId] ?? EMPTY_DRAFT;
    return {
      kind: draft.kind,
      label: draft.label,
      hours: draft.hours || defaultHours
    };
  };

  const openCodeForm = (tableId: string, kind: AccessCodeKind) => {
    if (creatingCodeFor === tableId) {
      const current = draftFor(tableId);
      if (current.kind === kind) {
        setCreatingCodeFor(null);
        return;
      }
    }
    setCodeDrafts((current) => ({
      ...current,
      [tableId]: { ...draftFor(tableId), kind }
    }));
    setCreatingCodeFor(tableId);
  };

  const handleCreateCode = async (table: TableWithCodes) => {
    if (busyKey) return;
    const draft = draftFor(table.id);
    if (!draft.kind) return;
    let hours: number | undefined;
    if (draft.kind === 'temp') {
      const parsed = Number(draft.hours);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 720) {
        pushToast('临时码时长需要是 1 到 720 之间的整数小时。', 'error');
        return;
      }
      hours = parsed;
    }
    setBusyKey(`code:${table.id}`);
    try {
      const payload = await api.createAccessCode({
        tableId: table.id,
        kind: draft.kind,
        label: draft.label.trim() || undefined,
        durationHours: hours
      });
      pushToast(
        `${draft.kind === 'long' ? '长期码' : '临时码'}已生成：${formatAccessCode(payload.code.code)}`,
        'success'
      );
      setCreatingCodeFor(null);
      setCodeDrafts((current) => ({ ...current, [table.id]: EMPTY_DRAFT }));
      await load();
    } catch (requestError) {
      pushToast(
        requestError instanceof Error ? requestError.message : '生成失败，请再试一次。',
        'error'
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteCode = async (code: AccessCodeInfo) => {
    if (busyKey) return;
    const confirmed = await askConfirm({
      title: `撤销这个${code.kind === 'long' ? '长期码' : '临时码'}？`,
      text: `撤销后，正在用 ${formatAccessCode(code.code)} 的人会立即失去这一桌的点餐权限。`,
      okText: '撤销',
      cancelText: '再想想',
      danger: true
    });
    if (!confirmed) return;
    setBusyKey(`delete:${code.id}`);
    try {
      await api.deleteAccessCode(code.id);
      removeCodeFromList(code.id);
      pushToast('访问码已撤销。', 'success');
    } catch (requestError) {
      pushToast(
        requestError instanceof Error ? requestError.message : '撤销失败，请再试一次。',
        'error'
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleCopy = async (code: string) => {
    const ok = await copyToClipboard(formatAccessCode(code));
    pushToast(ok ? `已复制：${formatAccessCode(code)}` : '复制失败，请手动记下。', ok ? 'success' : 'error');
  };

  const tables = (overview?.tables ?? []) as TableWithCodes[];

  return (
    <section
      id="panelAccess"
      className="k-panel"
      role="tabpanel"
      aria-labelledby="tabAccess"
      hidden={hidden}
      data-testid="access-panel"
    >
      <div className="k-panel-inner access-panel">
        <div className="access-intro">
          <div>
            <h2>访问码</h2>
            <p>
              一个地方可以发多个长期码，也可以随时派临时码。长期码一直有效，临时码到期自动失效；撤销后立刻不能用。
            </p>
          </div>
          <button
            className="k-btn k-btn-quiet k-btn-sm"
            type="button"
            onClick={() => void load()}
            disabled={loading}
          >
            {loading ? '刷新中…' : '刷新'}
          </button>
        </div>

        {error ? (
          <div className="access-error" role="alert">
            <p>{error}</p>
            <button className="k-btn k-btn-primary k-btn-sm" type="button" onClick={() => void load()}>
              再试一次
            </button>
          </div>
        ) : null}

        <section className="access-settings" aria-labelledby="accessSettingsTitle">
          <div>
            <h3 id="accessSettingsTitle">临时码默认时长</h3>
            <p>创建临时码时默认用这个时长，也可以在创建时单独改。</p>
          </div>
          <form className="access-settings-form" onSubmit={handleSaveHours}>
            <label className="access-inline-field">
              <span>小时</span>
              <input
                type="number"
                min={1}
                max={720}
                step={1}
                value={defaultHours}
                onChange={(event) => setDefaultHours(event.target.value)}
                aria-label="临时码默认时长（小时）"
              />
            </label>
            <button
              className="k-btn k-btn-primary k-btn-sm"
              type="submit"
              disabled={savingHours}
            >
              {savingHours ? '保存中…' : '保存'}
            </button>
          </form>
        </section>

        <section className="access-block" aria-labelledby="accessTablesTitle">
          <div className="access-block-head">
            <div>
              <h3 id="accessTablesTitle">点餐的地方</h3>
              <p>每个地方可以有自己的长期码和临时码，订单也按地方分开管理。</p>
            </div>
          </div>

          <form className="access-new-table" onSubmit={handleCreateTable}>
            <label className="access-inline-field">
              <span>图标</span>
              <input
                type="text"
                className="access-emoji-input"
                value={newTableEmoji}
                maxLength={8}
                onChange={(event) => setNewTableEmoji(event.target.value)}
                aria-label="新地方的图标"
              />
            </label>
            <label className="access-inline-field access-inline-grow">
              <span>新地方</span>
              <input
                type="text"
                value={newTableName}
                maxLength={20}
                placeholder="例如：爸妈家"
                onChange={(event) => setNewTableName(event.target.value)}
                aria-label="新地方的名称"
              />
            </label>
            <button
              className="k-btn k-btn-ghost k-btn-sm"
              type="submit"
              disabled={creatingTable}
            >
              <Icon name="plus" /> {creatingTable ? '新增中…' : '新增地方'}
            </button>
          </form>

          {loading && !overview ? (
            <p className="access-loading" role="status">
              正在读取访问码…
            </p>
          ) : tables.length === 0 ? (
            <p className="access-empty">还没有点餐的地方。</p>
          ) : (
            <div className="access-tables">
              {tables.map((table) => {
                const draft = draftFor(table.id);
                const editing = editingTableId === table.id;
                const longCodes = table.codes.filter((code) => code.kind === 'long');
                const tempCodes = table.codes.filter((code) => code.kind === 'temp');
                const tableBusy = busyKey === `table:${table.id}`;
                return (
                  <article className="access-table-card" key={table.id}>
                    <header className="access-table-head">
                      {editing ? (
                        <form
                          className="access-table-edit"
                          onSubmit={(event) => {
                            event.preventDefault();
                            void handleSaveTable(table.id);
                          }}
                        >
                          <input
                            type="text"
                            className="access-emoji-input"
                            value={editTableEmoji}
                            maxLength={8}
                            onChange={(event) => setEditTableEmoji(event.target.value)}
                            aria-label="修改图标"
                          />
                          <input
                            type="text"
                            value={editTableName}
                            maxLength={20}
                            onChange={(event) => setEditTableName(event.target.value)}
                            aria-label="修改地方名称"
                          />
                          <button
                            className="k-btn k-btn-primary k-btn-sm"
                            type="submit"
                            disabled={tableBusy}
                          >
                            {tableBusy ? '保存中…' : '保存'}
                          </button>
                          <button
                            className="k-btn k-btn-quiet k-btn-sm"
                            type="button"
                            onClick={() => setEditingTableId(null)}
                          >
                            取消
                          </button>
                        </form>
                      ) : (
                        <>
                          <div className="access-table-title">
                            <span className="access-table-emoji" aria-hidden="true">
                              {table.emoji || '🍚'}
                            </span>
                            <div>
                              <h4>{table.name}</h4>
                              <p>
                                {longCodes.length} 个长期码 · {tempCodes.length} 个临时码
                              </p>
                            </div>
                          </div>
                          <div className="access-table-actions">
                            <button
                              className="k-btn k-btn-quiet k-btn-sm"
                              type="button"
                              onClick={() => {
                                setEditingTableId(table.id);
                                setEditTableName(table.name);
                                setEditTableEmoji(table.emoji || '🍚');
                              }}
                            >
                              <Icon name="edit" /> 改名
                            </button>
                            <button
                              className="k-text-btn k-text-btn-danger"
                              type="button"
                              onClick={() => void handleDeleteTable(table)}
                              disabled={Boolean(busyKey)}
                            >
                              删除
                            </button>
                          </div>
                        </>
                      )}
                    </header>

                    <div className="access-code-actions">
                      <button
                        className="access-add-code"
                        type="button"
                        onClick={() => openCodeForm(table.id, 'long')}
                        aria-expanded={
                          creatingCodeFor === table.id && draft.kind === 'long'
                        }
                      >
                        <Icon name="plus" /> 新增长期码
                      </button>
                      <button
                        className="access-add-code"
                        type="button"
                        onClick={() => openCodeForm(table.id, 'temp')}
                        aria-expanded={
                          creatingCodeFor === table.id && draft.kind === 'temp'
                        }
                      >
                        <Icon name="clock" /> 新增临时码
                      </button>
                    </div>

                    {creatingCodeFor === table.id && draft.kind ? (
                      <form
                        className="access-code-form"
                        onSubmit={(event) => {
                          event.preventDefault();
                          void handleCreateCode(table);
                        }}
                      >
                        <label className="access-inline-field access-inline-grow">
                          <span>备注</span>
                          <input
                            type="text"
                            value={draft.label}
                            maxLength={30}
                            placeholder={
                              draft.kind === 'long' ? '例如：家人 / 常客' : '例如：周末来的朋友'
                            }
                            onChange={(event) =>
                              setCodeDrafts((current) => ({
                                ...current,
                                [table.id]: { ...draft, label: event.target.value }
                              }))
                            }
                          />
                        </label>
                        {draft.kind === 'temp' ? (
                          <label className="access-inline-field">
                            <span>时长（小时）</span>
                            <input
                              type="number"
                              min={1}
                              max={720}
                              step={1}
                              value={draft.hours}
                              onChange={(event) =>
                                setCodeDrafts((current) => ({
                                  ...current,
                                  [table.id]: { ...draft, hours: event.target.value }
                                }))
                              }
                            />
                          </label>
                        ) : null}
                        <button
                          className="k-btn k-btn-primary k-btn-sm"
                          type="submit"
                          disabled={Boolean(busyKey)}
                        >
                          <Icon name="plus" />
                          {busyKey ? '生成中…' : '生成'}
                        </button>
                      </form>
                    ) : null}

                    <div className="access-code-groups">
                      <div className="access-code-group">
                        <h5>长期码</h5>
                        {longCodes.length === 0 ? (
                          <p className="access-code-empty">还没有长期码。</p>
                        ) : (
                          <ul className="access-code-list">
                            {longCodes.map((code) => (
                              <li className="access-code-row" key={code.id}>
                                <code className="access-code-value">
                                  {formatAccessCode(code.code)}
                                </code>
                                <div className="access-code-meta">
                                  <strong>{code.label || '长期码'}</strong>
                                  <span>永久有效 · {code.createdBy === 'admin' ? '管理端' : '点餐端'}发放</span>
                                </div>
                                <div className="access-code-row-actions">
                                  <button
                                    className="k-btn k-btn-quiet k-btn-sm"
                                    type="button"
                                    onClick={() => void handleCopy(code.code)}
                                  >
                                    复制
                                  </button>
                                  <button
                                    className="k-text-btn k-text-btn-danger"
                                    type="button"
                                    onClick={() => void handleDeleteCode(code)}
                                    disabled={Boolean(busyKey)}
                                  >
                                    撤销
                                  </button>
                                </div>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>

                      <div className="access-code-group">
                        <h5>临时码</h5>
                        {tempCodes.length === 0 ? (
                          <p className="access-code-empty">还没有临时码。</p>
                        ) : (
                          <ul className="access-code-list">
                            {tempCodes.map((code) => (
                              <li
                                className={`access-code-row${code.expired ? ' is-expired' : ''}`}
                                key={code.id}
                              >
                                <code className="access-code-value">
                                  {formatAccessCode(code.code)}
                                </code>
                                <div className="access-code-meta">
                                  <strong>
                                    {code.label || '临时码'}
                                    {code.expired ? (
                                      <span className="access-expired-badge">已过期</span>
                                    ) : null}
                                  </strong>
                                  <span>
                                    {defaultExpiryNotice(code.expiresAt)} ·{' '}
                                    {code.createdBy === 'admin' ? '管理端' : '点餐端'}发放
                                  </span>
                                </div>
                                <div className="access-code-row-actions">
                                  <button
                                    className="k-btn k-btn-quiet k-btn-sm"
                                    type="button"
                                    onClick={() => void handleCopy(code.code)}
                                  >
                                    复制
                                  </button>
                                  <button
                                    className="k-text-btn k-text-btn-danger"
                                    type="button"
                                    onClick={() => void handleDeleteCode(code)}
                                    disabled={Boolean(busyKey)}
                                  >
                                    撤销
                                  </button>
                                </div>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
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

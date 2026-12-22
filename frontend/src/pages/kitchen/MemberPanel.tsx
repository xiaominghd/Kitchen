import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { api, formatAccessCode } from '../../lib/api';
import { copyToClipboard } from '../../lib/clipboard';
import type { AccessTable, MemberInfo, MemberPlaceInput } from '../../types';
import { Icon } from './icons';
import type { ConfirmOptions, ToastType } from './types';
import '../../styles/members-panel.css';

interface PlaceDraft {
  joined: boolean;
  isChef: boolean;
}

export interface MemberPanelProps {
  hidden?: boolean;
  askConfirm: (options: ConfirmOptions) => Promise<boolean>;
  pushToast: (message: string, type?: ToastType) => void;
}

const EMPTY_DRAFT: PlaceDraft = { joined: false, isChef: false };

/**
 * 成员与个人专属码。
 * 每个人一个账号；点餐是所有成员的默认能力，后厨身份按地方分配。
 */
export function MemberPanel({
  hidden = false,
  askConfirm,
  pushToast
}: MemberPanelProps) {
  const [tables, setTables] = useState<AccessTable[]>([]);
  const [members, setMembers] = useState<MemberInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [name, setName] = useState('');
  const [isAdmin, setIsAdmin] = useState(false);
  const [placeDrafts, setPlaceDrafts] = useState<Record<string, PlaceDraft>>({});
  const [saving, setSaving] = useState(false);

  const load = useCallback(async (options: { silent?: boolean } = {}) => {
    if (!options.silent) {
      setLoading(true);
      setError('');
    }
    try {
      const payload = await api.getMembers();
      setTables(Array.isArray(payload.tables) ? payload.tables : []);
      setMembers(Array.isArray(payload.members) ? payload.members : []);
      setError('');
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : '读取成员失败，请再试一次。'
      );
    } finally {
      if (!options.silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (hidden) return;
    void load();
  }, [hidden, load]);

  const resetForm = () => {
    setFormOpen(false);
    setEditingId(null);
    setName('');
    setIsAdmin(false);
    setPlaceDrafts({});
  };

  const draftForCreate = (list: AccessTable[]) => {
    const next: Record<string, PlaceDraft> = {};
    list.forEach((table, index) => {
      next[table.id] = { joined: index === 0, isChef: false };
    });
    return next;
  };

  const openCreate = () => {
    setEditingId(null);
    setFormOpen(true);
    setName('');
    setIsAdmin(false);
    setPlaceDrafts(draftForCreate(tables));
  };

  const openEdit = (member: MemberInfo) => {
    const next: Record<string, PlaceDraft> = {};
    for (const table of tables) {
      const place = member.places.find((item) => item.tableId === table.id);
      next[table.id] = {
        joined: Boolean(place),
        isChef: Boolean(place?.isChef)
      };
    }
    setEditingId(member.id);
    setFormOpen(true);
    setName(member.name);
    setIsAdmin(member.isAdmin);
    setPlaceDrafts(next);
  };

  const setPlace = (tableId: string, patch: Partial<PlaceDraft>) => {
    setPlaceDrafts((current) => {
      const currentPlace = current[tableId] ?? EMPTY_DRAFT;
      return {
        ...current,
        [tableId]: {
          joined: patch.joined ?? currentPlace.joined,
          isChef: patch.isChef ?? currentPlace.isChef
        }
      };
    });
  };

  const replaceMember = (member: MemberInfo) => {
    setMembers((current) =>
      current.some((item) => item.id === member.id)
        ? current.map((item) => (item.id === member.id ? member : item))
        : [...current, member]
    );
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving) return;
    const trimmed = name.trim();
    if (!trimmed) {
      pushToast('先给这个人起个名字。', 'error');
      return;
    }
    const places: MemberPlaceInput[] = [];
    for (const table of tables) {
      const draft = placeDrafts[table.id] ?? EMPTY_DRAFT;
      if (draft.joined) {
        places.push({ tableId: table.id, isChef: draft.isChef });
      }
    }
    if (places.length === 0) {
      pushToast('至少选一个能点餐的地方。', 'error');
      return;
    }

    setSaving(true);
    try {
      const payload = editingId
        ? await api.updateMember(editingId, { name: trimmed, isAdmin, places })
        : await api.createMember({ name: trimmed, isAdmin, places });
      replaceMember(payload.member);
      pushToast(
        `${editingId ? '成员信息已保存' : '成员已创建'}：${payload.member.name}，专属码 ${formatAccessCode(payload.member.code)}。`,
        'success'
      );
      resetForm();
    } catch (requestError) {
      pushToast(
        requestError instanceof Error
          ? requestError.message
          : '保存失败，请再试一次。',
        'error'
      );
    } finally {
      setSaving(false);
    }
  };

  const handleCopy = async (member: MemberInfo) => {
    const formatted = formatAccessCode(member.code);
    const ok = await copyToClipboard(formatted);
    pushToast(
      ok ? `已复制 ${member.name} 的专属码。` : '复制失败，请手动记下专属码。',
      ok ? 'success' : 'error'
    );
  };

  const handleResetCode = async (member: MemberInfo) => {
    if (busyKey) return;
    const confirmed = await askConfirm({
      title: `重置 ${member.name} 的专属码？`,
      text: '旧专属码会立刻失效，已经登录的设备会退出，需要重新输入新码。',
      okText: '重置专属码',
      cancelText: '再想想',
      danger: true
    });
    if (!confirmed) return;
    setBusyKey(`reset:${member.id}`);
    try {
      const payload = await api.resetMemberCode(member.id);
      replaceMember(payload.member);
      pushToast(
        `新专属码：${formatAccessCode(payload.member.code)}，请发给 ${payload.member.name}。`,
        'success'
      );
    } catch (requestError) {
      pushToast(
        requestError instanceof Error
          ? requestError.message
          : '重置失败，请再试一次。',
        'error'
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleDisabled = async (member: MemberInfo) => {
    if (busyKey) return;
    const nextDisabled = !member.disabled;
    const confirmed = await askConfirm({
      title: nextDisabled
        ? `停用 ${member.name}？`
        : `重新启用 ${member.name}？`,
      text: nextDisabled
        ? '停用后这个人无法再登录点餐或进后厨，历史订单和记录会保留。'
        : '启用后这个人可以用原来的专属码重新登录。',
      okText: nextDisabled ? '停用' : '启用',
      cancelText: '再想想',
      danger: nextDisabled
    });
    if (!confirmed) return;
    setBusyKey(`disable:${member.id}`);
    try {
      const payload = await api.updateMember(member.id, {
        disabled: nextDisabled
      });
      replaceMember(payload.member);
      pushToast(
        nextDisabled
          ? `已停用 ${payload.member.name}。`
          : `已启用 ${payload.member.name}。`,
        'success'
      );
    } catch (requestError) {
      pushToast(
        requestError instanceof Error
          ? requestError.message
          : '操作失败，请再试一次。',
        'error'
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleDelete = async (member: MemberInfo) => {
    if (busyKey) return;
    const confirmed = await askConfirm({
      title: `删除 ${member.name}？`,
      text: '删除后这个人不能再登录，专属码作废；历史订单会保留当时的下单人名字。',
      okText: '删除成员',
      cancelText: '再想想',
      danger: true
    });
    if (!confirmed) return;
    setBusyKey(`delete:${member.id}`);
    try {
      await api.deleteMember(member.id);
      setMembers((current) => current.filter((item) => item.id !== member.id));
      pushToast(`已删除 ${member.name}。`, 'success');
      if (editingId === member.id) resetForm();
    } catch (requestError) {
      pushToast(
        requestError instanceof Error
          ? requestError.message
          : '删除失败，请再试一次。',
        'error'
      );
    } finally {
      setBusyKey(null);
    }
  };

  const editingMember = editingId
    ? members.find((member) => member.id === editingId) ?? null
    : null;

  return (
    <section
      id="panelMembers"
      className="k-panel"
      role="tabpanel"
      aria-labelledby="tabMembers"
      hidden={hidden}
      data-testid="member-panel"
    >
      <div className="k-panel-inner access-panel member-panel">
        <div className="access-intro">
          <div>
            <h2>成员</h2>
            <p>共 {members.length} 位</p>
          </div>
          <div className="member-intro-actions">
            <button
              className="k-btn k-btn-quiet k-btn-sm"
              type="button"
              onClick={() => void load()}
              disabled={loading}
            >
              {loading ? '刷新中…' : '刷新'}
            </button>
            <button
              className="k-btn k-btn-primary k-btn-sm"
              type="button"
              onClick={openCreate}
              data-testid="add-member"
            >
              <Icon name="plus" /> 新增成员
            </button>
          </div>
        </div>

        {error ? (
          <div className="access-error" role="alert">
            <p>{error}</p>
            <button
              className="k-btn k-btn-primary k-btn-sm"
              type="button"
              onClick={() => void load()}
            >
              再试一次
            </button>
          </div>
        ) : null}

        {formOpen ? (
          <form className="member-form" onSubmit={handleSubmit}>
            <div className="member-form-head">
              <div>
                <h3>{editingId ? '编辑成员' : '新增成员'}</h3>
                {editingMember ? (
                  <p>
                    专属码：{formatAccessCode(editingMember.code)}
                  </p>
                ) : null}
              </div>
              <button
                className="member-icon-btn"
                type="button"
                onClick={resetForm}
                aria-label="关闭成员表单"
              >
                <Icon name="close" />
              </button>
            </div>

            <div className="member-form-row">
              <label className="member-field member-field-grow">
                <span>名字</span>
                <input
                  id="memberName"
                  type="text"
                  maxLength={20}
                  value={name}
                  autoFocus
                  placeholder=""
                  onChange={(event) => setName(event.target.value)}
                  aria-label="成员名字"
                />
              </label>
              <label className="member-checkbox">
                <input
                  type="checkbox"
                  checked={isAdmin}
                  onChange={(event) => setIsAdmin(event.target.checked)}
                />
                <span>
                  <strong>主理人</strong>
                </span>
              </label>
            </div>

            <fieldset className="member-places">
              <legend>可以进入哪些地方</legend>
              {tables.length === 0 ? (
                <p className="member-place-empty">
                  还没有地方。
                </p>
              ) : (
                tables.map((table) => {
                  const draft = placeDrafts[table.id] ?? EMPTY_DRAFT;
                  return (
                    <div className="member-place-row" key={table.id}>
                      <div className="member-place-name">
                        <span className="member-place-emoji" aria-hidden="true">
                          {table.emoji || '🍚'}
                        </span>
                        <span>{table.name}</span>
                      </div>
                      <div className="member-place-checks">
                        <label className="member-check-inline">
                          <input
                            type="checkbox"
                            checked={draft.joined}
                            onChange={(event) =>
                              setPlace(table.id, {
                                joined: event.target.checked,
                                isChef: event.target.checked
                                  ? draft.isChef
                                  : false
                              })
                            }
                          />
                          <span>能点餐</span>
                        </label>
                        <label className="member-check-inline">
                          <input
                            type="checkbox"
                            checked={draft.isChef}
                            disabled={!draft.joined}
                            onChange={(event) =>
                              setPlace(table.id, {
                                isChef: event.target.checked
                              })
                            }
                          />
                          <span>后厨</span>
                        </label>
                      </div>
                    </div>
                  );
                })
              )}
            </fieldset>

            <div className="member-form-actions">
              <button
                className="k-btn k-btn-quiet k-btn-sm"
                type="button"
                onClick={resetForm}
              >
                取消
              </button>
              <button
                className="k-btn k-btn-primary k-btn-sm"
                type="submit"
                disabled={saving}
              >
                {saving ? '保存中…' : editingId ? '保存修改' : '创建成员'}
              </button>
            </div>
          </form>
        ) : null}

        <section className="access-block" aria-label="成员列表">
          {loading && members.length === 0 ? (
            <p className="access-loading" role="status">
              正在读取成员…
            </p>
          ) : members.length === 0 ? (
            <div className="member-empty">
              <span className="member-empty-art" aria-hidden="true">
                <Icon name="users" />
              </span>
              <p>还没有成员</p>
              <button
                className="k-btn k-btn-primary k-btn-sm"
                type="button"
                onClick={openCreate}
              >
                <Icon name="plus" /> 新增第一个成员
              </button>
            </div>
          ) : (
            <div className="member-list">
              {members.map((member) => {
                const memberBusy =
                  busyKey?.endsWith(`:${member.id}`) ?? false;
                return (
                  <article
                    className={`member-card${member.disabled ? ' is-disabled' : ''}`}
                    key={member.id}
                    data-testid={`member-card-${member.id}`}
                  >
                    <header className="member-card-head">
                      <div className="member-avatar" aria-hidden="true">
                        {Array.from(member.name.trim())[0] || '人'}
                      </div>
                      <div className="member-title">
                        <h4>
                          {member.name}
                          {member.isAdmin ? (
                            <span className="member-badge is-admin">主理人</span>
                          ) : null}
                          {member.disabled ? (
                            <span className="member-badge is-disabled">已停用</span>
                          ) : null}
                        </h4>
                        <div className="member-code-row">
                          <span>专属码</span>
                          <code>{formatAccessCode(member.code)}</code>
                          <button
                            className="k-btn k-btn-quiet k-btn-sm"
                            type="button"
                            onClick={() => void handleCopy(member)}
                          >
                            复制
                          </button>
                        </div>
                      </div>
                    </header>

                    <div className="member-places-summary">
                      {member.places.length === 0 ? (
                        <span className="member-no-place">还没有安排地方</span>
                      ) : (
                        member.places.map((place) => (
                          <span
                            className={`member-place-chip${place.isChef ? ' is-chef' : ''}`}
                            key={place.tableId}
                          >
                            <span aria-hidden="true">{place.tableEmoji}</span>
                            {place.tableName}
                            <em>{place.isChef ? '点餐 + 后厨' : '点餐'}</em>
                          </span>
                        ))
                      )}
                    </div>

                    <div className="member-card-actions">
                      <button
                        className="k-btn k-btn-quiet k-btn-sm"
                        type="button"
                        onClick={() => openEdit(member)}
                        disabled={memberBusy}
                      >
                        <Icon name="edit" /> 编辑
                      </button>
                      <button
                        className="k-btn k-btn-quiet k-btn-sm"
                        type="button"
                        onClick={() => void handleResetCode(member)}
                        disabled={Boolean(busyKey)}
                      >
                        重置专属码
                      </button>
                      <button
                        className="k-btn k-btn-quiet k-btn-sm"
                        type="button"
                        onClick={() => void handleToggleDisabled(member)}
                        disabled={Boolean(busyKey)}
                      >
                        {member.disabled ? '启用' : '停用'}
                      </button>
                      <button
                        className="k-text-btn k-text-btn-danger"
                        type="button"
                        onClick={() => void handleDelete(member)}
                        disabled={Boolean(busyKey)}
                      >
                        删除
                      </button>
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

import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { BrandMark } from './order/Icons';
import '../styles/access.css';

export interface AdminAuthPageProps {
  mode: 'setup' | 'login';
  onDone: () => void | Promise<void>;
}

/** 后厨管理入口：首次使用设置管理密码，之后登录。 */
export default function AdminAuthPage({ mode, onDone }: AdminAuthPageProps) {
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    document.title = `${mode === 'setup' ? '设置管理密码' : '登录后厨'} · 小两口食堂`;
  }, [mode]);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    if (password.length < 6) {
      setError('管理密码至少 6 个字符。');
      return;
    }
    if (mode === 'setup' && password !== confirm) {
      setError('两次输入的密码不一样。');
      return;
    }
    setBusy(true);
    setError('');
    try {
      if (mode === 'setup') {
        await api.adminSetup(password);
      } else {
        await api.adminLogin(password);
      }
      await onDone();
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : '没有成功，请再试一次。'
      );
    } finally {
      setBusy(false);
    }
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
            <span>后厨管理</span>
          </div>
        </div>

        <h1>{mode === 'setup' ? '先设一个管理密码' : '登录后厨'}</h1>
        <p className="entry-lead">
          {mode === 'setup'
            ? '用这个密码进入接单和菜单管理。设好之后，只有知道密码的人能进后厨。'
            : '输入管理密码，接单、改菜单、发放访问码都在里面。'}
        </p>

        <form className="entry-form" onSubmit={handleSubmit}>
          <label className="entry-label" htmlFor="adminPassword">
            管理密码
          </label>
          <input
            id="adminPassword"
            className="entry-input entry-input-password"
            type="password"
            autoComplete={mode === 'setup' ? 'new-password' : 'current-password'}
            value={password}
            onChange={(event) => {
              setPassword(event.target.value);
              setError('');
            }}
            autoFocus
          />

          {mode === 'setup' ? (
            <>
              <label className="entry-label" htmlFor="adminPasswordConfirm">
                再输一遍
              </label>
              <input
                id="adminPasswordConfirm"
                className="entry-input entry-input-password"
                type="password"
                autoComplete="new-password"
                value={confirm}
                onChange={(event) => {
                  setConfirm(event.target.value);
                  setError('');
                }}
              />
              <p className="entry-hint">至少 6 个字符。忘了的话只能在后厨服务器上重置。</p>
            </>
          ) : null}

          {error ? (
            <p className="entry-error" role="alert">
              {error}
            </p>
          ) : null}

          <button
            className="entry-btn entry-btn-primary"
            type="submit"
            disabled={busy}
          >
            {busy
              ? mode === 'setup'
                ? '正在设置…'
                : '正在登录…'
              : mode === 'setup'
                ? '设置并进入后厨'
                : '进入后厨'}
          </button>
        </form>

        <div className="entry-footer">
          <Link to="/">回到点餐入口</Link>
          <span>{mode === 'setup' ? '这台设备第一次使用' : '只有后厨需要密码'}</span>
        </div>
      </div>
    </div>
  );
}

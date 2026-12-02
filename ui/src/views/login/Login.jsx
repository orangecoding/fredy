/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import React, { useEffect, useId } from 'react';

import Logo from '../../components/logo/Logo';
import { xhrPost } from '../../services/xhr';
import { useLocation } from 'react-router';
import { useActions, useSelector } from '../../services/state/store';
import { Input, Button, Banner } from '@douyinfe/semi-ui-19';

import './login.less';
import { IconWarning } from '../../components/icons/StrokeIcons.jsx';
import { useTranslation } from '../../services/i18n/i18n.jsx';
import { useCapsLock } from '../../hooks/useCapsLock.js';
import PasswordReset from './PasswordReset.jsx';
import LoginBackdrop from './LoginBackdrop.jsx';
// Vite inlines only the `version` field, not the rest of package.json.
import { version } from '../../../../package.json';

/**
 * The login screen: a glass panel over the animated dot field of {@link LoginBackdrop}. The brand
 * half is clear glass that lets the dots show through; the form half is frosted, so the fields stay
 * calm and legible. "Forgot password?" swaps the form half for {@link PasswordReset}.
 *
 * The running version sits in the bottom left corner of the brand half, so it can be read before
 * signing in. It is the one baked into the build, the same that the footer shows afterwards.
 *
 * @returns {React.ReactElement}
 */
export default function Login() {
  const t = useTranslation();
  const actions = useActions();
  const [username, setUserName] = React.useState('');
  const [password, setPassword] = React.useState('');
  const [error, setError] = React.useState(null);
  const [notice, setNotice] = React.useState(null);
  const [resetting, setResetting] = React.useState(false);
  // Only once the server said it is no demo: the store's demo flag starts out false, so going by it
  // showed the reset link on the demo instance until /api/demo answered, and for good if it failed.
  const [resetAvailable, setResetAvailable] = React.useState(false);
  const [pending, setPending] = React.useState(false);
  const { capsLockOn, trackCapsLock, clearCapsLock } = useCapsLock();
  const demoMode = useSelector((state) => state.demoMode.demoMode || false);
  const location = useLocation();
  const usernameId = useId();
  const passwordId = useId();
  const capsLockHintId = useId();

  useEffect(() => {
    async function init() {
      const isDemo = await actions.demoMode.getDemoMode();
      setResetAvailable(isDemo === false);
    }

    init();
  }, []);

  const tryLogin = async () => {
    if (pending) {
      return;
    }
    if (!username?.trim() || !password) {
      setError(t('login.errorMandatory'));
      return;
    }
    setError(null);
    setPending(true);

    try {
      await xhrPost('/api/login', {
        username: username.trim(),
        password,
      });
      /* eslint-disable no-unused-vars */
    } catch (ignored) {
      setError(t('login.errorInvalid'));
      setPending(false);
      return;
    }

    const returnTo = new URLSearchParams(location.search).get('returnTo');
    // OAuth passes a server-relative authorization URL. Restrict this hand-off so the login
    // screen cannot be used as an open redirect.
    if (typeof returnTo === 'string' && returnTo.startsWith('/api/oauth/authorize?')) {
      window.location.assign(returnTo);
      return;
    }
    // With its query, so a session that ran out on a filtered page comes back to the same filters.
    const from = location.state?.from;
    const target = from?.pathname ? `${from.pathname}${from.search ?? ''}` : '/dashboard';
    // A full start rather than a route change: after a session ran out the store still holds the
    // previous account's jobs, listings and figures, and the pages would render them until each
    // answer for the new account came in.
    window.location.hash = target;
    window.location.reload();
  };

  /** @param {React.KeyboardEvent} e */
  const submitOnEnter = async (e) => {
    if (e.key === 'Enter') {
      await tryLogin();
    }
  };

  const startReset = () => {
    setError(null);
    setNotice(null);
    setResetting(true);
  };

  /** @param {string} resetUsername */
  const finishReset = (resetUsername) => {
    setUserName(resetUsername);
    setPassword('');
    setNotice(t('login.reset.success'));
    setResetting(false);
  };

  return (
    <main className="login">
      <LoginBackdrop />
      <section className="login__panel">
        <div className="login__brand">
          <Logo width={180} white />
          <p className="login__tagline">{t('login.tagline')}</p>
          <p className="login__version">v{version}</p>
        </div>

        <div className="login__formSide">
          <h1 className="login__title">{t(resetting ? 'login.reset.title' : 'login.title')}</h1>

          {demoMode && <Banner fullMode={false} type="info" closeIcon={null} description={t('login.demoBanner')} />}

          {resetting ? (
            <PasswordReset initialUsername={username} onSuccess={finishReset} onCancel={() => setResetting(false)} />
          ) : (
            <form className="login__form" onSubmit={(e) => e.preventDefault()}>
              {notice && <Banner type="success" closeIcon={null} description={notice} />}
              {error && <Banner type="danger" closeIcon={null} description={error} />}
              <div className="login__field">
                <label className="login__label" htmlFor={usernameId}>
                  {t('login.usernameLabel')}
                </label>
                <Input
                  id={usernameId}
                  size="large"
                  value={username}
                  autoComplete="username"
                  showClear
                  autoFocus
                  onChange={(value) => setUserName(value)}
                  onKeyUp={trackCapsLock}
                  onKeyPress={submitOnEnter}
                />
              </div>

              <div className="login__field">
                <label className="login__label" htmlFor={passwordId}>
                  {t('login.passwordLabel')}
                </label>
                <Input
                  id={passwordId}
                  size="large"
                  mode="password"
                  value={password}
                  autoComplete="current-password"
                  aria-describedby={capsLockOn ? capsLockHintId : undefined}
                  onChange={(value) => setPassword(value)}
                  onKeyUp={trackCapsLock}
                  onBlur={clearCapsLock}
                  onKeyPress={submitOnEnter}
                />
                {capsLockOn && (
                  <div className="login__capsHint" id={capsLockHintId} role="status">
                    <IconWarning />
                    {t('login.capsLockHint')}
                  </div>
                )}
              </div>

              <Button
                block
                size="large"
                type="primary"
                theme="solid"
                onClick={tryLogin}
                loading={pending}
                className="login__submit"
              >
                {pending ? t('login.loginButtonPending') : t('login.loginButton')}
              </Button>

              {resetAvailable && (
                <Button theme="borderless" className="login__forgot" onClick={startReset}>
                  {t('login.forgotPassword')}
                </Button>
              )}
            </form>
          )}
        </div>
      </section>
    </main>
  );
}

Login.displayName = 'Login';

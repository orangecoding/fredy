/*
 * Copyright (c) 2027 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import React, { useEffect, useId } from 'react';

import Logo from '../../components/logo/Logo';
import { xhrGet, xhrPost } from '../../services/xhr';
import {
  getPasskeyStatus,
  passkeyProblem,
  passkeySupport,
  passkeyWorksHere,
  signInWithPasskey,
  tellPasswordManager,
} from '../../services/passkey/passkeyClient.js';
import { useLocation } from 'react-router';
import { useActions, useSelector } from '../../services/state/store';
import { Input, Button, Banner } from '@douyinfe/semi-ui-19';

import './login.less';
import { IconKey, IconWarning } from '../../components/icons/StrokeIcons.jsx';
import { useTranslation } from '../../services/i18n/i18n.jsx';
import { useCapsLock } from '../../hooks/useCapsLock.js';
import PasswordReset from './PasswordReset.jsx';
import LoginBackdrop from './LoginBackdrop.jsx';
// Vite inlines only the `version` field, not the rest of package.json.
import { version } from '../../../../package.json';

/**
 * The login screen: a glass panel over the animated dot field of {@link LoginBackdrop}. The brand
 * half is clear glass that lets the dots show through; the form half is frosted, so the fields stay
 * calm and legible. "Forgot password/passkey?" swaps the form half for {@link PasswordReset}.
 *
 * "Sign in with a passkey" needs no user name: the browser offers the passkeys it holds for this
 * host. It is shown only where passkeys can work (https on a host name, see passkeyClient.js) and
 * never on a demo instance. When the account signs in with its passkey only, the right password
 * gets a hint instead of a session, and the passkey button becomes the primary one.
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
  /** A message above the form, `{ text, type }` with a Semi Banner type. */
  const [notice, setNotice] = React.useState(null);
  const [resetting, setResetting] = React.useState(false);
  // Only once the server said it is no demo: the store's demo flag starts out false, so going by it
  // showed the reset link on the demo instance until /api/demo answered, and for good if it failed.
  const [resetAvailable, setResetAvailable] = React.useState(false);
  const [pending, setPending] = React.useState(false);
  const [passkeyPending, setPasskeyPending] = React.useState(false);
  const [passkeyOnly, setPasskeyOnly] = React.useState(false);
  const { capsLockOn, trackCapsLock, clearCapsLock } = useCapsLock();
  const demoMode = useSelector((state) => state.demoMode.demoMode || false);
  const location = useLocation();
  const [loginMethods, setLoginMethods] = React.useState(null);
  const ssoError = new URLSearchParams(location.search).has('sso');
  const usernameId = useId();
  const passwordId = useId();
  const capsLockHintId = useId();

  // `resetAvailable` is also the answer to "is this no demo instance", which is when passkeys exist.
  const passkeysShown = resetAvailable && loginMethods?.localLoginAllowed === true && passkeySupport() === 'supported';

  useEffect(() => {
    async function init() {
      const isDemo = await actions.demoMode.getDemoMode();
      setResetAvailable(isDemo === false);
    }

    init();

    xhrGet('/api/login/methods')
      .then(({ json }) => setLoginMethods(json))
      .catch(() => setLoginMethods({ oidcEnabled: false, localLoginAllowed: true }));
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
    setNotice(null);
    setPending(true);

    try {
      await xhrPost('/api/login', {
        username: username.trim(),
        password,
      });
    } catch (rejection) {
      if (rejection?.json?.code === 'local-login-disabled') {
        setLoginMethods((current) => ({ ...current, localLoginAllowed: false }));
        setNotice({ text: t('login.localLoginDisabled'), type: 'info' });
        setPending(false);
        return;
      }
      if (passkeyProblem(rejection) === 'passkey-only') {
        // Only where the passkey can sign in is there a button to point at. Anywhere else (a LAN IP,
        // another host name) the owner needs the address it was made on.
        const host = rejection.json.host;
        if (passkeysShown && passkeyWorksHere(host)) {
          setPasskeyOnly(true);
          setNotice({ text: t('login.passkeyOnly'), type: 'info' });
        } else {
          setNotice({ text: t('login.passkeyOnlyElsewhere', { host: host ?? '' }), type: 'info' });
        }
      } else {
        setError(t('login.errorInvalid'));
      }
      setPending(false);
      return;
    }
    enterApp();
  };

  const tryPasskey = async () => {
    if (passkeyPending) {
      return;
    }
    setError(null);
    setNotice(null);
    setPasskeyPending(true);
    try {
      await signInWithPasskey();
    } catch (rejection) {
      if (rejection?.json?.code === 'local-login-disabled') {
        setLoginMethods((current) => ({ ...current, localLoginAllowed: false }));
        setNotice({ text: t('login.localLoginDisabled'), type: 'info' });
        setPasskeyPending(false);
        return;
      }
      const problem = passkeyProblem(rejection);
      if (problem === 'passkey-unknown') {
        setError(t('login.passkeyUnknown'));
      } else if (problem === 'passkey-wrong-host') {
        setError(t('login.passkeyWrongHost', { host: rejection.json.host ?? '' }));
      } else if (problem === 'rate-limited') {
        setError(t('login.reset.errorRateLimit'));
      } else if (problem !== 'cancelled') {
        setError(t('login.passkeyFailed'));
      }
      setPasskeyPending(false);
      return;
    }
    enterApp();
  };

  /**
   * After a successful sign-in, either way: on to where the person was going. First the password
   * manager learns which passkey of the account still counts, so one an administrator or a reset
   * removed stops being offered.
   */
  const enterApp = async () => {
    if (passkeysShown) {
      await getPasskeyStatus()
        .then((status) => tellPasswordManager(status))
        .catch(() => {});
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
    setNotice({ text: t('login.reset.success'), type: 'success' });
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
              {notice && <Banner type={notice.type} closeIcon={null} description={notice.text} />}
              {error && <Banner type="danger" closeIcon={null} description={error} />}
              {ssoError && <Banner type="danger" closeIcon={null} description={t('login.ssoFailed')} />}
              {loginMethods == null ? null : (
                <>
                  {loginMethods.oidcEnabled && (
                    <Button
                      block
                      size="large"
                      type="primary"
                      onClick={() => {
                        const from = location.state?.from;
                        const returnTo = from?.pathname ? `${from.pathname}${from.search ?? ''}` : null;
                        const query = returnTo ? `?returnTo=${encodeURIComponent(returnTo)}` : '';
                        window.location.assign(`/api/login/oidc/start${query}`);
                      }}
                    >
                      {loginMethods.oidcButtonLabel || t('login.ssoButton')}
                    </Button>
                  )}
                  {loginMethods.oidcEnabled && loginMethods.localLoginAllowed && (
                    <div className="login__or" aria-hidden="true">
                      {t('login.or')}
                    </div>
                  )}
                  {loginMethods.localLoginAllowed ? (
                    <>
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
                        theme={passkeyOnly ? 'light' : 'solid'}
                        onClick={tryLogin}
                        loading={pending}
                        className="login__submit"
                      >
                        {pending ? t('login.loginButtonPending') : t('login.loginButton')}
                      </Button>

                      {passkeysShown && (
                        <>
                          <div className="login__or" aria-hidden="true">
                            {t('login.or')}
                          </div>
                          <Button
                            block
                            size="large"
                            type="primary"
                            theme={passkeyOnly ? 'solid' : 'light'}
                            icon={<IconKey />}
                            onClick={tryPasskey}
                            loading={passkeyPending}
                          >
                            {passkeyPending ? t('login.passkeyButtonPending') : t('login.passkeyButton')}
                          </Button>
                        </>
                      )}

                      {resetAvailable && (
                        <Button theme="borderless" className="login__forgot" onClick={startReset}>
                          {t('login.forgotPassword')}
                        </Button>
                      )}
                    </>
                  ) : (
                    !loginMethods.oidcEnabled && (
                      <Banner type="danger" closeIcon={null} description={t('login.localLoginDisabled')} />
                    )
                  )}
                </>
              )}
            </form>
          )}
        </div>
      </section>
    </main>
  );
}

Login.displayName = 'Login';

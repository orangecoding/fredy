/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { useEffect, useState } from 'react';
import { Banner, Button, Switch, Toast } from '@douyinfe/semi-ui-19';
import { IconAlertTriangle } from '@douyinfe/semi-icons';
import { Navigate } from 'react-router';

import { SegmentPart } from '../../../components/segment/SegmentPart';
import { useLocale, useTranslation } from '../../../services/i18n/i18n.jsx';
import { useSelector } from '../../../services/state/store';
import { format } from '../../../services/time/timeService';
import {
  getPasskeyStatus,
  passkeySupport,
  setPasswordLock,
  tellPasswordManager,
} from '../../../services/passkey/passkeyClient.js';
import {
  CreatePasskeyDialog,
  LockPasswordDialog,
  problemText,
  RemovePasskeyDialog,
} from './components/PasskeyDialogs.jsx';

import './SignInPage.less';

/**
 * User Settings > Sign-in: the user's passkey, the lock on password sign-in, and the ways back in.
 *
 * Every change asks for proof in its dialog (see passkeyRoute.js) and applies at once, so the page
 * has no save bar. A passkey only works on the host it was created on: opened anywhere else, or
 * over plain http, the page explains instead of offering buttons that would fail.
 *
 * @returns {React.ReactElement}
 */
export default function SignInPage() {
  const t = useTranslation();
  const locale = useLocale();
  const [status, setStatus] = useState(null);
  const [dialog, setDialog] = useState(null);
  const [unlocking, setUnlocking] = useState(false);
  // The passkey routes refuse non-admins in demo mode, where every visitor shares one account. The
  // settings column leaves the page out for them (userSettingsPagesFor), so only a typed address
  // gets here.
  const demoMode = useSelector((state) => state.generalSettings.settings.demoMode);
  const currentUser = useSelector((state) => state.user.currentUser);
  const demoLocked = demoMode && currentUser?.isAdmin !== true;

  useEffect(() => {
    if (demoLocked) return;
    getPasskeyStatus()
      .then(setStatus)
      .catch(() => Toast.error(t('settings.signIn.loadError')));
  }, [t, demoLocked]);

  useEffect(() => {
    if (status) tellPasswordManager(status);
  }, [status]);

  const support = passkeySupport();
  const here = typeof window === 'undefined' ? '' : window.location.hostname;
  const address = typeof window === 'undefined' ? '' : window.location.origin;
  const passkey = status?.passkey ?? null;
  const locked = status?.passwordLocked === true;
  const elsewhere = passkey != null && passkey.rpId !== here;
  const usable = support === 'supported' && !elsewhere;

  /**
   * @param {Object} next - The status the server answered with.
   * @param {string} message - What to confirm in a toast.
   */
  const finish = (next, message) => {
    setStatus(next);
    setDialog(null);
    Toast.success(message);
  };

  const unlock = async () => {
    setUnlocking(true);
    try {
      finish(await setPasswordLock(false), t('settings.signIn.toastUnlocked'));
    } catch (rejection) {
      const text = problemText(t, rejection);
      if (text) Toast.error(text);
    } finally {
      setUnlocking(false);
    }
  };

  const passkeyFlag = passkey
    ? { text: t('settings.signIn.flagActive'), dot: 'settingsShell__cardFlagDot--ok' }
    : support === 'insecure'
      ? { text: t('settings.signIn.flagInsecure'), dot: '' }
      : support === 'unsupported'
        ? { text: t('settings.signIn.flagUnsupported'), dot: '' }
        : { text: t('settings.signIn.flagNone'), dot: null };

  if (demoLocked) {
    return <Navigate to="/settings/preferences" replace />;
  }

  return (
    <div className="settingsShell__page signInPage">
      <p className="settingsShell__pageIntro">{t('settings.signIn.intro')}</p>

      {locked && (
        <Banner
          className="signInPage__banner"
          type="warning"
          fullMode={false}
          closeIcon={null}
          title={t('settings.signIn.lockedBannerTitle')}
          description={t('settings.signIn.lockedBannerText')}
        />
      )}

      <SegmentPart
        name={t('settings.signIn.passkeyTitle')}
        helpText={t('settings.signIn.passkeyHelp')}
        action={
          status && (
            <span className="settingsShell__cardFlag">
              {passkeyFlag.dot != null && (
                <span className={`settingsShell__cardFlagDot ${passkeyFlag.dot}`} aria-hidden="true" />
              )}
              {passkeyFlag.text}
            </span>
          )
        }
      >
        {status && !passkey && support === 'supported' && (
          <div className="signInPage__row">
            <p className="signInPage__text">{t('settings.signIn.createHint')}</p>
            <Button type="primary" theme="solid" onClick={() => setDialog('create')}>
              {t('settings.signIn.create')}
            </Button>
          </div>
        )}

        {status && support === 'insecure' && (
          <div className="signInPage__notice">
            <strong>{t('settings.signIn.insecureTitle')}</strong>
            <p className="signInPage__text">{t('settings.signIn.insecureText', { address })}</p>
          </div>
        )}

        {status && support === 'unsupported' && (
          <p className="signInPage__text">{t('settings.signIn.unsupportedText')}</p>
        )}

        {passkey && (
          <>
            <dl className="signInPage__facts">
              <div>
                <dt>{t('settings.signIn.worksOn')}</dt>
                <dd className="signInPage__host">{passkey.rpId}</dd>
              </div>
              <div>
                <dt>{t('settings.signIn.created')}</dt>
                <dd>{format(passkey.createdAt, false, locale)}</dd>
              </div>
              <div>
                <dt>{t('settings.signIn.lastUsed')}</dt>
                <dd>
                  {passkey.lastUsedAt == null
                    ? t('settings.signIn.neverUsed')
                    : format(passkey.lastUsedAt, false, locale)}
                </dd>
              </div>
            </dl>
            {elsewhere && (
              <p className="settingsShell__helpWarning">
                <IconAlertTriangle size="small" />
                {t('settings.signIn.otherHostText', { host: passkey.rpId })}
              </p>
            )}
            <div className="signInPage__row">
              <p className="signInPage__text">
                {locked ? t('settings.signIn.removeHintLocked') : t('settings.signIn.removeHint')}
              </p>
              <Button type="danger" disabled={!usable} onClick={() => setDialog('remove')}>
                {t('settings.signIn.remove')}
              </Button>
            </div>
          </>
        )}
      </SegmentPart>

      <SegmentPart
        name={t('settings.signIn.passwordTitle')}
        helpText={t('settings.signIn.passwordHelp')}
        action={
          status && (
            <span className="settingsShell__cardFlag">
              <span
                className={`settingsShell__cardFlagDot${locked ? '' : ' settingsShell__cardFlagDot--ok'}`}
                aria-hidden="true"
              />
              {locked ? t('settings.signIn.flagLocked') : t('settings.signIn.flagAllowed')}
            </span>
          )
        }
      >
        <div className="signInPage__row">
          <div>
            <span id="signIn-lock" className="signInPage__label">
              {t('settings.signIn.lockLabel')}
            </span>
            <p className="signInPage__text">
              {!passkey
                ? t('settings.signIn.lockNeedsPasskey')
                : locked
                  ? t('settings.signIn.lockedHint')
                  : t('settings.signIn.lockHint')}
            </p>
          </div>
          <Switch
            aria-labelledby="signIn-lock"
            checked={locked}
            loading={unlocking}
            disabled={!passkey || !usable || unlocking}
            onChange={(checked) => (checked ? setDialog('lock') : unlock())}
          />
        </div>
      </SegmentPart>

      {passkey && (
        <SegmentPart name={t('settings.signIn.recoveryTitle')} helpText={t('settings.signIn.recoveryHelp')}>
          <ul className="signInPage__ways">
            <li>
              <strong>{t('settings.signIn.recoveryForgotLead')}</strong> {t('settings.signIn.recoveryForgotText')}
            </li>
            <li>
              <strong>{t('settings.signIn.recoveryAdminLead')}</strong> {t('settings.signIn.recoveryAdminText')}
            </li>
          </ul>
        </SegmentPart>
      )}

      {dialog === 'create' && (
        <CreatePasskeyDialog
          onCancel={() => setDialog(null)}
          onDone={(next) => finish(next, t('settings.signIn.toastCreated'))}
        />
      )}
      {dialog === 'lock' && (
        <LockPasswordDialog
          host={passkey?.rpId ?? here}
          onCancel={() => setDialog(null)}
          onDone={(next) => finish(next, t('settings.signIn.toastLocked'))}
        />
      )}
      {dialog === 'remove' && (
        <RemovePasskeyDialog
          locked={locked}
          onCancel={() => setDialog(null)}
          onDone={(next) => finish(next, t('settings.signIn.toastRemoved'))}
        />
      )}
    </div>
  );
}

SignInPage.displayName = 'SignInPage';

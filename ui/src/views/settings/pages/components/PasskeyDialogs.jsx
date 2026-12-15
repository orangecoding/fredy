/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { useId, useState } from 'react';
import { Checkbox, Input, Modal } from '@douyinfe/semi-ui-19';

import { useTranslation } from '../../../../services/i18n/i18n.jsx';
import {
  createPasskey,
  passkeyProblem,
  removePasskey,
  setPasswordLock,
} from '../../../../services/passkey/passkeyClient.js';

/**
 * Words for a failed passkey step, or null when there is nothing to say: a closed browser prompt
 * is the person's own decision, not an error.
 *
 * @param {(key: string, params?: Object) => string} t
 * @param {unknown} rejection - What a call of passkeyClient.js rejected with.
 * @returns {string|null}
 */
export function problemText(t, rejection) {
  switch (passkeyProblem(rejection)) {
    case 'cancelled':
      return null;
    case 'wrong-password':
      return t('settings.signIn.errorWrongPassword');
    case 'rate-limited':
      return t('settings.signIn.errorRateLimited');
    case 'passkey-wrong-host':
      return t('settings.signIn.errorWrongHost', { host: rejection?.json?.host ?? '' });
    case 'passkey-failed':
      return t('settings.signIn.errorPasskeyFailed');
    case 'passkey-exists':
      return t('settings.signIn.errorExists');
    case 'insecure-origin':
      return t('settings.signIn.errorInsecure');
    case 'password-required':
      return t('settings.signIn.errorPasswordRequired');
    case 'password-mismatch':
      return t('settings.signIn.errorPasswordMismatch');
    default:
      return t('settings.signIn.errorGeneric');
  }
}

/**
 * Run one passkey step for a dialog: busy while it runs, the outcome to `onDone`, a problem as text
 * for the dialog to show.
 *
 * @param {() => Promise<Object>} step
 * @param {(status: Object) => void} onDone
 * @returns {{busy: boolean, error: string|null, run: () => Promise<void>, reset: () => void}}
 */
function usePasskeyStep(step, onDone) {
  const t = useTranslation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      onDone(await step());
    } catch (rejection) {
      setError(problemText(t, rejection));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run, reset: () => setError(null) };
}

/**
 * Creating the passkey: the current password, then the browser's prompt.
 *
 * @param {{onCancel: () => void, onDone: (status: Object) => void}} props
 * @returns {React.ReactElement}
 */
export function CreatePasskeyDialog({ onCancel, onDone }) {
  const t = useTranslation();
  const passwordId = useId();
  const [password, setPassword] = useState('');
  const { busy, error, run } = usePasskeyStep(() => createPasskey(password), onDone);

  return (
    <Modal
      visible
      title={t('settings.signIn.createTitle')}
      onCancel={onCancel}
      onOk={run}
      okText={t('settings.signIn.continue')}
      cancelText={t('settings.signIn.cancel')}
      confirmLoading={busy}
      okButtonProps={{ disabled: password === '' }}
      cancelButtonProps={{ theme: 'borderless', type: 'tertiary' }}
    >
      <form
        className="signInDialog"
        onSubmit={(event) => {
          event.preventDefault();
          if (password !== '' && !busy) run();
        }}
      >
        <p className="signInDialog__text">{t('settings.signIn.createText')}</p>
        <label className="signInDialog__label" htmlFor={passwordId}>
          {t('settings.signIn.currentPassword')}
        </label>
        <Input
          id={passwordId}
          mode="password"
          autoComplete="current-password"
          autoFocus
          value={password}
          validateStatus={error ? 'error' : 'default'}
          onChange={setPassword}
        />
        {error && <p className="signInDialog__error">{error}</p>}
        <p className="signInDialog__note">{t('settings.signIn.createSessionsNote')}</p>
      </form>
    </Modal>
  );
}

/**
 * Locking password sign-in: what can go wrong, an explicit "I understand", then the passkey once.
 *
 * @param {{host: string, onCancel: () => void, onDone: (status: Object) => void}} props
 * @returns {React.ReactElement}
 */
export function LockPasswordDialog({ host, onCancel, onDone }) {
  const t = useTranslation();
  const [understood, setUnderstood] = useState(false);
  const { busy, error, run } = usePasskeyStep(() => setPasswordLock(true), onDone);

  return (
    <Modal
      visible
      title={t('settings.signIn.lockTitle')}
      onCancel={onCancel}
      onOk={run}
      okText={t('settings.signIn.lockConfirm')}
      cancelText={t('settings.signIn.cancel')}
      confirmLoading={busy}
      okButtonProps={{ type: 'danger', theme: 'solid', disabled: !understood }}
      cancelButtonProps={{ theme: 'borderless', type: 'tertiary' }}
    >
      <div className="signInDialog">
        <p className="signInDialog__text">{t('settings.signIn.lockIntro')}</p>
        <ul className="signInDialog__risks">
          <li>
            <strong>{t('settings.signIn.riskLostLead')}</strong> {t('settings.signIn.riskLostText')}
          </li>
          <li>
            <strong>{t('settings.signIn.riskHostLead', { host })}</strong> {t('settings.signIn.riskHostText')}
          </li>
          <li>
            <strong>{t('settings.signIn.riskHttpLead')}</strong> {t('settings.signIn.riskHttpText')}
          </li>
          <li>
            <strong>{t('settings.signIn.riskBackLead')}</strong> {t('settings.signIn.riskBackText')}
          </li>
        </ul>
        <Checkbox checked={understood} onChange={(event) => setUnderstood(event.target.checked)}>
          {t('settings.signIn.lockUnderstood')}
        </Checkbox>
        {error && <p className="signInDialog__error">{error}</p>}
        <p className="signInDialog__note">{t('settings.signIn.lockConfirmNote')}</p>
      </div>
    </Modal>
  );
}

/**
 * Removing the passkey: the passkey once, and while password sign-in is locked a new password,
 * because removing the passkey unlocks it.
 *
 * @param {{locked: boolean, onCancel: () => void, onDone: (status: Object) => void}} props
 * @returns {React.ReactElement}
 */
export function RemovePasskeyDialog({ locked, onCancel, onDone }) {
  const t = useTranslation();
  const passwordId = useId();
  const password2Id = useId();
  const [password, setPassword] = useState('');
  const [password2, setPassword2] = useState('');
  const { busy, error, run } = usePasskeyStep(() => removePasskey(locked ? { password, password2 } : {}), onDone);
  const mismatch = locked && password2 !== '' && password !== password2;
  const ready = !locked || (password !== '' && password === password2);

  return (
    <Modal
      visible
      title={t('settings.signIn.removeTitle')}
      onCancel={onCancel}
      onOk={run}
      okText={t('settings.signIn.removeConfirm')}
      cancelText={t('settings.signIn.cancel')}
      confirmLoading={busy}
      okButtonProps={{ type: 'danger', theme: 'solid', disabled: !ready }}
      cancelButtonProps={{ theme: 'borderless', type: 'tertiary' }}
    >
      <div className="signInDialog">
        <p className="signInDialog__text">
          {locked ? t('settings.signIn.removeTextLocked') : t('settings.signIn.removeText')}
        </p>
        {locked && (
          <>
            <label className="signInDialog__label" htmlFor={passwordId}>
              {t('settings.signIn.newPassword')}
            </label>
            <Input
              id={passwordId}
              mode="password"
              autoComplete="new-password"
              value={password}
              onChange={setPassword}
            />
            <label className="signInDialog__label" htmlFor={password2Id}>
              {t('settings.signIn.repeatPassword')}
            </label>
            <Input
              id={password2Id}
              mode="password"
              autoComplete="new-password"
              value={password2}
              validateStatus={mismatch ? 'error' : 'default'}
              onChange={setPassword2}
            />
            {mismatch && <p className="signInDialog__error">{t('settings.signIn.errorPasswordMismatch')}</p>}
          </>
        )}
        {error && <p className="signInDialog__error">{error}</p>}
      </div>
    </Modal>
  );
}

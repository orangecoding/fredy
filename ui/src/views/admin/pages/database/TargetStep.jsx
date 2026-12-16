/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import React from 'react';
import { Banner, Button, Input, Radio, RadioGroup } from '@douyinfe/semi-ui-19';

import { SegmentPart } from '../../../../components/segment/SegmentPart';
import { useTranslation } from '../../../../services/i18n/i18n.jsx';
import { defaultSslMode, formFromUrl, urlFromForm } from './migrationView.js';

/** The form as the assistant starts it. */
export const EMPTY_FORM = Object.freeze({
  host: '',
  port: '5432',
  name: 'fredy',
  user: '',
  password: '',
  sslmode: 'require',
  sslCa: '',
  sslTouched: false,
});

/**
 * Step 1 to PostgreSQL: where the data goes. The URL and the fields follow each other, worked out
 * on the page; only the fields are sent, and the URL itself is not kept.
 *
 * @param {{form: object, onChange: (form: object) => void, onCancel: () => void, onCheck: () => void}} props
 * @returns {React.ReactElement}
 */
export default function TargetStep({ form, onChange, onCancel, onCheck }) {
  const t = useTranslation();
  const [url, setUrl] = React.useState(() => urlFromForm(form));
  const [urlInvalid, setUrlInvalid] = React.useState(false);
  const set = (field, value) => {
    const next = { ...form, [field]: value };
    // TLS follows the host until someone picks it.
    if (field === 'host' && !form.sslTouched) next.sslmode = defaultSslMode(value);
    if (field === 'sslmode') next.sslTouched = true;
    onChange(next);
    setUrl(urlFromForm(next));
    setUrlInvalid(false);
  };

  // Half a URL while it is typed is no URL yet: the fields wait for a whole one.
  const typeUrl = (text) => {
    setUrl(text);
    setUrlInvalid(false);
    const next = formFromUrl(text, form);
    if (next != null) onChange(next);
  };

  const complete = [form.host, form.name, form.user, form.port].every((value) => String(value).trim() !== '');
  const presetReason =
    !form.sslTouched && form.host.trim() !== '' && form.sslmode === 'require'
      ? t('admin.database.sslPreset', { host: form.host.trim() })
      : null;

  return (
    <SegmentPart name={t('admin.database.targetTitle')} helpText={t('admin.database.targetHelp')}>
      <div className="databasePage__field">
        <label htmlFor="database-url">
          {t('admin.database.pasteUrl')} <span className="databasePage__muted">{t('admin.database.optional')}</span>
        </label>
        <Input
          id="database-url"
          mode="password"
          autoComplete="off"
          placeholder="postgres://user:password@host:5432/fredy"
          value={url}
          onChange={typeUrl}
          onBlur={() => setUrlInvalid(url.trim() !== '' && formFromUrl(url, form) == null)}
        />
        <span className="databasePage__hint">{t('admin.database.urlNotKept')}</span>
        {urlInvalid && (
          <Banner type="danger" fullMode={false} closeIcon={null} description={t('admin.database.urlInvalid')} />
        )}
      </div>

      <div className="databasePage__grid">
        <TextField
          id="database-host"
          label={t('admin.database.host')}
          value={form.host}
          onChange={(v) => set('host', v)}
        />
        <TextField
          id="database-port"
          label={t('admin.database.port')}
          value={form.port}
          onChange={(v) => set('port', v)}
        />
        <TextField
          id="database-name"
          label={t('admin.database.database')}
          value={form.name}
          onChange={(v) => set('name', v)}
        />
        <TextField
          id="database-user"
          label={t('admin.database.user')}
          value={form.user}
          onChange={(v) => set('user', v)}
        />
      </div>

      <div className="databasePage__field">
        <label htmlFor="database-password">{t('admin.database.password')}</label>
        <Input
          id="database-password"
          mode="password"
          autoComplete="new-password"
          value={form.password}
          onChange={(v) => set('password', v)}
        />
      </div>

      <div className="databasePage__field">
        <span id="database-ssl">{t('admin.database.encryptionTls')}</span>
        <RadioGroup
          type="button"
          aria-labelledby="database-ssl"
          value={form.sslmode}
          onChange={(event) => set('sslmode', event.target.value)}
        >
          <Radio value="disable">{t('admin.database.sslOff')}</Radio>
          <Radio value="require">{t('admin.database.sslRequire')}</Radio>
          <Radio value="verify-full">{t('admin.database.sslVerify')}</Radio>
        </RadioGroup>
        {presetReason && <span className="databasePage__hint">{presetReason}</span>}
        {form.sslmode === 'verify-full' && (
          <Input
            aria-label={t('admin.database.sslCa')}
            placeholder={t('admin.database.sslCa')}
            value={form.sslCa}
            onChange={(v) => set('sslCa', v)}
          />
        )}
      </div>

      <div className="databasePage__footer">
        <Button onClick={onCancel}>{t('admin.database.cancel')}</Button>
        <Button
          theme="solid"
          type="primary"
          disabled={!complete || (form.sslmode === 'verify-full' && form.sslCa.trim() === '')}
          onClick={onCheck}
        >
          {t('admin.database.checkConnection')}
        </Button>
      </div>
      <p className="databasePage__note">{t('admin.database.checkChangesNothing')}</p>
    </SegmentPart>
  );
}

function TextField({ id, label, value, onChange }) {
  return (
    <div className="databasePage__field">
      <label htmlFor={id}>{label}</label>
      <Input id={id} value={value} onChange={onChange} />
    </div>
  );
}

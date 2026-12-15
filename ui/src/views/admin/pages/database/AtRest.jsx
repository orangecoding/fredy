/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import React from 'react';
import { Banner, Button, Input, Popconfirm, Toast } from '@douyinfe/semi-ui-19';

import { SegmentPart } from '../../../../components/segment/SegmentPart';
import { useLocale, useTranslation } from '../../../../services/i18n/i18n.jsx';
import { format } from '../../../../services/time/timeService.js';
import { errorMessage } from '../../../../services/xhr.js';
import { deleteBakFile, removeLeftovers, removeOldSource } from '../../../../services/databaseClient.js';
import Facts from './Facts.jsx';
import { formatBytes, targetLabel } from './migrationView.js';

/**
 * The Database page while no migration runs: the database in use, what earlier runs and restores
 * left, the last migration, and the one button that starts the assistant.
 *
 * @param {{page: object, onStart: () => void, onChanged: () => void}} props - `page` is GET
 *   /api/admin/database; `onChanged` loads it again.
 * @returns {React.ReactElement}
 */
export default function AtRest({ page, onStart, onChanged }) {
  const t = useTranslation();
  const locale = useLocale();
  const { current } = page;
  const number = (value) => Number(value ?? 0).toLocaleString(locale);
  const onSqlite = current.client === 'sqlite';

  return (
    <div className="settingsShell__page databasePage">
      <SegmentPart
        name={t('admin.database.inUse')}
        action={
          <Button theme="solid" type="primary" onClick={onStart}>
            {onSqlite ? t('admin.database.migrateToPostgres') : t('admin.database.migrateToSqlite')}
          </Button>
        }
      >
        <div className="databasePage__inUse">
          <strong>{onSqlite ? 'SQLite' : `PostgreSQL ${current.serverVersion ?? ''}`.trim()}</strong>
          <span className="databasePage__muted">
            {onSqlite ? t('admin.database.sqliteAbout') : t('admin.database.connected')}
          </span>
        </div>
        {onSqlite ? (
          <Facts
            rows={[
              [t('admin.database.file'), <code key="file">{targetLabel(current)}</code>],
              [t('admin.database.size'), formatBytes(current.sizeBytes)],
              [t('admin.database.tables'), number(current.tables?.length)],
              [t('admin.database.rows'), number(current.rows)],
            ]}
          />
        ) : (
          <Facts
            rows={[
              [t('admin.database.server'), `${current.host}:${current.port}`],
              [t('admin.database.database'), current.name],
              [t('admin.database.user'), current.user],
              [
                t('admin.database.password'),
                current.passwordSet ? t('admin.database.passwordSet') : t('admin.database.passwordNone'),
              ],
              [t('admin.database.encryption'), <SslMode key="ssl" mode={current.sslmode} />],
              [t('admin.database.size'), formatBytes(current.sizeBytes)],
              [t('admin.database.rows'), number(current.rows)],
            ]}
          />
        )}
        {!onSqlite && current.superuser && (
          <Banner
            type="warning"
            fullMode={false}
            closeIcon={null}
            title={t('admin.database.superuserTitle')}
            description={t('admin.database.superuserText')}
          />
        )}
        <p className="databasePage__note">
          {onSqlite ? t('admin.database.sqliteConfigNote') : t('admin.database.postgresConfigNote')}
        </p>
      </SegmentPart>

      {page.leftover != null && <Leftover leftover={page.leftover} onChanged={onChanged} />}
      {page.oldSourceLeft && <OldSource source={page.oldSource} onChanged={onChanged} />}

      {page.bakFiles.length > 0 && (
        <SegmentPart name={t('admin.database.bakTitle')} helpText={t('admin.database.bakHelp')}>
          <ul className="databasePage__list">
            {page.bakFiles.map((file) => (
              <li key={file.name} className="databasePage__listRow">
                <code>{file.name}</code>
                <span className="databasePage__muted">
                  {format(file.createdAt, false, locale)} · {formatBytes(file.sizeBytes)}
                </span>
                <BakDelete name={file.name} onChanged={onChanged} />
              </li>
            ))}
          </ul>
        </SegmentPart>
      )}

      <SegmentPart name={t('admin.database.lastTitle')}>
        <LastMigration last={page.lastMigration} />
      </SegmentPart>
    </div>
  );
}

/** @param {{mode: string}} props */
export function SslMode({ mode }) {
  const t = useTranslation();
  if (mode === 'disable') return t('admin.database.sslOff');
  if (mode === 'verify-full') return t('admin.database.sslVerify');
  return t('admin.database.sslRequire');
}

function BakDelete({ name, onChanged }) {
  const t = useTranslation();
  const remove = async () => {
    try {
      await deleteBakFile(name);
      onChanged();
    } catch (rejection) {
      Toast.error(errorMessage(rejection, t('admin.database.deleteFailed')));
    }
  };
  return (
    <Popconfirm
      title={t('admin.database.bakDeleteConfirm')}
      content={name}
      okType="danger"
      okText={t('admin.database.delete')}
      onConfirm={remove}
    >
      <Button type="danger" theme="borderless" size="small">
        {t('admin.database.delete')}
      </Button>
    </Popconfirm>
  );
}

function LastMigration({ last }) {
  const t = useTranslation();
  const locale = useLocale();
  if (last == null) return <p className="databasePage__muted">{t('admin.database.lastNone')}</p>;
  const direction = last.direction === 'to-postgres' ? t('admin.database.toPostgres') : t('admin.database.toSqlite');
  const result = last.cancelled
    ? t('admin.database.lastCancelled')
    : last.rows > 0
      ? t('admin.database.lastRows', { rows: Number(last.rows).toLocaleString(locale) })
      : null;
  return (
    <>
      <Facts
        rows={[
          [t('admin.database.lastWhen'), format(new Date(last.at).getTime(), false, locale)],
          [t('admin.database.lastDirection'), direction],
          result != null && [t('admin.database.rows'), result],
          last.removed?.length > 0 && [t('admin.database.lastRemoved'), last.removed.join(', ')],
        ]}
      />
      {last.error && (
        <Banner
          type="danger"
          fullMode={false}
          closeIcon={null}
          title={t('admin.database.lastError')}
          description={last.error}
        />
      )}
    </>
  );
}

/**
 * The fields of a database the page knows without its password, as the server reads a target.
 *
 * @param {object} shown - As describeTarget gives it.
 * @param {string} password
 */
function withPassword(shown, password) {
  if (shown.client === 'sqlite') return { client: 'sqlite' };
  const { host, port, name, user, sslmode, sslCa } = shown;
  return { client: 'postgres', host, port, name, user, password, sslmode, ...(sslCa && { sslCa }) };
}

/**
 * A button that removes something, asking for the PostgreSQL password first where the server needs
 * it again: conf/config.json no longer holds the password of a database Fredy left or never used.
 */
function RemoveWithPassword({ target, label, run, onChanged }) {
  const t = useTranslation();
  const [password, setPassword] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const needsPassword = target?.client === 'postgres' && target.passwordSet;
  const remove = async () => {
    setBusy(true);
    try {
      await run(withPassword(target, password));
      Toast.success(t('admin.database.removed'));
      onChanged();
    } catch (rejection) {
      Toast.error(errorMessage(rejection, t('admin.database.deleteFailed')));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="databasePage__actions">
      {needsPassword && (
        <Input
          mode="password"
          aria-label={t('admin.database.passwordOf', { target: targetLabel(target) })}
          placeholder={t('admin.database.passwordOf', { target: targetLabel(target) })}
          value={password}
          onChange={setPassword}
        />
      )}
      <Button type="danger" theme="solid" loading={busy} disabled={needsPassword && password === ''} onClick={remove}>
        {label}
      </Button>
    </div>
  );
}

function Leftover({ leftover, onChanged }) {
  const t = useTranslation();
  const locale = useLocale();
  return (
    <SegmentPart name={t('admin.database.leftoverTitle')}>
      <p>
        {t('admin.database.leftoverText', {
          target: targetLabel(leftover.target),
          time: format(new Date(leftover.startedAt).getTime(), false, locale),
        })}
      </p>
      <RemoveWithPassword
        target={leftover.target}
        label={t('admin.database.leftoverRemove')}
        run={removeLeftovers}
        onChanged={onChanged}
      />
    </SegmentPart>
  );
}

function OldSource({ source, onChanged }) {
  const t = useTranslation();
  return (
    <SegmentPart name={t('admin.database.oldSourceTitle')}>
      <p>{t('admin.database.oldSourceText', { source: source == null ? '' : targetLabel(source) })}</p>
      <RemoveWithPassword
        target={source}
        label={t('admin.database.oldSourceRemove')}
        run={(target) => removeOldSource(target?.client === 'postgres' ? target : undefined)}
        onChanged={onChanged}
      />
    </SegmentPart>
  );
}

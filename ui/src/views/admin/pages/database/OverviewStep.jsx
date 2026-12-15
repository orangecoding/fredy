/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import React from 'react';
import { Banner, Button, Checkbox, Input } from '@douyinfe/semi-ui-19';

import { SegmentPart } from '../../../../components/segment/SegmentPart';
import { useLocale, useTranslation } from '../../../../services/i18n/i18n.jsx';
import { formatBytes, secondsFor, sqliteFiles, targetLabel } from './migrationView.js';

const TABLES_SHOWN = 3;

/**
 * Step 3: what gets copied, what happens meanwhile and afterwards, and the identity check before
 * "Start migration".
 *
 * @param {{direction: 'to-postgres'|'to-sqlite', target: object, page: object, deleteBakFiles: boolean,
 *   onDeleteBakFiles: (on: boolean) => void, passkey: {has: boolean, passwordLocked: boolean},
 *   starting: boolean, error: string|null, onBack: () => void,
 *   onStart: (identity: {password?: string, passkey?: boolean}) => void}} props
 * @returns {React.ReactElement}
 */
export default function OverviewStep(props) {
  const { direction, target, page, deleteBakFiles, onDeleteBakFiles, passkey, starting, error, onBack, onStart } =
    props;
  const t = useTranslation();
  const locale = useLocale();
  const [password, setPassword] = React.useState('');
  const number = (value) => Number(value).toLocaleString(locale);
  const { current, bakFiles } = page;
  const toPostgres = direction === 'to-postgres';
  const tables = current.tables ?? [];
  const rows = current.rows ?? 0;
  const biggest = [...tables].sort((a, b) => b.rows - a.rows);
  const rest = biggest.slice(TABLES_SHOWN);
  const seconds = secondsFor(rows);
  const duration =
    seconds < 90
      ? t('admin.database.aboutSeconds', { seconds })
      : t('admin.database.aboutMinutes', { minutes: Math.round(seconds / 60) });
  const sourceName = toPostgres ? 'SQLite' : 'PostgreSQL';
  const bakSize = bakFiles.reduce((sum, file) => sum + file.sizeBytes, 0);

  return (
    <>
      <SegmentPart name={t('admin.database.whatCopied')}>
        <p>
          {t('admin.database.copySummary', {
            tables: number(tables.length),
            rows: number(rows),
            size: formatBytes(current.sizeBytes),
            duration,
          })}
        </p>
        <table className="databasePage__table">
          <thead>
            <tr>
              <th>{t('admin.database.table')}</th>
              <th>{t('admin.database.rows')}</th>
            </tr>
          </thead>
          <tbody>
            {biggest.slice(0, TABLES_SHOWN).map((table) => (
              <tr key={table.name}>
                <td>
                  <code>{table.name}</code>
                </td>
                <td>{number(table.rows)}</td>
              </tr>
            ))}
            {rest.length > 0 && (
              <tr>
                <td>
                  {t('admin.database.moreTables', {
                    count: rest.length,
                    names: rest
                      .slice(0, 4)
                      .map((table) => table.name)
                      .join(', '),
                  })}
                </td>
                <td>{number(rest.reduce((sum, table) => sum + table.rows, 0))}</td>
              </tr>
            )}
          </tbody>
        </table>
      </SegmentPart>

      <SegmentPart name={t('admin.database.whatHappens')}>
        <ul className="databasePage__points">
          <li>
            <strong>{t('admin.database.pauseTitle')}</strong> {t('admin.database.pauseText')}
          </li>
          <li>
            <strong>{t('admin.database.noRestartTitle')}</strong>{' '}
            {t('admin.database.noRestartText', { source: sourceName })}
          </li>
          <li>
            {toPostgres ? (
              <>
                <strong>{t('admin.database.filesDeleted')}</strong>{' '}
                {sqliteFiles(current.path).map((file) => (
                  <code key={file} className="databasePage__path">
                    {file}
                  </code>
                ))}{' '}
                {t('admin.database.plainDelete')}
              </>
            ) : (
              <>
                <strong>
                  {t('admin.database.dropTables', { count: tables.length, target: targetLabel(current) })}
                </strong>{' '}
                {t('admin.database.databaseStays')}
              </>
            )}
          </li>
          {bakFiles.length > 0 && (
            <li>
              <Checkbox checked={deleteBakFiles} onChange={(event) => onDeleteBakFiles(event.target.checked)}>
                {t('admin.database.alsoBak', { count: bakFiles.length, size: formatBytes(bakSize) })}
              </Checkbox>
            </li>
          )}
          {toPostgres && (
            <li>
              <strong>{t('admin.database.secretsTitle')}</strong> {t('admin.database.secretsText')}
            </li>
          )}
          <li>
            <strong>{t('admin.database.wayBackTitle')}</strong>{' '}
            {t('admin.database.wayBackText', {
              button: toPostgres ? t('admin.database.migrateToSqlite') : t('admin.database.migrateToPostgres'),
            })}
          </li>
        </ul>
      </SegmentPart>

      <SegmentPart name={t('admin.database.confirmTitle')} helpText={t('admin.database.confirmHelp')}>
        {error && <Banner type="danger" fullMode={false} closeIcon={null} description={error} />}
        <div className="databasePage__actions">
          {!passkey.passwordLocked && (
            <Input
              mode="password"
              autoComplete="current-password"
              aria-label={t('admin.database.yourPassword')}
              placeholder={t('admin.database.yourPassword')}
              value={password}
              onChange={setPassword}
              onEnterPress={() => password !== '' && onStart({ password })}
            />
          )}
          {passkey.has && (
            <>
              {!passkey.passwordLocked && <span className="databasePage__muted">{t('admin.database.or')}</span>}
              <Button disabled={starting} onClick={() => onStart({ passkey: true })}>
                {t('admin.database.usePasskey')}
              </Button>
            </>
          )}
        </div>
      </SegmentPart>

      <p className="databasePage__note">{t('admin.database.targetIs', { target: targetLabel(target) })}</p>

      <div className="databasePage__footer">
        <Button onClick={onBack}>{t('admin.database.back')}</Button>
        <Button
          theme="solid"
          type="primary"
          loading={starting}
          disabled={passkey.passwordLocked || password === ''}
          onClick={() => onStart({ password })}
        >
          {t('admin.database.start')}
        </Button>
      </div>
    </>
  );
}

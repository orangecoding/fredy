/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import React from 'react';
import { Button, Checkbox, Spin } from '@douyinfe/semi-ui-19';

import { SegmentPart } from '../../../../components/segment/SegmentPart';
import { useLocale, useTranslation } from '../../../../services/i18n/i18n.jsx';
import { format } from '../../../../services/time/timeService.js';
import { formatBytes, sqliteFiles, targetLabel } from './migrationView.js';

const MARKS = { ok: '✓', warning: '!', error: '✕' };

/**
 * Step 2: what the server found at the target. Errors block "Continue"; warnings need no action.
 *
 * @param {{direction: 'to-postgres'|'to-sqlite', target: object, current: object, check: object|null,
 *   checking: boolean, emptyMisfits: boolean, onEmptyMisfits: (on: boolean) => void, onBack: () => void,
 *   onAgain: () => void, onContinue: () => void}} props - `current` is the database in use, as GET
 *   names it; `check` the server's answer, null while the first one runs.
 * @returns {React.ReactElement}
 */
export default function CheckStep(props) {
  const { direction, target, current, check, checking, emptyMisfits, onEmptyMisfits, onBack, onAgain, onContinue } =
    props;
  const t = useTranslation();
  const toSqlite = direction === 'to-sqlite';
  const sqlitePath = check?.items.find((item) => item.id === 'folder-writable')?.params.path;

  return (
    <>
      {toSqlite && (
        <SegmentPart name={t('admin.database.step.target')}>
          <p>{t('admin.database.sqliteTargetText')}</p>
          {sqlitePath != null && <code>{sqliteFiles(sqlitePath)[0]}</code>}
        </SegmentPart>
      )}

      <SegmentPart
        name={toSqlite ? t('admin.database.step.check') : t('admin.database.checkOf', { target: targetLabel(target) })}
        action={
          <Button size="small" loading={checking} onClick={onAgain}>
            {t('admin.database.checkAgain')}
          </Button>
        }
      >
        <p className="databasePage__muted">{t('admin.database.checkRule')}</p>
        {check == null ? (
          <Spin />
        ) : (
          <ul className="databasePage__checks">
            {check.items.map((item) => (
              <CheckItem key={item.id} item={item} target={target} />
            ))}
          </ul>
        )}
        {check?.misfits?.length > 0 && (
          <div className="databasePage__misfits">
            <ul className="databasePage__list">
              {check.misfits.map((misfit) => (
                <li key={`${misfit.table}.${misfit.column}.${misfit.rowId}`}>
                  <code>
                    {misfit.table}.{misfit.column}
                  </code>{' '}
                  <span className="databasePage__muted">{t('admin.database.misfitRow', { row: misfit.rowId })}</span>{' '}
                  <code>{misfit.value}</code>
                </li>
              ))}
            </ul>
            <Checkbox checked={emptyMisfits} onChange={(event) => onEmptyMisfits(event.target.checked)}>
              {t('admin.database.misfitsEmpty', {
                count: check.items.find((item) => item.id === 'misfits')?.params.count ?? check.misfits.length,
              })}
            </Checkbox>
          </div>
        )}
      </SegmentPart>

      {toSqlite && (
        <SegmentPart name={t('admin.database.afterSwitch')}>
          <p>
            {t('admin.database.dropTables', {
              count: current.tables?.length ?? 0,
              target: targetLabel(current),
            })}
          </p>
          <p className="databasePage__muted">{t('admin.database.databaseStays')}</p>
          <p className="databasePage__muted">{t('admin.database.connectionRemoved')}</p>
        </SegmentPart>
      )}

      <div className="databasePage__footer">
        <Button onClick={onBack}>{toSqlite ? t('admin.database.cancel') : t('admin.database.back')}</Button>
        <Button theme="solid" type="primary" disabled={checking || !check?.canContinue} onClick={onContinue}>
          {t('admin.database.continue')}
        </Button>
      </div>
    </>
  );
}

function CheckItem({ item, target }) {
  const { title, detail } = useItemText(item, target);
  return (
    <li className={`databasePage__check databasePage__check--${item.status}`}>
      <span className="databasePage__checkMark" aria-hidden="true">
        {MARKS[item.status]}
      </span>
      <div>
        <div className="databasePage__checkTitle">{title}</div>
        {detail && <div className="databasePage__checkDetail">{detail}</div>}
      </div>
    </li>
  );
}

/**
 * The words for one item of the check. Every key is named in full, so the locale test sees them.
 *
 * @param {{id: string, status: string, params: object}} item
 * @param {object} target
 * @returns {{title: string, detail?: string}}
 */
function useItemText({ id, status, params }, target) {
  const t = useTranslation();
  const locale = useLocale();
  const ok = status === 'ok';
  switch (id) {
    case 'reachable':
      return ok
        ? { title: t('admin.database.item.reachable') }
        : { title: t('admin.database.item.unreachable'), detail: params.message };
    case 'tls':
      if (status === 'warning') {
        return { title: t('admin.database.item.tlsOff'), detail: t('admin.database.item.tlsOffRemote') };
      }
      return params.inUse
        ? { title: t('admin.database.item.tlsOn') }
        : { title: t('admin.database.item.tlsOff'), detail: t('admin.database.item.tlsOffLocal') };
    case 'version':
      return {
        title: `PostgreSQL ${params.version}`,
        detail: ok ? t('admin.database.item.versionOk') : t('admin.database.item.versionOld'),
      };
    case 'database':
      return databaseText(t, locale, params, target);
    case 'superuser':
      return ok
        ? { title: t('admin.database.item.notSuperuser') }
        : { title: t('admin.database.item.superuser'), detail: t('admin.database.superuserText') };
    case 'misfits':
      if (ok) return { title: t('admin.database.item.misfitsNone') };
      return {
        title:
          status === 'warning'
            ? t('admin.database.item.misfitsEmptied', { count: params.count })
            : t('admin.database.item.misfits', { count: params.count }),
        detail: t('admin.database.item.misfitsText'),
      };
    case 'folder-writable':
      return ok
        ? { title: t('admin.database.item.folderWritable', { path: params.path ?? '' }) }
        : {
            title: t('admin.database.item.folderNotWritable', { path: params.path ?? '' }),
            detail: t('admin.database.item.folderNotWritableText'),
          };
    case 'no-file':
      if (ok) return { title: t('admin.database.item.noFile'), detail: t('admin.database.item.noFileText') };
      return params.state === 'leftover'
        ? {
            title: t('admin.database.item.leftover'),
            detail: t('admin.database.item.leftoverText', {
              time: format(new Date(params.startedAt).getTime(), false, locale),
            }),
          }
        : {
            title: t('admin.database.item.fileExists', { path: params.path ?? '' }),
            detail: t('admin.database.item.noFileText'),
          };
    case 'left-behind':
      return {
        title: t('admin.database.item.leftBehind'),
        detail: t('admin.database.item.leftBehindText', { names: params.names.join(', ') }),
      };
    case 'disk-space':
      return {
        title: ok ? t('admin.database.item.room') : t('admin.database.item.noRoom'),
        detail: t('admin.database.item.roomText', { free: formatBytes(params.free), need: formatBytes(params.need) }),
      };
    default:
      return { title: id };
  }
}

function databaseText(t, locale, params, target) {
  const name = target?.name ?? '';
  switch (params.state) {
    case 'exists-empty':
      return { title: t('admin.database.item.databaseEmpty', { name }) };
    case 'missing-can-create':
      return {
        title: t('admin.database.item.databaseMissing', { name }),
        detail: t('admin.database.item.databaseCreated'),
      };
    case 'missing-cannot-create':
      return {
        title: t('admin.database.item.databaseMissing', { name }),
        detail: t('admin.database.item.databaseNoRight', { right: params.right }),
      };
    case 'exists-tables':
      return {
        title: t('admin.database.item.databaseNotEmpty', { name }),
        detail: t('admin.database.item.databaseNotEmptyText', {
          count: params.count,
          tables: params.tables.join(', '),
        }),
      };
    case 'leftover':
      return {
        title: t('admin.database.item.leftover'),
        detail: t('admin.database.item.leftoverText', {
          time: format(new Date(params.startedAt).getTime(), false, locale),
        }),
      };
    default:
      return { title: name };
  }
}

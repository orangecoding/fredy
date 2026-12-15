/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import React from 'react';
import { Button, Progress } from '@douyinfe/semi-ui-19';

import { SegmentPart } from '../../../../components/segment/SegmentPart';
import { useLocale, useTranslation } from '../../../../services/i18n/i18n.jsx';
import { copiedRows, isCancellable } from './migrationView.js';

const PHASES = ['waiting-for-jobs', 'creating', 'migrating', 'copying', 'comparing', 'switching', 'removing'];

/**
 * Step 4: the run as the server reports it over SSE, phase by phase, the copy table by table.
 *
 * @param {{run: object, progress: Record<string, number>, totalRows: number, startedAt: number,
 *   cancelling: boolean, onCancel: () => void}} props
 * @returns {React.ReactElement}
 */
export default function CopyStep({ run, progress, totalRows, startedAt, cancelling, onCancel }) {
  const t = useTranslation();
  const locale = useLocale();
  const number = (value) => Number(value).toLocaleString(locale);
  const toPostgres = run.direction === 'to-postgres';
  const targetName = toPostgres ? 'PostgreSQL' : 'SQLite';
  const sourceName = toPostgres ? 'SQLite' : 'PostgreSQL';
  const copied = Math.min(copiedRows(progress), totalRows);
  const percent = totalRows === 0 ? 100 : Math.floor((copied / totalRows) * 100);
  const at = PHASES.indexOf(run.phase);
  const elapsed = (Date.now() - startedAt) / 1000;
  const left = copied > 0 && run.phase === 'copying' ? Math.round(((totalRows - copied) * elapsed) / copied) : null;

  const labels = {
    'waiting-for-jobs':
      run.waitingFor?.length > 0
        ? t('admin.database.phase.waiting', { names: run.waitingFor.join(', ') })
        : t('admin.database.phase.paused'),
    creating: t('admin.database.phase.creating'),
    migrating: t('admin.database.phase.migrating'),
    copying:
      run.phase === 'copying' && run.table != null
        ? t('admin.database.phase.copyingTable', {
            table: run.table,
            copied: number(run.copied ?? 0),
            total: number(run.total ?? 0),
          })
        : t('admin.database.phase.copying'),
    comparing: t('admin.database.phase.comparing'),
    switching: t('admin.database.phase.switching', { target: targetName }),
    removing: t('admin.database.phase.removing', { source: sourceName }),
  };

  return (
    <SegmentPart name={t('admin.database.copying', { percent })}>
      <p>
        {t('admin.database.copiedOf', { copied: number(copied), total: number(totalRows) })}
        {left != null && ` · ${t('admin.database.secondsLeft', { seconds: left })}`}
      </p>
      <Progress percent={percent} aria-label={t('admin.database.copying', { percent })} />
      <ol className="databasePage__phases">
        {PHASES.map((phase, index) => {
          const state = index < at ? 'done' : index === at ? 'current' : 'next';
          return (
            <li key={phase} className={`databasePage__phase databasePage__phase--${state}`}>
              <span className="databasePage__checkMark" aria-hidden="true">
                {state === 'done' ? '✓' : state === 'current' ? '…' : ''}
              </span>
              <span>{labels[phase]}</span>
            </li>
          );
        })}
      </ol>
      {isCancellable(run.phase) && (
        <div className="databasePage__footer">
          <span className="databasePage__muted">
            {t('admin.database.cancelText', { target: targetName, source: sourceName })}
          </span>
          <Button type="danger" loading={cancelling} onClick={onCancel}>
            {t('admin.database.cancelMigration')}
          </Button>
        </div>
      )}
      <p className="databasePage__note">{t('admin.database.closingPage')}</p>
    </SegmentPart>
  );
}

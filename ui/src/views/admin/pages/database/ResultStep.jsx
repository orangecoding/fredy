/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import React from 'react';
import { Banner, Button } from '@douyinfe/semi-ui-19';

import { SegmentPart } from '../../../../components/segment/SegmentPart';
import { useLocale, useTranslation } from '../../../../services/i18n/i18n.jsx';

/**
 * Step 5: where Fredy runs now. On success what was removed; on a failure or a cancel that it still
 * runs on its old database, with the error.
 *
 * @param {{run: object, onDone: () => void, onAgain: () => void}} props - `run.rows` is the rows
 *   whose counts were compared, sent with the finished run.
 * @returns {React.ReactElement}
 */
export default function ResultStep({ run, onDone, onAgain }) {
  const t = useTranslation();
  const locale = useLocale();
  const toPostgres = run.direction === 'to-postgres';
  const targetName = toPostgres ? 'PostgreSQL' : 'SQLite';
  const sourceName = toPostgres ? 'SQLite' : 'PostgreSQL';

  if (run.phase === 'done') {
    return (
      <SegmentPart name={t('admin.database.doneTitle', { target: targetName })}>
        <p>{t('admin.database.doneRows', { rows: Number(run.rows).toLocaleString(locale) })}</p>
        {run.removed?.length > 0 && (
          <>
            <div className="databasePage__checkTitle">{t('admin.database.deleted')}</div>
            <ul className="databasePage__list">
              {run.removed.map((entry) => (
                <li key={entry}>
                  <code>{entry}</code>
                </li>
              ))}
            </ul>
          </>
        )}
        {run.error && (
          <Banner
            type="warning"
            fullMode={false}
            closeIcon={null}
            title={t('admin.database.removeFailedTitle', { source: sourceName })}
            description={`${run.error} ${t('admin.database.removeFailedText')}`}
          />
        )}
        <p>{t('admin.database.jobsRunning')}</p>
        {toPostgres && <p className="databasePage__note">{t('admin.database.configCopyHint')}</p>}
        <p className="databasePage__note">{t('admin.database.backupHint', { target: targetName })}</p>
        <div className="databasePage__footer">
          <Button theme="solid" type="primary" onClick={onDone}>
            {t('admin.database.backToDatabase')}
          </Button>
        </div>
      </SegmentPart>
    );
  }

  const cancelled = run.phase === 'cancelled';
  return (
    <SegmentPart
      name={
        cancelled
          ? t('admin.database.cancelledTitle', { source: sourceName })
          : t('admin.database.failedTitle', { source: sourceName })
      }
    >
      <p>{t('admin.database.nothingChanged')}</p>
      {run.error && (
        <Banner
          type="danger"
          fullMode={false}
          closeIcon={null}
          title={t('admin.database.whatWentWrong')}
          description={run.error}
        />
      )}
      <p>{t('admin.database.cleanedUp', { target: targetName })}</p>
      <p className="databasePage__note">{t('admin.database.failedNote')}</p>
      <div className="databasePage__footer">
        <Button onClick={onDone}>{t('admin.database.backToDatabase')}</Button>
        <Button theme="solid" type="primary" onClick={onAgain}>
          {t('admin.database.tryAgain')}
        </Button>
      </div>
    </SegmentPart>
  );
}

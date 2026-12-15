/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import React from 'react';
import { Button, Toast } from '@douyinfe/semi-ui-19';
import { useNavigate } from 'react-router';
import { useActions, useSelector } from '../../services/state/store';
import { useTranslation } from '../../services/i18n/i18n.jsx';
import { errorMessage } from '../../services/xhr.js';
import { keepSqlite } from '../../services/databaseClient.js';
import { IconDatabase } from '../icons/StrokeIcons.jsx';

import './DatabaseChoiceCard.less';

/**
 * Asks an administrator of a fresh install where Fredy keeps its data, before the onboarding tour.
 *
 * Shown while the general settings say `database.choicePending`, which only administrators are
 * sent: on SQLite, until someone keeps it here or a migration ran. "Use PostgreSQL" opens the
 * assistant on Administration, Database, so the choice is made there or not at all.
 *
 * @returns {React.ReactElement|null}
 */
export default function DatabaseChoiceCard() {
  const t = useTranslation();
  const actions = useActions();
  const navigate = useNavigate();
  const database = useSelector((state) => state.generalSettings.settings?.database);
  const [keeping, setKeeping] = React.useState(false);

  if (database?.choicePending !== true) return null;

  const keep = async () => {
    setKeeping(true);
    try {
      await keepSqlite();
      await actions.generalSettings.getGeneralSettings();
    } catch (rejection) {
      Toast.error(errorMessage(rejection, t('databaseChoice.keepFailed')));
    } finally {
      setKeeping(false);
    }
  };

  const [before, after = ''] = t('databaseChoice.body').split('{{path}}');

  return (
    <section className="databaseChoice" aria-labelledby="databaseChoiceTitle">
      <div className="databaseChoice__main">
        <span className="databaseChoice__icon" aria-hidden="true">
          <IconDatabase />
        </span>
        <div className="databaseChoice__text">
          <h2 id="databaseChoiceTitle" className="databaseChoice__title">
            {t('databaseChoice.title')}
          </h2>
          <p className="databaseChoice__body">
            {before}
            <code>{database.path}</code>
            {after}
          </p>
          <p className="databaseChoice__later">{t('databaseChoice.later')}</p>
        </div>
      </div>
      <div className="databaseChoice__actions">
        <Button loading={keeping} onClick={keep}>
          {t('databaseChoice.keep')}
        </Button>
        <Button theme="solid" type="primary" onClick={() => navigate('/admin/database?step=target')}>
          {t('databaseChoice.usePostgres')}
        </Button>
      </div>
    </section>
  );
}

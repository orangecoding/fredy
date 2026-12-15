/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { useEffect } from 'react';
import { Toast } from '@douyinfe/semi-ui-19';
import { useTranslation } from '../../services/i18n/i18n.jsx';

/** Fired by xhr.js when the server refuses a change because its database is being migrated. */
export const DB_MIGRATION_EVENT = 'fredy:db-migration';

/**
 * Says why a save was refused while an administrator migrates the database. The page that sent the
 * request often shows only its own "could not save", which reads like a fault.
 *
 * @returns {null}
 */
export default function DbMigrationNotice() {
  const t = useTranslation();
  useEffect(() => {
    // One toast however many requests are refused at once.
    const show = () => Toast.warning({ id: 'db-migration', content: t('app.dbMigrationInProgress'), duration: 6 });
    window.addEventListener(DB_MIGRATION_EVENT, show);
    return () => window.removeEventListener(DB_MIGRATION_EVENT, show);
  }, [t]);
  return null;
}

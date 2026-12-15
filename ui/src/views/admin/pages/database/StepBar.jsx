/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import React from 'react';
import { useTranslation } from '../../../../services/i18n/i18n.jsx';

/**
 * The five steps of the assistant, the current one marked, the ones before it done.
 *
 * @param {{step: 'target'|'check'|'overview'|'copy'|'result'}} props
 * @returns {React.ReactElement}
 */
export default function StepBar({ step }) {
  const t = useTranslation();
  // Named one by one, so the locale test sees every key.
  const steps = [
    ['target', t('admin.database.step.target')],
    ['check', t('admin.database.step.check')],
    ['overview', t('admin.database.step.overview')],
    ['copy', t('admin.database.step.copy')],
    ['result', t('admin.database.step.result')],
  ];
  const at = steps.findIndex(([name]) => name === step);
  return (
    <ol className="databasePage__steps">
      {steps.map(([name, label], index) => {
        const state = index < at ? 'done' : index === at ? 'current' : 'next';
        return (
          <li
            key={name}
            className={`databasePage__stepItem databasePage__stepItem--${state}`}
            aria-current={state === 'current' ? 'step' : undefined}
          >
            <span className="databasePage__stepNumber">{index < at ? '✓' : index + 1}</span>
            <span className="databasePage__stepLabel">{label}</span>
          </li>
        );
      })}
    </ol>
  );
}

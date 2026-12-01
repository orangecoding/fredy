/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { Collapse, Select } from '@douyinfe/semi-ui-19';

import AdminField from '../../admin/components/AdminField.jsx';
import { NumberField } from './ProfileForm.jsx';
import { BUNDESLAENDER, GRUNDERWERBSTEUER } from '../../../services/finance/constants.js';
import { useTranslation } from '../../../services/i18n/i18n.jsx';

/**
 * The German half of the property form: the Bundesland, and the three percentages that make up the
 * Kaufnebenkosten in a fold.
 *
 * The Bundesland stays in the open: it sets the Grunderwerbsteuer, which is the largest of the
 * three percentages, and it is the one of them nothing can default sensibly. All three percentages
 * arrive with a working value - the Grunderwerbsteuer from the Bundesland, notary and Makler from
 * `defaultProfile()` - and the profile counts as complete without any of them.
 *
 * @param {Object} props
 * @param {Object} props.financing The financing half of the draft profile.
 * @param {string} props.summary What the fold header says the costs come to.
 * @param {(patch: Object) => void} props.onChange Shallow-merged into profile.financing.
 * @returns {React.ReactElement}
 */
export default function GermanPurchaseFields({ financing, summary, onChange }) {
  const t = useTranslation();

  return (
    <>
      <div className="financeForm__fields">
        <AdminField label={t('finance.form.bundesland')} help={t('finance.form.bundeslandHelp')}>
          <Select
            className="financeField__select"
            aria-label={t('finance.form.bundesland')}
            value={financing.bundesland}
            onChange={(bundesland) =>
              // Switching state resets the manual override, so the new state's rate takes effect
              // instead of silently keeping the old one.
              onChange({ bundesland, grunderwerbsteuerPct: GRUNDERWERBSTEUER[bundesland] })
            }
          >
            {BUNDESLAENDER.map((land) => (
              <Select.Option key={land.code} value={land.code}>
                {land.name} · {GRUNDERWERBSTEUER[land.code]} %
              </Select.Option>
            ))}
          </Select>
        </AdminField>
      </div>

      <Collapse className="propertyForm__rates" keepDOM={false}>
        <Collapse.Panel
          itemKey="rates"
          header={
            <span className="finance__foldHeader">
              <span className="finance__foldTitle">{t('finance.form.ratesTitle')}</span>
              <span className="finance__foldSummary">{summary}</span>
            </span>
          }
        >
          <div className="financeForm__fields">
            <NumberField
              label={t('finance.form.grunderwerbsteuer')}
              value={financing.grunderwerbsteuerPct ?? GRUNDERWERBSTEUER[financing.bundesland] ?? 0}
              step={0.1}
              max={100}
              suffix="%"
              help={t('finance.form.grunderwerbsteuerHelp')}
              onChange={(grunderwerbsteuerPct) => onChange({ grunderwerbsteuerPct })}
            />
            <NumberField
              label={t('finance.form.notary')}
              value={financing.notaryPct}
              step={0.1}
              max={100}
              suffix="%"
              help={t('finance.form.notaryHelp')}
              onChange={(notaryPct) => onChange({ notaryPct })}
            />
            <NumberField
              label={t('finance.form.makler')}
              value={financing.maklerPct}
              step={0.01}
              max={100}
              suffix="%"
              help={t('finance.form.maklerHelp')}
              onChange={(maklerPct) => onChange({ maklerPct })}
            />
          </div>
        </Collapse.Panel>
      </Collapse>
    </>
  );
}

GermanPurchaseFields.displayName = 'GermanPurchaseFields';

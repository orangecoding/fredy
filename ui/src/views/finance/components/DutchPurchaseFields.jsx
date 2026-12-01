/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { Checkbox, Collapse } from '@douyinfe/semi-ui-19';

import { NumberField } from './ProfileForm.jsx';
import { useTranslation } from '../../../services/i18n/i18n.jsx';

/**
 * The Dutch purchase figures that can be edited, in the order they are listed. Each one is a key of
 * the figures the Dutch rules calculate with; a field shows the figure in effect until the user
 * overwrites it.
 *
 * Two figures are left out on purpose: the 30-year term and the 100 % loan-to-value cap are law and
 * bank practice, not choices a buyer makes.
 *
 * Labels are written out rather than built from the key, so the locale check sees every one.
 *
 * @param {(key: string) => string} t
 * @returns {Array<{key: string, label: string, help: string, suffix: string, step: number}>}
 */
function figureFields(t) {
  return [
    {
      key: 'transferTaxPct',
      label: t('finance.nl.transferTaxPct'),
      help: t('finance.nl.transferTaxPctHelp'),
      suffix: '%',
      step: 0.1,
    },
    {
      key: 'investorTransferTaxPct',
      label: t('finance.nl.investorTransferTaxPct'),
      help: t('finance.nl.investorTransferTaxPctHelp'),
      suffix: '%',
      step: 0.1,
    },
    {
      key: 'starterPriceCap',
      label: t('finance.nl.starterPriceCap'),
      help: t('finance.nl.starterPriceCapHelp'),
      suffix: '€',
      step: 5000,
    },
    { key: 'notaryFee', label: t('finance.nl.notaryFee'), help: t('finance.nl.notaryFeeHelp'), suffix: '€', step: 100 },
    {
      key: 'valuationFee',
      label: t('finance.nl.valuationFee'),
      help: t('finance.nl.valuationFeeHelp'),
      suffix: '€',
      step: 50,
    },
    { key: 'adviceFee', label: t('finance.nl.adviceFee'), help: t('finance.nl.adviceFeeHelp'), suffix: '€', step: 100 },
    {
      key: 'buyerAgentFee',
      label: t('finance.nl.buyerAgentFee'),
      help: t('finance.nl.buyerAgentFeeHelp'),
      suffix: '€',
      step: 250,
    },
    {
      key: 'nhgFeePct',
      label: t('finance.nl.nhgFeePct'),
      help: t('finance.nl.nhgFeePctHelp'),
      suffix: '%',
      step: 0.05,
    },
    { key: 'nhgLimit', label: t('finance.nl.nhgLimit'), help: t('finance.nl.nhgLimitHelp'), suffix: '€', step: 5000 },
    {
      key: 'deductionRatePct',
      label: t('finance.nl.deductionRatePct'),
      help: t('finance.nl.deductionRatePctHelp'),
      suffix: '%',
      step: 0.01,
    },
    {
      key: 'eigenwoningforfaitPct',
      label: t('finance.nl.eigenwoningforfaitPct'),
      help: t('finance.nl.eigenwoningforfaitPctHelp'),
      suffix: '%',
      step: 0.05,
    },
  ];
}

/**
 * The Dutch half of the property form: the three questions that decide the kosten koper, and the
 * figures behind them in a fold.
 *
 * Everything is stored in `financing.nl`, apart from the German Bundesland and percentages, so a
 * user who switches the country back and forth finds both sets as they left them.
 *
 * What is shown is what the server calculated with (`settings`): the user's own figures, defaults
 * filled in. The defaults are the server's alone, so this form never restates them.
 *
 * @param {Object} props
 * @param {Object} props.financing The financing half of the draft profile.
 * @param {Object|null} props.settings The Dutch figures in effect, from the last calculation.
 * @param {string} props.summary What the fold header says the costs come to.
 * @param {(patch: Object) => void} props.onChange Shallow-merged into profile.financing.
 * @returns {React.ReactElement}
 */
export default function DutchPurchaseFields({ financing, settings, summary, onChange }) {
  const t = useTranslation();
  const own = financing.nl ?? {};
  // The user's own value while the next calculation is on its way, the one in effect otherwise.
  const shown = { ...(settings ?? {}), ...own };
  const patch = (change) => onChange({ nl: { ...own, ...change } });

  return (
    <>
      <div className="financeForm__checks">
        <Checkbox
          checked={shown.ownerOccupied === true}
          extra={t('finance.nl.ownerOccupiedHint')}
          onChange={(event) => patch({ ownerOccupied: event.target.checked })}
        >
          {t('finance.nl.ownerOccupied')}
        </Checkbox>
        <Checkbox
          checked={shown.starter === true}
          disabled={shown.ownerOccupied !== true}
          extra={t('finance.nl.starterHint')}
          onChange={(event) => patch({ starter: event.target.checked })}
        >
          {t('finance.nl.starter')}
        </Checkbox>
        <Checkbox
          checked={shown.nhg === true}
          extra={t('finance.nl.nhgHint')}
          onChange={(event) => patch({ nhg: event.target.checked })}
        >
          {t('finance.nl.nhg')}
        </Checkbox>
      </div>

      <Collapse className="propertyForm__rates" keepDOM={false}>
        <Collapse.Panel
          itemKey="rates"
          header={
            <span className="finance__foldHeader">
              <span className="finance__foldTitle">{t('finance.nl.ratesTitle')}</span>
              <span className="finance__foldSummary">{summary}</span>
            </span>
          }
        >
          <div className="financeForm__fields">
            {figureFields(t).map((field) => (
              <NumberField
                key={field.key}
                label={field.label}
                value={shown[field.key] ?? null}
                step={field.step}
                max={field.suffix === '%' ? 100 : undefined}
                suffix={field.suffix}
                help={field.help}
                onChange={(value) => patch({ [field.key]: value })}
              />
            ))}
          </div>
          <p className="financeForm__note">{t('finance.nl.rulesNote')}</p>
        </Collapse.Panel>
      </Collapse>
    </>
  );
}

DutchPurchaseFields.displayName = 'DutchPurchaseFields';

/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { Typography } from '@douyinfe/semi-ui-19';

import { SegmentPart } from '../../../components/segment/SegmentPart.jsx';
import { NumberField } from './ProfileForm.jsx';
import { formatEuro } from '../../../components/cards/chartTheme.js';
import DutchPurchaseFields from './DutchPurchaseFields.jsx';
import GermanPurchaseFields from './GermanPurchaseFields.jsx';
import { useTranslation, useLocale } from '../../../services/i18n/i18n.jsx';

import './FinanceForms.less';

const { Text } = Typography;

/**
 * One percentage, written the way the reader's language writes one.
 *
 * `toFixed` always puts a full stop there, so a German reader was told the closing costs came to
 * "11.57 %" while every euro figure beside it used a comma. Two decimals, as before: the Makler
 * field steps by 0.01, and with one the total did not move when it changed.
 *
 * @param {number} value
 * @param {string} locale
 * @returns {string}
 */
function formatPct(value, locale) {
  return new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 2 }).format(value);
}

/**
 * The purchase-cost fields per country's rules, and the help text that explains them. The one place
 * the form looks at the country; everything else on it follows the server's answer.
 */
const PURCHASE_FIELDS = Object.freeze({
  de: { Fields: GermanPurchaseFields, help: (t) => t('finance.form.propertyHelp') },
  nl: { Fields: DutchPurchaseFields, help: (t) => t('finance.nl.propertyHelp') },
});

/**
 * The property itself: price, equity, and the purchase costs that come with it.
 *
 * The cost breakdown updates as you type, because the gap between the asking price and what
 * you actually have to fund is the thing most buyers underestimate.
 *
 * @param {Object} props
 * @param {import('../../../types/finance.js').FinancingParams} props.financing
 * @param {Object|null} props.costs Closing-cost breakdown for the current draft, from the server.
 * @param {number|null} props.totalCost Purchase price plus closing costs.
 * @param {number|null} props.loanAmount What has to be borrowed after equity.
 * @param {'de'|'nl'} [props.country] Whose purchase rules the server calculated with.
 * @param {Object|null} [props.settings] The figures those rules calculated with, defaults filled in.
 * @param {boolean} [props.exceedsMaxLoanToValue] The loan is more than a bank lends on the price.
 * @param {(patch: Object) => void} props.onChange Shallow-merged into profile.financing.
 */
export default function PropertyForm({
  financing,
  costs,
  totalCost,
  loanAmount,
  country = 'de',
  settings = null,
  exceedsMaxLoanToValue = false,
  onChange,
}) {
  const { Fields: PurchaseFields, help } = PURCHASE_FIELDS[country] ?? PURCHASE_FIELDS.de;
  const t = useTranslation();
  const locale = useLocale();

  // The Kaufnebenkosten and the loan they imply are computed server-side and handed in with the
  // draft's calculation. Deriving them here meant a second copy of the Grunderwerbsteuer rules.
  // Until the first answer arrives there is nothing to show, which is a blank breakdown rather
  // than a wrong one.
  const total = totalCost ?? 0;
  const loan = loanAmount ?? 0;

  return (
    <SegmentPart
      name={t('finance.form.propertyTitle')}
      helpText={help(t)}
      helpMode="popover"
      action={<span className="financeStep">{t('finance.form.step', { n: '2' })}</span>}
    >
      <div className="financeForm__fields">
        <NumberField
          label={t('finance.form.purchasePrice')}
          value={financing.purchasePrice}
          step={5000}
          suffix="€"
          help={t('finance.form.purchasePriceHelp')}
          onChange={(purchasePrice) => onChange({ purchasePrice })}
        />
        <NumberField
          label={t('finance.form.equity')}
          value={financing.equity}
          step={5000}
          suffix="€"
          help={t('finance.form.equityHelp')}
          onChange={(equity) => onChange({ equity })}
        />
      </div>

      <PurchaseFields
        financing={financing}
        settings={settings}
        summary={
          costs == null
            ? t('finance.form.ratesSummaryPending')
            : t('finance.form.ratesSummary', { pct: formatPct(costs.totalPct, locale) })
        }
        onChange={onChange}
      />

      <div className="financeForm__readout">
        <div className="financeForm__readout-row">
          <Text type="tertiary" size="small">
            {t('finance.form.closingCostsTotal')}
          </Text>
          <span className="financeForm__readout-value">
            {costs == null ? '-' : `${formatEuro(costs.total, locale)} · ${formatPct(costs.totalPct, locale)} %`}
          </span>
        </div>
        <div className="financeForm__readout-row">
          <Text type="tertiary" size="small">
            {t('finance.form.totalCost')}
          </Text>
          <span className="financeForm__readout-value">{formatEuro(total, locale)}</span>
        </div>
        <div className="financeForm__readout-row financeForm__readout-row--emphasis">
          <Text type="tertiary" size="small">
            {t('finance.form.loanAmount')}
          </Text>
          <span className="financeForm__readout-value">{formatEuro(loan, locale)}</span>
        </div>
      </div>
      {exceedsMaxLoanToValue && (
        <p className="financeForm__warning" role="status">
          {t('finance.nl.ltvWarning')}
        </p>
      )}
    </SegmentPart>
  );
}

PropertyForm.displayName = 'PropertyForm';

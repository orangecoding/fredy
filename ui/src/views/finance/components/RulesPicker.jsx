/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { Select } from '@douyinfe/semi-ui-19';

import AdminField from '../../admin/components/AdminField.jsx';
import { flagFor } from '../../../services/countryFlags.js';
import { useLocale, useTranslation } from '../../../services/i18n/i18n.jsx';

/**
 * A country's name in the reader's language, from the browser rather than from the locale files.
 *
 * @param {string} code ISO 3166-1 alpha-2.
 * @param {string} locale
 * @returns {string}
 */
function countryName(code, locale) {
  try {
    return new Intl.DisplayNames([locale], { type: 'region' }).of(code.toUpperCase()) ?? code.toUpperCase();
  } catch {
    return code.toUpperCase();
  }
}

/**
 * Which country's rules the calculator models a purchase and a rent with.
 *
 * Only the calculator's: a listing is always judged with the rules of its own country, so this
 * picks what the page shows, never how a listing's chip reads. The countries offered are the ones
 * with rules of their own, as the server lists them.
 *
 * @param {Object} props
 * @param {string} props.value The country the calculator models.
 * @param {string[]} props.countries The countries with rules of their own.
 * @param {(country: string) => void} props.onChange
 * @returns {React.ReactElement}
 */
export default function RulesPicker({ value, countries, onChange }) {
  const t = useTranslation();
  const locale = useLocale();

  return (
    <div className="financeForm__fields">
      <AdminField label={t('finance.rules.label')} help={t('finance.rules.help')}>
        <Select
          className="financeField__select"
          aria-label={t('finance.rules.label')}
          value={value}
          optionList={countries.map((code) => ({
            value: code,
            label: `${flagFor(code)} ${countryName(code, locale)}`,
          }))}
          onChange={onChange}
        />
      </AdminField>
    </div>
  );
}

RulesPicker.displayName = 'RulesPicker';

/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { useEffect, useState } from 'react';
import { InputNumber, Radio, RadioGroup, TagInput } from '@douyinfe/semi-ui-19';

import { FilterGroup, FilterHelp } from '../filters/FilterDrawer.jsx';
import {
  CURRENCY_KEY,
  MONEY_RANGES,
  RANGE_FILTERS,
  hasMoneyBound,
  moneyCurrency,
} from '../../services/listings/listingFilters.js';
import { currencySymbol } from '../../services/price/priceService.js';
import { formatDecimal } from '../../services/number/numberService.js';
import { useLocale, useTranslation } from '../../services/i18n/i18n.jsx';

import './KeyFactsFilter.less';

/**
 * Whole numbers only. Prices and areas are filtered in whole units, and keeping nothing but the
 * digits is what lets somebody type `600.000` or `600,000` the way they write it and get six hundred
 * thousand, not six hundred.
 *
 * @param {string|number} value
 * @returns {string}
 */
const digitsOnly = (value) => String(value).replace(/\D/g, '');

/**
 * Writes a whole number grouped the way the listing cards write their figures, `600,000` or
 * `600.000`, so the field reads like the price it is compared with.
 *
 * @param {string} locale
 * @returns {(value: string|number) => string}
 */
const groupedWhole = (locale) => (value) => {
  const digits = digitsOnly(value);
  return digits === '' ? '' : formatDecimal(Number(digits), locale);
};

/**
 * Room counts come in halves, written with a comma in half the languages Fredy speaks. Shown with a
 * dot either way: a formatter that put the comma back would also eat the one just typed, before the
 * `5` of `2,5` can follow it.
 *
 * @param {string|number} value
 * @returns {string}
 */
const halfSteps = (value) =>
  String(value)
    .replace(',', '.')
    .replace(/[^\d.]/g, '');

/**
 * @param {string|number|null|undefined} value What the field holds.
 * @returns {number|null}
 */
const toBound = (value) => {
  if (value == null || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
};

/**
 * One key fact as a lower and an upper bound.
 *
 * The figures are kept here while they are typed and reach the URL on blur or Enter, not on every
 * keystroke: each change of the URL is a request, and `600000` typed digit by digit would be six.
 * A lower bound above the upper one is not sent at all - it can only ever match nothing - and the
 * fields say why.
 *
 * @param {Object} props
 * @param {string} props.label
 * @param {number|null} props.lower
 * @param {number|null} props.upper
 * @param {string} [props.unit]
 * @param {(value: string|number) => string} props.formatter What the field shows.
 * @param {(value: string) => string} [props.parser] What the field means, when the formatter adds
 *   characters a number does not have.
 * @param {boolean} [props.disabled]
 * @param {(lower: number|null, upper: number|null) => void} props.onCommit
 * @returns {React.ReactElement}
 */
function RangeField({ label, lower, upper, unit, formatter, parser, disabled = false, onCommit }) {
  const t = useTranslation();
  const [draft, setDraft] = useState({ lower, upper });

  useEffect(() => {
    setDraft({ lower, upper });
  }, [lower, upper]);

  const invalid = draft.lower != null && draft.upper != null && draft.lower > draft.upper;

  const commit = () => {
    if (invalid || (draft.lower === lower && draft.upper === upper)) return;
    onCommit(draft.lower, draft.upper);
  };

  const field = (side, placeholder) => (
    <InputNumber
      className="keyFacts__input"
      hideButtons
      min={0}
      formatter={formatter}
      parser={parser}
      value={draft[side] ?? ''}
      onChange={(value) => setDraft((previous) => ({ ...previous, [side]: toBound(value) }))}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') commit();
      }}
      suffix={unit}
      placeholder={placeholder}
      aria-label={`${label}, ${placeholder}`}
      validateStatus={invalid ? 'error' : 'default'}
      disabled={disabled}
    />
  );

  return (
    <div className="keyFacts__field" role="group" aria-label={label}>
      <span className="keyFacts__label">{label}</span>
      <div className="keyFacts__range">
        {field('lower', t('listings.filterRangeMin'))}
        <span className="keyFacts__dash" aria-hidden="true">
          –
        </span>
        {field('upper', t('listings.filterRangeMax'))}
      </div>
      {invalid && (
        <span className="keyFacts__error" role="alert">
          {t('listings.filterRangeInvalid')}
        </span>
      )}
    </div>
  );
}

/**
 * The key facts of a listing as filters: price, price per square metre, living space, rooms and
 * place - the figures every listing card shows, and no others.
 *
 * A price bound means one currency. While the listings in view come in one, it is written along
 * with the bound without asking; once they come in several, the currency is asked for first and the
 * price fields wait for it, so the page never sends a bound the server would have to refuse.
 *
 * @param {Object} props
 * @param {Object} props.values The full URL state.
 * @param {(patch: Object) => void} props.onChange Applies a URL patch.
 * @param {string[]} [props.currencies] The currencies of the listings in view, the most common first.
 * @returns {React.ReactElement}
 */
export default function KeyFactsFilter({ values, onChange, currencies = [] }) {
  const t = useTranslation();
  const locale = useLocale();

  const picked = values[CURRENCY_KEY];
  // A currency picked earlier stays offered even when the listings in view no longer come in it,
  // so a page filtered to francs that now shows only euros can still be switched over.
  const currencyOptions = picked != null && !currencies.includes(picked) ? [...currencies, picked] : currencies;
  const asksForCurrency = currencyOptions.length > 1;
  const waitsForCurrency = asksForCurrency && picked == null;
  const symbol = currencySymbol(locale, moneyCurrency(values, currencies));

  const commitRange = (key) => (lower, upper) => {
    const [lowerKey, upperKey] = RANGE_FILTERS[key];
    const patch = { [lowerKey]: lower, [upperKey]: upper, page: 1 };
    if (MONEY_RANGES.includes(key)) {
      patch[CURRENCY_KEY] = hasMoneyBound({ ...values, ...patch }) ? (picked ?? currencies[0] ?? null) : null;
    }
    onChange(patch);
  };

  const whole = { formatter: groupedWhole(locale), parser: digitsOnly };
  const range = (key, label, unit, { formatter, parser } = whole) => {
    const [lowerKey, upperKey] = RANGE_FILTERS[key];
    return (
      <RangeField
        label={label}
        lower={values[lowerKey]}
        upper={values[upperKey]}
        unit={unit}
        formatter={formatter}
        parser={parser}
        disabled={MONEY_RANGES.includes(key) && waitsForCurrency}
        onCommit={commitRange(key)}
      />
    );
  };

  return (
    <FilterGroup title={t('listings.filterGroupKeyFacts')}>
      <FilterHelp>{t('listings.filterKeyFactsHelp')}</FilterHelp>

      {asksForCurrency && (
        <div className="keyFacts__field">
          <span className="keyFacts__label">{t('listings.filterCurrency')}</span>
          <FilterHelp>{t('listings.filterCurrencyHelp')}</FilterHelp>
          <RadioGroup
            type="button"
            buttonSize="middle"
            aria-label={t('listings.filterCurrency')}
            value={picked ?? undefined}
            onChange={(event) => onChange({ [CURRENCY_KEY]: event.target.value, page: 1 })}
          >
            {currencyOptions.map((code) => (
              <Radio key={code} value={code}>
                {code}
              </Radio>
            ))}
          </RadioGroup>
        </div>
      )}

      {range('price', t('listings.filterPrice'), symbol)}
      {range('sqm', t('listings.filterPricePerSqm'), `${symbol}/m²`)}
      {range('size', t('listings.filterSize'), 'm²')}
      {range('rooms', t('listings.filterRooms'), undefined, { formatter: halfSteps })}

      <div className="keyFacts__field">
        <span className="keyFacts__label">{t('listings.filterPlace')}</span>
        <TagInput
          aria-label={t('listings.filterPlace')}
          value={values.place ?? []}
          placeholder={t('listings.filterPlacePlaceholder')}
          addOnBlur
          onChange={(list) => onChange({ place: list.length > 0 ? [...list] : null, page: 1 })}
        />
        <FilterHelp>{t('listings.filterPlaceHelp')}</FilterHelp>
      </div>
    </FilterGroup>
  );
}

KeyFactsFilter.displayName = 'KeyFactsFilter';

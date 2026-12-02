/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { parseCommuteFilter } from '../../components/transit/travelTimeFormat.js';
import { formatListingPrice } from '../price/priceService.js';
import { formatDecimal } from '../number/numberService.js';

/**
 * What the listings overview is filtered by, and how to say it out loud.
 *
 * The controls used to be eleven widgets in one wrapping row, all of them visible whether or not
 * they were doing anything. They live behind one button now, which only works if the page can still
 * answer "what am I actually looking at" - so the answer is computed here, as chips, and the button
 * carries the count.
 *
 * Kept apart from the component because it is the part worth asserting on: which values count as
 * filtering, what each one reads as, and that clearing one leaves the others alone.
 */

/**
 * The value of each filter that means "do not filter by this".
 *
 * Note that `active` is neutral at `null`, not at its URL default of `true`. The page opens showing
 * active listings only, which is a filter - a real one, hiding real rows - and pretending otherwise
 * would leave the user with no way to see that it is on.
 *
 * @type {Record<string, unknown>}
 */
export const NEUTRAL = {
  watch: null,
  pmin: null,
  pmax: null,
  qmin: null,
  qmax: null,
  smin: null,
  smax: null,
  rmin: null,
  rmax: null,
  place: null,
  cur: null,
  job: null,
  active: null,
  provider: null,
  status: null,
  afford: null,
  commute: null,
  down: null,
  fiber: null,
  mtech: null,
  mop: null,
  hidden: false,
};

/**
 * The filters, in the order they are shown.
 *
 * Written out rather than derived from `NEUTRAL`, because this is the reading order of the chip row
 * and the drawer - what the page is showing, then what has been done about it, then how well it
 * fits, then where it came from - and that should not be a side effect of how an object literal
 * happens to be typed.
 *
 * @type {string[]}
 */
export const FILTER_KEYS = [
  'hidden',
  'active',
  'watch',
  'price',
  'sqm',
  'size',
  'rooms',
  'place',
  'status',
  'afford',
  'commute',
  'down',
  'fiber',
  'mtech',
  'provider',
  'job',
];

/**
 * The mobile operator is not in `FILTER_KEYS` on purpose.
 *
 * It cannot filter anything on its own - the query needs a technology to turn the pair into a bit -
 * so counting it would report two filters where the user set one, and clearing the technology has
 * to take it along.
 * @type {string}
 */
export const MOBILE_OPERATOR_KEY = 'mop';

/**
 * The key facts that are a range, each made of the two URL keys holding its lower and its upper
 * bound. One filter each, not two: "3 to 5 rooms" is one thing to read and one thing to remove.
 *
 * @type {Record<string, [string, string]>}
 */
export const RANGE_FILTERS = {
  price: ['pmin', 'pmax'],
  sqm: ['qmin', 'qmax'],
  size: ['smin', 'smax'],
  rooms: ['rmin', 'rmax'],
};

/**
 * The ranges that are an amount of money, and so are only asked in one currency.
 * @type {string[]}
 */
export const MONEY_RANGES = ['price', 'sqm'];

/**
 * The currency the money ranges are in. Not in `FILTER_KEYS`, for the reason the mobile operator is
 * not: it filters nothing on its own, it says what the price bounds mean.
 * @type {string}
 */
export const CURRENCY_KEY = 'cur';

/**
 * Whether a range has a bound on either side.
 *
 * @param {string} key One of {@link RANGE_FILTERS}.
 * @param {Object} values
 * @returns {boolean}
 */
const hasBound = (key, values) => RANGE_FILTERS[key].some((urlKey) => values[urlKey] != null);

/**
 * Whether any money range is bounded, which is when the currency has to travel along.
 *
 * @param {Object} values
 * @returns {boolean}
 */
export const hasMoneyBound = (values) => MONEY_RANGES.some((key) => hasBound(key, values));

/**
 * Whether a filter is doing something.
 *
 * @param {string} key
 * @param {Object} values The full URL state.
 * @returns {boolean}
 */
export function isActiveFilter(key, values) {
  // Activity and the hidden view are one control wearing two keys: while hidden listings are shown,
  // `active` is forced to null and must not be counted as a second filter.
  if (key === 'active' && values.hidden === true) {
    return false;
  }
  if (RANGE_FILTERS[key] != null) {
    return hasBound(key, values);
  }
  return values[key] !== NEUTRAL[key];
}

/**
 * How many filters are on.
 *
 * @param {Object} values The full URL state.
 * @returns {number}
 */
export function countActiveFilters(values) {
  return FILTER_KEYS.filter((key) => isActiveFilter(key, values)).length;
}

/**
 * Which option the four-way activity control is on.
 *
 * @param {Object} values
 * @returns {'all'|'true'|'false'|'hidden'}
 */
export function showValueOf(values) {
  if (values.hidden === true) {
    return 'hidden';
  }
  return values.active === null ? 'all' : String(values.active);
}

/**
 * The URL patch for picking one of those four options.
 *
 * Both keys always travel together. Writing one without the other is how the page ends up showing
 * hidden listings that are also filtered to active, which matches nothing.
 *
 * @param {'all'|'true'|'false'|'hidden'} value
 * @returns {Object}
 */
export function showPatch(value) {
  if (value === 'hidden') {
    return { hidden: true, active: null, page: 1 };
  }
  return { hidden: false, active: value === 'all' ? null : value === 'true', page: 1 };
}

/**
 * The URL patch for switching one filter off.
 *
 * @param {string} key
 * @param {Object} [values] The full URL state. Only read for a money range, whose currency goes too
 *   unless the other money range still needs it.
 * @returns {Object}
 */
export function clearFilter(key, values = {}) {
  if (key === 'active' || key === 'hidden') {
    return showPatch('all');
  }
  // The operator rides along with the technology. Leaving it behind would put a value in the URL
  // that nothing reads and no chip can show, which then quietly reappears the next time somebody
  // picks a technology.
  if (key === 'mtech') {
    return { mtech: NEUTRAL.mtech, [MOBILE_OPERATOR_KEY]: NEUTRAL[MOBILE_OPERATOR_KEY], page: 1 };
  }
  if (RANGE_FILTERS[key] != null) {
    const [lower, upper] = RANGE_FILTERS[key];
    const patch = { [lower]: null, [upper]: null, page: 1 };
    // The same reasoning as the operator above, for the currency: once no price bound is left,
    // nothing reads it.
    const otherMoneyBound = MONEY_RANGES.some((other) => other !== key && hasBound(other, values));
    if (MONEY_RANGES.includes(key) && !otherMoneyBound) {
      patch[CURRENCY_KEY] = NEUTRAL[CURRENCY_KEY];
    }
    return patch;
  }
  return { [key]: NEUTRAL[key], page: 1 };
}

/**
 * The URL patch for switching every filter off. Leaves the search box, the sort and the page size
 * alone: those are not filters, and clearing them is not what the button says.
 *
 * @returns {Object}
 */
export function clearAllFilters() {
  return { ...NEUTRAL, page: 1 };
}

/**
 * Turns the combined commute value into the two query parameters the API takes.
 *
 * @param {string|null} value - e.g. `transit:30`.
 * @returns {{travelTimeMode: string, travelTimeMaxMinutes: number}|null}
 */
export function toTravelTimeQuery(value) {
  const parsed = parseCommuteFilter(value);
  return parsed == null ? null : { travelTimeMode: parsed.mode, travelTimeMaxMinutes: parsed.maxMinutes };
}

/**
 * The URL state as the API wants to hear it.
 *
 * Lives here rather than inside the overview because two callers need the identical object: the
 * query that fills the page, and the bulk delete that removes what the page is showing. The whole
 * promise of that button is that it deletes what the user can see, and a second hand-built payload
 * is the one way that promise quietly breaks.
 *
 * @param {Object} values The full URL state, as {@link LISTINGS_URL_STATE} defines it.
 * @returns {{freeTextFilter: string|null, filter: Object}}
 */
export function toListingsQuery(values) {
  // The hidden view and the activity filter are one control wearing two keys - see NEUTRAL above.
  // Sending both would ask for listings that are deleted *and* active, which matches nothing.
  const isHiddenView = values.hidden === true;
  return {
    freeTextFilter: values.q,
    filter: {
      watchListFilter: values.watch,
      minPrice: values.pmin,
      maxPrice: values.pmax,
      minPricePerSqm: values.qmin,
      maxPricePerSqm: values.qmax,
      minSize: values.smin,
      maxSize: values.smax,
      minRooms: values.rmin,
      maxRooms: values.rmax,
      places: values.place,
      // Sent only with a price bound, like the operator with a technology. On its own it would narrow
      // the page to one currency, which is a filter no chip names.
      currencyFilter: hasMoneyBound(values) ? values[CURRENCY_KEY] : null,
      jobNameFilter: values.job,
      activityFilter: isHiddenView ? null : values.active,
      providerFilter: values.provider,
      statusFilter: values.status,
      // The server turns this into a price range from the saved profile; it ignores the
      // filter entirely when there is no profile to derive one from.
      affordabilityFilter: values.afford,
      // Only listings that have actually been routed can satisfy this, which is why the control
      // is offered as an extra filter rather than as the default way to sort the page.
      ...(toTravelTimeQuery(values.commute) ?? {}),
      connectivityMinDown: values.down,
      connectivityFiber: values.fiber,
      connectivityMobileTech: values.mtech,
      // Sent only alongside a technology. On its own the server ignores it anyway, but leaving
      // it out of the request keeps the query string honest about what is being asked.
      connectivityMobileOperator: values.mtech == null ? null : values[MOBILE_OPERATOR_KEY],
      hiddenOnly: isHiddenView ? true : undefined,
    },
  };
}

/**
 * A range as it reads on a chip: `≥ 120`, `≤ 600,000` or `100 – 150`, each bound written by `format`.
 *
 * @param {Object} values
 * @param {string} key One of {@link RANGE_FILTERS}.
 * @param {(value: number) => string} format
 * @returns {string}
 */
function rangeText(values, key, format) {
  const [lower, upper] = RANGE_FILTERS[key].map((urlKey) => values[urlKey]);
  if (lower != null && upper != null) {
    return `${format(lower)} – ${format(upper)}`;
  }
  return lower != null ? `≥ ${format(lower)}` : `≤ ${format(upper)}`;
}

/**
 * The currency the money ranges are shown in: the one picked, else the one the listings are in.
 *
 * @param {Object} values
 * @param {string[]} [currencies] The currencies of the current selection, the most common first.
 * @returns {string}
 */
export function moneyCurrency(values, currencies = []) {
  return values[CURRENCY_KEY] ?? currencies[0] ?? 'EUR';
}

/**
 * A named list of the filters currently on, ready to render as chips.
 *
 * @param {Object} values The full URL state.
 * @param {Object} context
 * @param {(key: string, vars?: Object) => string} context.t
 * @param {{id: string, name: string}[]} [context.jobs]
 * @param {{id: string, name: string}[]} [context.providers]
 * @param {string} [context.locale] For the figures of the key facts.
 * @param {string[]} [context.currencies] The currencies of the current selection, for a price bound
 *   that has none of its own.
 * @returns {{key: string, label: string}[]}
 */
export function describeActiveFilters(values, { t, jobs = [], providers = [], locale, currencies = [] }) {
  const named = (list, id) => list.find((entry) => entry.id === id)?.name ?? id;
  const currency = moneyCurrency(values, currencies);
  const money = (value) => formatListingPrice(value, locale, currency);

  const labels = {
    hidden: () => t('listings.filterHidden'),
    active: () => (values.active === true ? t('listings.filterActive') : t('listings.filterInactive')),
    watch: () => (values.watch === true ? t('listings.filterWatched') : t('listings.filterUnwatched')),
    price: () => rangeText(values, 'price', money),
    sqm: () => `${rangeText(values, 'sqm', money)}/m²`,
    size: () => `${rangeText(values, 'size', (value) => formatDecimal(value, locale))} m²`,
    rooms: () =>
      t('listings.filterRoomsValue', { rooms: rangeText(values, 'rooms', (value) => formatDecimal(value, locale)) }),
    place: () => values.place.join(', '),
    status: () =>
      ({
        applied: t('listings.filterStatusApplied'),
        rejected: t('listings.filterStatusRejected'),
        accepted: t('listings.filterStatusAccepted'),
        none: t('listings.filterStatusNone'),
      })[values.status] ?? values.status,
    afford: () =>
      ({
        affordable: t('listings.filterAffordabilityYes'),
        stretch: t('listings.filterAffordabilityStretch'),
        unaffordable: t('listings.filterAffordabilityNo'),
      })[values.afford] ?? values.afford,
    commute: () => {
      const parsed = parseCommuteFilter(values.commute);
      return parsed == null
        ? values.commute
        : t('listings.filterCommuteOption', {
            mode: t(`travelTime.mode.${parsed.mode}`),
            minutes: parsed.maxMinutes,
          });
    },
    down: () => t('listings.filterDownstreamOption', { mbit: values.down }),
    fiber: () => t('listings.filterFiberOnly'),
    mtech: () => {
      const technology = t(`connectivity.tech.${values.mtech}`);
      const operator = values[MOBILE_OPERATOR_KEY];
      return operator == null
        ? technology
        : t('listings.filterMobileWithOperator', {
            technology,
            operator: t(`connectivity.operator.${operator}`),
          });
    },
    provider: () => named(providers, values.provider),
    job: () => named(jobs, values.job),
  };

  return FILTER_KEYS.filter((key) => isActiveFilter(key, values)).map((key) => ({
    key,
    label: labels[key](),
  }));
}
/**
 * One of the filters offered as a chip above the listings, so the ones people reach for daily are
 * a click away instead of inside the drawer.
 *
 * @typedef {Object} QuickFilter
 * @property {string} id
 * @property {string} key The URL key it sets, which is also the key of the chip it stands in for.
 * @property {string} labelKey Translation key of its label.
 * @property {(values: Object) => boolean} isOn Whether the page is filtered this way right now.
 * @property {(values: Object) => Object} toggle The URL patch for switching it on or off.
 */

/**
 * The quick filters, in the order they are shown.
 *
 * Every one of them is a filter the drawer already has; a chip only sets the same URL value. The
 * two activity chips and the two status chips each share a key, so lighting one switches its
 * sibling off rather than asking for listings that are active and inactive at once.
 *
 * @type {QuickFilter[]}
 */
export const QUICK_FILTERS = [
  {
    id: 'active',
    key: 'active',
    labelKey: 'listings.filterActive',
    isOn: (values) => values.hidden !== true && values.active === true,
    toggle: (values) => showPatch(values.hidden !== true && values.active === true ? 'all' : 'true'),
  },
  {
    id: 'watch',
    key: 'watch',
    labelKey: 'nav.watchlist',
    isOn: (values) => values.watch === true,
    toggle: (values) => ({ watch: values.watch === true ? null : true, page: 1 }),
  },
  {
    id: 'applied',
    key: 'status',
    labelKey: 'listings.filterStatusApplied',
    isOn: (values) => values.status === 'applied',
    toggle: (values) => ({ status: values.status === 'applied' ? null : 'applied', page: 1 }),
  },
  {
    id: 'noStatus',
    key: 'status',
    labelKey: 'listings.filterStatusNone',
    isOn: (values) => values.status === 'none',
    toggle: (values) => ({ status: values.status === 'none' ? null : 'none', page: 1 }),
  },
  {
    id: 'inactive',
    key: 'active',
    labelKey: 'listings.filterInactive',
    isOn: (values) => values.hidden !== true && values.active === false,
    toggle: (values) => showPatch(values.hidden !== true && values.active === false ? 'all' : 'false'),
  },
];

/**
 * The filter keys a lit quick chip already shows, so the row of removable chips can leave them out
 * instead of naming the same filter twice.
 *
 * @param {Object} values The full URL state.
 * @returns {Set<string>}
 */
export function quickFilterKeys(values) {
  return new Set(QUICK_FILTERS.filter((filter) => filter.isOn(values)).map((filter) => filter.key));
}

/**
 * Restricts the available providers to those for which results exist (or are configured
 * in the user's jobs), so the filter dropdown only contains relevant providers.
 *
 * If `availableProviders` (from listing search results) is provided and non-empty,
 * it narrows to providers present in those results. Otherwise, it falls back to
 * providers configured across the user's jobs (or the selected job).
 *
 * When no jobs are configured yet or no providers can be derived, all providers are
 * preserved as a fallback. A currently active provider filter is always preserved.
 *
 * @param {{id: string, name: string}[]} [providers]
 * @param {Array<{id: string, name?: string, provider?: Array<{id?: string, name?: string}>}>} [jobs]
 * @param {string|null} [selectedJobId]
 * @param {string|null} [currentProviderId]
 * @param {string[]|null} [availableProviders] Distinct provider IDs that have results
 * @returns {{id: string, name: string}[]}
 */
export function filterConfiguredProviders(
  providers = [],
  jobs = [],
  selectedJobId = null,
  currentProviderId = null,
  availableProviders = null,
) {
  if (!Array.isArray(providers) || providers.length === 0) {
    return [];
  }

  // 1. If concrete result providers from listings exist, prioritize them
  if (Array.isArray(availableProviders) && availableProviders.length > 0) {
    const resultProviderIds = new Set(availableProviders);
    return providers.filter(
      (provider) => resultProviderIds.has(provider.id) || (currentProviderId && provider.id === currentProviderId),
    );
  }

  // 2. Otherwise fall back to job configurations
  if (!Array.isArray(jobs) || jobs.length === 0) {
    return providers;
  }

  const relevantJobs = selectedJobId ? jobs.filter((j) => j?.id === selectedJobId || j?.name === selectedJobId) : jobs;

  const targetJobs = relevantJobs.length > 0 ? relevantJobs : jobs;

  const configuredProviderIds = new Set();
  for (const job of targetJobs) {
    if (Array.isArray(job?.provider)) {
      for (const p of job.provider) {
        const id = p?.id || p?.name;
        if (id) {
          configuredProviderIds.add(id);
        }
      }
    }
  }

  if (configuredProviderIds.size === 0) {
    return providers;
  }

  return providers.filter(
    (provider) => configuredProviderIds.has(provider.id) || (currentProviderId && provider.id === currentProviderId),
  );
}

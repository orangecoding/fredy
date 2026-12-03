/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { describe, it, expect } from 'vitest';

import {
  NEUTRAL,
  FILTER_KEYS,
  isActiveFilter,
  countActiveFilters,
  showValueOf,
  showPatch,
  clearFilter,
  clearAllFilters,
  describeActiveFilters,
  filterConfiguredProviders,
  toListingsQuery,
  MOBILE_OPERATOR_KEY,
  QUICK_FILTERS,
  quickFilterKeys,
  CURRENCY_KEY,
  RANGE_FILTERS,
} from '../../ui/src/services/listings/listingFilters.js';

/** The URL state as the page opens it. @returns {Object} */
const defaults = () => ({
  page: 1,
  sort: 'created_at',
  dir: 'desc',
  q: null,
  ...NEUTRAL,
  // The page opens filtered to active listings, which is the one default that is a real filter.
  active: true,
});

/** A `t` that returns the key, so assertions read as the key rather than as English. */
const t = (key, vars) => (vars == null ? key : `${key}:${JSON.stringify(vars)}`);

describe('listingFilters', () => {
  describe('connectivity', () => {
    it('counts a speed floor and a fibre requirement as two filters', () => {
      const values = { ...defaults(), active: null, down: 1000, fiber: true };

      expect(countActiveFilters(values)).toBe(2);
    });

    it('counts a mobile technology and its operator as one filter', () => {
      // The operator cannot filter anything on its own - the query needs a technology to turn the
      // pair into a bit - so counting it separately would report two filters where the user set
      // one, and the chip row would show a chip nobody can remove on its own.
      const values = { ...defaults(), active: null, mtech: '5g', [MOBILE_OPERATOR_KEY]: 'dt' };

      expect(countActiveFilters(values)).toBe(1);
      expect(FILTER_KEYS).not.toContain(MOBILE_OPERATOR_KEY);
    });

    it('takes the operator along when the technology is cleared', () => {
      const patch = clearFilter('mtech');

      expect(patch.mtech).toBeNull();
      expect(patch[MOBILE_OPERATOR_KEY]).toBeNull();
    });

    it('clears every connectivity filter along with the rest', () => {
      const cleared = clearAllFilters();

      expect(cleared.down).toBeNull();
      expect(cleared.fiber).toBeNull();
      expect(cleared.mtech).toBeNull();
      expect(cleared[MOBILE_OPERATOR_KEY]).toBeNull();
    });

    it('names a speed floor with the number in it', () => {
      const chips = describeActiveFilters({ ...defaults(), active: null, down: 100 }, { t });

      expect(chips).toEqual([{ key: 'down', label: 'listings.filterDownstreamOption:{"mbit":100}' }]);
    });

    it('names a mobile filter without an operator by the technology alone', () => {
      const chips = describeActiveFilters({ ...defaults(), active: null, mtech: '5g' }, { t });

      expect(chips).toEqual([{ key: 'mtech', label: 'connectivity.tech.5g' }]);
    });

    it('names a mobile filter with an operator by both', () => {
      const chips = describeActiveFilters(
        { ...defaults(), active: null, mtech: '5g', [MOBILE_OPERATOR_KEY]: 'dt' },
        { t },
      );

      expect(chips).toEqual([
        {
          key: 'mtech',
          label:
            'listings.filterMobileWithOperator:{"technology":"connectivity.tech.5g","operator":"connectivity.operator.dt"}',
        },
      ]);
    });
  });

  describe('counting', () => {
    it('counts the opening view as filtered, because it is', () => {
      expect(countActiveFilters(defaults())).toBe(1);
      expect(isActiveFilter('active', defaults())).toBe(true);
    });

    it('counts nothing once everything is cleared', () => {
      const cleared = clearAllFilters();
      expect(cleared.active).toBe(null);
      expect(countActiveFilters({ ...defaults(), ...cleared })).toBe(0);
    });

    it('counts each filter once', () => {
      const values = { ...defaults(), provider: 'immoscout', status: 'applied', watch: true };
      expect(countActiveFilters(values)).toBe(4);
    });

    it('does not count activity twice while the hidden view is on', () => {
      // `hidden` forces `active` to null, so the pair is one control and reads as one filter.
      const values = { ...defaults(), ...showPatch('hidden') };
      expect(countActiveFilters(values)).toBe(1);
      expect(isActiveFilter('active', values)).toBe(false);
    });
  });

  describe('the quick filters', () => {
    const quick = (id) => QUICK_FILTERS.find((filter) => filter.id === id);

    it('lights the activity chip the page opens with', () => {
      expect(quick('active').isOn(defaults())).toBe(true);
      expect(quick('inactive').isOn(defaults())).toBe(false);
    });

    it('switches a lit chip off back to neutral and resets the page', () => {
      const patch = quick('active').toggle(defaults());
      expect(patch).toMatchObject({ hidden: false, active: null, page: 1 });
      expect(quick('active').isOn({ ...defaults(), ...patch })).toBe(false);
    });

    it('lets two chips on one key replace each other rather than combine', () => {
      const values = { ...defaults(), ...quick('inactive').toggle(defaults()) };
      expect(quick('inactive').isOn(values)).toBe(true);
      expect(quick('active').isOn(values)).toBe(false);

      const applied = { ...values, ...quick('applied').toggle(values) };
      const none = { ...applied, ...quick('noStatus').toggle(applied) };
      expect(quick('applied').isOn(none)).toBe(false);
      expect(quick('noStatus').isOn(none)).toBe(true);
    });

    it('lights nothing for activity while the hidden view is on', () => {
      const hidden = { ...defaults(), ...showPatch('hidden') };
      expect(quick('active').isOn(hidden)).toBe(false);
      expect(quick('inactive').isOn(hidden)).toBe(false);
    });

    it('names only lit chips as covered, so the removable row can leave them out', () => {
      expect([...quickFilterKeys(defaults())]).toEqual(['active']);
      const watched = { ...defaults(), watch: true, status: 'applied' };
      expect(quickFilterKeys(watched)).toEqual(new Set(['active', 'watch', 'status']));
      // "Not watched" has no chip of its own, so it stays in the removable row.
      expect(quickFilterKeys({ ...defaults(), watch: false }).has('watch')).toBe(false);
    });

    it('offers only filters the drawer already has', () => {
      for (const filter of QUICK_FILTERS) {
        expect(FILTER_KEYS).toContain(filter.key);
      }
    });
  });

  describe('the activity control', () => {
    it.each([
      ['all', { hidden: false, active: null }],
      ['true', { hidden: false, active: true }],
      ['false', { hidden: false, active: false }],
      ['hidden', { hidden: true, active: null }],
    ])('round-trips %s', (value, expected) => {
      const patch = showPatch(value);
      expect(patch).toMatchObject(expected);
      expect(showValueOf({ ...defaults(), ...patch })).toBe(value);
    });

    it('always resets the page, so a filtered view cannot open on a page that no longer exists', () => {
      for (const value of ['all', 'true', 'false', 'hidden']) {
        expect(showPatch(value).page).toBe(1);
      }
    });
  });

  describe('clearing', () => {
    it.each(FILTER_KEYS)('clears %s without disturbing the others', (key) => {
      const values = {
        ...defaults(),
        watch: true,
        job: 'job-1',
        provider: 'immoscout',
        status: 'applied',
        afford: 'stretch',
        commute: 'transit:30',
      };
      const next = { ...values, ...clearFilter(key) };

      expect(isActiveFilter(key, next)).toBe(false);
      for (const other of FILTER_KEYS) {
        // Activity and the hidden view are the one pair that clear together, by design.
        if (other === key || (key === 'active' && other === 'hidden') || (key === 'hidden' && other === 'active')) {
          continue;
        }
        expect(next[other]).toBe(values[other]);
      }
    });

    it('leaves the search box, the sort and the page size alone', () => {
      const patch = clearAllFilters();
      expect(patch.q).toBeUndefined();
      expect(patch.sort).toBeUndefined();
      expect(patch.dir).toBeUndefined();
    });

    it('sends the user back to the first page', () => {
      expect(clearAllFilters().page).toBe(1);
      expect(clearFilter('provider').page).toBe(1);
    });
  });

  describe('describing', () => {
    it('says nothing when nothing is on', () => {
      expect(describeActiveFilters({ ...defaults(), ...clearAllFilters() }, { t })).toEqual([]);
    });

    it('names the job and the provider rather than showing their ids', () => {
      const chips = describeActiveFilters(
        { ...defaults(), ...clearAllFilters(), job: 'job-1', provider: 'is24' },
        {
          t,
          jobs: [{ id: 'job-1', name: 'Cologne 3-room' }],
          providers: [{ id: 'is24', name: 'ImmoScout24' }],
        },
      );
      // Source last, in the reading order FILTER_KEYS declares.
      expect(chips).toEqual([
        { key: 'provider', label: 'ImmoScout24' },
        { key: 'job', label: 'Cologne 3-room' },
      ]);
    });

    it('lists chips in the declared reading order, not in the order the keys were set', () => {
      const values = { ...defaults(), job: 'j', provider: 'p', watch: true, status: 'applied' };
      expect(describeActiveFilters(values, { t }).map((chip) => chip.key)).toEqual([
        'active',
        'watch',
        'status',
        'provider',
        'job',
      ]);
    });

    it('falls back to the id when the job is gone', () => {
      const [chip] = describeActiveFilters({ ...defaults(), ...clearAllFilters(), job: 'deleted' }, { t, jobs: [] });
      expect(chip.label).toBe('deleted');
    });

    it('tells active and inactive apart', () => {
      expect(describeActiveFilters({ ...defaults(), active: true }, { t })[0].label).toBe('listings.filterActive');
      expect(describeActiveFilters({ ...defaults(), active: false }, { t })[0].label).toBe('listings.filterInactive');
    });

    it('tells watched and unwatched apart', () => {
      const base = { ...defaults(), ...clearAllFilters() };
      expect(describeActiveFilters({ ...base, watch: true }, { t })[0].label).toBe('listings.filterWatched');
      expect(describeActiveFilters({ ...base, watch: false }, { t })[0].label).toBe('listings.filterUnwatched');
    });

    it('spells out the commute rather than repeating its encoding', () => {
      const base = { ...defaults(), ...clearAllFilters() };
      const [chip] = describeActiveFilters({ ...base, commute: 'transit:30' }, { t });
      expect(chip.label).toContain('listings.filterCommuteOption');
      expect(chip.label).toContain('30');
      expect(chip.label).not.toBe('transit:30');
    });

    it('names the address the commute is measured from', () => {
      const base = { ...defaults(), ...clearAllFilters() };
      const [chip] = describeActiveFilters({ ...base, commute: 'transit:30:Work' }, { t });
      expect(chip.label.startsWith('Work · listings.filterCommuteOption')).toBe(true);
    });

    it('shows the hidden view as one chip, not two', () => {
      const values = { ...defaults(), ...showPatch('hidden') };
      expect(describeActiveFilters(values, { t })).toEqual([{ key: 'hidden', label: 'listings.filterHidden' }]);
    });

    it('produces one chip per counted filter', () => {
      const values = { ...defaults(), provider: 'is24', status: 'applied', watch: true };
      expect(describeActiveFilters(values, { t })).toHaveLength(countActiveFilters(values));
    });
  });

  describe('the query it sends', () => {
    it('sends the default view as active listings only', () => {
      const { freeTextFilter, filter } = toListingsQuery(defaults());

      expect(freeTextFilter).toBeNull();
      expect(filter.activityFilter).toBe(true);
      expect(filter.hiddenOnly).toBeUndefined();
    });

    it('drops the activity filter in the hidden view, where it would match nothing', () => {
      const { filter } = toListingsQuery({ ...defaults(), hidden: true });

      expect(filter.hiddenOnly).toBe(true);
      expect(filter.activityFilter).toBeNull();
    });

    it('splits the commute value into a mode and a ceiling', () => {
      const { filter } = toListingsQuery({ ...defaults(), commute: 'transit:30' });

      expect(filter.travelTimeMode).toBe('transit');
      expect(filter.travelTimeMaxMinutes).toBe(30);
      expect(filter.travelTimeLabel).toBeNull();
    });

    it('sends the address a commute value names', () => {
      const { filter } = toListingsQuery({ ...defaults(), commute: 'bike:15:Nursery' });

      expect(filter.travelTimeMode).toBe('bike');
      expect(filter.travelTimeMaxMinutes).toBe(15);
      expect(filter.travelTimeLabel).toBe('Nursery');
    });

    it('sends no travel time at all without a commute filter', () => {
      const { filter } = toListingsQuery(defaults());

      expect(filter).not.toHaveProperty('travelTimeMode');
      expect(filter).not.toHaveProperty('travelTimeMaxMinutes');
    });

    it('leaves the mobile operator out unless a technology asks for it', () => {
      const withoutTech = toListingsQuery({ ...defaults(), [MOBILE_OPERATOR_KEY]: 'dt' });
      expect(withoutTech.filter.connectivityMobileOperator).toBeNull();

      const withTech = toListingsQuery({ ...defaults(), mtech: '5g', [MOBILE_OPERATOR_KEY]: 'dt' });
      expect(withTech.filter.connectivityMobileOperator).toBe('dt');
    });

    it('carries every filter the chips can name', () => {
      const values = {
        ...defaults(),
        q: 'Altbau',
        watch: true,
        job: 'job-1',
        provider: 'immoscout',
        status: 'applied',
        afford: 'affordable',
        down: 1000,
        fiber: true,
      };

      const { freeTextFilter, filter } = toListingsQuery(values);

      expect(freeTextFilter).toBe('Altbau');
      expect(filter).toMatchObject({
        watchListFilter: true,
        jobNameFilter: 'job-1',
        providerFilter: 'immoscout',
        statusFilter: 'applied',
        affordabilityFilter: 'affordable',
        connectivityMinDown: 1000,
        connectivityFiber: true,
      });
    });

    it('asks for everything once the filters are cleared', () => {
      const cleared = { ...defaults(), q: 'Altbau', provider: 'immoscout', ...clearAllFilters() };
      const { filter } = toListingsQuery(cleared);

      expect(filter.providerFilter).toBeNull();
      expect(filter.activityFilter).toBeNull();
      expect(filter.hiddenOnly).toBeUndefined();
    });
  });

  describe('configured providers', () => {
    const allProviders = [
      { id: 'immoscout', name: 'ImmoScout24' },
      { id: 'immowelt', name: 'Immowelt' },
      { id: 'kleinanzeigen', name: 'Kleinanzeigen' },
      { id: 'wgGesucht', name: 'WG-Gesucht' },
    ];

    it('restricts providers to those present in configured jobs', () => {
      const jobs = [
        { id: 'j1', name: 'Job 1', provider: [{ id: 'immoscout' }] },
        { id: 'j2', name: 'Job 2', provider: [{ id: 'immowelt' }] },
      ];
      const result = filterConfiguredProviders(allProviders, jobs);
      expect(result).toEqual([
        { id: 'immoscout', name: 'ImmoScout24' },
        { id: 'immowelt', name: 'Immowelt' },
      ]);
    });

    it('narrows to the selected job when a job filter is active', () => {
      const jobs = [
        { id: 'j1', name: 'Job 1', provider: [{ id: 'immoscout' }] },
        { id: 'j2', name: 'Job 2', provider: [{ id: 'immowelt' }] },
      ];
      const result = filterConfiguredProviders(allProviders, jobs, 'j1');
      expect(result).toEqual([{ id: 'immoscout', name: 'ImmoScout24' }]);
    });

    it('preserves an active provider filter even if unconfigured in the current job', () => {
      const jobs = [{ id: 'j1', name: 'Job 1', provider: [{ id: 'immoscout' }] }];
      const result = filterConfiguredProviders(allProviders, jobs, 'j1', 'kleinanzeigen');
      expect(result).toEqual([
        { id: 'immoscout', name: 'ImmoScout24' },
        { id: 'kleinanzeigen', name: 'Kleinanzeigen' },
      ]);
    });

    it('narrows to providers for which results are present when availableProviders is provided', () => {
      const jobs = [
        { id: 'j1', name: 'Job 1', provider: [{ id: 'immoscout' }, { id: 'immowelt' }, { id: 'kleinanzeigen' }] },
      ];
      // Results only exist for immoscout
      const result = filterConfiguredProviders(allProviders, jobs, null, null, ['immoscout']);
      expect(result).toEqual([{ id: 'immoscout', name: 'ImmoScout24' }]);
    });

    it('preserves an active provider filter even if no results currently match it', () => {
      const jobs = [{ id: 'j1', name: 'Job 1', provider: [{ id: 'immoscout' }] }];
      const result = filterConfiguredProviders(allProviders, jobs, null, 'immowelt', ['immoscout']);
      expect(result).toEqual([
        { id: 'immoscout', name: 'ImmoScout24' },
        { id: 'immowelt', name: 'Immowelt' },
      ]);
    });

    it('falls back to all providers when no jobs exist', () => {
      expect(filterConfiguredProviders(allProviders, [])).toEqual(allProviders);
      expect(filterConfiguredProviders(allProviders, null)).toEqual(allProviders);
    });

    it('falls back to all providers when jobs have no configured providers', () => {
      const jobs = [{ id: 'j1', name: 'Job 1', provider: [] }];
      expect(filterConfiguredProviders(allProviders, jobs)).toEqual(allProviders);
    });

    it('handles empty or missing providers list safely', () => {
      expect(filterConfiguredProviders([], [{ id: 'j1' }])).toEqual([]);
      expect(filterConfiguredProviders(null, [{ id: 'j1' }])).toEqual([]);
    });
  });

  describe('key facts', () => {
    /** The opening view with nothing on, so only what a test sets counts. */
    const blank = () => ({ ...defaults(), ...clearAllFilters() });

    it('counts a range as one filter, however many of its bounds are set', () => {
      expect(countActiveFilters({ ...blank(), pmin: 300000, pmax: 600000 })).toBe(1);
      expect(countActiveFilters({ ...blank(), pmax: 600000, smin: 120, rmin: 3, place: ['Kelkheim'] })).toBe(4);
      // A bound of 0 is still a bound: "at most 0" is a question somebody can ask.
      expect(isActiveFilter('size', { ...blank(), smax: 0 })).toBe(true);
    });

    it('does not count the currency as a filter of its own', () => {
      expect(FILTER_KEYS).not.toContain(CURRENCY_KEY);
      expect(countActiveFilters({ ...blank(), [CURRENCY_KEY]: 'CHF' })).toBe(0);
    });

    it('reads the key facts after the watch list and before the status', () => {
      const order = ['watch', ...Object.keys(RANGE_FILTERS), 'place', 'status'];
      const start = FILTER_KEYS.indexOf('watch');
      expect(FILTER_KEYS.slice(start, start + order.length)).toEqual(order);
    });

    it('clears both bounds of a range and leaves the other ranges alone', () => {
      const values = { ...blank(), pmin: 1, pmax: 2, smin: 120, rmin: 3, place: ['Kelkheim'] };
      const next = { ...values, ...clearFilter('price', values) };

      expect(next.pmin).toBeNull();
      expect(next.pmax).toBeNull();
      expect(next).toMatchObject({ smin: 120, rmin: 3, place: ['Kelkheim'], page: 1 });
    });

    it('takes the currency along with the last money bound, and only with the last one', () => {
      const values = { ...blank(), pmax: 600000, qmax: 4000, [CURRENCY_KEY]: 'CHF' };

      // The price per square metre is still asked in francs, so the francs stay.
      const afterPrice = { ...values, ...clearFilter('price', values) };
      expect(afterPrice[CURRENCY_KEY]).toBe('CHF');

      const afterBoth = { ...afterPrice, ...clearFilter('sqm', afterPrice) };
      expect(afterBoth[CURRENCY_KEY]).toBeNull();
    });

    it('never touches the currency when a range without money is cleared', () => {
      const values = { ...blank(), pmax: 600000, smin: 120, [CURRENCY_KEY]: 'CHF' };
      expect(clearFilter('size', values)).not.toHaveProperty(CURRENCY_KEY);
    });

    it('clears the key facts and the currency with everything else', () => {
      const cleared = { ...blank(), pmax: 1, qmin: 2, smax: 3, rmax: 4, place: ['Bilk'], [CURRENCY_KEY]: 'EUR' };
      const next = { ...cleared, ...clearAllFilters() };

      for (const urlKeys of Object.values(RANGE_FILTERS)) {
        for (const urlKey of urlKeys) {
          expect(next[urlKey]).toBeNull();
        }
      }
      expect(next.place).toBeNull();
      expect(next[CURRENCY_KEY]).toBeNull();
    });

    it('sends each bound under the name the API reads', () => {
      const { filter } = toListingsQuery({
        ...blank(),
        pmin: 1,
        pmax: 2,
        qmin: 3,
        qmax: 4,
        smin: 5,
        smax: 6,
        rmin: 7,
        rmax: 8,
        place: ['Kelkheim', 'Hofheim'],
      });

      expect(filter).toMatchObject({
        minPrice: 1,
        maxPrice: 2,
        minPricePerSqm: 3,
        maxPricePerSqm: 4,
        minSize: 5,
        maxSize: 6,
        minRooms: 7,
        maxRooms: 8,
        places: ['Kelkheim', 'Hofheim'],
      });
    });

    it('sends the currency only with a money bound', () => {
      // On its own it would narrow the page to one currency, a filter no chip names.
      const query = (values) => toListingsQuery({ ...blank(), [CURRENCY_KEY]: 'CHF', ...values }).filter;

      expect(query({}).currencyFilter).toBeNull();
      expect(query({ smin: 120, rmin: 3 }).currencyFilter).toBeNull();
      expect(query({ pmax: 600000 }).currencyFilter).toBe('CHF');
      expect(query({ qmin: 3000 }).currencyFilter).toBe('CHF');
    });

    it('writes a range as the card writes its figures', () => {
      const label = (values) => describeActiveFilters({ ...blank(), ...values }, { t, locale: 'en-US' })[0].label;

      expect(label({ pmax: 600000 })).toBe('≤ €600,000');
      expect(label({ pmin: 300000, pmax: 600000 })).toBe('€300,000 – €600,000');
      expect(label({ qmax: 4000 })).toBe('≤ €4,000/m²');
      expect(label({ smin: 120 })).toBe('≥ 120 m²');
      expect(label({ smin: 100, smax: 150.5 })).toBe('100 – 150.5 m²');
      expect(label({ rmin: 2.5 })).toBe('listings.filterRoomsValue:{"rooms":"≥ 2.5"}');
      expect(label({ place: ['Kelkheim', 'Hofheim'] })).toBe('Kelkheim, Hofheim');
    });

    it('writes a price in the picked currency, else in the one the listings are in', () => {
      const label = (values, currencies) =>
        describeActiveFilters({ ...blank(), pmax: 900000, ...values }, { t, locale: 'en-US', currencies })[0].label;

      expect(label({ [CURRENCY_KEY]: 'CHF' }, ['EUR', 'CHF'])).toContain('CHF');
      expect(label({}, ['PLN'])).toContain('PLN');
      expect(label({}, [])).toContain('€');
    });

    it('lists the key facts in reading order, whatever order they were set in', () => {
      const values = { ...blank(), place: ['Kelkheim'], rmin: 3, status: 'applied', pmax: 600000, watch: true };
      expect(describeActiveFilters(values, { t }).map((chip) => chip.key)).toEqual([
        'watch',
        'price',
        'rooms',
        'place',
        'status',
      ]);
    });
  });
});

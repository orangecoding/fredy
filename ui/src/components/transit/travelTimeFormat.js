/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

/**
 * The modes a travel time can hold, in the order they are shown.
 *
 * Public transport first because it is the one straight-line distance is worst at predicting, which
 * is the reason this feature exists. Cycling last because it is the one people ask for least.
 * @type {Array<{key: string, icon: string, labelKey: string}>}
 */
export const TRAVEL_MODES = [
  { key: 'transit', icon: '🚆', labelKey: 'travelTime.mode.transit' },
  { key: 'car', icon: '🚗', labelKey: 'travelTime.mode.car' },
  { key: 'bike', icon: '🚲', labelKey: 'travelTime.mode.bike' },
  { key: 'walk', icon: '🚶', labelKey: 'travelTime.mode.walk' },
];

/**
 * The ceiling a "reachable within" filter starts at when an address is picked before any minutes
 * are typed.
 *
 * Picking the address alone already filters: a box that does nothing until a second field is
 * filled in reads as broken. Deliberately different per mode: an hour on a train is an ordinary
 * commute, an hour on foot is not a commute at all.
 * @type {Record<string, number>}
 */
const DEFAULT_COMMUTE_MINUTES = { transit: 30, car: 30, bike: 15, walk: 15 };

/**
 * How far over the limit still counts as "nearly".
 *
 * A commute limit is not a cliff. Somebody who says 30 minutes does not stop being interested at 31,
 * they stop being interested somewhere past it, and a map that painted 31 the same red as 70 would
 * be throwing away the only distinction worth drawing. A quarter over is the band where a flat is
 * worth a second look and no more than that.
 * @type {number}
 */
export const ACCEPTABLE_FACTOR = 1.25;

/**
 * The limit on one address's commute, if the search has one.
 *
 * Deliberately a copy of `normalizeCommuteBudget` in `lib/utils/commuteBudget.js` rather than an
 * import: the frontend may not reach into server code (see the eslint rule), and this is four lines
 * of arithmetic. The server is the one that enforces it; this only decides what colour to paint.
 *
 * @param {Object} address - Carrying a `maxMinutes`, as {@link addressesWithBudget} produces.
 * @returns {number|null}
 */
export function commuteBudgetOf(address) {
  const minutes = Math.floor(Number(address?.maxMinutes));
  return Number.isFinite(minutes) && minutes > 0 ? minutes : null;
}

/**
 * The addresses a job has a limit for, each carrying that limit.
 *
 * Two halves meet here, the same way they do on the server. The job knows how far is too far, keyed
 * by address label; the user's address list knows how the journey to that label is measured. A limit
 * naming an address that no longer exists is dropped: without the address there is no mode to judge
 * it in.
 *
 * @param {Array<Object>|null|undefined} addresses - The user's saved addresses.
 * @param {{limits?: Record<string, number>}|null|undefined} commuteFilter - As stored on the job.
 * @returns {Array<Object>} Addresses with a `maxMinutes`. Empty for a job without a filter, which is
 *   what leaves every pin and every badge in the plain, uncoloured state.
 */
export function addressesWithBudget(addresses, commuteFilter) {
  const limits = commuteFilter?.limits;
  if (limits == null || typeof limits !== 'object') {
    return [];
  }
  return (Array.isArray(addresses) ? addresses : [])
    .map((address) => ({ ...address, maxMinutes: limits[address?.label] }))
    .filter((address) => commuteBudgetOf(address) != null);
}

/**
 * The mode a limit is judged in.
 *
 * The one the address is set to, because that is the question the user asked - a limit of 35 next to
 * "Public transport" is a statement about the train, and answering it with the driving time would
 * be answering something else. Rows written before the mode was recorded fall back to whatever the
 * row itself says it measured. Mirrors `judgingMode` in `lib/utils/commuteBudget.js`, which is what
 * actually decides whether the notification goes out.
 *
 * @param {Object} entry - A stored travel time.
 * @param {Object} address - The address it was measured from.
 * @returns {string}
 */
export function commuteBandMode(entry, address) {
  for (const candidate of [address?.mode, entry?.mode]) {
    if (TRAVEL_MODES.some((mode) => mode.key === candidate)) {
      return candidate;
    }
  }
  return 'transit';
}

/**
 * How one address's limit judges one stored travel time.
 *
 * Measured in the mode the address is set to, because that is the question the user asked. Returns
 * `null` whenever there is nothing to judge on - no limit, or no answer in that mode - which the
 * callers render as the plain, uncoloured state rather than as a pass or a fail.
 *
 * @param {Object} entry - A stored travel time.
 * @param {Object} address - The address it was measured from, carrying this search's `maxMinutes`.
 * @returns {'good'|'acceptable'|'poor'|null}
 */
export function commuteBand(entry, address) {
  const budget = commuteBudgetOf(address);
  if (budget == null) {
    return null;
  }
  const minutes = entry?.[commuteBandMode(entry, address)]?.minutes;
  if (!Number.isFinite(minutes)) {
    return null;
  }
  if (minutes <= budget) {
    return 'good';
  }
  return minutes <= budget * ACCEPTABLE_FACTOR ? 'acceptable' : 'poor';
}

/**
 * Splits the combined commute filter value into its parts.
 *
 * Mode, ceiling and address travel as one string (`transit:30:Work`) so a bookmarked URL can never
 * carry half a filter that the other side then has to guess the rest of. The address comes last and
 * takes everything after the second colon, so a label that has a colon of its own survives. A value
 * without one (`transit:30`, as every link made before the address was part of it) asks about any of
 * the user's addresses.
 *
 * @param {string|null|undefined} value
 * @returns {{mode: string, maxMinutes: number, label: string|null}|null} `null` for anything unusable.
 */
export function parseCommuteFilter(value) {
  const [mode, minutes, ...rest] = String(value ?? '').split(':');
  const parsed = Number.parseInt(minutes, 10);
  if (!TRAVEL_MODES.some((entry) => entry.key === mode) || !Number.isFinite(parsed) || parsed <= 0) {
    return null;
  }
  const label = rest.join(':');
  return { mode, maxMinutes: parsed, label: label === '' ? null : label };
}

/**
 * One address a "reachable within" filter can be set on, with the mode it is measured in.
 *
 * @typedef {Object} CommuteDestination
 * @property {string} key - Tells destinations apart in a select. Not parsed back.
 * @property {string|null} label - The address label, `null` for "any of the user's addresses".
 * @property {string} mode - A {@link TRAVEL_MODES} key.
 */

/**
 * @param {string} mode
 * @param {string|null} label
 * @returns {CommuteDestination}
 */
const destinationOf = (mode, label) => ({ key: `${mode}:${label ?? ''}`, label, mode });

/**
 * The addresses a "reachable within" filter can be set on, in the order they are saved.
 *
 * Each address comes with only the mode it is measured in. The sweep measures an address in that one
 * mode (public transport as an estimate, or the street mode the address is set to), and only
 * opening a listing fills in the others, so a ceiling in any other mode would match just the
 * listings somebody happened to open. It is also the mode a job's commute limits are judged in.
 *
 * The filter names its address: with work and a nursery saved, "30 minutes" has to say which of the
 * two, or a flat next to the nursery passes a filter that was meant for the way to work.
 *
 * @param {Array<Object>|null|undefined} addresses - The places travel times are measured to, as
 *   `measuredPlaces` returns them.
 * @returns {CommuteDestination[]}
 */
export function commuteDestinations(addresses) {
  return (Array.isArray(addresses) ? addresses : [])
    .filter((address) => typeof address?.label === 'string' && address.label !== '')
    .map((address) => destinationOf(commuteBandMode(null, address), address.label));
}

/**
 * The destination a commute filter value is set on.
 *
 * @param {string|null|undefined} value - The `commute` URL value.
 * @returns {CommuteDestination|null} `null` for anything {@link parseCommuteFilter} cannot read.
 */
export function commuteDestinationOf(value) {
  const parsed = parseCommuteFilter(value);
  return parsed == null ? null : destinationOf(parsed.mode, parsed.label);
}

/**
 * The destinations to offer, with the one the current value is set on among them.
 *
 * A value can name a destination that is not in the list: every link made before a value named its
 * address (`transit:30`, any address), and every link to an address that has since been renamed.
 * Such a destination gets an option of its own, or the filter would be on while its box looks empty.
 *
 * @param {CommuteDestination[]} destinations - As {@link commuteDestinations} builds them.
 * @param {string|null|undefined} current - The `commute` URL value.
 * @returns {CommuteDestination[]}
 */
export function withCurrentDestination(destinations, current) {
  const destination = commuteDestinationOf(current);
  if (destination == null || destinations.some((entry) => entry.key === destination.key)) {
    return destinations;
  }
  return [...destinations, destination];
}

/**
 * The `commute` URL value for a destination and a ceiling, in the form {@link parseCommuteFilter}
 * reads.
 *
 * @param {CommuteDestination} destination
 * @param {number} minutes - A positive whole number.
 * @returns {string}
 */
export function commuteFilterValue(destination, minutes) {
  const base = `${destination.mode}:${minutes}`;
  return destination.label == null ? base : `${base}:${destination.label}`;
}

/**
 * The ceiling a filter starts at when its destination is picked before any minutes are typed.
 *
 * @param {string} mode - A {@link TRAVEL_MODES} key.
 * @returns {number}
 */
export function defaultCommuteMinutes(mode) {
  return DEFAULT_COMMUTE_MINUTES[mode] ?? DEFAULT_COMMUTE_MINUTES.transit;
}

/**
 * A commute filter value the way it is read out, for the chip above the listings.
 *
 * @param {string|null|undefined} value - As {@link parseCommuteFilter} reads it.
 * @param {(key: string, vars?: Object) => string} t
 * @returns {string|null} e.g. "Work · Public transport ≤ 30 min", `null` for anything unusable.
 */
export function describeCommuteFilter(value, t) {
  const parsed = parseCommuteFilter(value);
  if (parsed == null) {
    return null;
  }
  const ceiling = t('listings.filterCommuteOption', {
    mode: t(`travelTime.mode.${parsed.mode}`),
    minutes: parsed.maxMinutes,
  });
  return parsed.label == null ? ceiling : `${parsed.label} · ${ceiling}`;
}

/**
 * A duration in the way people say it: minutes up to an hour, hours and minutes above.
 *
 * @param {number} minutes
 * @returns {string}
 */
export function formatMinutes(minutes) {
  if (!Number.isFinite(minutes)) {
    return '';
  }
  const rounded = Math.max(0, Math.round(minutes));
  if (rounded < 60) {
    return `${rounded} min`;
  }
  const hours = Math.floor(rounded / 60);
  const rest = rounded % 60;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

/**
 * A road distance, in the units people use.
 *
 * @param {number|null|undefined} meters
 * @returns {string|null}
 */
export function formatRoadDistance(meters) {
  if (!Number.isFinite(meters)) {
    return null;
  }
  return meters < 1000 ? `${Math.round(meters)} m` : `${(meters / 1000).toFixed(1)} km`;
}

/**
 * The modes an entry actually has an answer for.
 *
 * A mode that is missing was not routable, which is not the same as taking no time, so it is left
 * out rather than shown as a zero.
 *
 * @param {Object} entry
 * @returns {Array<{key: string, icon: string, labelKey: string, minutes: number, transfers?: number}>}
 */
export function availableModes(entry) {
  return TRAVEL_MODES.filter((mode) => entry?.[mode.key]?.minutes != null).map((mode) => ({
    ...mode,
    minutes: entry[mode.key].minutes,
    transfers: mode.key === 'transit' ? (entry.transit.transfers ?? 0) : undefined,
  }));
}

/**
 * The modes anything on this listing has an answer for, across every address.
 *
 * What the route picker may offer. A mode nothing was measured in has no route to draw and no
 * duration to label one with, so offering it can only ever produce the straight line the picker
 * already has a button for - next to a note apologising for it. A listing measured on foot to the
 * nearest gym is exactly that case on three of its four buttons.
 *
 * @param {Array<Object>|null|undefined} travelTimes
 * @returns {Set<string>} Mode keys, empty for a listing nothing has been measured for yet.
 */
export function answeredModes(travelTimes) {
  const answered = new Set();
  for (const entry of Array.isArray(travelTimes) ? travelTimes : []) {
    for (const mode of availableModes(entry)) {
      answered.add(mode.key);
    }
  }
  return answered;
}

/**
 * The one mode to show when there is only room for one.
 *
 * The mode the address is measured in, which is the question the user actually asked - not the
 * fastest one. Picking the fastest looked reasonable on a card and was not stable: a listing carries
 * only its public transport estimate until somebody opens it, and the detail page then adds car,
 * bike and walk, so the card would silently switch from the train to the car for a listing that had
 * not changed at all. Rows written before the mode was recorded fall back to the first mode with an
 * answer, which is public transport wherever there is one.
 *
 * @param {Object} entry
 * @returns {{key: string, icon: string, labelKey: string, minutes: number, transfers?: number}|null}
 * `null` when the entry has no answer at all.
 */
export function primaryMode(entry) {
  const modes = availableModes(entry);
  if (modes.length === 0) {
    return null;
  }
  return modes.find((mode) => mode.key === entry?.mode) ?? modes[0];
}

/**
 * Whether an entry says anything at all.
 *
 * @param {Object} entry
 * @returns {boolean}
 */
export function hasAnyTime(entry) {
  return availableModes(entry).length > 0;
}

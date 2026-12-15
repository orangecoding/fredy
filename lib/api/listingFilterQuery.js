/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { nullOrEmpty } from '../utils.js';
import { getJob } from '../services/storage/jobStorage.js';
import { getUserSettings } from '../services/storage/settingsStorage.js';
import { affordabilityBandFor } from '../services/finance/listingFilter.js';
import { financeContextOf, rulesFor } from '../services/finance/rules/index.js';
import { listingRules } from '../services/finance/listingRules.js';
import { filterMask, TECHNOLOGIES, OPERATOR_CODES } from '../services/connectivity/mobileBits.js';
import { isCurrencyCode } from '../services/providers/currency.js';
import { normalizeExcludedLocations } from '../utils/excludedLocations.js';

/**
 * The key fact bounds a request may carry, under the names `queryListings` takes them.
 * @type {string[]}
 */
const RANGE_FIELDS = [
  'minPrice',
  'maxPrice',
  'minPricePerSqm',
  'maxPricePerSqm',
  'minSize',
  'maxSize',
  'minRooms',
  'maxRooms',
];

/**
 * How many places one request may name. A page asks for a few; this only bounds the number of bind
 * parameters a hand-made URL can put into the query.
 */
export const MAX_PLACES = 20;

/**
 * A bound as a number, or null when there is none or it is not a usable one.
 *
 * @param {unknown} value
 * @returns {number|null}
 */
function toBound(value) {
  if (value == null || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

/**
 * The places of a request, which a query string carries as one value or a repeated key and a JSON
 * body or an MCP call as an array. Trimmed and deduplicated the way a job's excluded locations are.
 *
 * @param {unknown} value
 * @returns {string[]|null}
 */
export function toListingPlaces(value) {
  const list = Array.isArray(value) ? value : value == null ? [] : [value];
  const places = normalizeExcludedLocations(list).slice(0, MAX_PLACES);
  return places.length > 0 ? places : null;
}

/**
 * The affordability band as one group per country with rules of its own: the price windows those
 * rules give, and the providers whose listings they judge.
 *
 * @param {string} band
 * @param {Object|null} profile
 * @param {import('../services/finance/listingRules.js').ListingRules} rules
 * @returns {{groups: Array<{providers?: string[], excludeProviders?: string[], buy: Object|null, rent: Object|null}>}|null}
 */
function affordabilityGroups(band, profile, rules) {
  const others = rules.countries.filter((country) => country !== 'de');
  const groups = [];
  for (const country of rules.countries) {
    const windows = affordabilityBandFor(band, profile, rulesFor(country));
    if (windows == null) continue;
    groups.push(
      country === 'de'
        ? { excludeProviders: others.flatMap((other) => rules.providersFor(other)), ...windows }
        : { providers: rules.providersFor(country), ...windows },
    );
  }
  // An unknown band (rather than an incomplete profile) answers null for every country, which is
  // "no filter", as before.
  return groups.length === 0 ? null : { groups };
}

/**
 * Turn a request's filter fields into the arguments `listingsStorage.queryListings` takes.
 *
 * Lives apart from the route because two endpoints read these same fields: the overview's `/table`
 * page and the bulk delete, which has to act on exactly the set the page is showing. The whole
 * point of the bulk delete is that the user can see what they are about to remove, and a second
 * copy of this normalisation is the one way that promise breaks.
 *
 * Everything that makes this block safe is here rather than at the call sites: the status and
 * travel-time whitelists, the mobile bitmask (built from names, never taken as a number), and the
 * affordability band, which is derived from the *stored* profile so a hand-edited request cannot
 * inject its own price bounds.
 *
 * @param {Object} source - `request.query` or `request.body`; only the filter fields are read.
 * @param {Object} context
 * @param {string|null} context.userId - The acting user, used for scoping and for the profile.
 * @param {boolean} [context.isAdmin=false]
 * @returns {Promise<{filters: Object, financeProfile: Object|null,
 *   listingRules: import('../services/finance/listingRules.js').ListingRules}>} The filter object,
 *   plus the profile and the per-listing rules the band came from, so a caller needing per-row
 *   verdicts does not read the settings row or the providers twice.
 */
export async function normalizeListingFilters(source, { userId, isAdmin = false }) {
  const {
    activityFilter,
    jobNameFilter,
    providerFilter,
    watchListFilter,
    statusFilter,
    hiddenOnly,
    freeTextFilter,
    affordabilityFilter,
    travelTimeMode,
    travelTimeMaxMinutes,
    travelTimeLabel,
    connectivityMinDown,
    connectivityFiber,
    connectivityMobileTech,
    connectivityMobileOperator,
    places,
    currencyFilter,
  } = source || {};

  const toBool = (v) => {
    if (v === true || v === 'true' || v === 1 || v === '1') return true;
    if (v === false || v === 'false' || v === 0 || v === '0') return false;
    return null;
  };
  const normalizedActivity = toBool(activityFilter);
  const normalizedWatch = toBool(watchListFilter);
  const normalizedHidden = toBool(hiddenOnly) === true;
  const allowedStatuses = ['applied', 'rejected', 'accepted', 'none'];
  const normalizedStatus =
    typeof statusFilter === 'string' && allowedStatuses.includes(statusFilter.toLowerCase())
      ? statusFilter.toLowerCase()
      : undefined;

  let jobFilter = null;
  let jobIdFilter = null;
  if (!nullOrEmpty(jobNameFilter)) {
    const job = await getJob(jobNameFilter);
    jobFilter = job != null ? job.name : null;
    // A job that no longer exists keeps its id as the filter, which matches nothing. Dropping the
    // filter instead widened the query to every job: a bulk delete from a page still filtered on a
    // job someone had just deleted removed the user's listings across all their jobs.
    jobIdFilter = job != null ? job.id : String(jobNameFilter);
  }

  // The mode and the ceiling come from the request, but only ever as a name and a number: the
  // whitelist that turns a mode into a column lives in the query itself, so nothing from here
  // reaches the SQL.
  const parsedMaxMinutes = Number.parseInt(String(travelTimeMaxMinutes), 10);
  const travelTimeFilter =
    ['transit', 'car', 'bike', 'walk'].includes(String(travelTimeMode).toLowerCase()) &&
    Number.isFinite(parsedMaxMinutes) &&
    parsedMaxMinutes > 0
      ? {
          mode: String(travelTimeMode).toLowerCase(),
          maxMinutes: parsedMaxMinutes,
          label: nullOrEmpty(travelTimeLabel) ? null : String(travelTimeLabel),
        }
      : null;

  // The connectivity filters. The downstream is a plain number and the fibre flag a boolean, but
  // the mobile pair is turned into a bitmask here rather than being passed through: which bit a
  // technology and operator map to is a decision for the code that wrote them, and a mask taken
  // from the query string would let a bookmarked URL ask about bits that mean something else.
  const parsedMinDown = Number.parseInt(String(connectivityMinDown), 10);
  const normalizedMinDown = Number.isFinite(parsedMinDown) && parsedMinDown > 0 ? parsedMinDown : null;
  const normalizedFiber = toBool(connectivityFiber) === true;
  const wantedTech = String(connectivityMobileTech ?? '').toLowerCase();
  const wantedOperator = String(connectivityMobileOperator ?? '').toLowerCase();
  const connectivityMobileMask = TECHNOLOGIES.includes(wantedTech)
    ? filterMask(wantedTech, OPERATOR_CODES.includes(wantedOperator) ? wantedOperator : null)
    : null;

  // The key facts. Only numbers get through, and which column each bounds is decided in the query,
  // so a request can name a figure but never a column. A currency is any ISO 4217 shape: one that
  // no listing is priced in simply matches nothing.
  const bounds = Object.fromEntries(RANGE_FIELDS.map((field) => [field, toBound(source?.[field])]));
  const currencyCode = String(currencyFilter ?? '').toUpperCase();
  const normalizedCurrency = isCurrencyCode(currencyCode) ? currencyCode : null;

  // Affordability is derived server-side from the user's stored profile, never from the
  // request, so a hand-edited or bookmarked URL cannot inject its own price bounds. An
  // incomplete profile yields no band at all, which means the filter is ignored rather than
  // returning an empty page.
  //
  // Each country's listings are held against the ceilings of its own rules, so the band is one
  // group per country with rules of its own, limited to that country's providers; the German group
  // takes every other provider.
  const { profile: financeProfile } = financeContextOf(await getUserSettings(userId));
  const rules = await listingRules();
  const affordabilityBand = nullOrEmpty(affordabilityFilter)
    ? null
    : affordabilityGroups(affordabilityFilter, financeProfile, rules);

  return {
    financeProfile,
    listingRules: rules,
    filters: {
      freeTextFilter: freeTextFilter || null,
      activityFilter: normalizedActivity,
      jobNameFilter: jobFilter,
      jobIdFilter,
      providerFilter,
      watchListFilter: normalizedWatch,
      statusFilter: normalizedStatus,
      hiddenOnly: normalizedHidden,
      affordabilityBand,
      travelTimeFilter,
      connectivityMinDown: normalizedMinDown,
      connectivityFiberOnly: normalizedFiber,
      connectivityMobileMask,
      ...bounds,
      places: toListingPlaces(places),
      currencyFilter: normalizedCurrency,
      userId,
      isAdmin,
    },
  };
}

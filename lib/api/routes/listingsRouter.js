/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import * as listingStorage from '../../services/storage/listingsStorage.js';
import { isAdmin as isAdminFn } from '../security.js';
import logger from '../../services/logger.js';
import { nullOrEmpty } from '../../utils.js';
import { getJob } from '../../services/storage/jobStorage.js';
import { getSettings, getUserSettings } from '../../services/storage/settingsStorage.js';
import { normalizeListingFilters } from '../listingFilterQuery.js';
import { trackPoi } from '../../services/tracking/Tracker.js';
import { TRACKING_POIS } from '../../TRACKING_POIS.js';
import {
  rentIncludesCharges,
  statedChargesOnTop,
  thresholdsFor,
  verdictForListing,
} from '../../services/finance/affordability.js';
import { FINANCE_RULE_COUNTRIES, financeContextOf, rulesFor } from '../../services/finance/rules/index.js';
import { rulesForListing } from '../../services/finance/listingRules.js';

import { canAccessJob } from '../../services/security/access.js';
import { updateDistancesForListing } from '../../services/geocoding/distanceService.js';
import { geocodeAddress, isGeocodingPaused } from '../../services/geocoding/geoCodingService.js';
import { getCountriesForListing } from '../../services/providers/providerCountries.js';
import { FINANCE_CURRENCY } from '../../services/providers/currency.js';
import { MixedCurrencyError } from '../../errors.js';
import { SCAM_OVERRIDES } from '../../services/listings/scamSignals.js';
import { buildApplicationLetter } from '../../services/application/applicationService.js';
import { refetchListingDetailsOnce } from '../../services/listings/detailRefetchService.js';
import { addListingByUrl } from '../../services/listings/manualListingService.js';
import {
  getListingGallery,
  getListingPicture,
  storeListingGallery,
} from '../../services/storage/listingMediaStorage.js';
import { enqueuePreviewCapture } from '../../services/listings/previewCaptureQueue.js';
import {
  deleteListingsFor,
  NO_LISTING_ACCESS,
  setListingNotesFor,
  setListingStatusFor,
  toggleListingWatchFor,
} from '../../services/listings/listingActionService.js';
import { sendFailure } from '../../services/serviceResult.js';

/**
 * A profile's ceilings under every country's rules, for judging rows of several countries at once.
 *
 * @param {Object} profile
 * @returns {Record<string, {buy: Object|null, rent: Object|null}>}
 */
const thresholdsByCountry = (profile) =>
  Object.fromEntries(FINANCE_RULE_COUNTRIES.map((country) => [country, thresholdsFor(profile, rulesFor(country))]));

/**
 * Deliberately identical for "listing does not exist" and "listing belongs to someone else", so the
 * response cannot be used to probe which ids are real. Defined with the listing actions the MCP tools
 * share, which answer with the same sentence.
 */
const NO_ACCESS_MESSAGE = NO_LISTING_ACCESS;

/**
 * The caller as the shared listing actions take it.
 *
 * @param {import('fastify').FastifyRequest} request
 * @returns {{id: string|undefined, isAdmin: boolean}}
 */
const callerOf = (request) => ({ id: request.session?.currentUser, isAdmin: isAdminFn(request) });

/**
 * A listing row's affordability verdict against the caller's thresholds.
 *
 * Takes the row rather than its price, because the price alone does not say what to compare: a rent
 * quoted with the running charges in it is held against the warm ceilings, see
 * {@link rentIncludesCharges}, and so is one quoted without them whose advert states them, once they
 * are added, see {@link statedChargesOnTop}.
 *
 * @param {Object} listing A row as the listings storage returns it.
 * @param {{buy: Object|null, rent: Object|null}|null} thresholds
 * @returns {'affordable'|'stretch'|'unaffordable'|null}
 */
const verdictForRow = (listing, thresholds) =>
  listing.currency === FINANCE_CURRENCY
    ? verdictForListing(listing.price, listing.dealType, thresholds, {
        chargesIncluded: rentIncludesCharges(listing),
        chargesOnTop: statedChargesOnTop(listing),
      })
    : null;

/**
 * A single listing with its stored gallery. Only the single read carries it: at most twenty urls,
 * and the overview has no use for them.
 *
 * @param {Object|null} listing A row as `getListingById` returns it.
 * @returns {Object|null}
 */
const withGallery = async (listing) =>
  listing == null ? listing : { ...listing, images: await getListingGallery(listing.id, listing.image_url) };

/**
 * How long a browser may keep a stored picture. It never changes once kept, and the route checks
 * access on every request it does make.
 */
const STORED_PICTURE_MAX_AGE_SECONDS = 7 * 24 * 60 * 60;

/**
 * @param {import('fastify').FastifyInstance} fastify
 */
export default async function listingsPlugin(fastify) {
  fastify.get('/table', async (request, reply) => {
    const { page, pageSize = 50, sortfield = null, sortdir = 'asc' } = request.query || {};

    // This is the hottest endpoint in the app, so the settings row is read exactly once per
    // request and serves both the filter's affordability band and the per-row verdicts below.
    const userId = request.session.currentUser;
    const {
      filters,
      financeProfile,
      listingRules: rulesByListing,
    } = await normalizeListingFilters(request.query, {
      userId,
      isAdmin: isAdminFn(request),
    });

    // Each row carries its own affordability verdict, computed here against that same profile.
    // The UI used to derive it in the browser from a copy of the finance modules; it now only
    // renders what the server decided, so the chip on a row and the filter that returned it can
    // never disagree. Without a profile there are no thresholds and every verdict is null, which
    // is what hides the chips. Each row is judged with the rules of its own country, the ones the
    // filter held it against too, and says which they were so the chip can quote the right ceiling.
    const thresholds = financeProfile == null ? null : thresholdsByCountry(financeProfile);
    const withVerdict = (page) =>
      thresholds == null
        ? page
        : {
            ...page,
            result: page.result.map((listing) => {
              const country = rulesByListing.rulesOf(listing).country;
              return {
                ...listing,
                financeCountry: country,
                affordabilityVerdict: verdictForRow(listing, thresholds[country]),
                // Whether that verdict added the advert's own charges to a cold rent, so the chip
                // can quote the warm ceiling it was measured against.
                chargesStated: statedChargesOnTop(listing) != null,
              };
            }),
          };

    // The currencies a price bound could be asked in. More than one, and the overview asks which
    // before it lets a price be typed.
    const currencies = await listingStorage.getListingCurrencies(filters);

    let pageData;
    try {
      pageData = await listingStorage.queryListings({
        ...filters,
        page: page ? parseInt(page, 10) : 1,
        pageSize: pageSize ? parseInt(pageSize, 10) : 50,
        sortField: sortfield || null,
        sortDir: sortdir === 'desc' ? 'desc' : 'asc',
      });
    } catch (error) {
      // A price bound without a currency over a selection that spans several: a link made by hand,
      // or a bound set while nothing in view had a price. The refusal names the currencies, so the
      // overview can settle on one instead of going on showing the page before.
      if (error instanceof MixedCurrencyError) {
        return reply.code(400).send({ error: error.message, currencies });
      }
      throw error;
    }

    const availableProviders =
      typeof listingStorage.getAvailableProviders === 'function'
        ? await listingStorage.getAvailableProviders({
            jobId: filters.jobIdFilter,
            jobName: filters.jobNameFilter,
            userId,
            isAdmin: filters.isAdmin,
            hiddenOnly: filters.hiddenOnly,
          })
        : [];

    return withVerdict({
      ...pageData,
      availableProviders,
      currencies,
    });
  });

  fastify.get('/map', async (request) => {
    const { jobId } = request.query || {};
    return listingStorage.getListingsForMap({
      jobId: nullOrEmpty(jobId) ? null : jobId,
      userId: request.session.currentUser,
      isAdmin: isAdminFn(request),
    });
  });

  fastify.get('/:listingId', async (request, reply) => {
    const { listingId } = request.params;
    const userId = request.session.currentUser;
    const listing = await listingStorage.getListingById(listingId, userId, isAdminFn(request));
    if (!listing) {
      return reply.code(404).send({ message: 'Listing not found' });
    }
    // Same server-side verdict the overview rows carry, so the detail page agrees with the row
    // the user clicked without deriving anything itself.
    const { profile } = financeContextOf(await getUserSettings(userId));
    const rules = await rulesForListing(listing);
    return {
      ...(await withGallery(listing)),
      financeCountry: rules.country,
      affordabilityVerdict: verdictForRow(listing, thresholdsFor(profile, rules)),
      chargesStated: statedChargesOnTop(listing) != null,
    };
  });

  /**
   * The first picture of a listing, which is what every `<img>` in the interface points at.
   *
   * Kept in the database, it is served from there and outlives the advert. A listing stored before
   * pictures were kept, or whose picture has not been fetched yet, is redirected to the portal -
   * exactly what the browser did before - and its picture is queued to be kept, so the next request
   * finds it here. That is the whole backfill: nothing walks the old listings, looking at one is
   * what brings its picture in.
   */
  fastify.get('/:listingId/image', async (request, reply) => {
    const { listingId } = request.params || {};
    const userId = request.session?.currentUser;
    if (!listingId || !userId) {
      return reply.code(400).send({ message: 'listingId or user not provided' });
    }
    if (!(await listingStorage.userCanAccessListing(listingId, userId, isAdminFn(request)))) {
      return reply.code(403).send({ message: NO_ACCESS_MESSAGE });
    }

    const picture = await getListingPicture(listingId);
    if (picture?.content != null) {
      // The type was sniffed from the bytes when they were kept, and `nosniff` holds the browser to
      // it: these bytes came from a third party and are served from Fredy's own origin.
      reply.header('Content-Type', picture.mimeType);
      reply.header('X-Content-Type-Options', 'nosniff');
      reply.header('Content-Disposition', 'inline');
      reply.header('Cache-Control', `private, max-age=${STORED_PICTURE_MAX_AGE_SECONDS}`);
      return reply.send(picture.content);
    }
    if (typeof picture?.imageUrl !== 'string' || !/^https?:\/\//i.test(picture.imageUrl)) {
      return reply.code(404).send({ message: 'This listing has no picture' });
    }

    enqueuePreviewCapture(listingId, picture.imageUrl);
    // Not cached, so the browser asks again next time and gets the kept bytes instead.
    reply.header('Cache-Control', 'no-store');
    return reply.redirect(picture.imageUrl, 302);
  });

  /**
   * Draft an application letter for one listing.
   *
   * Rendered here rather than in the browser for two reasons. The language follows the portal's
   * country, and narrowing a multi-country provider runs `metaInformation.countryOf`, a function
   * that cannot cross the wire. And the MCP tool answers from this same service, so the letter a
   * user copies out of the dialog and the one an assistant hands them are the same text rather
   * than two implementations drifting apart.
   *
   * The round trip costs the copy dialog nothing: it fetches when it opens, and the clipboard
   * write happens later, on the user's own click.
   */
  fastify.get('/:listingId/application', async (request, reply) => {
    const { listingId } = request.params;
    const userId = request.session?.currentUser;
    if (!listingId || !userId) {
      return reply.code(400).send({ message: 'listingId or user not provided' });
    }

    // Geometry is a polyline decode per address that this route has no use for.
    const listing = await listingStorage.getListingById(listingId, userId, isAdminFn(request), {
      includeGeometry: false,
    });
    if (!listing) {
      return reply.code(404).send({ message: 'Listing not found' });
    }

    try {
      const letter = await buildApplicationLetter(listing, userId, { language: request.query?.language ?? null });
      await trackPoi(TRACKING_POIS.APPLICATION_LETTER_DRAFTED);
      return letter;
    } catch (error) {
      logger.error('Error building an application letter', error);
      return reply.code(500).send({ message: error.message });
    }
  });

  fastify.get('/:listingId/priceHistory', async (request, reply) => {
    const { listingId } = request.params;
    const userId = request.session?.currentUser;
    if (!listingId || !userId) {
      return reply.code(400).send({ message: 'listingId or user not provided' });
    }
    // Same access gate as every other per-listing route: a listing id is guessable, and the price
    // history of somebody else's search is still somebody else's data.
    if (!(await listingStorage.userCanAccessListing(listingId, userId, isAdminFn(request)))) {
      return reply.code(403).send({ message: NO_ACCESS_MESSAGE });
    }
    return listingStorage.getPriceHistory(listingId);
  });

  fastify.post('/watch', async (request, reply) => {
    try {
      const toggled = await toggleListingWatchFor(callerOf(request), request.body?.listingId);
      if (!toggled.ok) return sendFailure(reply, toggled, 'message');
    } catch (error) {
      logger.error(error);
      return reply.code(500).send({ message: 'Failed to toggle watch' });
    }
    return reply.send();
  });

  fastify.post('/:listingId/notes', async (request, reply) => {
    try {
      const saved = await setListingNotesFor(callerOf(request), request.params?.listingId, request.body?.notes);
      if (!saved.ok) return sendFailure(reply, saved, 'message');
    } catch (error) {
      logger.error(error);
      return reply.code(500).send({ message: 'Failed to update listing notes' });
    }

    await trackPoi(TRACKING_POIS.NOTES_CREATE);
    return reply.send();
  });

  /*
   * Overwrite the address a portal reported with one the user picked, coordinates included.
   *
   * The coordinates are required rather than geocoded here: the caller has already resolved them,
   * either through the address search or by dropping a pin, and doing it again would mean a second
   * Nominatim call and a second chance to disagree with what the user was shown.
   */
  fastify.post('/:listingId/address', async (request, reply) => {
    const { listingId } = request.params || {};
    const { address, latitude, longitude } = request.body || {};
    const userId = request.session?.currentUser;
    if (!listingId || !userId) {
      return reply.code(400).send({ message: 'listingId or user not provided' });
    }

    const trimmed = typeof address === 'string' ? address.trim() : '';
    if (trimmed.length === 0 || trimmed.length > 512) {
      return reply.code(400).send({ message: 'A valid address is required' });
    }

    const lat = Number(latitude);
    const lng = Number(longitude);
    // -1/-1 is the geocoder's "looked, found nothing" marker. It must never be stored as a
    // position, or the listing would claim to sit off the coast of Africa.
    const coordsInvalid =
      !Number.isFinite(lat) ||
      !Number.isFinite(lng) ||
      Math.abs(lat) > 90 ||
      Math.abs(lng) > 180 ||
      (lat === -1 && lng === -1);
    if (coordsInvalid) {
      return reply.code(400).send({ message: 'Valid coordinates are required' });
    }

    const settings = await getSettings();
    if (settings.demoMode && !isAdminFn(request)) {
      return reply.code(403).send({ error: 'Sorry, but you cannot change addresses in demo mode ;)' });
    }

    if (!(await listingStorage.userCanAccessListing(listingId, userId, isAdminFn(request)))) {
      return reply.code(403).send({ message: NO_ACCESS_MESSAGE });
    }

    try {
      const listing = await listingStorage.getListingById(listingId, userId, isAdminFn(request));
      if (!listing) {
        return reply.code(404).send({ message: 'Listing not found' });
      }

      const changes = await listingStorage.setListingAddress(listingId, trimmed, lat, lng);
      if (changes === 0) {
        return reply.code(404).send({ message: 'Listing not found' });
      }

      // Distances are measured against the reference addresses of whoever owns the job, which is
      // not necessarily whoever is looking at the listing - jobs can be shared.
      const ownerUserId = (await getJob(listing.job_id))?.userId;
      if (ownerUserId) {
        await updateDistancesForListing(listingId, lat, lng, ownerUserId);
      }

      await trackPoi(TRACKING_POIS.LISTING_ADDRESS_MANUAL);
      // The refreshed listing goes back with the response so the detail view can redraw without a
      // second round trip.
      return reply.send(await listingStorage.getListingById(listingId, userId, isAdminFn(request)));
    } catch (error) {
      logger.error(error);
      return reply.code(500).send({ message: 'Failed to update listing address' });
    }
  });

  /*
   * Look up one listing's coordinates again, now.
   *
   * Geocoding at scrape time is best effort: a timeout or a rate limit leaves the listing with no
   * coordinates, and until now the only thing that would try again was the six-hourly sweep. People
   * found their own way round that by opening Settings and pressing Save, which happens to kick the
   * sweep off (issue #418). This is that, made deliberate and narrowed to the one listing being
   * looked at.
   *
   * Answers with a state rather than an error, because "we could not reach the geocoder" and "there
   * is no such place" need opposite things from the user: wait, or fix the address by hand.
   */
  fastify.post('/:listingId/geocode', async (request, reply) => {
    const { listingId } = request.params || {};
    const userId = request.session?.currentUser;
    if (!listingId || !userId) {
      return reply.code(400).send({ message: 'listingId or user not provided' });
    }

    const settings = await getSettings();
    if (settings.demoMode && !isAdminFn(request)) {
      return reply.code(403).send({ error: 'Sorry, but you cannot change addresses in demo mode ;)' });
    }

    if (!(await listingStorage.userCanAccessListing(listingId, userId, isAdminFn(request)))) {
      return reply.code(403).send({ message: NO_ACCESS_MESSAGE });
    }

    try {
      const listing = await listingStorage.getListingById(listingId, userId, isAdminFn(request));
      if (!listing) {
        return reply.code(404).send({ message: 'Listing not found' });
      }
      if (nullOrEmpty(listing.address)) {
        return reply.send({ status: 'noAddress' });
      }
      // Nothing to retry: the user placed this one themselves, and re-deriving it from the portal's
      // address text would quietly move their pin.
      if (listing.address_is_manual) {
        return reply.send({ status: 'manual' });
      }
      // Asked before the request rather than inferred from a null afterwards, so a stood-off
      // geocoder cannot be reported to the user as an address that does not exist.
      if (isGeocodingPaused()) {
        return reply.send({ status: 'unavailable' });
      }

      const coords = await geocodeAddress(listing.address, await getCountriesForListing(listing.provider, listing));
      if (coords == null) {
        return reply.send({ status: 'unavailable' });
      }
      if (coords.lat === -1 || coords.lng === -1) {
        return reply.send({ status: 'notFound' });
      }

      await listingStorage.updateListingGeocoordinates(listingId, coords.lat, coords.lng);
      const ownerUserId = (await getJob(listing.job_id))?.userId;
      if (ownerUserId) {
        await updateDistancesForListing(listingId, coords.lat, coords.lng, ownerUserId);
      }

      // The refreshed listing rides back with the answer so the detail view can draw the map without
      // a second round trip, the same way the manual address endpoint above does.
      return reply.send({
        status: 'found',
        listing: await listingStorage.getListingById(listingId, userId, isAdminFn(request)),
      });
    } catch (error) {
      logger.error(error);
      return reply.code(500).send({ message: 'Failed to look up the coordinates of this listing' });
    }
  });

  /**
   * Fetch one listing's detail page now, whatever the bulk enrichment setting says.
   *
   * `provider_details` governs the pipeline, which visits every newly found listing of every job on
   * a schedule - traffic a portal notices. This is one person asking for one exposé, so the setting
   * is not consulted. That is the whole point of the route and not an oversight.
   */
  fastify.post('/:listingId/details', async (request, reply) => {
    const { listingId } = request.params || {};
    const userId = request.session?.currentUser;
    if (!listingId || !userId) {
      return reply.code(400).send({ message: 'listingId or user not provided' });
    }

    // It reaches out to a third-party portal from this installation's address, which is not
    // something a shared demo should let anyone do.
    const settings = await getSettings();
    if (settings.demoMode && !isAdminFn(request)) {
      return reply.code(403).send({ error: 'Sorry, but you cannot fetch listing details in demo mode ;)' });
    }

    if (!(await listingStorage.userCanAccessListing(listingId, userId, isAdminFn(request)))) {
      return reply.code(403).send({ message: NO_ACCESS_MESSAGE });
    }

    try {
      const listing = await listingStorage.getListingById(listingId, userId, isAdminFn(request));
      if (!listing) {
        return reply.code(404).send({ message: 'Listing not found' });
      }

      const { status: fieldsStatus, fields, images } = await refetchListingDetailsOnce(listing);
      if (fieldsStatus === 'updated') {
        await listingStorage.updateListingDetails(listingId, fields);
      }
      // A gallery the detail page carried is kept as well. It is what gives a listing stored before
      // galleries were kept its pictures, so a new one counts as an update even when no text changed.
      const galleryUpdated =
        (fieldsStatus === 'updated' || fieldsStatus === 'unchanged') &&
        (await storeListingGallery(listingId, images, listing.image_url));
      const status = galleryUpdated ? 'updated' : fieldsStatus;

      // The refreshed row rides back with the answer only when there is one, the same way the
      // geocode route does it, so the card can paint the new text without a second round trip.
      return reply.send({
        status,
        ...(status === 'updated'
          ? { listing: await withGallery(await listingStorage.getListingById(listingId, userId, isAdminFn(request))) }
          : {}),
      });
    } catch (error) {
      logger.error(error);
      return reply.code(500).send({ message: 'Failed to fetch the details of this listing' });
    }
  });

  /**
   * Add one listing from its URL to one of the caller's jobs. See `manualListingService.js`.
   *
   * Every outcome the dialog explains to the user (a duplicate, a portal Fredy cannot read yet) is
   * a 200 carrying its `status`, the same way the detail refetch answers. Only input that should
   * never have been sent is refused with a 4xx.
   */
  fastify.post('/', async (request, reply) => {
    const { url, jobId, watch } = request.body || {};
    const user = request.currentUser;
    if (user?.id == null) {
      return reply.code(400).send({ message: 'user not provided' });
    }
    if (typeof url !== 'string' || typeof jobId !== 'string') {
      return reply.code(400).send({ message: 'url and jobId must be strings' });
    }

    // It reaches out to a third-party portal from this installation's address, as the detail
    // refetch does, and a shared demo should not let anyone do that.
    const settings = await getSettings();
    if (settings.demoMode && !isAdminFn(request)) {
      return reply.code(403).send({ error: 'Sorry, but you cannot add listings in demo mode ;)' });
    }

    const result = await addListingByUrl({ user, url, jobId, watch: watch === true });
    if (result.status === 'invalidUrl') {
      return reply.code(400).send({ ...result, message: 'This is not a URL Fredy can open.' });
    }
    if (result.status === 'forbidden') {
      return reply.code(403).send({ ...result, message: 'You cannot add listings to this job.' });
    }
    if (result.status === 'created') {
      await trackPoi(TRACKING_POIS.LISTING_ADDED_BY_URL);
    }
    return reply.send(result);
  });

  fastify.post('/:listingId/status', async (request, reply) => {
    try {
      const marked = await setListingStatusFor(callerOf(request), request.params?.listingId, request.body?.status);
      if (!marked.ok) return sendFailure(reply, marked, 'message');
    } catch (error) {
      logger.error(error);
      return reply.code(500).send({ message: 'Failed to update listing status' });
    }
    await trackPoi(TRACKING_POIS.USING_LISTING_STATUS);
    return reply.send();
  });

  fastify.post('/:listingId/scam', async (request, reply) => {
    const { listingId } = request.params || {};
    const { override } = request.body || {};
    const userId = request.session?.currentUser;
    if (!listingId || !userId) {
      return reply.code(400).send({ message: 'listingId or user not provided' });
    }
    // `null` is a third answer, not a missing one: it hands the listing back to the detector, which
    // is how somebody undoes a verdict they no longer stand behind.
    const allowed = Object.values(SCAM_OVERRIDES);
    const normalized = override == null ? null : String(override).toLowerCase();
    if (normalized != null && !allowed.includes(normalized)) {
      return reply.code(400).send({ message: `Invalid scam override: ${override}` });
    }
    if (!(await listingStorage.userCanAccessListing(listingId, userId, isAdminFn(request)))) {
      return reply.code(403).send({ message: NO_ACCESS_MESSAGE });
    }
    try {
      const changes = await listingStorage.setListingScamOverride(listingId, normalized);
      if (changes === 0) {
        return reply.code(404).send({ message: 'Listing not found' });
      }
    } catch (error) {
      logger.error(error);
      return reply.code(500).send({ message: 'Failed to update the scam verdict of this listing' });
    }

    // After the write is known to have landed, so a request that changed nothing is not counted as
    // usage. Only the two verdicts are counted at all: clearing one is somebody undoing a click, and
    // counting that as a third kind of usage would inflate the very number it is meant to measure.
    if (normalized != null) {
      await trackPoi(normalized === SCAM_OVERRIDES.SCAM ? TRACKING_POIS.SCAM_MARKED : TRACKING_POIS.SCAM_DISMISSED);
    }
    return reply.send();
  });

  fastify.delete('/job', async (request, reply) => {
    const { jobId, hardDelete = false } = request.body;
    const settings = await getSettings();
    try {
      if (settings.demoMode && !isAdminFn(request)) {
        return reply.code(403).send({ error: 'Sorry, but you cannot remove listings in demo mode ;)' });
      }
      const job = await getJob(jobId);
      if (!job) {
        return reply.code(404).send({ error: 'Job not found' });
      }
      if (!canAccessJob(request.currentUser, job)) {
        return reply
          .code(403)
          .send({ error: 'You are trying to remove listings for a job that is not associated to your user' });
      }
      await listingStorage.deleteListingsByJobId(jobId, hardDelete);
    } catch (error) {
      logger.error(error);
      return reply.code(500).send({ error: error.message });
    }
    return reply.send();
  });

  fastify.delete('/', async (request, reply) => {
    const { ids, hardDelete = false } = request.body ?? {};
    try {
      const deleted = await deleteListingsFor(callerOf(request), ids, { hard: hardDelete === true });
      if (!deleted.ok) return sendFailure(reply, deleted, 'error');
    } catch (error) {
      logger.error(error);
      return reply.code(500).send({ error: error.message });
    }
    return reply.send();
  });

  /**
   * Delete every listing the given filter matches, however many pages that spans.
   *
   * The overview's per-row delete sends ids, which stops being workable at the scale this exists
   * for: a few hundred wrong listings from one misconfigured job. The filter travels instead of the
   * ids, so the set is decided in one statement rather than paged out of the database and back in,
   * and nothing the scheduler stores mid-request slips through the gap.
   *
   * There is no id list to authorise here. The user scoping lives inside the shared WHERE that
   * {@link listingStorage.deleteListingsByFilter} builds, so a filter can only ever name rows the
   * caller may already see - the same clause that decides what `/table` shows them.
   */
  fastify.delete('/filtered', async (request, reply) => {
    const { hardDelete = false, ...filterSource } = request.body || {};
    const settings = await getSettings();
    try {
      if (settings.demoMode && !isAdminFn(request)) {
        return reply.code(403).send({ error: 'Sorry, but you cannot remove listings in demo mode ;)' });
      }
      const { filters } = await normalizeListingFilters(filterSource, {
        userId: request.session.currentUser,
        isAdmin: isAdminFn(request),
      });
      const { changes } = await listingStorage.deleteListingsByFilter(filters, hardDelete === true);
      return reply.send({ deleted: changes });
    } catch (error) {
      logger.error(error);
      return reply.code(error instanceof MixedCurrencyError ? 400 : 500).send({ error: error.message });
    }
  });

  fastify.post('/restore', async (request, reply) => {
    const { ids } = request.body || {};
    const settings = await getSettings();
    try {
      if (settings.demoMode && !isAdminFn(request)) {
        return reply.code(403).send({ error: 'Sorry, but you cannot restore listings in demo mode ;)' });
      }
      if (Array.isArray(ids) && ids.length > 0) {
        const allowed = await listingStorage.filterListingIdsForUser(
          ids,
          request.session.currentUser,
          isAdminFn(request),
        );
        if (allowed.length !== new Set(ids).size) {
          return reply.code(403).send({ error: NO_ACCESS_MESSAGE });
        }
        await listingStorage.restoreListingsById(allowed);
      }
    } catch (error) {
      logger.error(error);
      return reply.code(500).send({ error: error.message });
    }
    return reply.send();
  });

  /**
   * Mark listings as available again after the alive-checker got them wrong.
   *
   * Takes the user at their word rather than probing: they are looking at the open ad, which is
   * more than the probe ever knew. See {@link listingStorage.reactivateListings} for what that
   * costs - the row is excluded from every future active check.
   *
   * Same shape and guards as `/restore` above, which solves the neighbouring problem of a listing
   * the user hid by hand.
   */
  fastify.post('/reactivate', async (request, reply) => {
    const { ids } = request.body || {};
    const settings = await getSettings();
    try {
      if (settings.demoMode && !isAdminFn(request)) {
        return reply.code(403).send({ error: 'Sorry, but you cannot reactivate listings in demo mode ;)' });
      }
      if (Array.isArray(ids) && ids.length > 0) {
        const allowed = await listingStorage.filterListingIdsForUser(
          ids,
          request.session.currentUser,
          isAdminFn(request),
        );
        if (allowed.length !== new Set(ids).size) {
          return reply.code(403).send({ error: NO_ACCESS_MESSAGE });
        }
        await listingStorage.reactivateListings(allowed);
      }
    } catch (error) {
      logger.error(error);
      return reply.code(500).send({ error: error.message });
    }
    return reply.send();
  });
}

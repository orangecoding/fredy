/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

/**
 * Listing fingerprints
 *
 * Turns a listing into the small set of comparable signals that survive the trip through a German
 * real estate portal, and decides from those whether two listings are the same flat.
 *
 * Why this exists: dedup used to be an exact SHA-256 over `jobId|title|price|address`, which only
 * ever fires when two portals produce byte-identical strings. They never do. Every portal reads
 * its own field for the headline (`item.title` on ImmoScout, `mainDescription.headline` on
 * Immowelt, the result-card text node on Kleinanzeigen), builds its address line its own way, and
 * does not even agree on what the price means - ImmoScout is queried with
 * `pricetype=calculatedtotalrent` while Immowelt reports the Kaltmiete off `hardFacts.price`.
 * Three fields, three disagreements, so the hash never collided and "deduplication across
 * platforms" only worked by accident.
 *
 * What does survive the trip is the flat itself: its size, its room count, and where it is. Those
 * are the gate here. Title, price and description are only ever corroborating evidence, never
 * grounds to reject a match, because each of them is systematically different between portals.
 *
 * @module listingFingerprint
 */

/**
 * Widest disagreement in living space (m²) two portals may have and still be the same flat. Only
 * ever reached by flats big enough that a square metre is noise - see {@link sizeTolerance}.
 */
const MAX_SIZE_TOLERANCE_M2 = 1;

/** Share of the living space that counts as rounding rather than a different flat. */
const SIZE_TOLERANCE_RATIO = 0.02;

/** Relative price difference still considered "the same asking price". */
const PRICE_TOLERANCE = 0.02;

/** Jaccard similarity two title token sets need to corroborate a match. */
const TITLE_SIMILARITY_THRESHOLD = 0.45;

/** Jaccard similarity two locality token sets need to count as the same place. */
const LOCALITY_SIMILARITY_THRESHOLD = 0.5;

/** Estimated Jaccard two description sketches need to corroborate a match. */
const DESCRIPTION_SIMILARITY_THRESHOLD = 0.5;

/** A title needs at least this many meaningful tokens before its similarity means anything. */
const MIN_TITLE_TOKENS = 2;

/** Word count per description shingle. */
const SHINGLE_SIZE = 4;

/** Number of hashes kept in a description's bottom-k sketch. */
const SKETCH_SIZE = 32;

/** Only this many characters of a description are sketched, to bound hydration cost. */
const MAX_DESCRIPTION_CHARS = 2000;

/**
 * Street name endings that make a token recognisable as a street. Deliberately conservative:
 * `hof`, `berg` and `feld` are missing because they also end ordinary district names
 * ("Stadtamhof"), and a false street reading is far worse than a missing one.
 * Ordered longest-first so `strasse` wins over `str`.
 * @type {Array<{suffix: string, canonical: string}>}
 */
const STREET_SUFFIXES = [
  { suffix: 'strasse', canonical: 'str' },
  { suffix: 'promenade', canonical: 'promenade' },
  { suffix: 'chaussee', canonical: 'chaussee' },
  { suffix: 'graben', canonical: 'graben' },
  { suffix: 'allee', canonical: 'allee' },
  { suffix: 'gasse', canonical: 'gasse' },
  { suffix: 'platz', canonical: 'platz' },
  { suffix: 'steig', canonical: 'steig' },
  { suffix: 'zeile', canonical: 'zeile' },
  { suffix: 'anger', canonical: 'anger' },
  { suffix: 'markt', canonical: 'markt' },
  { suffix: 'damm', canonical: 'damm' },
  { suffix: 'pfad', canonical: 'pfad' },
  { suffix: 'ring', canonical: 'ring' },
  { suffix: 'ufer', canonical: 'ufer' },
  { suffix: 'weg', canonical: 'weg' },
  { suffix: 'str', canonical: 'str' },
];

/**
 * Words that appear in the address line without saying anything about *which* place it is.
 * @type {Set<string>}
 */
const ADDRESS_NOISE = new Set([
  'deutschland',
  'germany',
  'de',
  'ot',
  'ortsteil',
  'stadtteil',
  'bezirk',
  'kreis',
  'polska',
  'poland',
  'pl',
  'ul',
  'ulica',
  'al',
  'aleja',
  'os',
  'osiedle',
  'woj',
  'wojewodztwo',
]);

/**
 * Words every second listing headline carries, in every language Fredy searches in. Left in, they
 * inflate every title comparison towards "similar" and the threshold stops meaning anything: two
 * different studios in one arrondissement, "Studio meublé proche métro" and "Studio meublé proche
 * gare", agreed on three words of four and were taken for one flat. The lists name the property
 * type, the deal, the stock adjectives and the small words - never a street, a landmark or a
 * feature, which are what tells one flat from the next.
 * @type {Set<string>}
 */
const TITLE_NOISE = new Set(
  [
    // German
    'wohnung wohnungen zimmer zi zimmerwohnung raum miete mieten mietwohnung vermietung vermietet ' +
      'kauf kaufen kaufpreis haus apartment appartement wohnen immobilie immobilien objekt ' +
      'provisionsfrei provision courtagefrei erstbezug neubau neu renoviert saniert gepflegt gepflegte ' +
      'schoen schoene schoenes schoener hell helle helles heller modern moderne modernes moderner ' +
      'gross grosse grosses grosser grosszuegig grosszuegige toll tolle tolles ruhig ruhige ruhiges ' +
      'zentral zentrale zentrales gemuetlich gemuetliche exklusiv exklusive attraktiv attraktive ' +
      'mit ohne und oder in im am an auf aus bei fuer von vom zu zur zum der die das den dem des ' +
      'ein eine einer eines einem sowie ist sich als sehr nahe direkt ca qm m2 quadratmeter euro eur ' +
      'top jetzt hier ihre ihr wg zimmerig etage geschoss ' +
      'zwei drei vier fuenf sechs',
    // French
    'maison studio studette loft logement bien piece pieces chambre chambres location louer loue ' +
      'vente vendre achat meuble meublee meubles meublees lumineux lumineuse calme beau bel belle ' +
      'grand grande petit petite joli jolie spacieux spacieuse refait refaite renove renovee neuf ' +
      'neuve ideal ideale charmant charmante superbe magnifique agreable proche centre ville coeur ' +
      'quartier secteur avec sans dans pour sur les des une aux par tout tous toutes deux trois ' +
      'quatre cinq etage',
    // Italian
    'appartamento casa villa monolocale bilocale trilocale quadrilocale locale locali camera camere ' +
      'affitto vendita arredato arredata luminoso luminosa ampio ampia ristrutturato ristrutturata ' +
      'nuovo nuova centro zona vicino con per del della delle dei nel nella piano',
    // Spanish
    'piso apartamento chalet estudio habitacion habitaciones dormitorio dormitorios alquiler venta ' +
      'amueblado amueblada luminoso luminosa reformado reformada exterior centro zona cerca con para ' +
      'del los las una planta',
    // Portuguese
    'apartamento moradia quarto quartos arrendamento venda mobilado mobilada remodelado remodelada ' +
      'renovado renovada novo nova luminoso luminosa centro zona perto com para dos das uma andar',
    // Polish
    'mieszkanie mieszkania dom domy kawalerka pokoj pokoje pokoi pokojowe sprzedaz sprzedam wynajem ' +
      'wynajme dzialka lokal nowe nowy nowa piekne jasne przestronne sloneczne centrum blisko bez ' +
      'prowizji posrednikow okazja super idealne',
  ]
    .join(' ')
    .split(' '),
);

/**
 * Fold a German string into a comparable ASCII form: lowercase, umlauts spelled out, every other
 * diacritic dropped, and anything that is not a letter or digit turned into a single space.
 *
 * @param {string|null|undefined} value
 * @returns {string} Normalized text, or an empty string for non-strings.
 */
export function normalizeText(value) {
  if (typeof value !== 'string') return '';
  return (
    value
      .toLowerCase()
      .replace(/ä/g, 'ae')
      .replace(/ö/g, 'oe')
      .replace(/ü/g, 'ue')
      .replace(/ß/g, 'ss')
      // Unicode NFD does not decompose Polish ł/Ł; fold it explicitly so words like "małopolskie"
      // or "Długa" are not split at the letter.
      .replace(/ł/g, 'l')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, ' ')
      .trim()
  );
}

/**
 * Strip the parenthesized suffix portals append to an address ("Main 1 (Mitte)").
 *
 * Kept as its own step because the persisted `address` column is written with the suffix and the
 * cache is hydrated from it - the two have to agree on this or a restart changes the answer.
 *
 * @param {string|null|undefined} address
 * @returns {string|null|undefined} The address without parenthesized suffixes.
 */
export function stripAddressSuffix(address) {
  return typeof address === 'string' ? address.replace(/\s*\([^)]*\)/g, '') : address;
}

/**
 * True when the token reads as a German house number ("12", "12a", "12-14").
 *
 * @param {string|undefined} token
 * @returns {boolean}
 */
function isHouseNumber(token) {
  return typeof token === 'string' && /^\d{1,4}(?:[a-z]|\s*-\s*\d{1,4})?$/.test(token);
}

/**
 * Canonicalise a street token, collapsing the many spellings of the same ending
 * ("Prüfeninger Straße", "Prüfeningerstrasse", "Prüfeninger Str.") onto one string.
 *
 * @param {string} token A normalized token that ends in a known street suffix.
 * @param {string|undefined} previousToken The token before it, used for the split spelling.
 * @returns {string|null} Canonical street name, or null when the token is not a street.
 */
function canonicalStreet(token, previousToken) {
  for (const { suffix, canonical } of STREET_SUFFIXES) {
    if (!token.endsWith(suffix)) continue;
    const stem = token.slice(0, -suffix.length);
    // A bare "strasse" carries no name of its own - the word before it is the name.
    if (stem.length === 0) {
      if (!previousToken || previousToken.length < 2 || /^\d/.test(previousToken)) return null;
      return `${previousToken}${canonical}`;
    }
    if (stem.length < 2) return null;
    return `${stem}${canonical}`;
  }
  return null;
}

/**
 * Pull the structured parts out of a portal's address line.
 *
 * The three portals write the same address three ways ("Prüfeninger Straße 12, 93059 Regensburg",
 * "93059 Regensburg - Stadtamhof", "Stadtamhof, Regensburg"), so nothing here may assume an order
 * or a separator - each part is recognised by its own shape.
 *
 * A street is only reported when a house number follows it. Without one it is not precise enough
 * to be a signal at all, and "Stadtamhof" would read as a street.
 *
 * `precise` says whether that number names one door. A range - "Mindener Straße 102-110" - names a
 * whole complex, and a complex of micro-apartments is precisely where a dozen near-identical units
 * share an address without being the same flat.
 *
 * @param {string|null|undefined} address
 * @returns {{street: string|null, precise: boolean, zip: string|null, locality: Set<string>}}
 */
export function parseAddress(address) {
  const raw = stripAddressSuffix(address);
  const tokens = normalizeText(raw).split(' ').filter(Boolean);
  const result = { street: null, precise: false, zip: null, locality: new Set() };
  if (tokens.length === 0) return result;

  // Polish postcodes use `XX-XXX` (e.g. `31-147`). Read them before normalization splits the hyphen
  // into two tokens, and exclude them from house-number range detection.
  const polishZipMatch = typeof raw === 'string' ? /\b(\d{2})-(\d{3})\b/.exec(raw) : null;
  if (polishZipMatch != null) {
    result.zip = `${polishZipMatch[1]}-${polishZipMatch[2]}`;
  }
  const rawWithoutPolishZip = typeof raw === 'string' ? raw.replace(/\b\d{2}-\d{3}\b/g, ' ') : raw;

  // Normalization turns "102-110" into two separate tokens, so the range has to be recognised in
  // the raw text before it is lost. Only the number a range starts at is recorded - that is the one
  // the token scan below will pick up as the house number. Either end may carry a letter ("51-53a",
  // "12a-c").
  const rangeStarts = new Set(
    [...(rawWithoutPolishZip ?? '').matchAll(/\b(\d{1,4})\s*[a-z]?\s*-\s*(?:\d{1,4}[a-z]?|[a-z])\b/gi)].map(
      (match) => match[1],
    ),
  );

  // "51 a" is the door "51a". Read off the raw text as well, because only there a letter that
  // belongs to the number differs from the country code of the postcode ("51, D-93049").
  const spacedLetters = new Map(
    [...raw.matchAll(/\b(\d{1,4})\s+([a-z])\b(?!-)/gi)].map((match) => [match[1], match[2].toLowerCase()]),
  );

  const consumed = new Set();

  // Austria and Switzerland write four digits ("1030 Wien", "8001 Zürich"). Read as one only when
  // the address carries no German five-digit postcode, where a four-digit token is more likely a
  // house number. Without this every Viennese address reduced to the locality {wien}, and two
  // different flats of the same size in different districts matched as the same place.
  const zipPattern = tokens.some((token) => /^\d{5}$/.test(token)) ? /^\d{5}$/ : /^\d{4}$/;

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (polishZipMatch != null && token === polishZipMatch[1] && tokens[i + 1] === polishZipMatch[2]) {
      consumed.add(i).add(i + 1);
      i++;
      continue;
    }
    if (result.zip == null && zipPattern.test(token)) {
      result.zip = token;
      consumed.add(i);
      continue;
    }
    // A four-digit postcode has the shape of a house number: "Culmannstrasse, 8006 Zürich" names no door.
    if (result.street == null && isHouseNumber(tokens[i + 1]) && !zipPattern.test(tokens[i + 1])) {
      const street = canonicalStreet(token, tokens[i - 1]);
      if (street != null) {
        const houseNumber = tokens[i + 1];
        result.street = `${street} ${houseNumber}${spacedLetters.get(houseNumber) ?? ''}`;
        result.precise = !rangeStarts.has(houseNumber.replace(/[a-z]$/, ''));
        consumed.add(i).add(i + 1);
        if (street.startsWith(tokens[i - 1] ?? ' ')) consumed.add(i - 1);
      }
    }
  }

  for (let i = 0; i < tokens.length; i++) {
    if (consumed.has(i)) continue;
    const token = tokens[i];
    if (token.length < 3 || ADDRESS_NOISE.has(token) || /^\d+$/.test(token)) continue;
    result.locality.add(token);
  }

  return result;
}

/**
 * Reduce a headline to the words that actually distinguish it from the next listing's headline.
 *
 * @param {string|null|undefined} title
 * @returns {Set<string>} Meaningful tokens.
 */
export function titleTokens(title) {
  const tokens = normalizeText(title).split(' ').filter(Boolean);
  return new Set(tokens.filter((token) => token.length >= 3 && !TITLE_NOISE.has(token)));
}

/**
 * 32-bit FNV-1a. Not cryptographic - it only has to spread word shingles evenly across the bottom-k
 * sketch, and it has to be fast enough to run over every stored description on every cache reload.
 *
 * @param {string} value
 * @returns {number} Unsigned 32-bit hash.
 */
function hash32(value) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/**
 * Build a bottom-k sketch of a description, so two of them can be compared in constant space.
 *
 * Broker copy is usually pasted verbatim into every portal, which makes the description the one
 * signal that reliably agrees across providers when the address does not. Storing the full text
 * for every listing in the cache is not worth it, so each description is reduced to the
 * {@link SKETCH_SIZE} smallest shingle hashes; the share of those two listings have in common
 * estimates the Jaccard similarity of their full shingle sets.
 *
 * @param {string|null|undefined} description
 * @returns {number[]} Ascending hashes, empty when the text is too short to sketch.
 */
export function descriptionSketch(description) {
  if (typeof description !== 'string' || description.length === 0) return [];
  const words = normalizeText(description.slice(0, MAX_DESCRIPTION_CHARS)).split(' ').filter(Boolean);
  if (words.length < SHINGLE_SIZE) return [];

  const hashes = new Set();
  for (let i = 0; i + SHINGLE_SIZE <= words.length; i++) {
    hashes.add(hash32(words.slice(i, i + SHINGLE_SIZE).join(' ')));
  }
  return [...hashes].sort((a, b) => a - b).slice(0, SKETCH_SIZE);
}

/**
 * How much the two living-space figures may differ and still describe one flat.
 *
 * Portals round square metres differently, so a flat needs some slack - but a fixed square metre is
 * rounding on a 78 m² family flat and a whole 4% on a 25 m² micro-apartment, and buildings full of
 * micro-apartments are exactly where near-identical units sit next to each other. The slack is
 * therefore a share of the flat, capped at a square metre and floored at nothing.
 *
 * @param {number} a Rounded living space of one listing.
 * @param {number} b Rounded living space of the other.
 * @returns {number} Tolerated difference in m².
 */
function sizeTolerance(a, b) {
  return Math.min(MAX_SIZE_TOLERANCE_M2, Math.floor(Math.min(a, b) * SIZE_TOLERANCE_RATIO));
}

/**
 * Jaccard similarity of two sets. Zero when either side is empty, so an absent signal can never
 * push a comparison towards "duplicate".
 *
 * @param {Set<string>} a
 * @param {Set<string>} b
 * @returns {number} Between 0 and 1.
 */
export function jaccard(a, b) {
  if (!(a instanceof Set) || !(b instanceof Set) || a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  for (const value of small) {
    if (large.has(value)) intersection++;
  }
  return intersection / (a.size + b.size - intersection);
}

/**
 * Estimated Jaccard similarity of two bottom-k sketches.
 *
 * @param {number[]} a
 * @param {number[]} b
 * @returns {number} Between 0 and 1.
 */
function sketchSimilarity(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length === 0 || b.length === 0) return 0;
  const set = new Set(a);
  let shared = 0;
  for (const value of b) {
    if (set.has(value)) shared++;
  }
  return shared / Math.min(a.length, b.length);
}

/**
 * Coerce a value to a finite number, or null.
 *
 * @param {any} value
 * @returns {number|null}
 */
function toNumber(value) {
  if (value == null || value === '') return null;
  const num = typeof value === 'number' ? value : Number(String(value).replace(',', '.'));
  return Number.isFinite(num) ? num : null;
}

/**
 * @typedef {Object} SimilarityRecord
 * @property {string} jobId Job the listing belongs to. Dedup never crosses jobs.
 * @property {string|null|undefined} [provider] Provider id the listing came from.
 * @property {string|null|undefined} title
 * @property {string|null|undefined} address
 * @property {number|string|null|undefined} price
 * @property {boolean|null|undefined} [chargesIncluded] Whether `price` is a rent with the running
 *   charges in it. Absent where the portal does not say.
 * @property {number|string|null|undefined} [charges] The monthly charges, where the advert states them.
 * @property {number|string|null|undefined} [size] Living space in m².
 * @property {number|string|null|undefined} [rooms]
 * @property {string|null|undefined} [description]
 */

/**
 * @typedef {Object} Fingerprint
 * @property {string} jobId
 * @property {string|null} provider
 * @property {number|null} size Rounded living space in m².
 * @property {number|null} rooms Rounded to the nearest half room.
 * @property {number|null} price
 * @property {number|null} grossPrice The rent with the charges in it, where it is known.
 * @property {number|null} netPrice The rent without the charges, where it is known.
 * @property {string|null} street Canonical street name plus house number.
 * @property {boolean} streetPrecise Whether that house number names one door rather than a range.
 * @property {string|null} zip
 * @property {Set<string>} locality
 * @property {Set<string>} title
 * @property {number[]} description Bottom-k sketch.
 * @property {string|null} blockKey Bucket the listing is indexed under, null when unbucketable.
 */

/**
 * Build the comparable form of a listing.
 *
 * @param {SimilarityRecord} record
 * @returns {Fingerprint}
 */
export function buildFingerprint(record) {
  const rawSize = toNumber(record?.size);
  const rawRooms = toNumber(record?.rooms);
  // Portals round living space differently and SQLite hands integers back for the same column, so
  // both sides have to be pinned to the same grid before they can be compared or bucketed.
  const size = rawSize == null ? null : Math.round(rawSize);
  const rooms = rawRooms == null ? null : Math.round(rawRooms * 2) / 2;
  const { street, precise, zip, locality } = parseAddress(record?.address);

  const price = toNumber(record?.price);
  const charges = toNumber(record?.charges);
  const chargesIncluded = record?.chargesIncluded;

  return {
    jobId: record?.jobId ?? null,
    provider: record?.provider ?? null,
    size,
    rooms,
    price,
    // A rent is known on the other basis only where the advert states the charges; a basis nobody
    // stated leaves the bare `price` as the one figure there is.
    grossPrice:
      price == null
        ? null
        : chargesIncluded === true
          ? price
          : chargesIncluded === false && charges != null
            ? price + charges
            : null,
    netPrice:
      price == null
        ? null
        : chargesIncluded === false
          ? price
          : chargesIncluded === true && charges != null
            ? price - charges
            : null,
    street,
    streetPrecise: precise,
    zip,
    locality,
    title: titleTokens(record?.title),
    description: descriptionSketch(record?.description),
    blockKey: size == null || rooms == null || record?.jobId == null ? null : `${record.jobId}|${rooms}|${size}`,
  };
}

/**
 * Every bucket a fingerprint has to be compared against.
 *
 * Buckets are keyed on the exact rounded size, so honouring the size tolerance means probing the
 * neighbouring buckets too rather than widening the key and losing its selectivity. The probe is
 * always the widest tolerance {@link sizeTolerance} can return; a narrower one simply rejects the
 * extra candidates on comparison.
 *
 * @param {Fingerprint} fingerprint
 * @returns {string[]} Bucket keys, empty when the listing cannot be bucketed.
 */
export function candidateBlockKeys(fingerprint) {
  if (fingerprint?.blockKey == null) return [];
  const keys = [];
  for (let delta = -MAX_SIZE_TOLERANCE_M2; delta <= MAX_SIZE_TOLERANCE_M2; delta++) {
    keys.push(`${fingerprint.jobId}|${fingerprint.rooms}|${fingerprint.size + delta}`);
  }
  return keys;
}

/**
 * @param {number|null|undefined} a
 * @param {number|null|undefined} b
 * @returns {boolean} whether both are known and within {@link PRICE_TOLERANCE} of each other
 */
function closePrices(a, b) {
  return a != null && b != null && Math.abs(a - b) <= Math.max(a, b) * PRICE_TOLERANCE;
}

/**
 * Whether two addresses name two different doors.
 *
 * Only two exact addresses can: a missing house number or a range leaves open which door is meant.
 * So does a letter only one side has. "51" next to "51a" may be the neighbouring door or a portal
 * that dropped the letter, and that is for the other signals to decide.
 *
 * @param {Fingerprint} a
 * @param {Fingerprint} b
 * @returns {boolean}
 */
function differentDoors(a, b) {
  if (!a.streetPrecise || !b.streetPrecise) return false;
  const withoutLetter = (street) => street.replace(/(\d)[a-z]$/, '$1');
  return a.street !== b.street && a.street !== withoutLetter(b.street) && b.street !== withoutLetter(a.street);
}

/**
 * Decide whether two fingerprints describe the same flat on two different portals.
 *
 * The rule, in order:
 *
 * 1. **Gate.** Same job, *different* providers, living space within {@link sizeTolerance}, same room
 *    count. Size and rooms are the only two numbers every portal reports the same way, so they are
 *    the hard requirement. Restricting the whole comparison to cross-provider pairs is what keeps
 *    two genuinely different flats in one building - listed side by side on one portal, often with
 *    the same size, rooms and copy - from collapsing into one.
 * 2. **Place.** The same street and house number, or the same postcode, or overlapping locality
 *    words. Without any of them the listings are not comparable at all. Two different postcodes, or
 *    two different doors ({@link differentDoors}), rule a match out whatever else agrees.
 * 3. **Corroboration.** A street plus a *door* number is precise enough on its own. Anything
 *    coarser - a postcode, a district, or a house number spanning a whole complex - needs one more
 *    agreeing signal: the asking price, the headline wording, or the advertising copy. Any *one*
 *    suffices, because each is independently unreliable across portals - the price especially,
 *    since Fredy asks ImmoScout for the total rent and Immowelt for the Kaltmiete. Where the
 *    portals say whether a rent has the charges in it, and what they come to, the two rents are
 *    also compared on the basis both sides know.
 *
 * @param {Fingerprint} a
 * @param {Fingerprint} b
 * @returns {boolean} True when the two should be treated as the same listing.
 */
export function isLikelyDuplicate(a, b) {
  if (a == null || b == null) return false;
  if (a.jobId == null || a.jobId !== b.jobId) return false;
  // Cross-provider only. Two ads on the same portal are the portal's business, not ours.
  if (a.provider == null || b.provider == null || a.provider === b.provider) return false;
  if (a.size == null || b.size == null || Math.abs(a.size - b.size) > sizeTolerance(a.size, b.size)) return false;
  if (a.rooms == null || b.rooms == null || a.rooms !== b.rooms) return false;

  // Two postcodes both known and different are two places, whatever the locality words share:
  // "1030 Wien" and "1200 Wien" overlap on "wien" alone.
  if (a.zip != null && b.zip != null && a.zip !== b.zip) return false;
  // Two doors likewise. The rent says little against that: flats of one size and room count cost
  // much the same all over a postcode.
  if (differentDoors(a, b)) return false;

  const sameStreet = a.street != null && a.street === b.street;
  const sameZip = a.zip != null && a.zip === b.zip;
  const sameLocality = jaccard(a.locality, b.locality) >= LOCALITY_SIMILARITY_THRESHOLD;
  if (!sameStreet && !sameZip && !sameLocality) return false;
  if (sameStreet && a.streetPrecise && b.streetPrecise) return true;

  // The same figure, or the same rent on a basis both sides know: a portal quoting the rent
  // charges comprises and one quoting it without them agree only once the charges are accounted for.
  const samePrice =
    closePrices(a.price, b.price) || closePrices(a.grossPrice, b.grossPrice) || closePrices(a.netPrice, b.netPrice);
  const sameTitle =
    a.title.size >= MIN_TITLE_TOKENS &&
    b.title.size >= MIN_TITLE_TOKENS &&
    jaccard(a.title, b.title) >= TITLE_SIMILARITY_THRESHOLD;
  const sameDescription = sketchSimilarity(a.description, b.description) >= DESCRIPTION_SIMILARITY_THRESHOLD;

  return samePrice || sameTitle || sameDescription;
}

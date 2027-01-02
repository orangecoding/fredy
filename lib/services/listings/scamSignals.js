/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { deviationPercent } from './marketBenchmark.js';

/**
 * Reading a listing for the marks a rental scam leaves on it.
 *
 * The German consumer bodies all describe the same handful of frauds, and they all leave traces in
 * the ad itself: a price well under what the street costs to draw people in, a landlord who cannot
 * make a viewing because they are abroad, keys promised by post, and money asked for before anybody
 * has seen the flat. Fredy already stores the description and, since the market benchmark, knows
 * what a square metre costs around every listing, so all of it can be read without a single request
 * leaving the machine.
 *
 * Two rules shape everything below.
 *
 * **A cheap flat is not a scam.** Finding cheap flats is what Fredy is for, and a tool that put a
 * fraud warning on every bargain would be uninstalled within a week. So the price carries weight but
 * never enough on its own: it needs something in the text to agree with it. What does fire alone is
 * language that has no innocent reading in a German rental ad. Nobody legitimate asks for Western
 * Union.
 *
 * **The user always outranks the detector.** Every verdict here is a guess from a word list, and the
 * person reading the ad knows things the word list does not. The stored override wins in both
 * directions, which is why this module never decides anything on its own: it produces signals, and
 * `scamVerdict` weighs them against what the user said.
 */

/**
 * How much each signal contributes, and the score at which a listing is worth warning about.
 *
 * Weights rather than a count, because the signals are not equally telling. Three means "this
 * sentence does not appear in honest ads"; two means "this happens, and it also happens in every
 * scam"; the threshold sits at three so a single three fires and a pair of twos fires, while one two
 * on its own does not.
 *
 * @type {Readonly<Record<string, number>>}
 */
export const SIGNAL_WEIGHTS = Object.freeze({
  advancePayment: 3,
  keysByPost: 3,
  moneyTransferService: 3,
  landlordAbroad: 2,
  noViewing: 2,
  priceFarBelowMarket: 2,
});

/**
 * Every signal there is, in the order they are reported.
 * @type {string[]}
 */
export const SCAM_SIGNALS = Object.freeze(Object.keys(SIGNAL_WEIGHTS));

/**
 * The score from which a listing carries the warning.
 * @type {number}
 */
export const SCAM_SCORE_THRESHOLD = 3;

/**
 * How far under the local median counts as suspiciously cheap.
 *
 * Deliberately far out. Real bargains at thirty percent under are exactly the listings a Fredy user
 * is hunting for, and the figure is measured against a median that is itself only a few hundred
 * listings deep. At forty it is rare enough to be worth noticing and, at weight two, still cannot
 * accuse anybody by itself.
 *
 * @type {number}
 */
export const PRICE_SUSPICION_PCT = -40;

/**
 * What the user said about a listing, overriding whatever the signals say.
 * @type {Readonly<{SCAM: 'scam', SAFE: 'safe'}>}
 */
export const SCAM_OVERRIDES = Object.freeze({ SCAM: 'scam', SAFE: 'safe' });

/**
 * How many words a `*` in a phrase may stand for.
 *
 * German puts things between the words that belong together. "Besichtigung nicht möglich" is written
 * "Besichtigung ist leider nicht möglich" as often as not, and a list of fixed substrings would need
 * an entry for every adverb anybody might reach for. Three is enough for the fillers that actually
 * occur and short enough that a wildcard cannot reach across a sentence boundary and join two
 * unrelated clauses into a false positive.
 *
 * @type {number}
 */
const MAX_WILDCARD_WORDS = 3;

/**
 * The phrases behind each text signal, already in the normalised form {@link normalizeText} produces.
 *
 * Written as prose rather than as expressions: every one of them is a fixed turn of phrase, and a
 * word list that anybody can read and argue with is worth more here than a clever pattern nobody can
 * audit. A `*` stands for up to {@link MAX_WILDCARD_WORDS} words, which is the one concession to
 * word order.
 *
 * Seven languages, one per country Fredy can search. German for de, at and the German-speaking half
 * of ch; English because portals and expat landlords write in it everywhere; Italian for casa,
 * subito, tecnocasa, tecnorete and idealista.it; Spanish and Portuguese for the other two idealista
 * sites; French for leboncoin, SeLoger and Bien'ici; Dutch for funda, Pararius and Kamernet. The
 * frauds are the same everywhere, which is the point: the same four stories are told in each of
 * these languages, so the lists are translations of one another rather than seven separate ideas.
 * French adds the one thing the others lack - its own prepaid vouchers (`transcash`, `neosurf`,
 * `pcs`), which are what a French fraud asks to be paid in where an Italian one asks for a gift card.
 *
 * What is deliberately absent matters as much as what is here:
 *
 * - "kaution" on its own, and "caparra", "fianza", "caucao" and "borg" with it. Every rental in every
 *   one of these countries has a deposit; only asking for it before a viewing is a sign of anything.
 * - "besichtigung erst nach" - the usual completion is "Terminvereinbarung", which is how every
 *   honest ad in the country is worded.
 * - "spese di agenzia", "gastos de agencia" and their like. Agency fees are normal and legal in
 *   Italy and Spain, and a signal on them would fire on most of what those portals carry. Dutch
 *   "bemiddelingskosten" stays out for the same reason: honest adverts list them, usually as "geen".
 * - an email address or a phone number in the description. Agents put theirs in constantly, and the
 *   signal fired on half the legitimate listings that came from a broker.
 *
 * Grouped per signal by language (`any` for brand names that read the same in every language), so
 * a phrase is negated by its own language's words only and a listing can be read in the languages
 * of the country it is in.
 *
 * @type {Readonly<Record<string, Readonly<Record<string, string[]>>>>}
 */
export const SIGNAL_PHRASES = Object.freeze({
  // Anchored to the viewing, almost every one of them, and that anchor is the entire signal. Paying
  // rent before the month it covers is not a fraud, it is how a tenancy works: German law writes it
  // down in section 556b BGB, and Italian, Spanish, Portuguese and English leases all say the same
  // thing in their own words. A list holding the bare phrase warned about the standard clause in
  // every honest advert that quoted it, at the weight that fires on its own.
  //
  // So what is left is of two kinds. Either money wanted before anybody has seen the flat, which no
  // tenancy asks for, or a named fee that does not exist in a legitimate rental at all. The generic
  // "payable in advance", in all five languages, is gone.
  advancePayment: {
    de: [
      'vorkasse',
      'vorauskasse',
      'kaution im voraus',
      'kaution vorab',
      'anzahlung vor der besichtigung',
      'zahlung vor der besichtigung',
      'kaution vor der besichtigung',
      'reservierungsgebuehr',
    ],
    en: [
      'reservation fee',
      'booking fee',
      'deposit before viewing',
      'deposit before the viewing',
      'payment before viewing',
      'payment before the viewing',
      'pay before viewing',
    ],
    it: [
      'acconto prima della visita',
      'caparra prima della visita',
      'pagamento prima della visita',
      'spese di prenotazione',
    ],
    es: ['fianza antes de la visita', 'senal antes de la visita', 'pago antes de la visita', 'gastos de reserva'],
    pt: ['caucao antes da visita', 'sinal antes da visita', 'pagamento antes da visita', 'taxa de reserva'],
    fr: [
      'paiement avant la visite',
      'virement avant la visite',
      'depot de garantie avant la visite',
      // A word of its own (see `compilePhrase`): "par précaution avant la visite" ends in the same
      // letters and is an honest advert asking for a tidy application.
      ' caution avant la visite',
      'acompte avant la visite',
      // Anchored to the viewing, unlike its Spanish and Portuguese siblings: a French résidence with
      // services charges a reservation fee in the open, and the bare phrase warned about every one.
      'frais de reservation avant la visite',
    ],
    nl: [
      // Dutch, and anchored the same way. "Vóór" loses its accent in normalisation and becomes "voor",
      // which also means "for": payment for the viewing is the same fraud as payment before it. No
      // "vooraf" and no "vooruitbetaling" - "de huur wordt maandelijks vooraf voldaan" is the standard
      // clause - and no "borg vooraf overmaken" either, since every deposit is paid before moving in.
      'betaling voor de bezichtiging',
      'betaling voor een bezichtiging',
      'betaling voor bezichtiging',
      'betalen voor de bezichtiging',
      'betalen voor een bezichtiging',
      'betalen voor bezichtiging',
      'betaling voorafgaand aan de bezichtiging',
      'betalen voorafgaand aan de bezichtiging',
      'borg voor de bezichtiging',
      'borg voor bezichtiging',
      'borg voorafgaand aan de bezichtiging',
      'waarborgsom voor de bezichtiging',
      'overmaken voor de bezichtiging',
      'overmaken voor bezichtiging',
      'overmaken voorafgaand aan de bezichtiging',
      'voor de bezichtiging overmaken',
      'voor de bezichtiging over te maken',
      'voor de bezichtiging betalen',
      'voor de bezichtiging te betalen',
      // Tikkie is how the Netherlands settles a dinner bill, so the app is no signal on its own; a
      // payment request for a flat nobody has seen yet is.
      'tikkie voor de bezichtiging',
    ],
    pl: [
      'zaliczka przed obejrzeniem',
      'kaucja przed obejrzeniem',
      'przelew przed obejrzeniem',
      'platnosc przed obejrzeniem',
      'wplata przed obejrzeniem',
      'oplata przed obejrzeniem',
      'oplata rezerwacyjna przed obejrzeniem',
      'zaliczka przed ogladaniem',
      'kaucja przed ogladaniem',
      'przelew przed ogladaniem',
      'platnosc przed ogladaniem',
      'wplata przed ogladaniem',
    ],
  },
  keysByPost: {
    de: ['schluessel per post', 'schluessel zusenden', 'schluessel zuschicken', 'schluessel werden zugeschickt'],
    en: ['keys by post', 'keys by mail', 'send you the keys', 'send the keys by', 'ship the keys'],
    it: [
      'chiavi per posta',
      'chiavi per corriere',
      'spedire le chiavi',
      'spedizione delle chiavi',
      'inviare le chiavi',
      'invio delle chiavi',
    ],
    es: ['llaves por correo', 'llaves por mensajeria', 'enviar las llaves', 'envio de las llaves', 'mandar las llaves'],
    pt: ['chaves pelo correio', 'chaves por correio', 'enviar as chaves', 'envio das chaves'],
    fr: [
      'cles par la poste',
      'cles par courrier',
      'cles par colis',
      'envoyer les cles',
      'envoi des cles',
      'expedier les cles',
      'expedition des cles',
      'cles * envoyees par la poste',
      'cles * envoyees par courrier',
      // The older spelling, which is as current in adverts as the other one.
      'clefs par la poste',
      'clefs par courrier',
      'clefs par colis',
      'envoyer les clefs',
      'envoi des clefs',
      'expedier les clefs',
      'expedition des clefs',
      'clefs * envoyees par la poste',
      'clefs * envoyees par courrier',
    ],
    nl: [
      // Dutch, without wildcards: "de sleutels worden nooit per post verstuurd" is how an honest advert
      // rules the fraud out, and a `*` would have reached across the "nooit". Singular and plural both,
      // because "sleutel" followed by a wildcard cannot see the "s".
      'sleutel per post',
      'sleutels per post',
      'sleutel via de post',
      'sleutels via de post',
      'sleutel via postnl',
      'sleutels via postnl',
      'sleutel per koerier',
      'sleutels per koerier',
      'sleutel opsturen',
      'sleutels opsturen',
      'sleutel toesturen',
      'sleutels toesturen',
      'sleutel versturen',
      'sleutels versturen',
      'sleutel verzenden',
      'sleutels verzenden',
      'sleutel wordt opgestuurd',
      'sleutel wordt toegestuurd',
      'sleutel wordt verstuurd',
      'sleutel wordt verzonden',
      'sleutels worden opgestuurd',
      'sleutels worden toegestuurd',
      'sleutels worden verstuurd',
      'sleutels worden verzonden',
      'stuur u de sleutel',
      'stuur je de sleutel',
      'stuur ik u de sleutel',
      'stuur ik je de sleutel',
      'sturen u de sleutel',
      'sturen wij u de sleutel',
      'opsturen van de sleutel',
      'verzending van de sleutel',
      'toezending van de sleutel',
    ],
    pl: [
      'klucze poczta',
      'klucze kurierem',
      'klucze przez kuriera',
      'klucze paczkomatem',
      'wysle klucze',
      'wyslemy klucze',
      'wysylka kluczy',
      'przeslanie kluczy',
      'wyslac klucze',
    ],
  },
  moneyTransferService: {
    any: ['western union', 'moneygram', 'money gram', 'paysafecard', 'bitcoin'],
    de: ['kryptowaehrung', 'geschenkkarte', 'amazon gutschein'],
    en: ['gift card'],
    it: ['criptovaluta', 'buono regalo', 'carta regalo'],
    es: ['criptomoneda', 'tarjeta regalo'],
    pt: ['criptomoeda', 'cartao presente', 'vale presente'],
    fr: [
      'mandat cash',
      'mandats cash',
      'transcash',
      'neosurf',
      'coupon pcs',
      'coupons pcs',
      'carte cadeau',
      'cartes cadeaux',
      'cryptomonnaie',
      'crypto monnaie',
    ],
    nl: [
      // Dutch. No bare "cadeaubon": a Kamernet advert offering one to whoever finds the next tenant is
      // a thank-you, not a payment route.
      'cadeaukaart',
      'betalen met een cadeaubon',
      'betaling via cadeaubon',
      'cryptomunt',
      'cryptovaluta',
      'crypto valuta',
    ],
    pl: ['kryptowaluta', 'kryptowaluty', 'karta podarunkowa', 'karty podarunkowe', 'kod blik przed obejrzeniem'],
  },
  landlordAbroad: {
    de: [
      'befinde mich * im ausland',
      'bin * im ausland',
      'lebe * im ausland',
      'wohne * im ausland',
      'derzeit im ausland',
      'aus beruflichen gruenden im ausland',
    ],
    en: ['currently abroad', 'i am * abroad', 'i live abroad', 'living abroad', 'out of the country'],
    it: ['mi trovo * all estero', 'sono * all estero', 'vivo * all estero', 'attualmente all estero'],
    es: [
      'estoy * en el extranjero',
      'me encuentro * en el extranjero',
      'vivo en el extranjero',
      'actualmente en el extranjero',
      'fuera del pais',
    ],
    pt: ['estou * no estrangeiro', 'vivo no estrangeiro', 'atualmente no estrangeiro', 'fora do pais'],
    fr: [
      'je suis * a l etranger',
      'je vis * a l etranger',
      'je reside * a l etranger',
      'j habite * a l etranger',
      'actuellement a l etranger',
      'mute * a l etranger',
      'mutee * a l etranger',
      'mutes * a l etranger',
      'mutees * a l etranger',
    ],
    nl: [
      // Each one a word of its own (see `compilePhrase`): "hebben familie in het buitenland" ends in
      // "ben", and "bezit" and "bewoon" carry the other two.
      ' ben * in het buitenland',
      ' zit * in het buitenland',
      ' woon * in het buitenland',
      ' woont * in het buitenland',
      ' wonen * in het buitenland',
      ' woon * buiten nederland',
      ' woont * buiten nederland',
      'momenteel in het buitenland',
      'op dit moment in het buitenland',
      'verhuisd naar het buitenland',
      'overgeplaatst naar het buitenland',
    ],
    pl: [
      'przebywam * za granica',
      'jestem * za granica',
      'mieszkam * za granica',
      'obecnie za granica',
      'aktualnie za granica',
      'wyjechalem * za granice',
      'wyjechalam * za granice',
    ],
  },
  noViewing: {
    de: ['ohne besichtigung', 'keine besichtigung * moeglich', 'besichtigung * nicht moeglich'],
    en: ['without a viewing', 'without viewing', 'no viewing * possible', 'viewing * not possible'],
    it: [
      'senza visita',
      'senza sopralluogo',
      'nessuna visita * possibile',
      'visita non * possibile',
      'visite non * possibili',
    ],
    es: [
      // No bare "sin visita" or "sem visita", for the reason "kaution" is missing above. Spanish and
      // Portuguese adverts say "sin visita previa" and "sem visita previa" to mean the welcome
      // opposite, that you may turn up without an appointment, and the bare phrase warned about them.
      'sin poder visitar',
      'no es posible * visita',
      'visita no * posible',
    ],
    pt: ['sem poder visitar', 'nao e possivel * visita', 'visita nao * possivel'],
    fr: [
      // No bare "sans visite" either, for the reason there is no "sin visita": the honest French
      // advert says it to rule the fraud out - "pas de location sans visite", "aucun dossier sans
      // visite préalable" - far more often than a fraud says it at all.
      'sans pouvoir visiter',
      'pas de visite possible',
      'aucune visite * possible',
      'visite * pas possible',
      'visite impossible',
      'visites impossibles',
      'visites * pas possibles',
    ],
    nl: [
      // No bare "zonder bezichtiging" for the same reason. "Huur nooit zonder bezichtiging" is the
      // warning every Dutch platform prints, and honest adverts repeat it. What is left says the viewing
      // cannot happen, and "huren zonder bezichtiging is niet mogelijk" - the honest advert again - is
      // passed over because "zonder" stands right before the phrase.
      'bezichtiging * niet mogelijk',
      'bezichtigingen * niet mogelijk',
      'bezichtigen * niet mogelijk',
      'geen bezichtiging * mogelijk',
      'geen bezichtigingen * mogelijk',
      'bezichtiging * onmogelijk',
      ' kan * niet bezichtigd worden',
      ' kan * niet worden bezichtigd',
    ],
    pl: [
      'bez mozliwosci obejrzenia',
      'brak mozliwosci obejrzenia',
      'obejrzenie * nie jest mozliwe',
      'ogladanie * nie jest mozliwe',
      'nie ma mozliwosci obejrzenia',
      'nie ma mozliwosci ogladania',
    ],
  },
});

/**
 * Text as the phrase lists above are written: lower case, umlauts spelled out, accents and
 * apostrophes gone, whitespace collapsed.
 *
 * Four steps, and the order between them is the whole subtlety.
 *
 * German is composed first, because its umlauts have to become two letters rather than one.
 * Portals, landlords and their copy-paste templates disagree about whether it is "Schlüssel" or
 * "Schluessel", and a list carrying both spellings of everything would be twice as long and half as
 * likely to stay right. Composing to NFC beforehand is what makes that reliable: a feed that sends
 * the umlaut decomposed, as a bare "u" with a combining diaeresis after it, looks nothing like "ü"
 * to a replace and would otherwise slip through and end up as a plain "u".
 *
 * The apostrophe goes next, and it is what makes Italian work at all. Elision is not optional there:
 * "all'estero" is how the word is written, so a phrase list without this would have to guess at
 * every contraction a landlord might use. A space is the right replacement rather than nothing,
 * because the two halves are separate words.
 *
 * Then every accent that is left is stripped, which is what Italian, Spanish and Portuguese need for
 * the same reason German needs the step above: "è", "ñ", "ç" and "ã" are typed, dropped and
 * mangled by turns, and a list written without them matches all of those spellings at once. It runs
 * after the German step, never before, or "ü" would collapse to "u" and never reach "ue".
 *
 * @param {string|null|undefined} value
 * @returns {string} The empty string for anything that is not text.
 */
export function normalizeText(value) {
  if (typeof value !== 'string' || value.length === 0) {
    return '';
  }
  return (
    value
      .normalize('NFC')
      .toLowerCase()
      .replace(/ä/g, 'ae')
      .replace(/ö/g, 'oe')
      .replace(/ü/g, 'ue')
      .replace(/ß/g, 'ss')
      .replace(/ł/g, 'l')
      .replace(/['’‘´`]/g, ' ')
      // A hyphen joins two words that stay two words: "crypto-monnaie", "carte-cadeau",
      // "Western-Union" are written both ways, and the lists spell them apart.
      .replace(/[-‐‑‒–—]/g, ' ')
      .normalize('NFD')
      // The combining marks NFD just split off. Everything else survives untouched.
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/\s+/g, ' ')
  );
}

/**
 * Words that turn the phrase right after them into the thing the advert rules out: "keine
 * Vorkasse", "aucun virement avant la visite", "nicht ohne Besichtigung". Honest adverts warn their
 * readers in exactly the words of the fraud, and a signal that fired on the warning accused them.
 * Normalised like the haystack.
 *
 * Per language, and a phrase is only ever negated by its own language's words: the French "pas"
 * means "only" in Dutch and the German "nicht" means "niece", so one shared set read "pas de
 * sleutels opsturen" - "just send the keys" - as ruled out. A language-neutral phrase (a brand like
 * Western Union) is negated by any of them.
 *
 * @type {Readonly<Record<string, readonly string[]>>}
 */
const NEGATORS = Object.freeze({
  de: ['kein', 'keine', 'keinen', 'keinem', 'keiner', 'keinerlei', 'nicht', 'nie', 'niemals', 'ohne'],
  en: ['no', 'not', 'never', 'without'],
  fr: ['aucun', 'aucune', 'jamais', 'pas', 'sans'],
  it: ['nessun', 'nessuna', 'nessuno', 'mai', 'non', 'senza'],
  es: ['ningun', 'ninguna', 'ninguno', 'nunca', 'sin'],
  pt: ['nenhum', 'nenhuma', 'nao', 'sem'],
  nl: ['geen', 'niet', 'nooit', 'niets', 'zonder'],
  pl: ['nie', 'bez', 'nigdy', 'brak', 'zaden', 'zadna', 'zadne', 'zadnych', 'zadnej'],
});

/**
 * Small words that may stand between a negator and the phrase, per language: "pas de", "never any",
 * "nooit een", and the Dutch "te" of "niet te betalen voor de bezichtiging".
 *
 * @type {Readonly<Record<string, readonly string[]>>}
 */
const NEGATION_FILLERS = Object.freeze({
  de: [],
  en: ['any', 'of', 'a', 'an', 'the'],
  fr: ['de', 'd', 'du', 'des'],
  it: ['di'],
  es: ['de'],
  pt: ['de'],
  nl: ['de', 'een', 'het', 'te'],
  pl: ['ma', 'jest', 'sa', 'trzeba', 'wymagamy', 'pobieramy'],
});

/** The languages phrases are written in. Beside them, `any` holds the ones that read the same in all. */
export const PHRASE_LANGUAGES = Object.freeze(Object.keys(NEGATORS));

/**
 * The negators and fillers a phrase of a language is read with. A language-neutral phrase takes
 * every language's.
 *
 * @param {string} language
 * @returns {{negators: Set<string>, fillers: Set<string>}}
 */
function negationFor(language) {
  const languages = language === 'any' ? PHRASE_LANGUAGES : [language];
  return {
    negators: new Set(languages.flatMap((code) => NEGATORS[code] ?? [])),
    fillers: new Set(languages.flatMap((code) => NEGATION_FILLERS[code] ?? [])),
  };
}

/**
 * Whether the phrase found at `index` is negated by the word in front of it.
 *
 * Only the word right before it counts, or the one before a filler - never further back, and never
 * across punctuation: "pas de problème, paiement avant la visite" is a fraud asking for money, and a
 * wider reach would have read it as ruled out.
 *
 * @param {string} haystack the normalised text
 * @param {number} index where the phrase starts
 * @param {{negators: Set<string>, fillers: Set<string>}} negation The phrase's language's words.
 * @returns {boolean}
 */
function negatedAt(haystack, index, { negators, fillers }) {
  const words = haystack
    .slice(Math.max(0, index - 60), index)
    .split(' ')
    .filter(Boolean);
  let word = words.pop();
  if (word != null && fillers.has(word)) word = words.pop();
  return word != null && negators.has(word);
}

/**
 * One phrase, compiled to something that can be asked of a haystack.
 *
 * A phrase without a `*` stays a substring test, which is what almost all of them are and is faster
 * than any expression. One with a `*` becomes a bounded regex; the literal halves are escaped, so a
 * phrase can never smuggle a pattern in by accident.
 *
 * A phrase that starts with a space only matches where a word starts. That is for the few whose first
 * word is the tail of another ("caution" in "précaution"); every other phrase stays a plain substring,
 * which is what lets "schluessel per post" find "Wohnungsschlüssel per Post". Every occurrence the
 * advert negates (see {@link negatedAt}) is passed over.
 *
 * @param {string} phrase
 * @param {{negators: Set<string>, fillers: Set<string>}} negation The phrase's language's words.
 * @returns {(haystack: string) => boolean}
 */
function compilePhrase(phrase, negation) {
  const wordStart = phrase.startsWith(' ');
  const body = phrase.trim();

  if (!body.includes('*')) {
    const needle = wordStart ? ` ${body}` : body;
    const offset = wordStart ? 1 : 0;
    return (haystack) => {
      for (let at = haystack.indexOf(needle); at >= 0; at = haystack.indexOf(needle, at + 1)) {
        if (!negatedAt(haystack, at + offset, negation)) return true;
      }
      return false;
    };
  }

  const pattern = body
    .split('*')
    .map((part) => part.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join(`(?: \\S+){0,${MAX_WILDCARD_WORDS}} `);
  const expression = new RegExp(`${wordStart ? '(?<=^| )' : ''}${pattern}`, 'g');
  return (haystack) => {
    for (const match of haystack.matchAll(expression)) {
      if (!negatedAt(haystack, match.index, negation)) return true;
    }
    return false;
  };
}

/**
 * Every phrase compiled once, at load, rather than per listing: per signal, per language.
 *
 * The migration runs this over every row in the table, and rebuilding the same handful of
 * expressions for each of them is work nothing asks for.
 *
 * @type {Record<string, Record<string, Array<(haystack: string) => boolean>>>}
 */
const COMPILED_PHRASES = Object.fromEntries(
  Object.entries(SIGNAL_PHRASES).map(([signal, byLanguage]) => [
    signal,
    Object.fromEntries(
      Object.entries(byLanguage).map(([language, phrases]) => {
        const negation = negationFor(language);
        return [language, phrases.map((phrase) => compilePhrase(phrase, negation))];
      }),
    ),
  ]),
);

/**
 * The languages adverts in a country are written in, for the countries Fredy searches. English is
 * read everywhere on top (portals and expat landlords write in it), and the language-neutral brand
 * names always.
 */
const COUNTRY_LANGUAGES = Object.freeze({
  de: ['de'],
  at: ['de'],
  ch: ['de', 'fr', 'it'],
  fr: ['fr'],
  be: ['nl', 'fr'],
  lu: ['fr', 'de'],
  it: ['it'],
  es: ['es'],
  pt: ['pt'],
  nl: ['nl'],
  pl: ['pl'],
});

/**
 * The phrase languages to read a listing in, from the countries its provider serves.
 *
 * Reading a Dutch advert for German or French phrases only adds chances for a word that means
 * something else there to fire. A country this table does not know reads every language, which is
 * what every listing was read in before languages were told apart.
 *
 * @param {string[]|null|undefined} countries ISO 3166-1 alpha-2 codes.
 * @returns {string[]|undefined} The languages, or undefined for "all of them".
 */
export function languagesForCountries(countries) {
  if (!Array.isArray(countries) || countries.length === 0) return undefined;
  const languages = new Set(['any', 'en']);
  for (const country of countries) {
    const spoken = COUNTRY_LANGUAGES[country];
    if (spoken == null) return undefined;
    for (const language of spoken) languages.add(language);
  }
  return [...languages];
}

/**
 * The signals a listing shows, in the order {@link SCAM_SIGNALS} lists them.
 *
 * @param {Object|null|undefined} listing A listing row, or a `ParsedListing`. Read for `title`,
 *   `description`, `price_per_sqm` and `market_median_sqm`.
 * @param {{languages?: string[]}} [options] The phrase languages to read it in (see
 *   {@link languagesForCountries}). Absent, every language is read.
 * @returns {string[]} Signal ids, empty when nothing fired.
 */
export function detectScamSignals(listing, { languages } = {}) {
  if (listing == null) {
    return [];
  }

  // Title and description together: the price bait usually lives in the headline and the story
  // about the keys in the body, and neither half is worth reading on its own.
  // Led by a space, so a phrase that has to start a word can start the title too.
  const haystack = ` ${normalizeText(listing.title)} ${normalizeText(listing.description)}`;
  const found = [];

  for (const signal of SCAM_SIGNALS) {
    const byLanguage = COMPILED_PHRASES[signal];
    if (byLanguage == null) {
      continue;
    }
    const read = languages ?? Object.keys(byLanguage);
    if (read.some((language) => (byLanguage[language] ?? []).some((matches) => matches(haystack)))) {
      found.push(signal);
    }
  }

  // The one signal that is a number rather than a sentence. It needs the market benchmark, so a
  // listing Fredy could not place, or one in an area it has too few listings for, simply does not
  // show it - which is the right answer rather than a missing one, since without neighbours there
  // is nothing to be suspiciously cheap against.
  const percent = deviationPercent(listing.price_per_sqm, listing.market_median_sqm);
  if (percent != null && percent <= PRICE_SUSPICION_PCT) {
    found.push('priceFarBelowMarket');
  }

  return found;
}

/**
 * What the signals add up to.
 *
 * @param {string[]|null|undefined} signals
 * @returns {number}
 */
export function scamScore(signals) {
  if (!Array.isArray(signals)) {
    return 0;
  }
  return signals.reduce((total, signal) => total + (SIGNAL_WEIGHTS[signal] ?? 0), 0);
}

/**
 * Whether a listing is worth warning about, and why.
 *
 * The override is checked first and answers on its own. A user who has looked at the ad and called
 * it a scam is not arguing with the word list, and one who has called it safe has already read
 * whatever the word list found. Neither needs the score recomputing to disagree with them.
 *
 * @param {string[]|null|undefined} signals From {@link detectScamSignals}.
 * @param {('scam'|'safe'|null|undefined)} override What the user said, if anything.
 * @returns {{suspicious: boolean, score: number, signals: string[], source: ('user'|'signals')}}
 */
export function scamVerdict(signals, override = null) {
  const found = Array.isArray(signals) ? signals : [];
  const score = scamScore(found);

  if (override === SCAM_OVERRIDES.SCAM) {
    return { suspicious: true, score, signals: found, source: 'user' };
  }
  if (override === SCAM_OVERRIDES.SAFE) {
    return { suspicious: false, score, signals: found, source: 'user' };
  }
  return { suspicious: score >= SCAM_SCORE_THRESHOLD, score, signals: found, source: 'signals' };
}

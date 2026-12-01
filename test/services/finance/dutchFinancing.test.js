/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { describe, expect, it } from 'vitest';
import { calculateFinancing } from '../../../lib/services/finance/financing.js';
import {
  isProfileComplete,
  priceForMonthlyRate,
  rentThresholds,
  scoreListing,
} from '../../../lib/services/finance/affordability.js';
import { computeFinanceResult } from '../../../lib/services/finance/calculate.js';
import { listingRules, rulesForCountries } from '../../../lib/services/finance/listingRules.js';
import { normalizeProfile } from '../../../lib/services/finance/profile.js';
import { NL_FINANCE_DEFAULTS } from '../../../lib/services/finance/constants.js';
import { DUTCH_RULES, financeContextOf, GERMAN_RULES, rulesFor } from '../../../lib/services/finance/rules/index.js';

/**
 * The Dutch purchase rules, tested through the interface every caller uses: the rules adapter
 * handed to the calculation. Figures are checked against hand-worked amounts, so a changed default
 * in `NL_FINANCE_DEFAULTS` shows up here as the one place to update along with it.
 */
const financing = (overrides = {}) => ({ scenarios: [{ annualRate: 3.8 }], ...overrides });
const dutch = (overrides) => calculateFinancing(financing(overrides), { rules: DUTCH_RULES });

describe('which rules apply', () => {
  it('is Dutch for the Netherlands and German for everything else, including nothing', () => {
    expect(rulesFor('nl')).toBe(DUTCH_RULES);
    expect(rulesFor('fr')).toBe(GERMAN_RULES);
    expect(rulesFor(undefined)).toBe(GERMAN_RULES);
  });

  // The profile is stored as the user sent it, so a prototype key must not resolve to Object.
  it('answers only for its own countries, never for a prototype key', () => {
    for (const key of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      expect(rulesFor(key), key).toBe(GERMAN_RULES);
    }
  });

  // The calculator models what the user picked on the finance page; the country setting, which
  // only widens the map and the address search, has no say in it.
  it('takes the calculator rules from the finance profile, not from the country setting', () => {
    const picked = financeContextOf({ country: 'de', finance_profile: { rulesCountry: 'nl', livingCosts: 1 } });
    expect(picked.rules).toBe(DUTCH_RULES);
    expect(picked.profile).toEqual({ rulesCountry: 'nl', livingCosts: 1 });
    expect(financeContextOf({ country: 'nl', finance_profile: { livingCosts: 1 } }).rules).toBe(GERMAN_RULES);
    expect(financeContextOf({ country: 'nl' }).profile).toBeNull();
    expect(financeContextOf(null).rules).toBe(GERMAN_RULES);
  });

  it('judges a provider with the rules its countries share, and German where they share none', () => {
    expect(rulesForCountries(['nl'])).toBe(DUTCH_RULES);
    expect(rulesForCountries(['de', 'at'])).toBe(GERMAN_RULES);
    expect(rulesForCountries(['nl', 'be'])).toBe(GERMAN_RULES);
    expect(rulesForCountries([])).toBe(GERMAN_RULES);
  });

  it('resolves the shipped Dutch providers to the Dutch rules and everyone else to the German ones', async () => {
    const rules = await listingRules();
    expect(rules.rulesOf({ provider: 'funda' })).toBe(DUTCH_RULES);
    expect(rules.rulesOf({ provider: 'kamernet' })).toBe(DUTCH_RULES);
    expect(rules.rulesOf({ provider: 'immowelt' })).toBe(GERMAN_RULES);
    expect(rules.rulesOf({ provider: 'no-such-provider' })).toBe(GERMAN_RULES);
    expect(rules.providersFor('nl').sort()).toEqual(['funda', 'kamernet', 'pararius']);
  });
});

describe('Dutch kosten koper', () => {
  it('adds 2 % transfer tax, the fixed fees and the NHG fee for a home to live in', () => {
    const costs = DUTCH_RULES.closingCosts(450000, financing());
    expect(costs.country).toBe('nl');
    expect(costs.transferTax).toBe(9000);
    expect(costs.nhgFee).toBeCloseTo(1800);
    expect(costs.total).toBeCloseTo(9000 + 2000 + 750 + 2500 + 0 + 1800);
    expect(costs.items.map((item) => item.key)).toEqual([
      'transferTax',
      'notary',
      'valuation',
      'advice',
      'buyerAgent',
      'nhgFee',
    ]);
  });

  it('charges a starter no transfer tax up to the cap, and the full rate above it', () => {
    const starter = financing({ nl: { starter: true } });
    expect(DUTCH_RULES.closingCosts(NL_FINANCE_DEFAULTS.starterPriceCap, starter).transferTaxPct).toBe(0);
    expect(DUTCH_RULES.closingCosts(NL_FINANCE_DEFAULTS.starterPriceCap + 1, starter).transferTaxPct).toBe(2);
  });

  it('charges the investor rate on a home that is not lived in, starter or not', () => {
    const investor = financing({ nl: { ownerOccupied: false, starter: true } });
    expect(DUTCH_RULES.closingCosts(300000, investor).transferTaxPct).toBe(8);
  });

  it('takes no NHG fee above the limit or when NHG is switched off', () => {
    expect(DUTCH_RULES.closingCosts(NL_FINANCE_DEFAULTS.nhgLimit + 1, financing()).nhgFee).toBe(0);
    expect(DUTCH_RULES.closingCosts(300000, financing({ nl: { nhg: false } })).nhgFee).toBe(0);
  });

  it('uses the user’s own figures over the defaults', () => {
    const own = financing({ nl: { notaryFee: 1500, transferTaxPct: 2.5, buyerAgentFee: 3000 } });
    const costs = DUTCH_RULES.closingCosts(400000, own);
    expect(costs.transferTax).toBe(10000);
    expect(costs.notary).toBe(1500);
    expect(costs.buyerAgent).toBe(3000);
  });

  it('reports the figures in effect, defaults filled in, for a form to show', () => {
    expect(dutch({ purchasePrice: 1 }).settings).toMatchObject({
      ...NL_FINANCE_DEFAULTS,
      starter: false,
      ownerOccupied: true,
      nhg: true,
    });
  });

  it('leaves the German breakdown as it was', () => {
    const costs = GERMAN_RULES.closingCosts(400000, { bundesland: 'NW' });
    expect(costs.country).toBe('de');
    expect(costs.grunderwerbsteuer).toBeCloseTo(26000);
    expect(costs.items.map((item) => item.key)).toEqual(['grunderwerbsteuer', 'notar', 'makler']);
  });
});

describe('the Dutch mortgage', () => {
  it('is an annuity repaid in full over 30 years', () => {
    const result = dutch({ purchasePrice: 450000, equity: 30000 });
    expect(result.primary.payoffMonths).toBe(360);
    expect(result.primary.termYears).toBe(30);
    // 436.050 € at 3.8 % over 30 years, rounded up to the cent.
    expect(result.primary.monthlyPayment).toBeCloseTo(2031.8, 1);
  });

  it('takes the interest deduction off the instalment, less the eigenwoningforfait', () => {
    const result = dutch({ purchasePrice: 450000, equity: 30000 });
    const interest = (result.loanAmount * 0.038) / 12;
    const forfait = (450000 * 0.0035) / 12;
    expect(result.primary.taxBenefit).toBeCloseTo(0.3756 * (interest - forfait), 6);
    expect(result.primary.netMonthlyPayment).toBeCloseTo(result.primary.monthlyPayment - result.primary.taxBenefit, 6);
  });

  it('has no deduction for a home bought to let out', () => {
    expect(dutch({ purchasePrice: 300000, nl: { ownerOccupied: false } }).primary.taxBenefit).toBe(0);
  });

  it('clamps the deduction at zero when the forfait outweighs the interest', () => {
    // A small loan on an expensive home: the forfait on the price exceeds the interest.
    expect(dutch({ purchasePrice: 800000, equity: 780000 }).primary.taxBenefit).toBe(0);
  });

  it('keeps an instalment the user typed in', () => {
    const result = dutch({ purchasePrice: 300000, scenarios: [{ annualRate: 3.8, monthlyPayment: 2000 }] });
    expect(result.primary.monthlyPayment).toBe(2000);
    expect(result.primary.payoffMonths).toBeLessThan(360);
  });

  it('warns when the kosten koper would have to be borrowed', () => {
    expect(dutch({ purchasePrice: 400000, equity: 0 }).exceedsMaxLoanToValue).toBe(true);
    expect(dutch({ purchasePrice: 400000, equity: 20000 }).exceedsMaxLoanToValue).toBe(false);
  });

  it('leaves German results as they were: no deduction, no term, no loan cap', () => {
    const result = calculateFinancing({ purchasePrice: 400000, equity: 80000, bundesland: 'NW' });
    expect(result.country).toBe('de');
    expect(result.primary.taxBenefit).toBe(0);
    expect(result.primary.netMonthlyPayment).toBe(result.primary.monthlyPayment);
    expect(result.primary.termYears).toBeNull();
    expect(result.exceedsMaxLoanToValue).toBe(false);
  });
});

describe('the highest Dutch price a budget carries', () => {
  const cases = [
    ['a home to live in', {}],
    ['a starter', { starter: true }],
    ['a starter without NHG', { starter: true, nhg: false }],
    ['an investor', { ownerOccupied: false }],
  ];

  // The inverse searches the forward calculation, so the two agree by construction; this pins it.
  it.each(cases)('costs at most the budget after the deduction, and more just above, for %s', (_, own) => {
    for (const budget of [900, 1500, 1900, 2600]) {
      const params = financing({ equity: 30000, nl: own });
      const price = priceForMonthlyRate(budget, params, DUTCH_RULES);
      const net = dutch({ ...params, purchasePrice: price }).primary.netMonthlyPayment;
      expect(net, `budget ${budget}`).toBeLessThanOrEqual(budget);
      const above = dutch({ ...params, purchasePrice: price + 500 }).primary.netMonthlyPayment;
      expect(above, `budget ${budget}`).toBeGreaterThan(budget);
    }
  });

  // Above the cap the starter pays 2 % on the whole price, so a budget that just reaches past the
  // cap buys the cap and nothing more.
  it('stops a starter at the cap when the tax above it would break the budget', () => {
    const params = financing({ equity: 30000, nl: { starter: true } });
    const atCap = dutch({ ...params, purchasePrice: NL_FINANCE_DEFAULTS.starterPriceCap });
    const budget = atCap.primary.netMonthlyPayment + 20;
    expect(priceForMonthlyRate(budget, params, DUTCH_RULES)).toBe(NL_FINANCE_DEFAULTS.starterPriceCap);
  });

  it('agrees with the forward calculation where the deduction is clamped', () => {
    const params = financing({ equity: 700000 });
    const price = priceForMonthlyRate(300, params, DUTCH_RULES);
    expect(dutch({ ...params, purchasePrice: price }).primary.netMonthlyPayment).toBeLessThanOrEqual(300);
    expect(dutch({ ...params, purchasePrice: price + 500 }).primary.netMonthlyPayment).toBeGreaterThan(300);
  });

  it('prices on the 30-year annuity even when an instalment is typed in, as that is the same at every price', () => {
    const typed = financing({ equity: 30000, scenarios: [{ annualRate: 3.8, monthlyPayment: 5000 }] });
    expect(priceForMonthlyRate(1500, typed, DUTCH_RULES)).toBeCloseTo(
      priceForMonthlyRate(1500, financing({ equity: 30000 }), DUTCH_RULES),
      2,
    );
  });
});

describe('a Dutch profile', () => {
  const household = {
    personA: { enabled: true, age: 32, primaryIncome: 5500 },
    livingCosts: 1800,
    financing: { purchasePrice: 450000, equity: 30000, scenarios: [{ annualRate: 3.8 }] },
  };

  it('is judged on what is paid after the deduction', () => {
    const result = computeFinanceResult(household, DUTCH_RULES);
    expect(result.financing.country).toBe('nl');
    // 1562 € net against a 1925 € ceiling (35 % of 5500): affordable. The gross instalment of 2032 €
    // would have read as unaffordable.
    expect(result.verdict).toBe('affordable');
    expect(result.rateShareOfNetIncome).toBeCloseTo(result.financing.primary.netMonthlyPayment / 5500, 6);
  });

  it('is complete without a Bundesland, which only the German transfer tax needs', () => {
    const profile = { ...household, financing: { ...household.financing, bundesland: null } };
    expect(isProfileComplete(profile, DUTCH_RULES)).toBe(true);
    expect(isProfileComplete(profile, GERMAN_RULES)).toBe(false);
  });

  it('scores a listing on its net cost', () => {
    const scored = scoreListing({ price: 450000 }, normalizeProfile(household), undefined, DUTCH_RULES);
    expect(scored.netMonthlyPayment).toBeLessThan(scored.monthlyPayment);
    expect(scored.verdict).toBe('affordable');
  });

  it('keeps a rent surcharge of its own, apart from the German Nebenkosten', () => {
    const profile = normalizeProfile({ ...household, renting: { nebenkostenPct: 30 } });
    // 15 % on a Dutch rent by default, the user's 30 % on a German one: the Dutch ceiling is higher.
    expect(rentThresholds(profile, DUTCH_RULES).affordableMaxRent).toBeGreaterThan(
      rentThresholds(profile, GERMAN_RULES).affordableMaxRent,
    );
    expect(DUTCH_RULES.rentSurchargeField).toBe('nlSurchargePct');
    expect(GERMAN_RULES.rentSurchargeField).toBe('nebenkostenPct');
  });
});

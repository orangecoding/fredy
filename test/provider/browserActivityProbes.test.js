/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { describe, expect, it } from 'vitest';
import { config as funda } from '../../lib/provider/funda.js';
import { config as immobilienDe } from '../../lib/provider/immobilienDe.js';
import { config as mcMakler } from '../../lib/provider/mcMakler.js';
import { config as neubauKompass } from '../../lib/provider/neubauKompass.js';
import { config as schwarzesbrett } from '../../lib/provider/schwarzesbrett.js';
import { PROBE_RATE_LIMITED } from '../../lib/services/listings/activeProbeBackoff.js';

/**
 * Probe a link in a browser whose page answers as described.
 *
 * @param {import('../../lib/types/providerConfig.js').ProviderConfig} config
 * @param {string} link
 * @param {{status?: number, finalUrl?: string, title?: string, html?: string}} [answer]
 * @returns {Promise<number>}
 */
function probe(config, link, { status = 200, finalUrl = link, title = 'Wohnung', html = '' } = {}) {
  const page = {
    goto: async () => ({ status: () => status }),
    url: () => finalUrl,
    title: async () => title,
    content: async () => html,
    close: async () => {},
  };
  return config.browserActivityProbe(link, { newPage: async () => page });
}

/** Titles, notices and redirect targets as the portals answered them on 2026-12-22. */
describe('browserActivityProbe()', () => {
  it('funda: a sold or rented home keeps its page, only the title changes', async () => {
    const link = 'https://www.funda.nl/detail/huur/groningen/appartement-molukkenstraat-183/44430503/';
    const titled = (title) => probe(funda, link, { title });

    expect(await titled('Appartement verhuurd: Molukkenstraat 183 9715 NT Groningen | Funda')).toBe(0);
    expect(await titled('Appartement verkocht: Postjeskade 49-3 1058 DG Amsterdam | Funda')).toBe(0);
    // "Verhuurd onder voorbehoud" is still titled as on offer.
    expect(await titled('Appartement te huur: Erich Salomonstraat 446 1087 JA Amsterdam | Funda')).toBe(1);
    expect(await titled('Je bent bijna op de pagina die je zoekt [funda]')).toBe(PROBE_RATE_LIMITED);
  });

  it('immobilienDe: a deleted ad answers 404 or redirects to a search', async () => {
    const link = 'https://www.immobilien.de/expose/9805502';

    expect(await probe(immobilienDe, link)).toBe(1);
    expect(await probe(immobilienDe, link, { status: 404 })).toBe(0);
    const search = 'https://www.immobilien.de/mieten/wohnung/duesseldorf/?entfernt=1';
    expect(await probe(immobilienDe, link, { finalUrl: search })).toBe(0);
    expect(await probe(immobilienDe, link, { status: 403, title: 'Attention Required! | Cloudflare' })).toBe(-1);
  });

  it('neubauKompass: a project may be renamed, its id stays', async () => {
    const link = 'https://www.neubaukompass.de/neubau/wohnen-am-grafenberger-wald-duesseldorf/145313.html';
    const renamed = 'https://www.neubaukompass.de/neubau/wohnen-am-grafenberger-wald-duesseldorf-rath/145313.html';

    expect(await probe(neubauKompass, link)).toBe(1);
    expect(await probe(neubauKompass, link, { finalUrl: renamed })).toBe(1);
    expect(await probe(neubauKompass, link, { status: 410 })).toBe(0);
  });

  it('mcMakler: an archived ad still answers 200', async () => {
    const link = 'https://www.mcmakler.de/immobilien/expose/1071270';
    // Every page carries this one, in the script of its error view.
    const script = '"children":"Diese Immobilie ist nicht mehr verfügbar."';

    expect(await probe(mcMakler, link, { html: script })).toBe(1);
    expect(await probe(mcMakler, link, { html: `${script}<p>Die Immobilie wurde archiviert</p>` })).toBe(0);
    expect(await probe(mcMakler, link, { html: script, title: 'Immobilie — McMakler' })).toBe(0);
  });

  it('schwarzesbrett: a withdrawn ad answers 200 with a notice', async () => {
    const link = 'https://schwarzesbrett.bremen.de/show/19726';

    expect(await probe(schwarzesbrett, link, { title: '2,5 Zi Whg Neustadt - Schwarzes Brett auf bremen.de' })).toBe(1);
    expect(
      await probe(schwarzesbrett, link, { title: 'Inserat nicht verfügbar - Schwarzes Brett auf bremen.de' }),
    ).toBe(0);
    expect(await probe(schwarzesbrett, link, { status: 404 })).toBe(0);
  });
});

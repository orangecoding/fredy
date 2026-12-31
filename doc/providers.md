# 🌐 Providers & Scraping

A **provider** is a real-estate platform. When you create a job, you paste the search URL from the
platform into Fredy.

> [!IMPORTANT]
> Always make sure the search results are sorted by **date**, so Fredy picks up the newest listings
> first.

## The 38 built-in providers

**🇩🇪 Germany**

|                 |                     |                        |
| --------------- | ------------------- | ---------------------- |
| 1a Immobilien   | Immo Südwest Presse | Neubau Kompass         |
| Deutsche Wohnen | Immobilien.de       | OhneMakler             |
| Engel & Völkers | Immoscout           | Regionalimmobilien24   |
| IMAXX           | Immowelt            | Schwarzes Brett Bremen |
| InBerlinWohnen  | Kleinanzeigen       | Sparkasse Immobilien   |
| KENSINGTON      | Wg gesucht          | Versteigerungspool     |
| McMakler        |                     | ZVG-Portal             |

**🇩🇪 Germany · 🇦🇹 Austria · 🇨🇭 Switzerland** · BETTERHOMES
**🇦🇹 Austria** · willhaben · Immoscout Österreich
**🇨🇭 Switzerland** · Flatfox
**🇪🇸 Spain · 🇮🇹 Italy · 🇵🇹 Portugal** · idealista
**🇮🇹 Italy** · Subito · Tecnocasa · Tecnorete · Casa.it
**🇫🇷 France** · leboncoin · SeLoger · Bien'ici
**🇵🇱 Poland** · Otodom · Gratka · Domiporta
**🇳🇱 Netherlands** · Funda · Pararius · Kamernet

If you run a portal Fredy does not cover yet, contributions are very welcome, see
[CONTRIBUTING.md](../CONTRIBUTING.md).

## Immoscout

Immoscout has implemented advanced bot detection. To work around this, Fredy uses a reverse
engineered version of their mobile API, see the
[Immoscout reverse engineering documentation](../reverse-engineered-immoscout.md).

Paste the search URL from your browser as usual. Beside flats and houses this covers plots, garages,
WG rooms, short term lets, assisted living and foreclosures, region, radius and drawn-shape
searches, and the "pretty" URLs the website generates when a search carries a single filter
(`haus-mit-garage-kaufen`, `3-zimmer-wohnung-mieten`, `wohnung-bis-800-euro-warm`, ...). Commercial
searches (offices, shops, gastronomy) are not supported.

Worth knowing:

- A filter that Immoscout's own API does not offer for the type you are searching (a pets filter on
  a house purchase, say) is **dropped** and logged, because sending it makes their API reject the
  whole search.
- A filter Fredy has no translation for yet is dropped as well, and says so in the log:
  `no translator for query parameter "..." ... please report the search URL`. Your search then runs
  **wider** than you set it, so if results look too broad, check the log first.
- If a search URL cannot be mapped at all, the job fails with `Real estate type not found: <path>`.
  Please open an issue with the URL, it is a one line fix.

## Immoscout Österreich

`immobilienscout24.at` is a separate provider (`immoscoutAt`), not a country setting on the German
one. The two websites share nothing you can see: Austria has its own URL scheme
(`/regional/<bundesland>/<gemeinde>/<slug>`), its own filter parameters and its own listing ids.
What they do share is the index behind them, so Fredy reads Austria through the same reverse
engineered mobile API and both providers are thin descriptors over one client.

Paste the search URL from `immobilienscout24.at` as usual. Flats, houses and plots are covered, with
the site's filters for price, living space and room count, whether they sit in the path
(`wohnung-bis-1100-euro-mieten`) or in the query string (`?primaryPriceTo=1100`). Paging and sorting
in the path (`/seite-3`, `/aktualitaet`) are ignored rather than refused - Fredy walks and sorts on
its own.

Three limits, all of them the API's rather than Fredy's:

- **Districts are widened.** The Austrian part of the index files areas by Bundesland and Gemeinde
  and no deeper, so a Viennese district URL searches all of Vienna and says so in the log. Narrow
  the job down with a map area filter if that is too wide.
- **Renting and buying cannot be searched at once.** The API answers a request for both with the
  first of the two and reports nothing about it, so the site's plural pages (`wohnungen`,
  `einfamilienhaeuser`, `3-zimmer-wohnungen`, ...) are refused with the single-deal alternative
  named in the message. `immobilien`, which spans four types, does work.
- **Commercial searches are not supported**, the same as on the German site.

Listings link to `immobilienscout24.de/expose/<id>`. That is not a mistake: an Austrian advert is
served by the German index under a German id, and the API states that page as the advert's own
share link.

**Switzerland is not covered by this provider.** `immoscout24.ch` belongs to a different company and
runs a different platform, with no listings in this index at all. Switzerland is served by Flatfox
and BETTERHOMES.

## idealista

Uses the mobile APIs for idealista.com, idealista.it and idealista.pt, and the search URL determines
the country. `/multi/` URLs are supported, unrelated domains are rejected. Searches with filters or
categories the APIs do not offer fall back to Fredy's browser, which DataDome can block. See the
[provider documentation](../reverse-engineered-idealista.md) for supported endpoints and filters.

## Tecnocasa & Tecnorete

The two agency networks of the Tecnocasa group, listing different adverts. Both sites ignore the
requested sort order, so Fredy reads each search to the end, up to forty pages.

## Casa.it

Uses its mobile API and geography service to translate search URLs. Searches that cannot be
translated into API requests use the job's browser; the fallback reads up to twenty pages and stops
when a page provides no valid results. See the
[provider documentation](../reverse-engineered-casa.md) for supported endpoints and filters.

## ZVG-Portal

The German justice portal (`zvg-portal.de`) that announces forced-sale auctions (Zwangsversteigerungen). Houses and plots
come up here that the commercial portals never list. The portal has no GET search - a search is a form POST - so the url
you paste only _describes_ the search and Fredy sends the form itself:

```
https://www.zvg-portal.de/index.php?button=Suchen&land_abk=sh&obj_arr=3,15,16&plz_prefix=22,25
```

- `land_abk` - state code, required, lowercase (`sh`, `hh`, `ni`, `nw`, ...). A wrong one makes the portal answer a bare `error`.
- `obj_arr` - comma separated object types, as the portal numbers them: 1 Reihenhaus, 2 Doppelhaushälfte, 3 Einfamilienhaus,
  15 Baugrundstück, 16 unbebautes Grundstück. Leave it out and every type of the state comes back, flats and garages included.
- `plz_prefix` - not a form field: keeps only auctions whose address has a postcode starting with one of these (`22,25`), for a
  region inside a state.
- Any other field of the portal's search form (`plz`, `ort`, `str`, `vtermin`, ...) is sent unchanged. The portal ignores a value in
  the wrong format, for example a date must be ISO (`2027-03-01`).

The price is the court's Verkehrswert (appraised value), not an asking price; a bid can end above or below it. The court enters 1 EUR
while it has not set one, which Fredy leaves empty. The portal's own detail page only answers a request that comes from the portal
itself, so the link of a listing opens the search page (find the auction by its Aktenzeichen, which is in the description) and Fredy
reads the detail page for the court's description, the living area and the place of the auction.

## Versteigerungspool

Forced-sale auctions (Zwangsversteigerungen) from `versteigerungspool.de` and its 14 German regional state portals
(`zvg-bw.de`, `zvbayern.de`, `zvbln.de`, `zvg-sh.de`, `zvhe.de`, `zvhh.de`, `zvmvp.de`, `zvnds.de`, `zvnrw-info.de`,
`zvrlp.de`, `zvsaar.de`, `zvsachsen.de`, `zv-sa.de`, `zvthueringen.de`). Both court listing pages and search pages work:

```
https://zvg-bw.de/amtsgerichte/freiburg.4387/zwangsversteigerungen
https://versteigerungspool.de/suche/zwangsversteigerungen.0/Freiburg?price=850000
```

All 15 sites serve the same Inertia.js application over plain HTTP, so no browser is started. Results keep the host from your
search URL (a `zvg-bw.de` search links back to `zvg-bw.de`). Search pages (`/suche/...`) are ordered newest first and page via
`?page=N`; `price` sets the upper Verkehrswert limit. Court pages (`/amtsgerichte/...`) are ordered by auction date (`Termin`)
rather than publication date, so Fredy walks all pages of a court automatically (up to 10 pages per run). The price is the court's Verkehrswert (appraised value), not an asking price; a 1 EUR placeholder is ignored, and
cancelled auctions are skipped. Detail enrichment reads living space (`Wohnfläche`, falling back to `Grundstücksfläche`),
construction year, energy class, coordinates, photo gallery and full court description. Adding an auction by URL and activity
checks (404/410 or `cancelled: true`) are supported; price tracking is not declared, and each auction is keyed by its platform
id so a corrected Verkehrswert or rescheduled date does not announce it again.

## KENSINGTON

The search of KENSINGTON Finest Properties at `kensington-international.com`. Paste the search URL
from the site as usual (`/de/en/property-search?...` or the German `/de/de/suche?...`): every filter
it carries (place and radius, buy or rent, object type, area, price) is passed on untouched. Fredy
replaces the sort with "Newest first" (`sortField=verwaltung.techn.standVom&sortOrder=desc`) and
reads further result pages through `page=N`.

Only the German site is supported. The same host serves the other country sites (`/ch/`, `/uk/`,
`/es/`, `/ae/`), but they show their prices in their own currency, which Fredy would store as euro,
so a search URL that does not start with `kensington-international.com/de/` makes the job fail with
an error saying so.

The site sits behind Cloudflare, so the search, the exposé and the check whether a listing is still
online all run in Fredy's browser. A search card carries no text, so the description, the postcode
and the construction year come from the exposé's schema.org data when provider details are enabled.
The card's location is the one the site publishes, postcode and town; the street is never shown.

## BETTERHOMES

One brokerage on three domains - `betterhomes.de`, `betterhomes.at` and `betterhomes.ch` - and a
search url from any of them works. Its results page fills itself from a JSON endpoint, which is
what Fredy asks as well, so this provider needs no browser and costs one request per run.

Paste the search url as usual: every filter it carries is passed on untouched, so anything the
portal offers works whether or not Fredy has heard of it. The exact street is never published on a
BETTERHOMES advert, so a listing is located by its postcode and district. The coordinates the
portal itself shows are its town's centre, so they are only used for an advert without any address.

A rent is stored as the Nettomiete, like every other provider's, because the affordability check
adds the Nebenkosten itself; the Bruttomiete is only the fallback for an advert that states no net
figure.

## leboncoin

France's largest classifieds site, and the one with the most property adverts in the country -
private landlords above all. Paste the address of a search from `leboncoin.fr`, which reads
`https://www.leboncoin.fr/recherche?category=10&locations=...`. Every filter the site offers is
passed on: Fredy translates the url into the request the site's own search page sends, following
the site's own rules, so a filter Fredy has never heard of still reaches leboncoin. Towns with or
without a postcode, departments, regions and a radius around a place are covered, and the other kinds
of place the site writes into its urls (districts, map sections, drawn shapes) are passed on the way
it writes them.

leboncoin sits behind DataDome, and its result pages answer a browser that navigates to them with a
captcha. Fredy therefore opens leboncoin's home page once per run and asks the search endpoint from
inside it, the way the site does; that one navigation is all the browser costs. If a run still ends
with `We have been detected as a bot`, see the proxy section below. A French residential IP suits
leboncoin and SeLoger best; keep in mind that the proxy setting is shared by every browser-based
provider.

Two things leboncoin does not get: detail enrichment, because the search already answers with the
full description, and **price tracking**, because the only place the current price could be read is
the advert page, which is behind the same wall.

## SeLoger

SeLoger runs on the same platform as Immowelt - both belong to the AVIV group - so it is read the
same way: Fredy opens the result page in a browser session and reads the 30 listings it carries,
and asks the search endpoint behind it only when the page carries none it can read. Paste the
address of a result page, which reads
`https://www.seloger.com/classified-search?distributionTypes=...&locations=AD08FR...`. SeLoger's
landing pages (`/recherche/location/appartement/...`), which spell their search in the path, are
refused with a message saying so: run the search from SeLoger's search form instead.

A filter Fredy cannot translate stops the job and names itself, rather than being dropped and
widening your search, exactly as on Immowelt; the campaign tags a link picks up from an alert mail or
an ad click (`xtor`, `at_medium`, `gclid`, ...) are ignored. SeLoger's results include the adverts of
Belles Demeures, its luxury sister portal, and those link to `bellesdemeures.com`; their full
description is not fetched and their price is not tracked, since that site is not SeLoger's.

Whether a stored advert is still online, and what it costs today, is asked the same way the search
is: from inside a browser session, since SeLoger - like Immowelt - answers any plain request with the
DataDome wall, whether the advert is still there or not. The alive-checker and the price tracker
start one browser per run for it, and only when a SeLoger or Immowelt listing is due.

**Rents are stored the way the card states them.** SeLoger quotes each rent either _charges
comprises_ ("cc") or _hors charges_ ("hc"), advert by advert, and its result cards give no charges
figure to take a "cc" rent down to the one without them. So a SeLoger rent is sometimes with the
charges and sometimes without, while leboncoin and Bien'ici store it without them wherever the
advert states them. Fredy records which one each stored rent is, and compares rents on the basis
both sides share when it looks for the same flat on two portals. The affordability verdict accounts
for it too: a "cc" rent is already what you pay each month, so it is measured against your warm-rent
ceiling with no Nebenkosten added on top, while an "hc" rent gets the surcharge as before.

## Bien'ici

The portal France's agency networks founded together. Its result page is filled from a public JSON
endpoint, which is what Fredy asks as well, so this provider needs **no browser** and costs one
request per run, plus one place lookup per place in the url once a day. Paste the address of a search from `bienici.com`, which reads
`https://www.bienici.com/recherche/location/paris-75000/appartement?...`. Several places, several
property types and room counts work, and so does every filter the site writes into the query string;
one Fredy does not know stops the job and names itself instead of widening your search.

Rents are stored without charges: Bien'ici quotes them _charges comprises_ and states the charges
next to them, so Fredy subtracts them, or takes the advertiser's own figure where one is given. On a
rent-controlled advert that figure is the capped base rent, and the _complément de loyer_ on top of
it is added back, since the tenant pays it every month like the rest.

Not supported: an area drawn on the map, a circle and a travel-time area. Bien'ici keeps those on its
own servers and the url carries nothing but an id, so the job stops and says so - search the town
and narrow it down with Fredy's own map area filter instead. A place Bien'ici no longer knows stops
the job too, rather than being searched as whatever its place lookup guesses instead.

## Otodom

Buy and rent searches anywhere in Poland (flats, houses, rooms, plots, commercial), for example:

```
https://www.otodom.pl/pl/wyniki/sprzedaz/dom/malopolskie/krakow/krakow/krakow?ownerTypeSingleSelect=ALL
https://www.otodom.pl/pl/wyniki/wynajem/mieszkanie/malopolskie/krakow/krakow/krakow
```

Fredy reads the page's embedded JSON over plain HTTP, newest first.

Prices stay in PLN; adverts in other currencies and development groups without a single price are
skipped. Rental adverts also record monthly administrative charges (`czynsz`) separately. Detail
enrichment, adding a single advert by URL, activity checks and price tracking all run without a
browser.

Otodom sits behind CloudFront: a blocked request fails the job rather than looking like an empty
search. EUR financing does not score PLN listings; see [Currencies](#currencies).

## Gratka

Polish house-sale and apartment-rental searches, for example:

```
https://gratka.pl/nieruchomosci/domy/krakow
https://gratka.pl/nieruchomosci/mieszkania/krakow/wynajem
```

Fredy reads the search page's embedded Nuxt data through a plain HTTP request. Every filter stays in
the URL; sorting is set to newest first. Like Otodom, each run reads at most five pages, so this
watches recent adverts rather than importing every result of a broad search. Gratka sorts by the
day an advert was added, and an imported advert can carry an earlier day than the ones around it,
so keep a search narrow enough that a few days of adverts fit in five pages.

Amounts stay in PLN, and an advert priced in another currency is skipped. Development groups without
a single asking price are skipped; a single unit of a development is kept. An advert is recognised by
its Gratka id, so a new asking price does not announce it again. Plots, commercial property and
other categories are refused until their payloads have test coverage.

Morizon is not a separate provider: it belongs to the same group and shows the same adverts from the
same database, so watching both would report every advert twice.

## Domiporta

Polish flat and house searches are supported, for sale and for rent, for example:

```
https://www.domiporta.pl/dom/sprzedam/malopolskie/krakow
https://www.domiporta.pl/mieszkanie/wynajme/malopolskie/krakow?Price.To=4000
```

Fredy reads the adverts from the search page's schema.org data through a direct HTTPS request. Every
filter stays in the URL; sorting is set to "Od najnowszych" (`SortingOrderDirection=InsertionDateDescending`),
newest on the portal first. The portal's unlabelled default order is not by date. Each run reads at
most five pages. Adverts beyond that limit are not fetched; narrow the search if important results
fall outside the pages Fredy reads.

Prices are stored in PLN. An advert explicitly priced in another currency is skipped. A price change
does not announce the advert again because Fredy keys it by its Domiporta id. Domiporta appends a
place to many headlines, so the provider moves that place into the address when it can identify it.
A flat in a new development (`/nowe/ogloszenie/...`) is kept like any other advert. Searches for
plots, commercial property or whole developments are not supported. Detail enrichment, adding an
advert by URL, activity checks and price tracking are not supported either.

## Funda

Dutch homes for sale and for rent. Run the search on funda.nl and copy the result page's address,
for example:

```
https://www.funda.nl/zoeken/huur?selected_area=["amsterdam"]&price="1000-2000"
https://www.funda.nl/zoeken/koop?selected_area=["utrecht"]
```

Funda answers a plain request with a challenge page, so Fredy reads the search in its stealth
browser. The listings come from the data the result page embeds for its own cards (`__NUXT_DATA__`),
not from the markup. Every filter stays in the URL, and sorting is set to newest first
(`sort=publish_date_sort_order_desc`). A page holds 15 adverts. The job's page setting decides how
many are read (`search_result=N`).

The price is the monthly rent or the asking price ("k.k."). For a new-build project it is the lowest
price in its range. Floor area, rooms, energy label, publication date and the photo gallery come
with every advert. Whether an advert is still online is checked in the browser. Funda answers a
removed advert with a 404.

The card only carries a one-line promo text. With detail enrichment on, Fredy opens each new advert
in the browser and replaces it with the full description, read from the data the advert's page
embeds (`__NUXT_DATA__`). The blacklist and the scam check then see the whole text. Fredy waits one
to two seconds between two advert pages. Adding an advert by URL and price tracking are not
supported. A price change does not announce the advert again because Fredy keys it by its Funda id.

## Pararius

Dutch rentals, on pararius.nl and on its English copy pararius.com, for example:

```
https://www.pararius.nl/huurwoningen/amsterdam/1000-2000
https://www.pararius.com/apartments/rotterdam
```

Pararius refuses plain requests (403), so the search runs in Fredy's stealth browser. Filters live
in the path, and Fredy keeps them as they are. Pararius sorts newest first by default, and Fredy
relies on that. Don't paste a search sorted another way. A page holds 30 adverts plus at most one
featured ("Uitgelicht") advert. Page N is the `/page-N` path segment.

Each advert carries its rent, living space, rooms, postcode and photo. The neighbourhood in brackets
is dropped from the address so the geocoder finds it. Activity checks run in the browser. Pararius
redirects a removed advert to the city's search page, and Fredy reads that as gone.

The card has no advert text. With detail enrichment on, Fredy opens each new advert in the browser
and takes the full description from its "Beschrijving" block (or, failing that, from the advert's
JSON-LD), plus the energy label. The blacklist and the scam check then see the whole text. Fredy
waits one to two seconds between two advert pages. Adding an advert by URL and price tracking are
not supported. A rent change does not announce the advert again because Fredy keys it by its
Pararius id.

## Kamernet

Dutch rooms, studios, flats and anti-squat housing to rent, for example:

```
https://kamernet.nl/huren/kamer-amsterdam
https://kamernet.nl/huren/huurwoningen-utrecht?radius=5
```

Kamernet answers plain requests, so no browser is started for it. Fredy reads the search result its
page embeds (`__NEXT_DATA__`) and sorts newest first (`sort=1`). A page holds 17 adverts. Page N is
`pageNo=N`. The promoted "top ads" Kamernet shows above the result are left out.

The price is the total monthly rent. Whether gas, water and electricity are included is stored with
the listing. A room or studio counts as one room. The card gives no room count for a flat, so that
stays empty. Kamernet's rent ceiling (`maxRent`) is a bracket code, not an amount, so Fredy reads no
price range from a Kamernet URL. Activity checks use a plain request, and Kamernet answers a removed
advert with a 404. A rent change does not announce the advert again because Fredy keys it by its
Kamernet id. Adding an advert by URL and price tracking are not supported.

## Countries and the map

**Every provider declares the countries it covers**, and the job form puts the matching flag in
front of its name so a mixed list can be read at a glance. The declaration is one line on the
provider's `metaInformation`:

```javascript
export const metaInformation = {
  name: 'your provider name',
  baseUrl: 'https://www.yourprovider.fr/',
  id: 'yourprovider',
  countries: ['fr'],
};
```

Addresses are then geocoded in those countries, and the map opens on them so you can draw a search
area there. A provider spanning several is fine: `countries: ['de', 'at', 'ch']`.

## Currencies

Providers declare `metaInformation.currency`, with `EUR` as the default. Flatfox uses `CHF`;
BETTERHOMES prices in EUR and lists its Swiss site under `currencyByHost`. Each listing stores its
currency when it is found. Prices stay in their original currency throughout listing views,
notifications, price history and MCP. Fredy does not convert between currencies.

A dashboard covering several currencies hides its monetary medians, and price ranges need a
selection with one currency. A job can only be saved with a price ceiling if its sources share a
currency. An older job that mixes them keeps filtering with its ceiling until it is next edited,
and then needs the ceiling cleared to save. The finance calculator retains its EUR and German
purchase-cost assumptions: it does not score non-EUR listings.

## 🛡️ Bot detection & proxies

Most browser-based providers (kleinanzeigen, wg-gesucht, ohnemakler, ...) are scraped through a
hardened headless browser. It makes the **browser fingerprint** indistinguishable from a real
Chrome, which is enough when you run Fredy on a normal home connection.

That browser is the open build of [Clearcote](https://github.com/clearcotelabs/clearcote-browser),
on Linux (x64 and arm64, so both Docker images and a Raspberry Pi), Windows and Apple Silicon Macs.
It needs no account or key, and the binary downloads by itself on the first start (the Docker image
ships it). Clearcote has no build for Intel Macs, so Fredy does not start there outside Docker: run
the Docker image instead.

On Linux arm64 the browser presents the machine as it is, without a disguise. Clearcote's Linux
disguise is an x86 machine, and the ARM CPU gives that away to portals behind DataDome (immowelt,
SeLoger), which then block it ([#552](https://github.com/orangecoding/fredy/issues/552)). Without a
disguise every run of an arm64 installation looks like the same device, where amd64 presents a new
one on every launch.

On a **server / VPS the requests usually originate from a datacenter IP**, and providers behind
anti-bot systems (e.g. AWS CloudFront/WAF) block those based on **IP reputation alone**, no matter
how perfect the fingerprint is. The typical symptom: it works locally but you get
`We have been detected as a bot :-/` on the server.

### The fix: a residential proxy

A **residential proxy** routes Fredy's browser through the internet connection of a real household,
so the provider sees a "normal user" IP instead of a datacenter. For German portals, use a **German
(DE) residential** (or mobile/4G) proxy. Plain VPNs and **datacenter proxies do not help** here,
they share the same bad reputation as your server.

**Configure it** under **Administration → Execution → Proxy URL**. Supported formats:

```
http://user:pass@host:port
socks5://user:pass@host:port
```

Leave the field empty to disable. The proxy applies to all headless-browser providers and takes
effect on the next job run (no restart needed). Immoscout uses a separate mobile API and is not
affected.

### Where to get one

Residential proxies are a paid service (usually billed per GB, Fredy's traffic is small). Well-known
providers offering German residential IPs:

| Provider                                           | Notes                                                  |
| -------------------------------------------------- | ------------------------------------------------------ |
| [IPRoyal](https://iproyal.com)                     | Pay-as-you-go, no monthly minimum, good for low volume |
| [Webshare](https://www.webshare.io)                | Cheap entry tier, has a small free plan to test with   |
| [Decodo (formerly Smartproxy)](https://decodo.com) | Easy setup, country/city targeting                     |
| [SOAX](https://soax.com)                           | Residential + mobile, fine-grained geo-targeting       |
| [Bright Data](https://brightdata.com)              | Largest pool, most features, higher complexity/price   |
| [Oxylabs](https://oxylabs.io)                      | Enterprise-grade, larger plans                         |

This is not an endorsement, pick whatever fits your budget. For low-volume use like Fredy, a
pay-as-you-go plan (e.g. IPRoyal) or a cheap entry tier (e.g. Webshare) is usually plenty. Select
**Germany** as the proxy location and keep the search interval reasonable, the higher the interval,
the less you look like a bot.

### Remote browser (CDP)

If you want to offload the browser to another machine, you can point Fredy at an external CDP
browser such as Clearcote on an amd64 host under Administration → Execution →
Remote browser URL (CDP). Supported formats:

```
http://browser-host:9222
ws://browser-host:9222/devtools/browser/...
```

Do not put `user:pass@` in `http(s)://` URLs (`fetch()` rejects credentials in URLs); pass a token
as a query parameter or use `ws(s)://`. The setting takes effect on the next run (no restart
needed). If the remote browser is unreachable or times out, Fredy logs a redacted warning and falls
back to local Clearcote. Authenticated SOCKS5 proxies do not work on the remote path (use an HTTP
proxy or a SOCKS5 proxy without credentials).

Local Clearcote starts a fresh browser with `de-DE` locale and `Europe/Berlin` timezone on every
launch, and except on Linux arm64 with a random fingerprint seed. On the remote CDP path Fredy connects to an already
running browser and opens an isolated `BrowserContext` per run. Each context keeps its own cookies
and site storage, while the fingerprint and process settings come from the remote browser itself, so
all jobs, the alive checker and the price tracker look like one device to DataDome. Start the remote
browser with `de-DE` and `Europe/Berlin`, and expect one fingerprint across runs.

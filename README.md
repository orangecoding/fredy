<p align="center">

<a href="https://fredy.living/">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://github.com/orangecoding/fredy/blob/master/doc/logo_white.png" width="400">
  <source media="(prefers-color-scheme: light)" srcset="https://github.com/orangecoding/fredy/blob/master/doc/logo.png" width="400">
  <img alt="Fredy" src="https://github.com/orangecoding/fredy/blob/master/doc/logo.png">
</picture>
</a>
</p>

<p align="center">
  <a href="https://fredy.living/" target="_blank">Website</a>&nbsp;&nbsp;|&nbsp;&nbsp;
  <a href="https://demo.fredy.living/" target="_blank">Demo</a>&nbsp;&nbsp;|&nbsp;&nbsp;
  <a href="#-quick-start">Quick Start</a>&nbsp;&nbsp;|&nbsp;&nbsp;
  <a href="#-going-deeper">Docs</a>
</p>

<p align="center">
  <img src="https://github.com/orangecoding/fredy/actions/workflows/test.yml/badge.svg" alt="Tests" />
  <img src="https://github.com/orangecoding/fredy/actions/workflows/docker.yml/badge.svg" alt="Docker" />
  <img src="https://github.com/orangecoding/fredy/actions/workflows/check_source.yml/badge.svg" alt="Source" />
  <img src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fghcr-badge.elias.eu.org%2Fapi%2Forangecoding%2Ffredy%2Ffredy&query=%24.downloadCount&label=Docker%20Pulls" alt="Docker Pulls" />
</p>

# Fredy 🏡 - Your Self-Hosted Real Estate Finder for Europe

**Fredy** watches **37 real estate portals** across 🇩🇪 🇦🇹 🇨🇭 🇪🇸 🇮🇹 🇵🇹 🇫🇷 🇵🇱 🇳🇱 for you (e.g. Immoscout,
Kleinanzeigen etc), drops duplicates across platforms, and notifies you via **Slack, Telegram,
Email, ntfy, Discord and more** the moment a new listing appears. Searches are managed from a Web
UI, and you never see the same listing twice.

On top of the listing itself, Fredy answers the three questions a portal will not:

- **What would this cost me?** Enter your income, living costs and savings once, and every listing is
  measured against them, for renting and for buying. → [Financing](doc/financing.md)
- **How long would I actually travel?** Not straight-line distance, but the real journey from your
  own address by public transport, car, bike or on foot. → [Travel time](doc/travel-time.md)
- **Is this too good to be true?** Fredy reads every listing for the marks of a rental scam and warns
  you when enough of them line up. → [Scam detection](doc/scam-detection.md)

<p align="center">
  <a href="https://trendshift.io/repositories/43464?utm_source=trendshift-badge&amp;utm_medium=badge&amp;utm_campaign=badge-trendshift-43464" target="_blank" rel="noopener noreferrer"><img src="https://trendshift.io/api/badge/trendshift/repositories/43464/daily?language=JavaScript" alt="orangecoding%2Ffredy | Trendshift" width="250" height="55"/></a>
</p>

| Fredy Maps View                                  | Dashboard                                               | Listings Overview                                                             | Detail View                                                             |
|--------------------------------------------------|-----------------------------------------------------------------------|-----------------------------------------------------------------------------|-----------------------------------------------------------------------------|
| ![Screenshot showing Fredy](doc/screenshot1.png) | ![Screenshot showing job configuration in Fredy](doc/screenshot3.png) | ![Screenshot showing found listings in Fredy](doc/screenshot2.png) | ![Screenshot showing listing details in Fredy](doc/screenshot4.png) |

------------------------------------------------------------------------

## 🚀 Quick Start

### Docker (recommended)

``` bash
docker run -d --name fredy \
  --restart unless-stopped \
  -v fredy_conf:/conf \
  -v fredy_db:/db \
  -p 9998:9998 \
  ghcr.io/orangecoding/fredy:master
```

👉 Open <http://localhost:9998> and sign in with **`admin` / `admin`**.

> [!NOTE]
> No configuration file is needed to start. Fredy creates `/conf/config.json` on first run if it is
> missing. That file only holds the database path, everything else is configured in the Web UI and
> stored in the database. Documents you upload live in the database too, so the `/db` volume above
> is all you need to keep them, and every backup already contains them.

`:master` follows the master branch; pin a release with its version tag instead, e.g.
`ghcr.io/orangecoding/fredy:28.0.0`. Images are built for `linux/amd64` and `linux/arm64`. Logs:
`docker logs fredy -f`.

To update, pull the new image and recreate the container. Jobs, listings and settings live in the two
volumes, so they survive this:

``` bash
docker pull ghcr.io/orangecoding/fredy:master
docker stop fredy && docker rm fredy
```

Then start it again with the `docker run` command above. `docker image prune` removes the old image
afterwards.

There is also a pre-release channel following the `develop` branch,
`ghcr.io/orangecoding/fredy-pre-release:latest`. It is built from the same pipeline (lint, format
check and the offline test suite all have to pass first), but the changes in it have not been through
master yet. Use it to try upcoming features or to verify a fix, not for an instance you rely on.

### Node.js

Requires **Node.js 24.5.0 or higher**.

``` bash
yarn
yarn run build:frontend  # builds the Web UI into ui/public
yarn run start:backend   # serves the UI and the API on port 9998
```

### Unraid

Fredy is in the [Unraid](https://unraid.net/) community store.

### Passkeys

Every user can set up one passkey under **User Settings → Sign-in** and then sign in with
**Sign in with a passkey** on the login screen, without user name or password. Browsers only offer passkeys on
an HTTPS address with a host name (or on `localhost`), so a Fredy reached as `http://192.168.1.10:9998` cannot
use them. A passkey works only on the address it was created on; opened under another one, Fredy tells you
which address that is. To replace a passkey, remove it and create a new one. Creating or removing it signs out
your other sessions, so a lost device does not stay signed in. A removed passkey stays in your password manager
until it is told otherwise: Fredy asks it to drop the passkey, and browsers with the WebAuthn signal API (a
current Chrome, for example) do. Elsewhere, delete it in the password manager yourself.

Once a passkey exists, a user can also disable password sign-in for their account: from then on their password
is refused even when it is right, and the login screen says the account signs in with a passkey only. Fredy shows
the risks first and wants them confirmed. While it is disabled, **User Settings → Sign-in** says so, and
administrators see "Passkey only" for that user under **Administration → Users**. Removing the passkey of such
an account asks for a new password in the same step, so the account never ends up without a way in.

Lost the device the passkey is on? Removing a passkey yourself needs the passkey, so the way out is the same as
for a lost password (below), or an administrator removing it under **Administration → Users**. Both remove the
passkey, enable password sign-in again and sign out the account's sessions. The reset always sets a new
password; an administrator has to set one when password sign-in was disabled.

### Forgot your password or passkey?

Click **Forgot password/passkey?** on the login screen. Fredy writes a one-time code to its logs:
`docker logs fredy` in Docker, otherwise the terminal it runs in. Type the code into the form together with the
user name and a new password. A code is valid for 3 minutes, works once and stops working after five
wrong tries, and the next one can only be asked for once those 3 minutes are over; every session of
the account ends with the old password. The account's passkey is removed with it, which also enables
password sign-in again.

> [!IMPORTANT]
> Whoever can read Fredy's logs can reset any account with it, the admin included. Treat access
> to its logs like access to its database. Not available in demo mode.

------------------------------------------------------------------------

## ✨ What you get

-   🏠 **37 portals** across 🇩🇪 🇦🇹 🇨🇭 🇪🇸 🇮🇹 🇵🇹 🇫🇷 🇵🇱 🇳🇱: ImmoScout24 (Germany and Austria), Immowelt,
    Kleinanzeigen, WG-Gesucht, willhaben, Flatfox, idealista, Subito, leboncoin, SeLoger, Funda and
    [25 more](doc/providers.md)
-   ⚡ **Instant notifications**: Slack, Telegram, Email (SMTP, SendGrid, Mailjet, Resend), ntfy,
    Gotify, Discord, Mattermost, Pushover, Apprise and more
-   🔄 **Deduplication across platforms**: the same flat advertised on ImmoScout, Immowelt and
    Kleinanzeigen reaches you once, matched on living space, rooms and location rather than on the
    headline, no two portals write that the same way
-   🛑 **[Scam detection](doc/scam-detection.md)**: a warning on listings that read like rental fraud,
    with your verdict always outranking Fredy's
-   💶 **[Financing calculator](doc/financing.md)**: which listings you can afford, for renting and
    for buying
-   🚆 **[Real travel times](doc/travel-time.md)** from your addresses by public transport, car, bike
    or on foot, plus a filter to match, and the transport network with live departures on the map
-   📊 **Market benchmark**: the price per m² of every listing against the local median, so cheap and
    expensive are facts rather than a feeling
-   📎 **Document uploads**: attach the exposé, floor plans and photos to a listing, so they survive
    the portal taking the ad down. A listing with documents is never cleaned up automatically
-   🖥️ **Web UI** in several languages, with configurable search intervals and working hours
-   **Blacklist per job**: listings containing one of its terms are dropped, ignoring case. A plain
    term matches anywhere, also inside longer words. `"tausch"` in double quotes matches only the
    whole word, and `!unbefristet` is an exception the other terms ignore, so `befristet` plus
    `!unbefristet` drops "befristet bis 2027" but keeps "unbefristet". On Kleinanzeigen the blacklist
    also sees the company name a business account shows next to its logo, so `allkauf` drops every ad
    by "allkauf haus GmbH" and its branches even when the text never names them. Private sellers show
    no name. The blacklist also sees the ad's "Tauschangebot: Nur Tausch", so `nur tausch` drops
    swap-only flats even when their text never mentions it. That attribute is only on the ad page, so
    it needs provider details for Kleinanzeigen and the blacklist applied to the full advert
    (Settings, Listing details).
-   **Location exclusions per job**: enter district names or postal codes beside the job's blacklist
    to reject new listings whose address contains them, ignoring case. Each search has its own list.
    Addresses are checked before and after detail enrichment; unknown addresses remain allowed.
    Existing listings are kept, but their matching price-change alerts are suppressed for that job.
-   🤖 **[MCP server](lib/mcp/README.md)**: query your listings from Claude, ChatGPT or a local LLM
-   🌍 Runs anywhere: Docker, Node.js, self-hosted, and uses the reverse engineered
    **ImmoScout Mobile API**

------------------------------------------------------------------------
## A word about AI
Being a software engineer for almost 25 years now, I've seen a lot of so-called trends come and go. I've seen the internet develop from a place where nerds share their ideas into something accessible to everybody...

Now it might make me sound old, but I'm coming from a generation that was lucky enough to have a childhood without mobile phones, but grew up seeing all the things develop that shape today's society. I've learned early on that you either embrace change or you fall behind quickly.
That being said, I'm using AI (Claude, to be exact) for a lot of things today. E.g. building dashboards in my Home Assistant, helping me out with writing tests... What I don't use it for (at least not yet) is letting it write the code for me. Why, you may ask? Call me old-fashioned, but I love being an engineer. While AI might be better at specific things, Fredy is (and always has been) a heart project of mine, and I just love solving problems on my own. As releasing things for Fredy is not about speed, I can afford to take a little time for things ;)

So where exactly is AI used in Fredy, you may ask? Well, I sometimes use Claude to let it write tests for me. I often use it to review my code and point me to issues, and I sometimes use it to improve my written English. I'm actually quite good at speaking it, however, obviously, I'm not a native speaker...

Hopefully, this answers a couple of the questions you might have.

------------------------------------------------------------------------
## 🧩 Basic architecture overview

| Concept | What it is |
|---|---|
| **Provider** 🌐 | A real-estate platform. You paste a search URL from the portal into Fredy, sorted by **date**. |
| **Adapter** 📡 | A *kind* of connection Fredy can send through (Slack, Telegram, Email, ntfy, Discord ...). You never configure one on its own. |
| **Channel** 🔔 | One filled-in adapter, e.g. "Telegram → family chat", saved once under **User Settings → Notification channels** and reused in as many jobs as you like. |
| **Job** 📅 | Providers + channels: "search ImmoScout24 and Immowelt, send to Slack and Telegram". Runs at the interval set under **Administration → Execution**. |

A job can hold as many channels as you want, including several of the same type, and every new
listing goes out through all of them at once. Rotating a token means editing one channel instead of
every job that used it. Channels belong to whoever created them; an admin can share one with all
users or with admins only, which lets others *send* through it without ever revealing its
credentials. A channel still used by a job cannot be deleted.

``` mermaid
flowchart TD

subgraph group_backend["Backend runtime"]
  node_entry["Server entry<br/>bootstrap<br/>[index.js]"]
  node_pipeline["Job pipeline<br/>orchestrator"]
  node_providers["Providers<br/>source integrations"]
  node_extractor["Extraction stack<br/>scraping services"]
  node_immoscout["ImmoScout path<br/>mobile-api translator"]
  node_notifications["Notifications<br/>delivery adapters"]
  node_storage[("SQLite storage<br/>persistence layer")]
  node_api["API routes<br/>http contract"]
  node_security["Security<br/>authz/authn<br/>[security.js]"]
  node_sse["SSE broker<br/>push channel<br/>[sse-broker.js]"]
  node_crons["Cron services<br/>background tasks"]
  node_geocoding["Geocoding<br/>location service"]
  node_listingqc["Listing QC<br/>dedupe/quality"]
end

subgraph group_frontend["Frontend app"]
  node_uientry["UI entry<br/>app bootstrap<br/>[Index.jsx]"]
  node_dashboard["Dashboard<br/>admin view<br/>[Dashboard.jsx]"]
  node_jobsui["Jobs UI<br/>admin view"]
  node_listingsui["Listings UI<br/>admin view"]
  node_adminui["Admin config<br/>admin view"]
end

subgraph group_ops["Operational surface"]
  node_debug["Debugging<br/>observability"]
  node_mcp["MCP server<br/>llm integration"]
end

node_entry -->|"serves"| node_api
node_entry -->|"starts"| node_pipeline
node_pipeline -->|"pulls listings"| node_providers
node_pipeline -->|"scrapes"| node_extractor
node_pipeline -->|"special case"| node_immoscout
node_pipeline -->|"dedupes"| node_listingqc
node_pipeline -->|"persists"| node_storage
node_pipeline -->|"fans out"| node_notifications
node_providers -->|"uses"| node_extractor
node_providers -->|"reads config"| node_storage
node_notifications -->|"reads state"| node_storage
node_api -->|"protects"| node_security
node_api -->|"reads/writes"| node_storage
node_api -->|"publishes"| node_sse
node_crons -->|"enriches"| node_geocoding
node_crons -->|"checks"| node_listingqc
node_crons -->|"updates"| node_storage
node_geocoding -->|"stores coords"| node_storage
node_debug -->|"captures logs"| node_storage
node_mcp -->|"queries"| node_storage
node_uientry -->|"consumes"| node_api
node_uientry -->|"subscribes"| node_sse
node_dashboard -->|"loads"| node_api
node_jobsui -->|"manages"| node_api
node_listingsui -->|"queries"| node_api
node_adminui -->|"configures"| node_api
node_adminui -->|"shows"| node_debug

click node_entry "https://github.com/orangecoding/fredy/blob/master/index.js"
click node_pipeline "https://github.com/orangecoding/fredy/blob/master/lib/FredyPipelineExecutioner.js"
click node_providers "https://github.com/orangecoding/fredy/tree/master/lib/provider"
click node_extractor "https://github.com/orangecoding/fredy/tree/master/lib/services/extractor"
click node_immoscout "https://github.com/orangecoding/fredy/tree/master/lib/services/immoscout"
click node_notifications "https://github.com/orangecoding/fredy/tree/master/lib/notification/adapter"
click node_storage "https://github.com/orangecoding/fredy/tree/master/lib/services/storage"
click node_api "https://github.com/orangecoding/fredy/tree/master/lib/api/routes"
click node_security "https://github.com/orangecoding/fredy/blob/master/lib/api/security.js"
click node_sse "https://github.com/orangecoding/fredy/blob/master/lib/services/sse/sse-broker.js"
click node_crons "https://github.com/orangecoding/fredy/tree/master/lib/services/crons"
click node_geocoding "https://github.com/orangecoding/fredy/tree/master/lib/services/geocoding"
click node_listingqc "https://github.com/orangecoding/fredy/tree/master/lib/services/listings"
click node_debug "https://github.com/orangecoding/fredy/tree/master/lib/services/debug"
click node_mcp "https://github.com/orangecoding/fredy/tree/master/lib/mcp"
click node_uientry "https://github.com/orangecoding/fredy/blob/master/ui/src/Index.jsx"
click node_dashboard "https://github.com/orangecoding/fredy/blob/master/ui/src/views/dashboard/Dashboard.jsx"
click node_jobsui "https://github.com/orangecoding/fredy/tree/master/ui/src/views/jobs"
click node_listingsui "https://github.com/orangecoding/fredy/tree/master/ui/src/views/listings"
click node_adminui "https://github.com/orangecoding/fredy/tree/master/ui/src/views"

classDef toneNeutral fill:#f8fafc,stroke:#334155,stroke-width:1.5px,color:#0f172a
classDef toneBlue fill:#dbeafe,stroke:#2563eb,stroke-width:1.5px,color:#172554
classDef toneAmber fill:#fef3c7,stroke:#d97706,stroke-width:1.5px,color:#78350f
classDef toneMint fill:#dcfce7,stroke:#16a34a,stroke-width:1.5px,color:#14532d
classDef toneRose fill:#ffe4e6,stroke:#e11d48,stroke-width:1.5px,color:#881337
classDef toneIndigo fill:#e0e7ff,stroke:#4f46e5,stroke-width:1.5px,color:#312e81
classDef toneTeal fill:#ccfbf1,stroke:#0f766e,stroke-width:1.5px,color:#134e4a
class node_entry,node_pipeline,node_providers,node_extractor,node_immoscout,node_notifications,node_storage,node_api,node_security,node_sse,node_crons,node_geocoding,node_listingqc toneBlue
class node_uientry,node_dashboard,node_jobsui,node_listingsui,node_adminui toneAmber
class node_debug,node_mcp toneMint
```

------------------------------------------------------------------------

## 📚 Going deeper

| Topic | What is in there |
|---|---|
| [Providers & scraping](doc/providers.md) | All 37 built-in providers, the Immoscout / idealista / Casa.it / French / Dutch portal specifics, and residential proxies for when a VPS gets blocked |
| [Scam detection](doc/scam-detection.md) | The signals, their weights, the languages, and how to overrule Fredy |
| [Financing calculator](doc/financing.md) | Rent and Annuitätendarlehen, Kaufnebenkosten, Restschuld, the 35 % rule |
| [Travel time & public transport](doc/travel-time.md) | Addresses and place types, estimated vs exact, route drawing, departure boards, operator settings |
| [MCP server](lib/mcp/README.md) | Connecting Claude, ChatGPT or a local LLM to your listings |
| [Reverse proxy sign-in](doc/reverse-proxy-auth.md) | Forward auth with Authelia, Authentik, oauth2-proxy, Traefik, Pangolin |
| [Debug bundles](doc/debugging.md) | Capturing logs for a bug report |
| [Development](doc/development.md) | Dev mode, tests, fixtures, adding a language |
| [Contributing](CONTRIBUTING.md) | Writing a provider or a notification adapter |

### 🤖 MCP Server

Since **V20**, Fredy ships a built-in **MCP Server**, so you can connect it to Claude, ChatGPT or a
local model (LM Studio) and query your real estate data in natural language. A local LLM can even
enrich existing listings by checking them online. Setup: [MCP Readme](lib/mcp/README.md).

To connect Claude.ai or ChatGPT over OAuth, set Fredy's `baseUrl` to its public HTTPS URL and add
`<baseUrl>/api/mcp` as a custom MCP server. Fredy advertises OAuth discovery metadata, dynamically
registers the client, and asks you to sign in and approve read access. Access tokens expire after one
hour and refresh automatically; existing MCP tokens keep working for local clients. Connected apps
are listed under **User Settings → Connections**, where access can be revoked at any time. Under
**User Settings → MCP server** you can switch the server off for your account, or turn single tools off.

------------------------------------------------------------------------

## 📊 Analytics

Fredy is completely free (and will always remain free). However, it would be a huge help if you would
allow me to collect some analytical data. Before you freak out, let me explain: if you agree, Fredy
sends a ping every 6 hours to my internal tracking project (will be open sourced soon). The data
includes which notification adapters and providers are in use (the type only, for example `slack`,
never your channels, their names or their credentials), OS, architecture, Node version and language.
It is entirely anonymous and helps me understand which adapters and providers matter most.

**Thanks** 🤘

------------------------------------------------------------------------

## 🤝 Sponsorship

I build and maintain Fredy in my free time. If it saves you some, consider chipping in ❤️

<a href="https://ko-fi.com/orangecoding"><img alt="Support me on Ko-fi" src="https://img.shields.io/badge/Ko--fi-Buy%20me%20a%20coffee-FF5E5B?style=for-the-badge&logo=kofi&logoColor=white"></a> <a href="https://github.com/sponsors/orangecoding"><img alt="Sponsor on GitHub" src="https://img.shields.io/badge/GitHub-Sponsor-EA4AAA?style=for-the-badge&logo=githubsponsors&logoColor=white"></a>

Fredy is backed by the **JetBrains Open Source Support Program**.

<a href="https://www.jetbrains.com/community/opensource/">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://www.jetbrains.com/company/brand/img/logo_jb_dos_3.svg">
  <source media="(prefers-color-scheme: light)" srcset="https://resources.jetbrains.com/storage/products/company/brand/logos/jetbrains.svg">
  <img alt="JetBrains Open Source Support Program" src="https://resources.jetbrains.com/storage/products/company/brand/logos/jetbrains.svg" width="200">
</picture>
</a>

### Much love goes out to...   

I cannot thank the following people enough for generously donating through one of the options above. You guys keep me rollin'!   

Markus Schneider,  @RaminGe, Matthias K., Thomas Müller, Stefan Weber, Andreas Fischer, Michael Wagner, Daniel Becker, Christian Hoffmann, Sebastian Schäfer, Martin Koch, Alexander Bauer, Jan Richter, Tobias Klein, Florian Wolf, Patrick Schröder, Dennis Neumann, Benjamin Schwarz, Matthias Zimmermann, Oliver Braun, Simon Krüger, Philipp Hartmann, Lukas Lange, Felix Werner, Nico Schmitz, Johannes Krause

------------------------------------------------------------------------

## 👐 Contributing

Thanks to everyone who has contributed!

<a href="https://github.com/orangecoding/fredy/graphs/contributors"><img src="https://contrib.rocks/image?repo=orangecoding/fredy" /></a>

Start with the [Contributing Guide](CONTRIBUTING.md); it also covers
[where AI-assisted contributions help, and where they do not](CONTRIBUTING.md#-using-ai-such-as-claude-code).

------------------------------------------------------------------------

## 🗺️ Data Attribution & Partners

Timetables, journey planning and travel times come from [Transitous](https://transitous.org/), a
community-run [MOTIS](https://github.com/motis-project/motis) instance. It is free, needs no API key,
and is maintained by volunteers, so please be considerate with the load you put on it and read
[their usage policy](https://transitous.org/api/) before pointing a large instance at it. Street and
map data come from [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors.

Every listing with coordinates links out to [Lagecheck](https://lagecheck.com/), which rates the
address on noise, air quality, green space and flood risk. Fredy only builds the link and stores
nothing from it; the underlying data is by [geosci.de](https://geosci.de/).

<a href="https://transitous.org/">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://transitous.org/images/logo-text.svg">
  <source media="(prefers-color-scheme: light)" srcset="https://transitous.org/images/logo-text-dark.svg">
  <img alt="Transitous" src="https://transitous.org/images/logo-text-dark.svg" width="180">
</picture>
</a>

------------------------------------------------------------------------

## 📄 License

[Apache-2.0](LICENSE) with two additional conditions:

- **Commons Clause** - you may not sell the software, or sell a product or service whose value
  derives entirely or substantially from it. Self-hosting Fredy for yourself is explicitly fine.
- **Attribution and Naming Clause** - substantial derivative works must credit the original project
  "Fredy" and its author.

Because of these conditions Fredy is **source-available, not OSI open source**. Read the full
[LICENSE](LICENSE) before building anything commercial on top of it.

------------------------------------------------------------------------

## 💬 Support

- **Bugs and feature requests**: [GitHub Issues](https://github.com/orangecoding/fredy/issues). For
  bugs, attach a [debug bundle](doc/debugging.md).
- **An Immoscout search URL Fredy cannot map**: open an issue with the URL, it is usually a one line
  fix.
- **Try before you install**: the [live demo](https://demo.fredy.living/).

------------------------------------------------------------------------

## ⭐ Star History

<a href="https://github.com/orangecoding/fredy/stargazers">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="doc/star-history/star-history-dark.svg">
    <img alt="Fredy star history" src="doc/star-history/star-history-light.svg">
  </picture>
</a>

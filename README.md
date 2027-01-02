<p align="center">
  <a href="https://fredy.living/"><img src="doc/readme/hero.png" alt="Fredy: every new apartment from providers across Europe at your fingertips. A new listing notification on top of Fredy's listings view." width="100%"></a>
</p>

<p align="center">
  <a href="https://fredy.living/" target="_blank">Website</a>&nbsp;&nbsp;|&nbsp;&nbsp;
  <a href="https://demo.fredy.living/" target="_blank">Live demo</a>&nbsp;&nbsp;|&nbsp;&nbsp;
  <a href="#quick-start">Quick start</a>&nbsp;&nbsp;|&nbsp;&nbsp;
  <a href="#documentation">Docs</a>
</p>

<p align="center">
  <img src="https://github.com/orangecoding/fredy/actions/workflows/test.yml/badge.svg" alt="Tests" />
  <img src="https://github.com/orangecoding/fredy/actions/workflows/docker.yml/badge.svg" alt="Docker" />
  <img src="https://github.com/orangecoding/fredy/actions/workflows/check_source.yml/badge.svg" alt="Source" />
  <img src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fghcr-badge.elias.eu.org%2Fapi%2Forangecoding%2Ffredy%2Ffredy&query=%24.downloadCount&label=Docker%20Pulls" alt="Docker Pulls" />
</p>

Fredy is a self-hosted real estate finder for Europe. I started building it all the way back in
2017, and it has grown quite a bit since. Today it keeps an eye on 38 providers (ImmoScout24,
Kleinanzeigen, idealista, Funda and many more) in Germany, Austria, Switzerland, Spain, Italy,
Portugal, France, Poland and the Netherlands. When a new listing shows up, Fredy sends it to you on
Telegram, Slack, email, ntfy, Discord or wherever else you like. The same flat on three providers
reaches you once, and you never see a listing twice.

You set up your searches in a web UI, there are no config files to edit. Want to look around first?
The [live demo](https://demo.fredy.living/) is reset every hour, so click whatever you like.

<p align="center">
  <a href="https://trendshift.io/repositories/43464?utm_source=trendshift-badge&amp;utm_medium=badge&amp;utm_campaign=badge-trendshift-43464" target="_blank" rel="noopener noreferrer"><img src="https://trendshift.io/api/badge/trendshift/repositories/43464/daily?language=JavaScript" alt="orangecoding%2Ffredy | Trendshift" width="250" height="55"/></a>
</p>

## How it works

<img src="doc/readme/how-it-works.png" alt="You paste a search URL from a provider such as ImmoScout24, Immowelt or Kleinanzeigen. Fredy checks every job on your schedule, drops what you have seen, applies your blacklist, adds travel time and affordability and warns about scams. You get each new listing once, on Telegram, Slack, email, ntfy, Discord and others." width="100%">

You paste a search URL from a provider into Fredy, sorted by date so the newest listings come first.
Fredy runs that search at the interval you set, keeps only what it has not seen before and hands
every new listing to your notification channels. Four words you will run into in the UI:

| Term         | What it is                                                                                                                                          |
|--------------|-----------------------------------------------------------------------------------------------------------------------------------------------------|
| **Provider** | A real estate site such as ImmoScout24 or Kleinanzeigen. You paste a search URL from it into Fredy, sorted by **date**.                             |
| **Adapter**  | A kind of connection Fredy can send through (Slack, Telegram, email, ntfy, Discord ...). You never configure one on its own.                        |
| **Channel**  | One filled-in adapter, for example "Telegram → family chat". Saved once under **User Settings → Notification channels**, reused in as many jobs as you like. |
| **Job**      | Providers plus channels: "search ImmoScout24 and Immowelt, send to Slack and Telegram". Runs at the interval set under **Administration → Execution**. |

A job can hold as many channels as you want, several of the same type too, and every new listing
goes out through all of them at once. Rotating a token means editing one channel instead of every
job that uses it. Channels belong to whoever created them. An admin can share one with all users or
with admins only, which lets the others send through it without ever seeing its credentials. A
channel that a job still uses cannot be deleted.

## Three questions a provider won't answer

<img src="doc/readme/three-questions.png" alt="Three example cards: a rent measured against your net income and the 35 % rule, a 28 minute public transport journey split into its legs, and a listing flagged as a likely rental scam with the signals that tripped it." width="100%">

- **What would this cost me?** Enter your income, living costs and savings once, and every listing
  is measured against them, for renting and for buying. More in [Financing](doc/financing.md).
- **How long is the commute?** Not the straight-line distance but the real journey from your own
  address, by public transport, car, bike or on foot. More in [Travel time](doc/travel-time.md).
- **Is this too good to be true?** Fredy reads every listing for the marks of a rental scam and
  warns you when enough of them line up. More in [Scam detection](doc/scam-detection.md).

## Screenshots

| Map view                                        | Dashboard                                                             |
|:-----------------------------------------------:|:---------------------------------------------------------------------:|
| ![Fredy's map with listings and public transport lines](doc/screenshot1.png) | ![Fredy's dashboard with today's new listings and the search trend](doc/screenshot3.png) |
| **Listings**                                    | **Listing details**                                                   |
| ![Found listings in Fredy](doc/screenshot2.png) | ![Listing details in Fredy](doc/screenshot4.png)                      |

## Quick start

### Docker (recommended)

``` bash
docker run -d --name fredy \
  --restart unless-stopped \
  -v fredy_conf:/conf \
  -v fredy_db:/db \
  -p 9998:9998 \
  ghcr.io/orangecoding/fredy:master
```

Open <http://localhost:9998> and sign in with `admin` / `admin`. Change that password right away;
Fredy warns about it in its log on every start until you do.

> [!NOTE]
> No configuration file is needed to start. Fredy creates `/conf/config.json` on first run if it is
> missing. Most settings are configured in the web UI and stored in the database. An explicitly set
> key in `conf/config.json` takes precedence over the same database setting; keys absent from the
> file still come from the database. The admin settings page identifies file-controlled keys and
> ignores attempts to save them. Remove a key from the file to let its database value take effect
> again. The database connection and `sqlitepath` remain config-only infrastructure settings.
> Documents you upload live in the database too, so the `/db` volume
> above is all you need to keep them, and every backup already contains them.

<details>
<summary><b>Example <code>conf/config.json</code></b></summary>

To set Fredy up in advance instead of in the web UI, put a file like this into the `/conf` volume
before the first start. Only `sqlitepath` is required. Leave out any key you don't need, and the
web UI or the default takes over for it:

``` json
{
  "sqlitepath": "/db",
  "baseUrl": "https://fredy.example.com",

  "oidcEnabled": true,
  "oidcIssuerUrl": "https://sso.example.com/realms/myrealm",
  "oidcClientId": "fredy",
  "oidcClientSecret": "change-me",
  "oidcScopes": "openid profile email",
  "oidcUsernameClaim": "preferred_username",
  "oidcRolesClaim": "groups",
  "oidcAdminValues": "fredy-admins",
  "oidcUserValues": "fredy-users",
  "oidcButtonLabel": "Sign in with SSO",
  "oidcDisableLocalLogin": false
}
```

- `sqlitepath`: the folder that holds `listings.db`. Keep `/db` in Docker.
- `baseUrl`: the address people use to open Fredy. It is needed behind a reverse proxy and for
  SSO, because the OIDC redirect URL `<baseUrl>/api/login/oidc/callback` is built from it.
- `oidc*`: single sign-on, explained in [Single sign-on (OIDC)](#single-sign-on-oidc). Remove
  this block if you don't use SSO. Set `oidcDisableLocalLogin` to `true` only after an SSO
  sign-in has worked. Add `"allowLocalLoginOverride": true` if you ever need password sign-in
  back.
- Don't put `port`, `interval`, `workingHours`, `demoMode` or `analyticsEnabled` in this file.
  Fredy moves them into the database on first start. Set them in the web UI.
- The file holds secrets (the client secret, and the PostgreSQL password if you use
  [PostgreSQL](#database-sqlite-or-postgresql)), so keep it readable only by you. Fredy writes
  it with mode 0600.

</details>

`:master` follows the master branch. To pin a release, use its version tag instead, e.g.
`ghcr.io/orangecoding/fredy:32.1.0`. Images are built for `linux/amd64` and `linux/arm64`. Logs:
`docker logs fredy -f`.

<details>
<summary><b>Updating</b></summary>

Pull the new image and recreate the container. Jobs, listings and settings live in the two volumes,
so they survive this:

``` bash
docker pull ghcr.io/orangecoding/fredy:master
docker stop fredy && docker rm fredy
```

Then start it again with the `docker run` command above. `docker image prune` removes the old image
afterwards.

</details>

<details>
<summary><b>Pre-release channel</b></summary>

There is also a pre-release image following the `develop` branch,
`ghcr.io/orangecoding/fredy-pre-release:latest`. It comes out of the same pipeline (lint, format
check and the offline test suite all have to pass first), but the changes in it have not been
through master yet. Use it to try upcoming features or to verify a fix, not for an instance you rely
on.

</details>

### Node.js

Needs Node.js 24.5.0 or newer and pnpm. `corepack enable pnpm` sets up the pnpm version Fredy is
pinned to.

``` bash
pnpm install
pnpm run build:frontend  # builds the Web UI into ui/public
pnpm run start:backend   # serves the UI and the API on port 9998
```

### Unraid

Fredy is in the [Unraid](https://unraid.net/) community store.

## Database: SQLite or PostgreSQL

Fredy keeps its data in SQLite by default: one file, `listings.db` in the `/db` folder. Nothing to
set up, and the right choice for most installs. If you already run a PostgreSQL server (14 or
newer) and want Fredy's data there, next to your other services and in their backups, Fredy runs on
that too. Everything works the same on both.

**Choosing.** On a fresh install, administrators get a card on the start page that asks before the
guided tour starts: keep SQLite, or move to PostgreSQL. You can switch at any time later, in both
directions, under *Administration → Database*.

**Switching.** The assistant there walks you through it: where the data should go, a check of that
database (reachable, credentials accepted, version, empty, which rights the user has, values
PostgreSQL would refuse), an overview of what gets copied, the copy itself, and the result. Fredy keeps running
while it copies. Jobs pause, saving anything is refused until it is done, and nobody gets signed
out. Fredy compares the row count of every table, switches over without a restart, and only then
deletes the old data. If anything goes wrong before the switch, it simply stays where it was.

Fredy uses the PostgreSQL user you give it as it is and creates no roles of its own. When the
database does not exist yet, Fredy creates it, if that user is allowed to (`CREATEDB` or
superuser). A superuser works, the check just tells you so. If you create the database
yourself, give it UTF-8 encoding and a language locale such as `en_US.UTF-8` (the official
Docker image does both). With the plain `C` locale, the place filter tells `KÖLN` and `köln`
apart.

<details>
<summary><b>Configuring PostgreSQL by hand</b></summary>

The assistant writes this block into `conf/config.json` for you. You can also write it yourself
before the first start:

``` json
{
  "sqlitepath": "/db",
  "database": {
    "client": "postgres",
    "host": "db.lan",
    "port": 5432,
    "name": "fredy",
    "user": "fredy",
    "password": "...",
    "sslmode": "require",
    "sslCa": "/conf/ca.pem"
  }
}
```

| Field      | Default                                                                       | Meaning                                                                                                         |
|------------|-------------------------------------------------------------------------------|-----------------------------------------------------------------------------------------------------------------|
| `client`   | `sqlite`                                                                      | `sqlite` or `postgres`. Without a `database` block, Fredy runs on SQLite.                                       |
| `host`     | (required)                                                                    | Host name, IP address, or the folder of a Unix socket.                                                          |
| `port`     | `5432`                                                                        |                                                                                                                 |
| `name`     | (required)                                                                    | The database. Fredy creates it when it is missing and the user may.                                             |
| `user`     | (required)                                                                    | The PostgreSQL user Fredy uses for everything.                                                                  |
| `password` | empty                                                                         |                                                                                                                 |
| `sslmode`  | `disable` on `localhost`, `127.0.0.1`, `::1` or a socket, `require` elsewhere | `disable`, `require` (encrypted, certificate not checked) or `verify-full` (certificate and host name checked). |
| `sslCa`    | none                                                                          | Path of the CA certificate, only together with `verify-full`.                                                   |

`sqlitepath` stays on PostgreSQL too: it is Fredy's data folder (the SQLite notification adapter and
temporary files for backups use it). Fredy writes `conf/config.json` readable by its own user only,
because it holds the password.

On start Fredy connects, creates the database if needed and sets up its tables. While the server
cannot be reached, Fredy retries every 10 seconds, logs why, and every page shows a short "Fredy is
waiting for its database" status page. Fredy never starts empty next to its old data: when the
config points at an empty PostgreSQL database while `listings.db` still holds data, it does not start
and shows a status page saying so. The log points you to the assistant.

`conf/config.json` holds the connection, so it has to survive updates just like the data folder. A
deployment that puts its own copy of the file in place on every update needs the `database` block in
that copy too. Without it Fredy starts on an empty SQLite database. Nothing is lost: the data stays in
PostgreSQL, and putting the block back and restarting Fredy brings it back.

</details>

<details>
<summary><b>Docker with PostgreSQL</b></summary>

`docker-compose.yml` has a commented-out `postgres` service. Uncomment it, set a password, start
both, then open *Administration → Database* and move the data over with host `postgres`, database
`fredy` and the user and password from the service. The official image makes that user a superuser,
which the check mentions and which is fine for a database server of Fredy's own.

</details>

**Backups** work the same on both databases and use the same format: a backup made on SQLite
restores on PostgreSQL and the other way round.

> [!IMPORTANT]
> Secrets move with the data. Notification tokens and passwords, MCP tokens, password hashes and
> sessions are stored in plain text, in SQLite as in PostgreSQL. Everyone with access to the
> database, or to its dumps, can read them.

## Signing in

### Single sign-on (OIDC)

An administrator can configure one OpenID Connect provider under **Administration → System**.
Register Fredy's callback URL, `<baseUrl>/api/login/oidc/callback`, with the provider and set the
issuer URL and client ID in Fredy. The issuer must use HTTPS; HTTP is accepted only for `localhost`.
The client secret is optional for public clients, write-only in Fredy, and left unchanged when the
field is saved empty. Use the `openid profile email` scopes unless your provider requires a
different set that still includes `openid`.

OIDC can also be configured directly in `conf/config.json`, including `baseUrl` for installations
behind a reverse proxy. Any OIDC key explicitly present in that file overrides its database value,
and the System page will show that it is file-controlled rather than accepting an ineffective save.

By default, the `preferred_username` claim names the Fredy account and the `groups` claim supplies
roles. Claim paths can be nested with dots; configure comma-separated administrator and user values.
Administrator values take precedence. If no user values are configured, every authenticated
account that does not match an administrator value is a regular user; when user values are set,
accounts matching neither role are refused. Fredy creates accounts automatically and identifies
them by the provider's issuer and subject. Roles are synchronized at each sign-in, so the provider
is the source of truth for administrator access.

Matching an existing Fredy account by username is off by default. Enable it only when the identity
provider controls and verifies usernames; otherwise, an identity with a different issuer/subject is
never allowed to claim an existing local account. Optionally, **Disable password and passkey
sign-in** hides and refuses local sign-in methods while leaving the password-reset-code endpoint
available. To recover when the identity provider is unavailable, set
`allowLocalLoginOverride: true` in `conf/config.json`; this is deliberately not a database or UI
setting.

### Passkeys

Every user can set up one passkey under **User Settings → Sign-in** and then use **Sign in with a
passkey** on the login screen, without user name or password.

A few things to know:

- Browsers only offer passkeys on an HTTPS address with a host name (or on `localhost`). A Fredy
  reached as `http://192.168.1.10:9998` cannot use them.
- A passkey works only on the address it was created on. Opened under another one, Fredy tells you
  which address that is.
- To replace a passkey, remove it and create a new one. Creating or removing it signs out your other
  sessions, so a lost device does not stay signed in.
- A removed passkey stays in your password manager until it is told otherwise. Fredy asks it to
  drop the passkey, and browsers with the WebAuthn signal API (a current Chrome, for example) do.
  Elsewhere, delete it in the password manager yourself.

Once a passkey exists, a user can also switch off password sign-in for their account. From then on
their password is refused even when it is right, and the login screen says the account signs in
with a passkey only. Fredy shows the risks first and wants them confirmed. While it is off,
**User Settings → Sign-in** says so, and administrators see "Passkey only" for that user under
**Administration → Users**. Removing the passkey of such an account asks for a new password in the
same step, so the account never ends up without a way in.

Lost the device the passkey is on? Removing a passkey yourself needs the passkey, so the way out is
the same as for a lost password (below), or an administrator removing it under
**Administration → Users**. Both remove the passkey, switch password sign-in back on and sign out
the account's sessions. The reset always sets a new password; an administrator has to set one when
password sign-in was off.

### Forgot your password or passkey?

Click **Forgot password/passkey?** on the login screen. Fredy writes a one-time code to its logs:
`docker logs fredy` in Docker, otherwise the terminal it runs in. Type the code into the form
together with the user name and a new password.

The code is valid for 3 minutes, works once and stops working after five wrong tries. You can only
ask for the next one once those 3 minutes are over. Every session of the account ends with the old
password, and the account's passkey is removed too, which switches password sign-in back on.

> [!IMPORTANT]
> Whoever can read Fredy's logs can reset any account with it, the admin included. Treat access
> to its logs like access to its database. Not available in demo mode.

## Features

- Watches **38 providers** in nine countries: ImmoScout24 (Germany and Austria), Immowelt,
  Kleinanzeigen, WG-Gesucht, willhaben, Flatfox, idealista, Subito, leboncoin, SeLoger, Funda and
  [26 more](doc/providers.md).
- Sends new listings right away through Slack, Telegram, email (SMTP, SendGrid, Mailjet, Resend),
  ntfy, Gotify, Discord, Mattermost, Pushover, Apprise, browser and Web Push notifications, an RSS
  feed or a plain HTTP webhook.
- Drops duplicates across providers. The same flat advertised on ImmoScout, Immowelt and Kleinanzeigen
  reaches you once. Fredy matches on living space, rooms and location rather than on the headline,
  because no two providers write that the same way.
- Warns about listings that read like rental fraud, and your verdict always outranks Fredy's.
  See [scam detection](doc/scam-detection.md).
- Tells you which listings you can afford, for renting and for buying, with the
  [financing calculator](doc/financing.md).
- Measures [real travel times](doc/travel-time.md) from your addresses by public transport, car,
  bike or on foot, with a filter to match, and shows the transport network with live departures on
  the map.
- Puts the price per m² of every listing next to the local median, so cheap and expensive are facts
  rather than a feeling.
- Keeps documents with a listing: attach the exposé, floor plans and photos, and they survive the
  provider taking the ad down. A listing with documents is never cleaned up automatically.
- Has a blacklist and location exclusions per job, so you never hear about swap-only flats or the
  district you don't want to live in (details below).
- Comes with a web UI in six languages (English, German, Spanish, French, Italian and Turkish),
  configurable search intervals and working hours.
- Ships an [MCP server](lib/mcp/README.md), so you can ask Claude, ChatGPT or a local LLM about your
  listings.
- Runs anywhere: Docker, Node.js, any machine you own. For ImmoScout it talks to the reverse
  engineered **ImmoScout Mobile API**.

<details>
<summary><b>Blacklist and location exclusions in detail</b></summary>

**Blacklist per job.** Listings containing one of its terms are dropped, ignoring case. A plain term
matches anywhere, also inside longer words. `"tausch"` in double quotes matches only the whole word,
and `!unbefristet` is an exception the other terms ignore, so `befristet` plus `!unbefristet` drops
"befristet bis 2027" but keeps "unbefristet".

On Kleinanzeigen the blacklist also sees the company name a business account shows next to its
logo, so `allkauf` drops every ad by "allkauf haus GmbH" and its branches even when the text never
names them. Private sellers show no name. The blacklist also sees the ad's "Tauschangebot: Nur
Tausch", so `nur tausch` drops swap-only flats even when their text never mentions it. That
attribute is only on the ad page, so it needs provider details for Kleinanzeigen and the blacklist
applied to the full advert (Settings, Listing details).

**Location exclusions per job.** Enter district names or postal codes beside the job's blacklist to
reject new listings whose address contains them, ignoring case. Each search has its own list.
Addresses are checked before and after detail enrichment; unknown addresses stay allowed. Existing
listings are kept, but their matching price-change alerts are suppressed for that job.

</details>

## Documentation

| Topic                                                  | What is in there                                                                                                                                      |
|--------------------------------------------------------|-------------------------------------------------------------------------------------------------------------------------------------------------------|
| [Providers & scraping](doc/providers.md)               | All 38 built-in providers, the Immoscout / idealista / Casa.it / French / Dutch provider specifics, and residential proxies for when a VPS gets blocked |
| [Scam detection](doc/scam-detection.md)                | The signals, their weights, the languages, and how to overrule Fredy                                                                                  |
| [Financing calculator](doc/financing.md)               | Rent and Annuitätendarlehen, Kaufnebenkosten, Restschuld, the 35 % rule                                                                               |
| [Travel time & public transport](doc/travel-time.md)   | Addresses and place types, estimated vs exact, route drawing, departure boards, operator settings                                                     |
| [MCP server](lib/mcp/README.md)                        | Connecting Claude, ChatGPT or a local LLM to your listings                                                                                            |
| [Reverse proxy sign-in](doc/reverse-proxy-auth.md)     | Forward auth with Authelia, Authentik, oauth2-proxy, Traefik, Pangolin                                                                                |
| [Debug bundles](doc/debugging.md)                      | Capturing logs for a bug report                                                                                                                       |
| [Development](doc/development.md)                      | Dev mode, tests, fixtures, adding a language                                                                                                          |
| [Contributing](CONTRIBUTING.md)                        | Writing a provider or a notification adapter                                                                                                          |

### MCP server

Since V20 Fredy ships its own MCP server. Connect it to Claude, ChatGPT or a local model (LM Studio)
and ask about your real estate data in plain language. A local LLM can even enrich existing
listings by checking them online. Setup is in the [MCP Readme](lib/mcp/README.md).

To connect Claude.ai or ChatGPT over OAuth, set Fredy's `baseUrl` to its public HTTPS URL and add
`<baseUrl>/api/mcp` as a custom MCP server. Fredy advertises OAuth discovery metadata, registers the
client dynamically and asks you to sign in and approve read access. Access tokens expire after one
hour and refresh automatically; existing MCP tokens keep working for local clients. Connected apps
are listed under **User Settings → Connections**, where you can revoke access at any time. Under
**User Settings → MCP server** you can switch the server off for your account, or turn single tools
off.

### Under the hood

The main parts of the backend and the frontend, and how they talk to each other. Every box links to
its code.

<details>
<summary><b>Architecture diagram</b></summary>

``` mermaid
flowchart TD

subgraph group_backend["Backend runtime"]
  node_entry["Server entry<br/>bootstrap<br/>[index.js]"]
  node_pipeline["Job pipeline<br/>orchestrator"]
  node_providers["Providers<br/>source integrations"]
  node_extractor["Extraction stack<br/>scraping services"]
  node_immoscout["ImmoScout path<br/>mobile-api translator"]
  node_notifications["Notifications<br/>delivery adapters"]
  node_storage[("SQLite or PostgreSQL<br/>persistence layer")]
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

</details>

## A word about AI

Being a software engineer for almost 25 years now, I've seen a lot of so-called trends come and go. I've seen the internet develop from a place where nerds share their ideas into something accessible to everybody...

Now it might make me sound old, but I'm coming from a generation that was lucky enough to have a childhood without mobile phones, but grew up seeing all the things develop that shape today's society. I've learned early on that you either embrace change or you fall behind quickly.
That being said, I'm using AI (Claude, to be exact) for a lot of things today. E.g. building dashboards in my Home Assistant, helping me out with writing tests... What I don't use it for (at least not yet) is letting it write the code for me. Why, you may ask? Call me old-fashioned, but I love being an engineer. While AI might be better at specific things, Fredy is (and always has been) a heart project of mine, and I just love solving problems on my own. As releasing things for Fredy is not about speed, I can afford to take a little time for things ;)

So where exactly is AI used in Fredy, you may ask? Well, I sometimes use Claude to let it write tests for me. I often use it to review my code and point me to issues, and I sometimes use it to improve my written English. I'm actually quite good at speaking it, however, obviously, I'm not a native speaker...

Hopefully, this answers a couple of the questions you might have.

## Analytics

Fredy is completely free (and will always remain free). However, it would be a huge help if you would
allow me to collect some analytical data. Before you freak out, let me explain: if you agree, Fredy
sends a ping every 6 hours to my internal tracking project (will be open sourced soon). The data
includes which notification adapters and providers are in use (the type only, for example `slack`,
never your channels, their names or their credentials), OS, architecture, Node version, language and
whether Fredy runs on SQLite or PostgreSQL. It is entirely anonymous and helps me understand which
adapters and providers matter most.

Thanks!

## Support

- **Bugs and feature requests**: [GitHub Issues](https://github.com/orangecoding/fredy/issues). For
  bugs, attach a [debug bundle](doc/debugging.md).
- **An Immoscout search URL Fredy cannot map**: open an issue with the URL, it is usually a one line
  fix.
- **Try before you install**: the [live demo](https://demo.fredy.living/).

## Sponsorship

I build and maintain Fredy in my free time. If it saves you some, consider chipping in.

<a href="https://ko-fi.com/orangecoding"><img alt="Support me on Ko-fi" src="https://img.shields.io/badge/Ko--fi-Buy%20me%20a%20coffee-FF5E5B?style=for-the-badge&logo=kofi&logoColor=white"></a> <a href="https://github.com/sponsors/orangecoding"><img alt="Sponsor on GitHub" src="https://img.shields.io/badge/GitHub-Sponsor-EA4AAA?style=for-the-badge&logo=githubsponsors&logoColor=white"></a>

Fredy is backed by the JetBrains Open Source Support Program.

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

## Contributing

Thanks to everyone who has contributed!

<a href="https://github.com/orangecoding/fredy/graphs/contributors"><img src="https://contrib.rocks/image?repo=orangecoding/fredy" /></a>

Start with the [Contributing Guide](CONTRIBUTING.md). It also covers
[where AI-assisted contributions help, and where they do not](CONTRIBUTING.md#-using-ai-such-as-claude-code).

## Data and partners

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

## License

[Apache-2.0](LICENSE) with two additional conditions:

- **Commons Clause**: you may not sell the software, or sell a product or service whose value
  derives entirely or substantially from it. Self-hosting Fredy for yourself is explicitly fine.
- **Attribution and Naming Clause**: substantial derivative works must credit the original project
  "Fredy" and its author.

Because of these conditions Fredy is **source-available, not OSI open source**. Read the full
[LICENSE](LICENSE) before building anything commercial on top of it.

## Star history

<a href="https://github.com/orangecoding/fredy/stargazers">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="doc/star-history/star-history-dark.svg">
    <img alt="Fredy star history" src="doc/star-history/star-history-light.svg">
  </picture>
</a>

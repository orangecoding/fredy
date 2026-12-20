# Contributing

If you want to contribute, please make sure you've executed the tests.

### How to write new provider?

- create the provider file under `/lib/provider`
- create a test under `/test/provider` and make sure it runs successfully

Fredy is ESM only, so use `import`/`export`, never `require`/`exports`.

**Providers must be stateless.** Nothing that belongs to a single run may live at module scope:
two jobs can execute at the same time (a manual run started while the scheduler is working), and
shared mutable state lets the second run overwrite the first one's URL and blacklist mid-run. That
is why the run specific values are handed out by `createConfig()` instead of being assigned onto a
shared object.

```javascript
import { isOneOf } from '../utils.js';

//normalize incoming values into the shape the pipeline works with
function normalize(o) {
  const id = parseInt(o.id.substring(o.id.indexOf('_') + 1, o.id.length));

  return Object.assign(o, { id });
}

//apply the blacklist of this run. Taken as an argument, never read from module scope.
function applyBlacklist(o, blacklist) {
  const titleNotBlacklisted = !isOneOf(o.title, blacklist);
  const descNotBlacklisted = !isOneOf(o.description, blacklist);

  return titleNotBlacklisted && descNotBlacklisted;
}

//the static template. `url` stays null here and there is no bound `filter`.
const config = {
  url: null,
  //fields a listing must have to be usable at all
  requiredFieldNames: ['id', 'title', 'link'],
  //this is the container wrapping the search listings
  crawlContainer: '#result-list-stage .item',
  crawlFields: {
    id: '@id',
    price: 'div[id*="selPrice_"] | trim',
    size: 'div[id*="selArea_"] | trim',
    title: '.item a img@title',
    link: 'a[id*="lnkImgToDetails_"]@href',
    address: '.item .box-25 .ellipsis .text-100 | removeNewline | trim',
  },
  //appended to the search url so the newest listings come first
  sortByDateParam: 'sorting=2',
  normalize,
};

//called once per job run, returns a fresh config carrying this run's url and blacklist
export const createConfig = (sourceConfig, blacklist = []) => ({
  ...config,
  enabled: sourceConfig.enabled,
  url: sourceConfig.url,
  filter: (listing) => applyBlacklist(listing, blacklist ?? []),
});

export const metaInformation = {
  name: 'your provider name',
  baseUrl: 'https://www.yourprovider.de/',
  id: 'yourprovider',
  //required. Which countries this provider covers, as ISO 3166-1 alpha-2, lowercase.
  countries: ['de'],
  //optional. Only for a portal served under several domains - see below.
  hosts: ['yourprovider.de'],
};

export { config };
```

**`countries` is required.** Every provider declares it, including the German ones. Three things
read it: the geocoder, which asks Nominatim to search within those countries; the map, whose
`maxBounds` is the union of their bounding boxes; and the job form, which puts the matching flag in
front of the provider's name. Get it wrong and addresses silently fail to resolve, so this is worth
a second look. A provider spanning several countries lists them all:
`countries: ['de', 'at', 'ch']`.

`test/provider/providerMetaInformation.test.js` fails the build when the field is missing or
malformed, so a mistake here does not reach a release.

**`hosts` is optional and defaults to the host of `baseUrl`.** Declare it only for a portal that
serves the same application under several domains - immowelt as `immowelt.de` and `immowelt.at`,
idealista as `idealista.com`, `idealista.it` and `idealista.pt`. The job form checks a pasted search
url against it, so leaving it out on such a provider refuses every url outside `baseUrl` with "that
address is not on ...", which reads like the user's mistake rather than the provider's. `baseUrl`'s
own host has to be one of them, and the same test above enforces that.

A provider whose sites differ in more than the domain wants a small table of its own rather than a
list of hostnames - `lib/services/immowelt/site.js` and `lib/services/idealista/portal.js` are both
that: the origin every request goes to, the country the site serves, and whatever else is per site.
Pair it with `metaInformation.countryOf`, which narrows the declared `countries` to the one country
a single listing's link names, so its address is geocoded in one country rather than in all of
them.

A country new to Fredy needs one thing adding: its bounding box in
`ui/src/components/map/countryBounds.js`. Without it the map ignores the code and stays where it
was. The flag in the job form needs nothing - it is computed from the code itself, and a provider
covering two countries shows both.

The picker orders providers by country and then by size, from
`ui/src/services/providerOrder.js`. A new provider needs no entry there: it sorts alphabetically
behind the ranked ones of its own country. Add it to `PROVIDER_SIZE_ORDER` only if it belongs
somewhere specific. A country new to `COUNTRY_ORDER` sorts behind the ones already listed.

A provider that quotes prices outside the euro declares `currency` on `metaInformation`, for
example `currency: 'DKK'`. The default is `EUR`. A provider whose national sites price differently
lists the exceptions by host, for example `currencyByHost: { 'betterhomes.ch': 'CHF' }`. That is
data rather than a function like `countryOf`, because the job form has to read it in the browser.

The pipeline copies the answer onto each listing as it stores it, and from then on
`listings.currency` is the only source: comparisons happen in SQL, and everything else reads the
row. Declaring a currency therefore does not reach listings already stored. A provider that has
any needs a migration to backfill them, as `55.listing-currency.js` does for flatfox.

Amounts stay in the portal's currency; Fredy does not convert them. Listing views, notifications
and MCP carry that currency. Monetary dashboard aggregates are hidden for mixed currencies, and
a numeric price range or job price ceiling needs sources that share one currency. The finance
module still models EUR and German purchase costs, so non-EUR listings receive no finance result
or affordability verdict. Do not add a country-specific currency map elsewhere in the app.

### How to write new notification adapter?

An **adapter** is the integration itself (Slack, Telegram, ntfy, ...). What a user creates in the
UI is a **notification channel**: one saved, filled-in configuration of an adapter, reusable across
jobs. You write adapters, Fredy takes care of the channels built on top of them.

- create the adapter file under `/lib/notification/adapter`
- create a description under `/lib/notification/adapter/*.md`. Make sure the name of the md file
  matches the adapter file
- add tests under `/test/notification`

The `fields` of an adapter dictate how the channel form is rendered in the frontend. Two flags on
them are read declaratively by both the UI and the API, so neither needs code per adapter:

- `secret: true` marks a credential. It is never sent to anyone who may not edit the channel, and
  is masked in the form. Every token, password, API key and webhook URL needs it.
- `target: true` marks the one field naming the destination. It fills the "Destination" column of
  the channel list.

`sendPriceChange` is optional. Without it, a price change is delivered through `send` instead.

```javascript
import Slack from 'slack';
import { readAdapterReadme } from '../../services/markdown.js';

//you always get serviceName, newListings, the values of the channel that is being notified
//(shaped by config.fields below), the job key and Fredy's own base url
export const send = ({ serviceName, newListings, notificationConfig, jobKey, baseUrl }) => {
  const { token, channel } = notificationConfig.find((a) => a.id === config.id).fields;

  //settle rather than reject, so one failing message cannot swallow the rest
  return Promise.allSettled(
    newListings.map((listing) => {
      //do whatever it takes to deliver this, and keep the format human readable
    }),
  );
};

export const config = {
  id: 'slack',
  name: 'someUniqueName, used in the frontend',
  //this readme is rendered in the frontend to explain how to use this
  readme: readAdapterReadme('slack.md'),
  description: 'Some description text rendered on the notification channel form',
  fields: {
    token: {
      //type can be text/number/boolean
      type: 'text',
      label: 'Token',
      description: 'The token needed to send notifications to slack.',
      //a credential: never leaves the server for anyone who may not edit this channel
      secret: true,
    },
    channel: {
      type: 'channel',
      label: 'Channel',
      description: 'The channel where fredy should send notifications to.',
      //shown as the channel's destination in the UI
      target: true,
    },
  },
};
```

#### Running Tests

If you've written a new provider you are an awesome person. If you now write tests for it, you are even more awesome. And who doesn't want to be more awesome, right?

`pnpm test:offline` runs everything against SQLite in memory. Fredy runs on PostgreSQL too, so if your change touches SQL, run the suite against PostgreSQL as well. Any server you may create databases on will do, a throwaway container is easiest:

```bash
docker run -d --name fredy-pg-test -e POSTGRES_PASSWORD=postgres -p 5432:5432 postgres:16
TEST_PG_URL=postgres://postgres:postgres@localhost:5432/postgres TEST_MODE=offline pnpm exec vitest run
```

Every test gets a fresh `fredy_test_*` database there, and they are dropped again afterwards. CI does the same on every PR. A test whose SQL has to behave the same on both databases can run on both in one go with `forEachDialect` from `test/helpers/testDb.js`.

#### Database migrations

Schema changes go into a new numbered file in `lib/services/storage/migrations/sql/`, with the next free number, exporting `up(tx)`:

```js
/**
 * What this changes and why.
 *
 * @param {{ dialect: 'sqlite' | 'postgres', execute: Function, get: Function }} tx
 */
export async function up(tx) {
  await tx.execute(`ALTER TABLE listings ADD COLUMN balcony INTEGER`);
}
```

- It runs on SQLite and on PostgreSQL, inside a transaction. Where the two need different SQL, branch on `tx.dialect`; `64.database-choice-and-feed-id.js` does that.
- Pick the type for what is stored, not what SQLite would accept: SQLite keeps anything in any column, PostgreSQL does not. Prices, areas and rooms can have decimals (`REAL` on SQLite, `DOUBLE PRECISION` on PostgreSQL), times and 0/1 flags are `INTEGER` / `BIGINT`, bytes are `BLOB` / `BYTEA`.
- Never edit a migration that has shipped. An install that already ran it never runs it again, it only updates the recorded checksum. Write a new one instead.
- `test/storage/schemaParity.test.js` compares both schemas after all migrations (tables, columns, indexes, starting settings), so a column that only exists on one side fails the build. Run the tests against PostgreSQL (above) before you open the PR.

#### Codestyle

I'm using oxlint and oxfmt (the oxc toolchain) to maintain quote style and quality. Run `pnpm lint` and `pnpm format` before opening a PR. Do not skip it...

##### To-do before merging:

- Have you executed the tests? (`pnpm test:offline`, or `pnpm test` to hit the live providers, and with `TEST_PG_URL` when you touched SQL)
- Are you sure the changes are useful for everybody? Or is it maybe a custom modification just for your case?

_Thanks!_ :heart:

## 🤖 Using AI such as Claude Code

When I started building Fredy, LLMs were still basically the wet dream of a few nerdy scientists.

Nowadays, it’s easier than ever to throw a prompt into the LLM of your choice and let 'the AI' build your stuff. I’m not against that. I use Claude Code myself for smaller tasks, and I do think these tools can be really useful.

That said, I still believe humans should stay in charge. AI is great-ish at writing code, but it still lacks creativity, context, and the ability to see the full picture.

So, if you want to contribute to Fredy, using AI tools to get things done is totally fine. Just please don’t stop thinking.

I’ve had one too many PRs full of hallucinated bullshit.

**Thanks ;)**

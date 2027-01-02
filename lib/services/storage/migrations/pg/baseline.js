/*
 * Copyright (c) 2027 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { nanoid } from 'nanoid';
import { guessBaseUrl } from '../../../../utils/detectBaseUrl.js';

/**
 * Fredy's schema on PostgreSQL as migrations 0 to 63 leave it on SQLite, written by hand, plus the
 * settings those migrations start a fresh install with. Run once on an empty database by the
 * migration runner; every migration from 64 on runs on both databases.
 *
 * Types follow what Fredy stores, not what SQLite declared, because SQLite keeps any value in any
 * column: INTEGER holding a time, a count, an id or a 0/1 flag is BIGINT; INTEGER holding a price,
 * an area, rooms, minutes or metres is DOUBLE PRECISION, since 2.5 rooms and 65.5 m² arrive there;
 * REAL is DOUBLE PRECISION; JSON stays TEXT; BLOB is BYTEA. `connectivity_mobile` is a bitmask
 * filtered with `&` and stays BIGINT.
 *
 * `test/storage/schemaParity.test.js` holds both databases against each other.
 */

const TABLES = [
  `CREATE TABLE users (
    id         TEXT PRIMARY KEY,
    username   TEXT   NOT NULL,
    password   TEXT   NOT NULL,
    last_login BIGINT,
    is_admin   BIGINT NOT NULL DEFAULT 0,
    mcp_token  TEXT
  )`,
  `CREATE UNIQUE INDEX idx_users_username ON users (username)`,

  `CREATE TABLE jobs (
    id                     TEXT PRIMARY KEY,
    user_id                TEXT   NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    enabled                BIGINT NOT NULL DEFAULT 1,
    name                   TEXT,
    blacklist              TEXT   NOT NULL DEFAULT '[]',
    provider               TEXT   NOT NULL DEFAULT '[]',
    notification_adapter   TEXT   NOT NULL DEFAULT '[]',
    shared_with_user       TEXT DEFAULT '[]',
    spatial_filter         TEXT DEFAULT NULL,
    spec_filter            TEXT DEFAULT NULL,
    last_run_at            BIGINT,
    deal_type              TEXT,
    commute_filter         TEXT,
    excluded_locations     TEXT   NOT NULL DEFAULT '[]',
    market_filter          TEXT,
    price_change_threshold DOUBLE PRECISION,
    paging                 TEXT
  )`,
  `CREATE INDEX idx_jobs_enabled ON jobs (enabled)`,
  `CREATE INDEX idx_jobs_user_id ON jobs (user_id)`,

  `CREATE TABLE listings (
    id                    TEXT PRIMARY KEY,
    created_at            BIGINT,
    hash                  TEXT,
    provider              TEXT,
    job_id                TEXT REFERENCES jobs (id) ON DELETE CASCADE,
    price                 DOUBLE PRECISION,
    size                  DOUBLE PRECISION,
    title                 TEXT,
    image_url             TEXT,
    description           TEXT,
    address               TEXT,
    link                  TEXT,
    is_active             BIGINT DEFAULT 1,
    latitude              DOUBLE PRECISION,
    longitude             DOUBLE PRECISION,
    manually_deleted      BIGINT NOT NULL DEFAULT 0,
    rooms                 DOUBLE PRECISION,
    status                TEXT,
    notes                 TEXT,
    distances             TEXT DEFAULT NULL,
    last_checked_at       BIGINT,
    inactive_since        BIGINT,
    active_check_failures BIGINT DEFAULT 0,
    previous_price        DOUBLE PRECISION,
    price_changed_at      BIGINT,
    last_price_check_at   BIGINT,
    address_is_manual     BIGINT NOT NULL DEFAULT 0,
    travel_times_at       BIGINT,
    travel_times_failures BIGINT NOT NULL DEFAULT 0,
    connectivity          TEXT,
    connectivity_max_down DOUBLE PRECISION,
    connectivity_fiber    BIGINT,
    connectivity_mobile   BIGINT,
    connectivity_at       BIGINT,
    build_year            BIGINT,
    energy_class          TEXT,
    activity_is_manual    BIGINT NOT NULL DEFAULT 0,
    price_per_sqm         DOUBLE PRECISION,
    market_median_sqm     DOUBLE PRECISION,
    market_sample_size    BIGINT,
    market_radius_km      DOUBLE PRECISION,
    published_at          BIGINT,
    scam_signals          TEXT,
    scam_override         TEXT,
    charges_included      BIGINT,
    charges               DOUBLE PRECISION,
    added_manually        BIGINT NOT NULL DEFAULT 0,
    currency              TEXT   NOT NULL DEFAULT 'EUR',
    hidden_as_duplicate   BIGINT NOT NULL DEFAULT 0,
    rent_median_sqm       DOUBLE PRECISION,
    rent_sample_size      BIGINT,
    rent_radius_km        DOUBLE PRECISION
  )`,
  `CREATE INDEX idx_listings_connectivity_at ON listings (connectivity_at)`,
  `CREATE INDEX idx_listings_connectivity_down ON listings (connectivity_max_down)`,
  `CREATE INDEX idx_listings_geo ON listings (latitude, longitude)`,
  `CREATE INDEX idx_listings_inactive_since ON listings (inactive_since)`,
  `CREATE UNIQUE INDEX idx_listings_job_hash ON listings (job_id, hash)`,
  `CREATE INDEX idx_listings_job_price ON listings (job_id, price)`,
  `CREATE INDEX idx_listings_job_visible ON listings (job_id, is_active, manually_deleted)`,
  `CREATE INDEX idx_listings_last_checked ON listings (last_checked_at)`,
  `CREATE INDEX idx_listings_last_price_check ON listings (last_price_check_at)`,
  // The same expression `jsonText('postgres', 'status', ['status'])` writes, so the filter uses it.
  `CREATE INDEX idx_listings_status ON listings (((status)::jsonb #>> '{status}'))`,
  `CREATE INDEX idx_listings_travel_times_at ON listings (travel_times_at)`,

  `CREATE TABLE configured_adapter (
    id         TEXT PRIMARY KEY,
    user_id    TEXT   NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    adapter_id TEXT   NOT NULL,
    name       TEXT   NOT NULL,
    fields     TEXT   NOT NULL DEFAULT '{}',
    visibility TEXT   NOT NULL DEFAULT 'private',
    created_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL
  )`,
  `CREATE INDEX idx_configured_adapter_user ON configured_adapter (user_id)`,

  `CREATE TABLE debug_logs (
    id        BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    ts        BIGINT NOT NULL,
    level     TEXT   NOT NULL,
    message   TEXT   NOT NULL,
    byte_size BIGINT NOT NULL
  )`,

  `CREATE TABLE listing_attachments (
    id         TEXT PRIMARY KEY,
    listing_id TEXT   NOT NULL REFERENCES listings (id) ON DELETE CASCADE,
    filename   TEXT   NOT NULL,
    mime_type  TEXT   NOT NULL,
    size       BIGINT NOT NULL,
    content    BYTEA  NOT NULL,
    created_at BIGINT NOT NULL
  )`,
  `CREATE INDEX idx_listing_attachments_listing ON listing_attachments (listing_id)`,

  `CREATE TABLE listing_media (
    listing_id        TEXT PRIMARY KEY REFERENCES listings (id) ON DELETE CASCADE,
    gallery           BYTEA,
    preview_mime      TEXT,
    preview_failed_at BIGINT,
    created_at        BIGINT NOT NULL,
    preview           BYTEA
  )`,

  `CREATE TABLE listing_price_history (
    id          TEXT PRIMARY KEY,
    listing_id  TEXT             NOT NULL REFERENCES listings (id) ON DELETE CASCADE,
    price       DOUBLE PRECISION NOT NULL,
    observed_at BIGINT           NOT NULL,
    source      TEXT
  )`,
  `CREATE INDEX idx_price_history_listing ON listing_price_history (listing_id, observed_at)`,

  `CREATE TABLE listing_travel_times (
    listing_id          TEXT             NOT NULL REFERENCES listings (id) ON DELETE CASCADE,
    label               TEXT             NOT NULL,
    origin_lat          DOUBLE PRECISION NOT NULL,
    origin_lng          DOUBLE PRECISION NOT NULL,
    transit_minutes     DOUBLE PRECISION,
    transit_transfers   BIGINT,
    car_minutes         DOUBLE PRECISION,
    car_distance_meters DOUBLE PRECISION,
    car_geometry        TEXT,
    bike_minutes        DOUBLE PRECISION,
    bike_geometry       TEXT,
    walk_minutes        DOUBLE PRECISION,
    walk_geometry       TEXT,
    transit_legs        TEXT,
    via_stops           TEXT,
    estimate_mode       TEXT,
    is_estimate         BIGINT NOT NULL DEFAULT 1,
    reference_time      BIGINT NOT NULL,
    computed_at         BIGINT NOT NULL,
    origin_name         TEXT,
    origin_ref          TEXT,
    PRIMARY KEY (listing_id, label)
  )`,
  `CREATE INDEX idx_travel_times_car ON listing_travel_times (car_minutes)`,
  `CREATE INDEX idx_travel_times_transit ON listing_travel_times (transit_minutes)`,

  `CREATE TABLE mcp_oauth_clients (
    id            TEXT PRIMARY KEY,
    name          TEXT,
    redirect_uris TEXT   NOT NULL,
    created_at    BIGINT NOT NULL
  )`,

  `CREATE TABLE mcp_oauth_access_tokens (
    token_hash TEXT PRIMARY KEY,
    family_id  TEXT   NOT NULL,
    client_id  TEXT   NOT NULL REFERENCES mcp_oauth_clients (id) ON DELETE CASCADE,
    user_id    TEXT   NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    resource   TEXT   NOT NULL,
    scopes     TEXT   NOT NULL,
    created_at BIGINT NOT NULL,
    expires_at BIGINT NOT NULL,
    revoked_at BIGINT
  )`,
  `CREATE INDEX idx_mcp_oauth_access_tokens_client ON mcp_oauth_access_tokens (client_id)`,
  `CREATE INDEX idx_mcp_oauth_access_tokens_expiry ON mcp_oauth_access_tokens (expires_at)`,
  `CREATE INDEX idx_mcp_oauth_access_tokens_family ON mcp_oauth_access_tokens (family_id)`,

  `CREATE TABLE mcp_oauth_authorization_codes (
    code_hash      TEXT PRIMARY KEY,
    client_id      TEXT   NOT NULL REFERENCES mcp_oauth_clients (id) ON DELETE CASCADE,
    user_id        TEXT   NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    redirect_uri   TEXT   NOT NULL,
    code_challenge TEXT   NOT NULL,
    resource       TEXT   NOT NULL,
    scopes         TEXT   NOT NULL,
    expires_at     BIGINT NOT NULL
  )`,
  `CREATE INDEX idx_mcp_oauth_authorization_codes_client ON mcp_oauth_authorization_codes (client_id)`,
  `CREATE INDEX idx_mcp_oauth_authorization_codes_expiry ON mcp_oauth_authorization_codes (expires_at)`,

  `CREATE TABLE mcp_oauth_refresh_tokens (
    token_hash TEXT PRIMARY KEY,
    family_id  TEXT   NOT NULL,
    client_id  TEXT   NOT NULL REFERENCES mcp_oauth_clients (id) ON DELETE CASCADE,
    user_id    TEXT   NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    resource   TEXT   NOT NULL,
    scopes     TEXT   NOT NULL,
    created_at BIGINT NOT NULL,
    expires_at BIGINT NOT NULL,
    revoked_at BIGINT
  )`,
  `CREATE INDEX idx_mcp_oauth_refresh_tokens_client ON mcp_oauth_refresh_tokens (client_id)`,
  `CREATE INDEX idx_mcp_oauth_refresh_tokens_expiry ON mcp_oauth_refresh_tokens (expires_at)`,
  `CREATE INDEX idx_mcp_oauth_refresh_tokens_family ON mcp_oauth_refresh_tokens (family_id)`,
  `CREATE INDEX idx_mcp_oauth_refresh_tokens_user ON mcp_oauth_refresh_tokens (user_id, client_id)`,

  `CREATE TABLE notification_feed_item (
    id          TEXT PRIMARY KEY,
    channel_id  TEXT   NOT NULL REFERENCES configured_adapter (id) ON DELETE CASCADE,
    kind        TEXT   NOT NULL,
    title       TEXT   NOT NULL,
    link        TEXT,
    description TEXT,
    image_url   TEXT,
    created_at  BIGINT NOT NULL
  )`,
  `CREATE INDEX idx_notification_feed_item_channel ON notification_feed_item (channel_id, created_at)`,

  `CREATE TABLE poi_places (
    cell_lat   DOUBLE PRECISION NOT NULL,
    cell_lng   DOUBLE PRECISION NOT NULL,
    category   TEXT             NOT NULL,
    places     TEXT             NOT NULL,
    fetched_at BIGINT           NOT NULL,
    PRIMARY KEY (cell_lat, cell_lng, category)
  )`,
  `CREATE INDEX idx_poi_places_fetched_at ON poi_places (fetched_at)`,

  `CREATE TABLE push_subscription (
    id              TEXT PRIMARY KEY,
    user_id         TEXT   NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    endpoint        TEXT   NOT NULL UNIQUE,
    p256dh          TEXT   NOT NULL,
    auth            TEXT   NOT NULL,
    origin          TEXT,
    user_agent      TEXT,
    created_at      BIGINT NOT NULL,
    last_success_at BIGINT,
    last_error      TEXT
  )`,
  `CREATE INDEX idx_push_subscription_user ON push_subscription (user_id)`,

  `CREATE TABLE schema_migrations (
    id          BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    name        TEXT   NOT NULL UNIQUE,
    checksum    TEXT   NOT NULL,
    applied_at  TEXT   NOT NULL DEFAULT to_char(timezone('UTC', now()), 'YYYY-MM-DD HH24:MI:SS'),
    duration_ms BIGINT NOT NULL DEFAULT 0
  )`,
  `CREATE INDEX idx_schema_migrations_applied_at ON schema_migrations (applied_at)`,

  `CREATE TABLE sessions (
    sid        TEXT PRIMARY KEY,
    data       TEXT   NOT NULL,
    expires_at BIGINT NOT NULL,
    user_id    TEXT
  )`,
  `CREATE INDEX idx_sessions_expires ON sessions (expires_at)`,
  `CREATE INDEX idx_sessions_user_id ON sessions (user_id)`,

  `CREATE TABLE settings (
    id          TEXT PRIMARY KEY,
    create_date BIGINT NOT NULL,
    user_id     TEXT,
    name        TEXT   NOT NULL,
    value       TEXT   NOT NULL
  )`,
  `CREATE UNIQUE INDEX idx_settings_name_user_id ON settings (name, COALESCE(user_id, 'GLOBAL_SETTING'))`,

  `CREATE TABLE user_passkey (
    user_id        TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    credential_id  TEXT   NOT NULL UNIQUE,
    public_key     BYTEA  NOT NULL,
    counter        BIGINT NOT NULL DEFAULT 0,
    transports     TEXT,
    rp_id          TEXT   NOT NULL,
    created_at     BIGINT NOT NULL,
    last_used_at   BIGINT,
    locks_password BIGINT NOT NULL DEFAULT 0
  )`,

  `CREATE TABLE watch_list (
    id         TEXT PRIMARY KEY,
    listing_id TEXT NOT NULL REFERENCES listings (id) ON DELETE CASCADE,
    user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE
  )`,
  `CREATE UNIQUE INDEX idx_watch_list ON watch_list (listing_id, user_id)`,
];

/**
 * Fredy's own SQL functions. SQLite gets them from JavaScript when a connection opens
 * (`sqlFunctions.js`); PostgreSQL keeps them in the database.
 *
 * `fredy_address_has_place` follows `matchesExcludedLocation`: both texts trimmed, NFC-normalised
 * and lower-cased, the place as a whole word where letters and digits are word characters, every
 * other character of the place taken literally, "no address found" never matching, NULL giving 0.
 * Folding case beyond ASCII uses the database's locale, which a UTF-8 database has.
 */
const FUNCTIONS = [
  String.raw`CREATE FUNCTION fredy_address_has_place(address text, place text) RETURNS integer
    LANGUAGE plpgsql IMMUTABLE AS $fn$
    DECLARE
      a text;
      p text;
    BEGIN
      IF address IS NULL OR place IS NULL THEN
        RETURN 0;
      END IF;
      p := lower(normalize(regexp_replace(place, '^[[:space:]]+|[[:space:]]+$', '', 'g'), NFC));
      a := lower(normalize(regexp_replace(address, '^[[:space:]]+|[[:space:]]+$', '', 'g'), NFC));
      IF p = '' OR a = '' OR a = 'no address found' THEN
        RETURN 0;
      END IF;
      RETURN CASE
        WHEN a ~ ('(^|[^[:alnum:]])' || regexp_replace(p, '([^[:alnum:][:space:]])', '\\\1', 'g') || '($|[^[:alnum:]])')
        THEN 1 ELSE 0 END;
    END
    $fn$`,
  // For `isJsonArray`: PostgreSQL 16 has `IS JSON ARRAY`, 14 and 15 do not.
  `CREATE FUNCTION fredy_is_json_array(value text) RETURNS boolean
    LANGUAGE plpgsql IMMUTABLE AS $fn$
    BEGIN
      RETURN value IS NOT NULL AND jsonb_typeof(value::jsonb) = 'array';
    EXCEPTION WHEN invalid_text_representation THEN
      RETURN false;
    END
    $fn$`,
];

/**
 * The global settings migrations 0 to 63 give a fresh SQLite install, with the same values.
 *
 * @returns {[string, unknown][]}
 */
function startingSettings() {
  return [
    ['interval', '60'],
    ['port', 9998],
    ['workingHours', { from: '', to: '' }],
    ['demoMode', false],
    ['analyticsEnabled', true],
    ['provider_details', []],
    ['baseUrl', guessBaseUrl(9998)],
    ['listingRetentionDays', 14],
    ['priceTrackingEnabled', false],
    ['priceCheckIntervalDays', 7],
    ['priceChangeThresholdPercent', 1],
    ['priceCheckLimitPerRun', 100],
    ['travelTimeLimitPerRun', 500],
    ['travelTimeMaxAgeDays', 30],
    ['travelTimeMaxMinutes', 90],
    ['travelTimeStreetLookupsPerRun', 15],
    ['motisBaseUrl', 'https://api.transitous.org/api'],
    ['connectivityEnabled', true],
    ['connectivitySources', { 'de-bba': true, 'ch-bakom': true }],
    ['connectivityLimitPerRun', 200],
    ['connectivityMaxAgeDays', 180],
    ['poiEnabled', true],
    ['overpassBaseUrl', 'https://overpass-api.de/api/interpreter'],
    ['poiLookupsPerRun', 40],
    ['poiCacheMaxAgeDays', 30],
    ['listingAttachmentMaxMb', 10],
    ['listingAttachmentMaxPerListing', 20],
  ];
}

/**
 * Schema migrations from 64 on add to or change on PostgreSQL, with their types. The baseline alone
 * no longer describes those, and {@link postgresColumnTypes} has to.
 *
 * @type {Record<string, Record<string, string>>}
 */
const MIGRATED_SCHEMA = {
  notification_feed_item: { seq: 'BIGINT' }, // migration 64
  user_oidc_identity: {
    user_id: 'TEXT',
    issuer: 'TEXT',
    subject: 'TEXT',
    created_at: 'BIGINT',
  }, // migration 66
};

/**
 * The type of every column a migrated PostgreSQL database has, read from the statements above, for
 * telling which SQLite values PostgreSQL would refuse before a database exists to ask. A test holds
 * this against a real migrated database.
 *
 * @returns {Record<string, Record<string, string>>} Table → column → type, e.g. 'DOUBLE PRECISION'.
 */
export function postgresColumnTypes() {
  const types = {};
  for (const statement of TABLES) {
    const table = statement.match(/^CREATE TABLE (\w+) \(/)?.[1];
    if (table == null) continue;
    const columns = (types[table] = {});
    for (const line of statement.split('\n').slice(1)) {
      const column = line.match(/^\s+(\w+)\s+(DOUBLE PRECISION|TEXT|BIGINT|BYTEA)\b/);
      if (column != null) columns[column[1]] = column[2];
    }
  }
  for (const [table, columns] of Object.entries(MIGRATED_SCHEMA)) {
    types[table] ??= {};
    Object.assign(types[table], columns);
  }
  return types;
}

/**
 * @param {{ execute: (sql: string, params?: object) => Promise<unknown> }} tx
 */
export async function up(tx) {
  for (const statement of [...TABLES, ...FUNCTIONS]) {
    await tx.execute(statement);
  }
  const now = Date.now();
  for (const [name, value] of startingSettings()) {
    await tx.execute(
      `INSERT INTO settings (id, create_date, user_id, name, value) VALUES (@id, @now, NULL, @name, @value)`,
      { id: nanoid(), now, name, value: JSON.stringify(value) },
    );
  }
}

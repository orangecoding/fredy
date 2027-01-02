/*
 * Copyright (c) 2027 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import Fastify from 'fastify';
import fastifyHelmet from '@fastify/helmet';
import fastifyCookie from '@fastify/cookie';
import fastifySession from '@fastify/session';
import fastifyStatic from '@fastify/static';
import path from 'path';
import { getDirName } from '../utils.js';
import { getSettings, getOrCreateSessionSecret } from '../services/storage/settingsStorage.js';
import { SqliteSessionStore } from '../services/storage/sessionStore.js';
import { maintenanceGate } from '../services/storage/migration/maintenance.js';
import { databaseErrorHandler } from './databaseErrorHandler.js';
import logger from '../services/logger.js';
import { authHook, adminHook, createSessionOptions } from './security.js';
import { proxyAuthHook } from './proxyAuth.js';
import { staticFileHeaders } from './staticHeaders.js';

import loginPlugin from './routes/loginRoute.js';
import oidcPlugin from './routes/oidcRoute.js';
import demoPlugin from './routes/demoRouter.js';
import jobPlugin from './routes/jobRouter.js';
import versionPlugin from './routes/versionRouter.js';
import listingsPlugin from './routes/listingsRouter.js';
import listingAttachmentsPlugin from './routes/listingAttachmentsRouter.js';
import dashboardPlugin from './routes/dashboardRouter.js';
import financePlugin from './routes/financeRouter.js';
import userSettingsPlugin from './routes/userSettingsRoute.js';
import mcpOAuthGrantsPlugin from './routes/mcpOAuthGrantsRoute.js';
import mcpServerSettingsPlugin from './routes/mcpServerSettingsRoute.js';
import trackingPlugin from './routes/trackingRoute.js';
import tourPlugin from './routes/tourRouter.js';
import transitPlugin from './routes/transitRoute.js';
import generalSettingsPlugin from './routes/generalSettingsRoute.js';
import backupPlugin from './routes/backupRouter.js';
import debugPlugin, { registerDebugPublicProbe } from './routes/debugRouter.js';
import userPlugin from './routes/userRoute.js';
import priceTrackingPlugin from './routes/priceTrackingRouter.js';
import notificationAdapterPlugin from './routes/notificationAdapterRouter.js';
import notificationChannelPlugin from './routes/notificationChannelRouter.js';
import providerPlugin from './routes/providerRouter.js';
import feedPlugin from './routes/feedRouter.js';
import pushPlugin from './routes/pushRouter.js';
import passkeyPlugin from './routes/passkeyRoute.js';
import databasePlugin from './routes/databaseRouter.js';
import { registerMcpRoutes } from '../mcp/mcpHttpRoute.js';
import { registerMcpOAuthRoutes } from '../mcp/mcpOAuthRoute.js';

const settings = await getSettings();
const PORT = settings.port || 9998;
const sessionSecret = await getOrCreateSessionSecret();

const fastify = Fastify({
  logger: false,
  bodyLimit: 50 * 1024 * 1024, // 50 MB for backup uploads
  // Fredy is nearly always deployed behind a reverse proxy (Docker + nginx/Traefik), where the
  // socket address is the proxy's. With this, `request.ip` follows X-Forwarded-For, which is what
  // the login rate limiter counts against - previously it read the header itself, so an attacker
  // could reset their own counter by varying it, and a deployment without the header locked every
  // user out through the one shared proxy address.
  trustProxy: settings.trustProxy ?? true,
});

// While the database is being migrated, requests that write answer 503 (see maintenance.js). First,
// so that nothing else runs for them.
fastify.addHook('onRequest', maintenanceGate);

// Before any plugin is registered, so that every route answers 503 while PostgreSQL is away.
fastify.setErrorHandler(databaseErrorHandler);

// Security headers (CSP disabled to avoid breaking the SPA)
await fastify.register(fastifyHelmet, { contentSecurityPolicy: false });

// Cookie + session (SQLite-backed store, signed cookie).
//
// The cookie's maxAge is fixed at registration time and cannot follow the `sessionTTL` setting
// when an admin changes it later, so it is set to a generous ceiling and security.js does the
// real expiry check per request against the live setting. The cookie therefore outlives the
// session, which is harmless: isUnauthorized() rejects it and the client is sent to the login
// screen. Previously both used a value snapshotted at startup, so changing sessionTTL in the UI
// appeared to work and did nothing until a restart.
//
// The cookie's `secure` flag is decided per request (see createSessionCookieOptions), because one
// instance is commonly reached both through an https proxy and directly over http. A session is
// only written when it changed (see createSessionOptions).
await fastify.register(fastifyCookie);
await fastify.register(
  fastifySession,
  createSessionOptions({
    secret: sessionSecret,
    // Sessions live in SQLite rather than in the library's default in-memory map: that map is lost
    // on restart (so every upgrade logs everyone out), grows for the life of the process with
    // nothing evicting expired entries, and rules out running more than one process.
    store: new SqliteSessionStore(),
  }),
);

// Reverse-proxy sign-in (off by default). Global rather than per route group so the public
// login probe and the protected API agree on who is signed in; see proxyAuth.js.
fastify.addHook('preHandler', proxyAuthHook);

// Serve the React SPA from ui/public/
await fastify.register(fastifyStatic, {
  root: path.join(getDirName(), '../ui/public'),
  wildcard: false,
  // sw.js and the manifest must be revalidated, see staticHeaders.js.
  setHeaders: staticFileHeaders,
});

// Public routes - no auth required
fastify.register(loginPlugin, { prefix: '/api/login' });
fastify.register(oidcPlugin, { prefix: '/api/login/oidc' });
fastify.register(demoPlugin, { prefix: '/api/demo' });

// User-authenticated routes
fastify.register(async (app) => {
  app.addHook('preHandler', authHook);
  app.register(jobPlugin, { prefix: '/api/jobs' });
  app.register(notificationAdapterPlugin, { prefix: '/api/jobs/notificationAdapter' });
  app.register(notificationChannelPlugin, { prefix: '/api/notificationChannels' });
  app.register(providerPlugin, { prefix: '/api/jobs/provider' });
  app.register(versionPlugin, { prefix: '/api/version' });
  app.register(listingsPlugin, { prefix: '/api/listings' });
  // Same prefix, separate plugin: the attachment routes take raw file bytes, and a content type
  // parser registered inside its own plugin cannot reach the JSON routes next door.
  app.register(listingAttachmentsPlugin, { prefix: '/api/listings' });
  app.register(dashboardPlugin, { prefix: '/api/dashboard' });
  app.register(financePlugin, { prefix: '/api/finance' });
  app.register(userSettingsPlugin, { prefix: '/api/user/settings' });
  app.register(mcpOAuthGrantsPlugin, { prefix: '/api/user/mcp-oauth-grants' });
  app.register(mcpServerSettingsPlugin, { prefix: '/api/user/mcp-server' });
  app.register(pushPlugin, { prefix: '/api/user/push' });
  app.register(passkeyPlugin, { prefix: '/api/user/passkey' });
  app.register(trackingPlugin, { prefix: '/api/tracking' });
  app.register(tourPlugin, { prefix: '/api/tour' });
  app.register(transitPlugin, { prefix: '/api/transit' });
  app.register(generalSettingsPlugin, { prefix: '/api/admin/generalSettings' });
  // The lightweight /api/debug/active probe used by the app-wide red banner. Lives
  // here (under authHook, NOT adminHook) so non-admin users also see the warning
  // banner when an admin has enabled the feature, without exposing the rest of the
  // settings payload.
  app.register(
    async (sub) => {
      registerDebugPublicProbe(sub);
    },
    { prefix: '/api/debug' },
  );
});

// Admin-only routes
fastify.register(async (app) => {
  app.addHook('preHandler', authHook);
  app.addHook('preHandler', adminHook);
  app.register(backupPlugin, { prefix: '/api/admin/backup' });
  app.register(databasePlugin, { prefix: '/api/admin/database' });
  app.register(debugPlugin, { prefix: '/api/admin/debug' });
  app.register(userPlugin, { prefix: '/api/admin/users' });
  app.register(priceTrackingPlugin, { prefix: '/api/admin/price-tracking' });
});

// MCP Streamable HTTP (Bearer token auth - no session)
await registerMcpOAuthRoutes(fastify);
registerMcpRoutes(fastify);

// RSS feeds of the rss notification channels (token in the path - feed readers cannot sign in)
fastify.register(feedPlugin, { prefix: '/api/feed' });

// SPA fallback - serve index.html for all non-API GET requests
fastify.setNotFoundHandler((request, reply) => {
  if (!request.url.startsWith('/api/')) {
    return reply.sendFile('index.html');
  }
  return reply.code(404).send({ error: 'Not found' });
});

await fastify.listen({ port: PORT, host: '0.0.0.0' });
logger.debug(`Started API service on port ${PORT}`);

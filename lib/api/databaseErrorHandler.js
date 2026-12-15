/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

/**
 * Fastify error handler: a route whose PostgreSQL server is away answers 503 "Database not
 * reachable" (the driver marks those errors `unreachable`); the pool reconnects on its own once the
 * server is back. Every other error goes on to Fastify's own handler, unchanged - throwing from
 * here hands it there.
 *
 * @param {Error & { unreachable?: true }} error
 * @param {import('fastify').FastifyRequest} request
 * @param {import('fastify').FastifyReply} reply
 */
export function databaseErrorHandler(error, request, reply) {
  if (error?.unreachable === true) return reply.code(503).send({ error: 'Database not reachable' });
  throw error;
}

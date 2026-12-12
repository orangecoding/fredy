/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { getNotificationAdapters } from '../../utils.js';
import { testDraft } from '../../services/channels/channelService.js';
import { sendFailure } from '../../services/serviceResult.js';

const notificationAdapter = await getNotificationAdapters();

/**
 * @param {import('fastify').FastifyInstance} fastify
 */
export default async function notificationAdapterPlugin(fastify) {
  fastify.get('/', async () => {
    return notificationAdapter.map((adapter) => adapter.config).filter(Boolean);
  });

  // Every rule a test is held to lives in `channelService`, next to the one for a stored channel.
  fastify.post('/try', async (request, reply) => {
    const { id, fields } = request.body ?? {};
    const tested = await testDraft(request.currentUser, id, fields);
    if (!tested.ok) return sendFailure(reply, tested);
    return reply.send();
  });
}

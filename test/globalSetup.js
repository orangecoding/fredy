/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { download as downloadClearcote } from 'clearcote';

/**
 * Vitest global setup - runs once in the main process before any workers start.
 * Downloads and verifies the stealth Chromium binary (Clearcote's open build), and fetches it again
 * when the installation is partial or damaged, so the live tests never wait on a download.
 * Skipped in offline mode because the browser is fully mocked there.
 */
export async function setup() {
  if (process.env.TEST_MODE === 'offline') return;
  await downloadClearcote();
}

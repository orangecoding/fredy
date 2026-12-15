/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

/**
 * Simple in-memory running state registry for jobs.
 * Prevents concurrent execution of the same job within a single process.
 * This registry is reset on process restart.
 * @type {Map<string, string>} job id to the job's name, which a database migration shows while it waits
 */
const running = new Map();

/**
 * Check if a job is currently marked as running.
 * @param {string} jobId
 * @returns {boolean}
 */
export function isRunning(jobId) {
  return running.has(jobId);
}

/**
 * Try to mark a job as running.
 * If it was already running, returns false and does not modify the registry.
 * @param {string} jobId
 * @param {string} [name] - The job's name, shown while a database migration waits for the job.
 * @returns {boolean} true if the job was successfully marked as running
 */
export function markRunning(jobId, name = jobId) {
  if (running.has(jobId)) return false;
  running.set(jobId, name);
  return true;
}

/**
 * The names of the jobs running now.
 * @returns {string[]}
 */
export function runningJobNames() {
  return [...running.values()];
}

/**
 * Mark a job as finished (remove from the running registry).
 * @param {string} jobId
 * @returns {void}
 */
export function markFinished(jobId) {
  running.delete(jobId);
}

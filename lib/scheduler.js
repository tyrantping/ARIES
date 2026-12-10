'use strict';

/**
 * lib/scheduler.js — simple setInterval-based scheduler.
 * schedule(name, hours, fn), start/stop. Used by Evolve periodic checks.
 * No extra dependencies.
 */

const logger = require('./logger');

const jobs = new Map(); // name -> { hours, fn, timer, lastRun }

function schedule(name, hours, fn) {
  if (typeof fn !== 'function') throw new Error('scheduler: fn must be a function');
  if (!hours || hours <= 0) throw new Error('scheduler: hours must be > 0');
  stop(name);
  const job = { name, hours, fn, timer: null, lastRun: null };
  jobs.set(name, job);
  return job;
}

function start(name) {
  const job = jobs.get(name);
  if (!job) throw new Error(`scheduler: no job named "${name}"`);
  if (job.timer) return job; // already running
  const intervalMs = job.hours * 60 * 60 * 1000;
  job.timer = setInterval(() => {
    job.lastRun = new Date().toISOString();
    Promise.resolve()
      .then(() => job.fn())
      .catch((err) => logger.error('scheduler', `Job "${name}" failed: ${err.message}`));
  }, intervalMs);
  if (job.timer.unref) job.timer.unref();
  logger.info('scheduler', `Started job "${name}" (every ${job.hours}h)`);
  return job;
}

function startAll() {
  for (const name of jobs.keys()) start(name);
}

function stop(name) {
  const job = jobs.get(name);
  if (job && job.timer) {
    clearInterval(job.timer);
    job.timer = null;
  }
}

function stopAll() {
  for (const name of jobs.keys()) stop(name);
}

/** Run a job once immediately (used by tests / manual triggers). */
async function runNow(name) {
  const job = jobs.get(name);
  if (!job) throw new Error(`scheduler: no job named "${name}"`);
  job.lastRun = new Date().toISOString();
  return job.fn();
}

function listJobs() {
  return [...jobs.values()].map((j) => ({
    name: j.name,
    hours: j.hours,
    running: !!j.timer,
    lastRun: j.lastRun,
  }));
}

module.exports = { schedule, start, startAll, stop, stopAll, runNow, listJobs };

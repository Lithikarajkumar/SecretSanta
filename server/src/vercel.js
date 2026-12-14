'use strict';

/**
 * Vercel Functions entry (api/index.js re-exports this). The Express app and
 * the MongoDB connection are created once per warm instance and reused.
 * Rate limits use MongoDB so they hold across instances.
 */
const { loadConfig } = require('./config');
const { connect, mongoose } = require('./db');
const { createApp } = require('./app');
const { SantaUser, randomPin } = require('./models/SantaUser');
const { Task } = require('./models/Task');
const { MongoRateLimitStore } = require('./rateLimitStore');

let ready = null;

function init() {
  if (!ready) {
    ready = (async () => {
      const config = loadConfig();
      if (mongoose.connection.readyState !== 1) {
        // Small pool: many short-lived instances share one Atlas cluster.
        await connect(config.mongoUri, { maxPoolSize: 5, minPoolSize: 0 });
      }
      await Promise.all([SantaUser.syncIndexes(), Task.syncIndexes(), MongoRateLimitStore.ensureIndexes()]);
      const withoutPin = await SantaUser.find({ $or: [{ pin: { $exists: false } }, { pin: '' }] }, { _id: 1 }).lean();
      if (withoutPin.length) {
        await SantaUser.bulkWrite(withoutPin.map((u) => ({ updateOne: { filter: { _id: u._id }, update: { $set: { pin: randomPin() } } } })));
      }
      return createApp(config, { clientDist: null, storeFor: (prefix) => new MongoRateLimitStore(prefix) });
    })().catch((err) => {
      ready = null; // try again on the next request
      throw err;
    });
  }
  return ready;
}

module.exports = async function handler(req, res) {
  let app;
  try {
    app = await init();
  } catch (err) {
    // Configuration or database problems: log details, tell the client nothing internal.
    console.error('[startup]', err && err.message ? err.message : err);
    res.statusCode = 503;
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'no-store');
    res.end(JSON.stringify({ error: 'The service is starting up or unavailable. Please try again in a moment.' }));
    return;
  }
  return app(req, res);
};

'use strict';

const { loadConfig } = require('./config');
const { connect, mongoose } = require('./db');
const { createApp } = require('./app');
const { SantaUser, randomPin } = require('./models/SantaUser');
const { Task } = require('./models/Task');

async function main() {
  const config = loadConfig();
  await connect(config.mongoUri);
  // Creates unique indexes if missing and backfills PINs for legacy users.
  await Promise.all([SantaUser.syncIndexes(), Task.syncIndexes()]);
  const withoutPin = await SantaUser.find({ $or: [{ pin: { $exists: false } }, { pin: '' }] }, { _id: 1 }).lean();
  if (withoutPin.length) {
    await SantaUser.bulkWrite(withoutPin.map((u) => ({ updateOne: { filter: { _id: u._id }, update: { $set: { pin: randomPin() } } } })));
  }

  const app = createApp(config);
  const server = app.listen(config.port, () => {
    console.log(`Secret Santa listening on port ${config.port} (${config.env})`);
  });

  const shutdown = (sig) => {
    console.log(`${sig} received, shutting down`);
    server.close(() => mongoose.disconnect().finally(() => process.exit(0)));
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});

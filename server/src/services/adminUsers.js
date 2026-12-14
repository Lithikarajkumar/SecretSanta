'use strict';

const { Types } = require('mongoose');
const { SantaUser } = require('../models/SantaUser');
const { Task } = require('../models/Task');

/**
 * Admin operations. Rule: a santaKey is only ever changed by an explicit admin
 * action on that one person. Nothing here changes anyone else's santaKey as a
 * side effect; conflicting requests are refused with a clear message instead.
 */
class AdminError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
    this.expose = true;
  }
}

const isDuplicateKey = (err) => err && err.code === 11000;

function duplicateMessage(err) {
  if (err && err.keyPattern && err.keyPattern.name) {
    return 'Someone with that name is already registered.';
  }
  return 'Someone with that email is already registered.';
}

async function updateUser(id, fields) {
  const set = {};
  const unset = {};
  for (const k of ['name', 'pin', 'funnyTitle', 'guessQuote']) {
    if (fields[k] !== undefined) set[k] = fields[k];
  }
  if (fields.email !== undefined) {
    if (fields.email === null || fields.email === '') unset.email = 1;
    else set.email = fields.email;
  }
  const update = {};
  if (Object.keys(set).length) update.$set = set;
  if (Object.keys(unset).length) update.$unset = unset;
  try {
    const u = await SantaUser.findByIdAndUpdate(id, update, { returnDocument: 'after', runValidators: true }).lean();
    if (!u) throw new AdminError(404, 'That person no longer exists.');
    return u;
  } catch (err) {
    if (isDuplicateKey(err)) throw new AdminError(409, duplicateMessage(err));
    throw err;
  }
}

/** Delete a person, refused while someone is buying for them. */
async function deleteUser(id) {
  const u = await SantaUser.findById(id, { name: 1 }).lean();
  if (!u) throw new AdminError(404, 'That person no longer exists.');
  const santas = await SantaUser.find({ santaKey: u._id }, { name: 1 }).lean();
  if (santas.length) {
    const who = santas.map((s) => s.name).join(', ');
    throw new AdminError(
      409,
      `${who} is buying a gift for ${u.name}. Change ${who}'s giftee first, then delete ${u.name}.`
    );
  }
  await SantaUser.deleteOne({ _id: u._id });
  await Task.deleteMany({ $or: [{ santaId: u._id }, { assigneeId: u._id }] });
  return { deleted: u.name };
}

/**
 * Set who `id` gifts (or clear it with `gifteeId = null`). santaKey is unique,
 * so a giftee someone else already has is refused rather than swapped.
 */
async function changeSantaKey(id, gifteeId) {
  if (gifteeId && String(gifteeId) === String(id)) {
    throw new AdminError(400, 'Someone cannot be their own Secret Santa.');
  }
  const me = await SantaUser.findById(id, { name: 1, santaKey: 1 }).lean();
  if (!me) throw new AdminError(404, 'That person no longer exists.');

  if (!gifteeId) {
    await SantaUser.updateOne({ _id: me._id }, { $unset: { santaKey: 1 } });
    await Task.deleteOne({ santaId: me._id });
    return { santaKey: null, gifteeName: null };
  }

  const target = new Types.ObjectId(String(gifteeId));
  const giftee = await SantaUser.findById(target, { name: 1 }).lean();
  if (!giftee) throw new AdminError(404, 'The chosen giftee no longer exists.');

  const taken = async () => {
    const holder = await SantaUser.findOne({ santaKey: target, _id: { $ne: me._id } }, { name: 1 }).lean();
    return holder
      ? new AdminError(409, `${holder.name} is already gifting ${giftee.name}. Pick someone who is still free.`)
      : null;
  };
  const conflict = await taken();
  if (conflict) throw conflict;

  try {
    await SantaUser.updateOne({ _id: me._id }, { $set: { santaKey: target } });
  } catch (err) {
    // Someone revealed and took this giftee a moment ago.
    if (isDuplicateKey(err)) throw (await taken()) || new AdminError(409, `${giftee.name} was just taken. Pick someone else.`);
    throw err;
  }
  if (!me.santaKey || !me.santaKey.equals(target)) {
    await Task.deleteOne({ santaId: me._id });
  }
  return { santaKey: String(target), gifteeName: giftee.name };
}

/** Admin-only: remove every santaKey (and tasks) so everyone reveals again from scratch. */
async function resetAllSantaKeys() {
  const r = await SantaUser.updateMany({ santaKey: { $exists: true } }, { $unset: { santaKey: 1 } });
  await Task.deleteMany({});
  return { cleared: r.modifiedCount };
}

/** Admin-only: remove every person and every task. */
async function deleteAllUsers() {
  const r = await SantaUser.deleteMany({});
  await Task.deleteMany({});
  return { deleted: r.deletedCount };
}

module.exports = { updateUser, deleteUser, changeSantaKey, resetAllSantaKeys, deleteAllUsers, AdminError };

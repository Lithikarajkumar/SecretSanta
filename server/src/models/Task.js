'use strict';

const { Schema, model } = require('mongoose');

/**
 * A task assigned by a Secret Santa (santaId) to their assigned child (assigneeId).
 * santaId is strictly secret and only exposed to admins.
 * Each Santa can assign at most one task (enforced by unique index on santaId).
 */
const TaskSchema = new Schema(
  {
    santaId: { type: Schema.Types.ObjectId, ref: 'SantaUser', required: true },
    assigneeId: { type: Schema.Types.ObjectId, ref: 'SantaUser', required: true },
    description: { type: String, required: true, trim: true, minlength: 1, maxlength: 300 },
  },
  { versionKey: false, timestamps: true }
);

TaskSchema.index({ santaId: 1 }, { unique: true, name: 'santa_one_task_unique' });
TaskSchema.index({ assigneeId: 1 }, { name: 'assignee_idx' });

const Task = model('Task', TaskSchema, 'tasks');

module.exports = { Task };

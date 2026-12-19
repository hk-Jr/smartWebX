import mongoose from 'mongoose';
import { env } from './env.js';

mongoose.set('strictQuery', true);

const READY_STATE_LABELS = Object.freeze({
  0: 'disconnected',
  1: 'connected',
  2: 'connecting',
  3: 'disconnecting',
});

/**
 * Connect Mongoose to MongoDB using the configured URI.
 * Reuses an existing active connection when already connected.
 * @param {string} [uri]
 * @returns {Promise<typeof mongoose>}
 */
export async function connectDatabase(uri = env.mongoUri) {
  if (mongoose.connection.readyState === 1) {
    return mongoose;
  }

  return mongoose.connect(uri, {
    serverSelectionTimeoutMS: 5000,
    connectTimeoutMS: 5000,
  });
}

/**
 * Gracefully close the active Mongoose connection if open.
 * @returns {Promise<void>}
 */
export async function disconnectDatabase() {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
}

/**
 * Return the current MongoDB connection state for composite health checks.
 * @returns {{ connected: boolean, state: string, dbName: string | null }}
 */
export function getDatabaseStatus() {
  const readyState = mongoose.connection.readyState;
  const connected = readyState === 1;
  return {
    connected,
    state: READY_STATE_LABELS[readyState] ?? 'unknown',
    dbName: connected
      ? mongoose.connection.db?.databaseName || mongoose.connection.name || null
      : null,
  };
}

export default {
  connectDatabase,
  disconnectDatabase,
  getDatabaseStatus,
};

import mongoose from 'mongoose';
import { config } from './config.js';
import { validateCpanelConnectorSettings } from './cpanel-connector.js';
import { CpanelRepairConnector } from './models.js';

let connectionPromise;

async function prepareCpanelConnectorCollection() {
  const collectionName = CpanelRepairConnector.collection.collectionName;
  const collectionExists = await mongoose.connection.db
    .listCollections({ name: collectionName }, { nameOnly: true })
    .hasNext();
  if (!collectionExists) await CpanelRepairConnector.createCollection();
  await CpanelRepairConnector.init();
  const collection = CpanelRepairConnector.collection;
  const legacyRecords = { $or: [{ serverId: { $exists: false } }, { serverId: null }, { serverId: '' }] };
  if (await collection.countDocuments(legacyRecords)) {
    let legacyOrigin;
    try {
      legacyOrigin = new URL(config.repairConnectors.legacyCpanelApiUrl).origin;
    } catch {
      throw new Error('Legacy cPanel connector records need CPANEL_API_URL set temporarily to their original server and that server included in CPANEL_API_SERVERS.');
    }
    const connectorSettings = validateCpanelConnectorSettings();
    const matchingServers = connectorSettings.configured
      ? connectorSettings.servers.filter((server) => server.apiUrl.origin === legacyOrigin)
      : [];
    if (matchingServers.length !== 1) {
      throw new Error('Could not map legacy cPanel connector records. Keep their original CPANEL_API_URL temporarily and include that server exactly once in CPANEL_API_SERVERS.');
    }
    await collection.updateMany(legacyRecords, { $set: { serverId: matchingServers[0].id } });
  }

  const indexes = await collection.indexes();
  const legacyUsernameIndex = indexes.find((index) => index.unique && Object.keys(index.key).length === 1 && index.key.username === 1);
  if (legacyUsernameIndex) await collection.dropIndex(legacyUsernameIndex.name);
  await collection.createIndex({ serverId: 1, username: 1 }, { unique: true });
}

export async function connectDatabase() {
  if (!connectionPromise) {
    const connection = mongoose.connection.readyState === 1
      ? Promise.resolve(mongoose.connection)
      : mongoose.connect(config.mongoUri);
    connectionPromise = connection
      .then(async (connected) => {
        await prepareCpanelConnectorCollection();
        console.log(`MongoDB connected: ${mongoose.connection.name}`);
        return connected;
      })
      .catch((error) => {
        connectionPromise = undefined;
        throw error;
      });
  }
  return connectionPromise;
}

export async function disconnectDatabase() {
  await mongoose.disconnect();
}

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { config } from './config.js';

const usernamePattern = /^[a-z0-9_]{1,16}$/;

export function validateCpanelConnectorSettings(settings = config.repairConnectors) {
  let serverList;
  try {
    serverList = Array.isArray(settings.cpanelApiServers)
      ? settings.cpanelApiServers
      : JSON.parse(settings.cpanelApiServers || 'null');
  } catch {
    return { configured: false, message: 'Set CPANEL_API_SERVERS to a valid JSON list of cPanel API servers.' };
  }
  if (!Array.isArray(serverList) || !serverList.length) {
    return { configured: false, message: 'Add at least one cPanel API server to CPANEL_API_SERVERS.' };
  }
  if (!/^[\da-f]{64}$/i.test(settings.credentialEncryptionKey || '')) {
    return { configured: false, message: 'Set REPAIR_CREDENTIAL_ENCRYPTION_KEY to a private 32-byte hexadecimal key on the API server.' };
  }

  const ids = new Set();
  const servers = [];
  for (const entry of serverList) {
    const id = String(entry?.id || '').trim().toLowerCase();
    const label = String(entry?.label || '').trim();
    if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(id) || !label || label.length > 80 || ids.has(id)) {
      return { configured: false, message: 'Each cPanel API server needs a unique simple id and a label of at most 80 characters.' };
    }
    let apiUrl;
    try {
      apiUrl = new URL(entry.apiUrl);
    } catch {
      return { configured: false, message: `The cPanel API URL for server "${id}" is invalid.` };
    }
    if (apiUrl.protocol !== 'https:' || apiUrl.port !== '2083' || apiUrl.username || apiUrl.password || apiUrl.search || apiUrl.hash || !['', '/'].includes(apiUrl.pathname)) {
      return { configured: false, message: `The cPanel API URL for server "${id}" must be an HTTPS origin on port 2083, without a path or credentials.` };
    }
    ids.add(id);
    servers.push({ id, label, apiUrl });
  }
  return { configured: true, servers, key: Buffer.from(settings.credentialEncryptionKey, 'hex') };
}

export function isValidCpanelUsername(username) {
  return usernamePattern.test(String(username || '').trim().toLowerCase());
}

export function encryptCpanelToken(token, key) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  return {
    tokenCiphertext: ciphertext.toString('base64'),
    tokenIv: iv.toString('base64'),
    tokenAuthTag: cipher.getAuthTag().toString('base64')
  };
}

export function decryptCpanelToken(record, key) {
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(record.tokenIv, 'base64'));
  decipher.setAuthTag(Buffer.from(record.tokenAuthTag, 'base64'));
  return Buffer.concat([
    decipher.update(Buffer.from(record.tokenCiphertext, 'base64')),
    decipher.final()
  ]).toString('utf8');
}

function normalizedDomain(value) {
  return String(value || '').trim().toLowerCase().replace(/\.$/, '');
}

function domainInfoData(payload) {
  const result = payload?.result || payload;
  if (Number(result?.status ?? payload?.status) !== 1) {
    throw new Error('cPanel rejected this token or the DomainInfo API request.');
  }
  const data = result?.data ?? payload?.data;
  if (!data || typeof data !== 'object') throw new Error('cPanel returned an unexpected DomainInfo response.');
  const domains = [
    data.main_domain,
    ...(Array.isArray(data.all_domains) ? data.all_domains : []),
    ...(Array.isArray(data.addon_domains) ? data.addon_domains : []),
    ...(Array.isArray(data.parked_domains) ? data.parked_domains : []),
    ...(Array.isArray(data.sub_domains) ? data.sub_domains : [])
  ].map(normalizedDomain).filter(Boolean);
  return {
    mainDomain: normalizedDomain(data.main_domain),
    domains: [...new Set(domains)].sort()
  };
}

export async function inspectCpanelAccount(serverId, username, token, settings = config.repairConnectors, fetchImpl = globalThis.fetch) {
  const validation = validateCpanelConnectorSettings(settings);
  if (!validation.configured) {
    const error = new Error(validation.message);
    error.statusCode = 503;
    throw error;
  }
  const server = validation.servers.find((entry) => entry.id === String(serverId || '').trim().toLowerCase());
  if (!server) {
    const error = new Error('Select a cPanel API server from the configured server list.');
    error.statusCode = 400;
    throw error;
  }
  const normalizedUsername = String(username || '').trim().toLowerCase();
  if (!isValidCpanelUsername(normalizedUsername)) throw new Error('Enter a valid cPanel username.');
  if (typeof token !== 'string' || !token.trim() || token.length > 2048) throw new Error('Enter a valid cPanel API token.');

  const url = new URL('/execute/DomainInfo/list_domains', server.apiUrl);
  url.searchParams.set('hide_temporary_domains', '1');
  let response;
  try {
    response = await fetchImpl(url, {
      headers: {
        Authorization: `cpanel ${normalizedUsername}:${token.trim()}`,
        Accept: 'application/json'
      },
      redirect: 'error',
      signal: AbortSignal.timeout(10000)
    });
  } catch {
    throw new Error('Could not reach the cPanel API. Check the HTTPS address, certificate, network access, and port 2083.');
  }
  if (!response.ok) throw new Error(`cPanel API returned HTTP ${response.status}. Check the account username and API token.`);

  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new Error('cPanel returned an invalid DomainInfo response.');
  }
  const account = domainInfoData(payload);
  if (!account.domains.length) throw new Error('cPanel returned no domains for this account.');
  return { username: normalizedUsername, ...account };
}

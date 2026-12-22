import test from 'node:test';
import assert from 'node:assert/strict';
import { decryptCpanelToken, encryptCpanelToken, inspectCpanelAccount, validateCpanelConnectorSettings } from './cpanel-connector.js';

const settings = {
  cpanelApiServers: JSON.stringify([
    { id: 'whm-a', label: 'WHM A', apiUrl: 'https://cpanel.example.com:2083' },
    { id: 'whm-b', label: 'WHM B', apiUrl: 'https://other.example.com:2083' }
  ]),
  credentialEncryptionKey: 'ab'.repeat(32)
};

test('cPanel connector validates a unique list of HTTPS cPanel API servers and an encryption key', () => {
  assert.equal(validateCpanelConnectorSettings(settings).configured, true);
  assert.equal(validateCpanelConnectorSettings({ ...settings, cpanelApiServers: 'not-json' }).configured, false);
  assert.equal(validateCpanelConnectorSettings({ ...settings, cpanelApiServers: '[]' }).configured, false);
  assert.equal(validateCpanelConnectorSettings({
    ...settings,
    cpanelApiServers: JSON.stringify([{ id: 'whm', label: 'WHM', apiUrl: 'https://whm.example.com:2087' }])
  }).configured, false);
  assert.equal(validateCpanelConnectorSettings({
    ...settings,
    cpanelApiServers: JSON.stringify([{ id: 'whm', label: 'WHM', apiUrl: 'http://cpanel.example.com:2083' }])
  }).configured, false);
  assert.equal(validateCpanelConnectorSettings({
    ...settings,
    cpanelApiServers: JSON.stringify([
      { id: 'whm', label: 'One', apiUrl: 'https://one.example.com:2083' },
      { id: 'whm', label: 'Two', apiUrl: 'https://two.example.com:2083' }
    ])
  }).configured, false);
  assert.equal(validateCpanelConnectorSettings({
    ...settings,
    cpanelApiServers: JSON.stringify([{ id: 'whm', label: 'WHM', apiUrl: 'https://cpanel.example.com:2083/api' }])
  }).configured, false);
  assert.equal(validateCpanelConnectorSettings({ ...settings, credentialEncryptionKey: '' }).configured, false);
});

test('cPanel API token is encrypted and decrypts only with the same key', () => {
  const key = Buffer.from(settings.credentialEncryptionKey, 'hex');
  const encrypted = encryptCpanelToken('one-time-secret', key);
  assert.notEqual(encrypted.tokenCiphertext, 'one-time-secret');
  assert.equal(decryptCpanelToken(encrypted, key), 'one-time-secret');
  assert.throws(() => decryptCpanelToken(encrypted, Buffer.alloc(32, 1)));
});

test('account inspection uses the cPanel account token and records all assigned domains', async () => {
  let requestUrl;
  let requestOptions;
  const fetchMock = async (url, options) => {
    requestUrl = url;
    requestOptions = options;
    return {
      ok: true,
      status: 200,
      json: async () => ({
        result: {
          status: 1,
          data: {
            main_domain: 'Example.com',
            addon_domains: ['shop.example.com'],
            parked_domains: ['example.net'],
            sub_domains: ['dev.example.com']
          }
        }
      })
    };
  };

  const account = await inspectCpanelAccount('whm-a', 'siteuser', 'site-token', settings, fetchMock);

  assert.equal(requestUrl.origin, 'https://cpanel.example.com:2083');
  assert.equal(requestUrl.pathname, '/execute/DomainInfo/list_domains');
  assert.equal(requestUrl.searchParams.get('hide_temporary_domains'), '1');
  assert.equal(requestOptions.headers.Authorization, 'cpanel siteuser:site-token');
  assert.equal(requestOptions.redirect, 'error');
  assert.deepEqual(account, {
    username: 'siteuser',
    mainDomain: 'example.com',
    domains: ['dev.example.com', 'example.com', 'example.net', 'shop.example.com']
  });
});

test('account inspection rejects bad credentials and invalid usernames explicitly', async () => {
  const fetchMock = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ result: { status: 0, errors: ['Not authorized'] } })
  });
  await assert.rejects(inspectCpanelAccount('whm-a', 'siteuser', 'secret-token', settings, fetchMock), /rejected this token/);
  await assert.rejects(inspectCpanelAccount('whm-a', 'bad username', 'secret-token', settings, fetchMock), /valid cPanel username/);
});

test('account inspection only contacts the selected configured server', async () => {
  let requestUrl;
  const fetchMock = async (url) => {
    requestUrl = url;
    return {
      ok: true,
      status: 200,
      json: async () => ({ result: { status: 1, data: { main_domain: 'example.org' } } })
    };
  };
  await inspectCpanelAccount('whm-b', 'siteuser', 'site-token', settings, fetchMock);
  assert.equal(requestUrl.origin, 'https://other.example.com:2083');
  await assert.rejects(inspectCpanelAccount('unlisted', 'siteuser', 'site-token', settings, fetchMock), /configured server list/);
});

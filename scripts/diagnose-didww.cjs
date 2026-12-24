#!/usr/bin/env node
/**
 * DIDWW Catalog Diagnostic
 * Reads .env and tests the DIDWW API to find why only US numbers appear.
 */

const fs = require('fs');
const https = require('https');

// Load .env
const envPath = '.env';
if (!fs.existsSync(envPath)) {
  console.error('✗ .env file not found');
  process.exit(1);
}

const config = {};
fs.readFileSync(envPath, 'utf8').split('\n').forEach(line => {
  const match = line.match(/^([A-Z_]+)=(.*)$/);
  if (match && !line.startsWith('#')) {
    config[match[1]] = match[2].trim();
  }
});

const apiKey = config.DIDWW_API_KEY;
const authUrl = config.DIDWW_AUTH_URL || 'https://auth-sandbox.didww.com/token';
const apiBaseUrl = config.DIDWW_API_BASE_URL || 'https://sandbox-api.didww.com/v3';

console.log('=== DIDWW Catalog Diagnostic ===\n');
console.log('Auth URL: ' + authUrl);
console.log('API Base URL: ' + apiBaseUrl);
console.log('API Key: ' + (apiKey ? apiKey.substring(0, 10) + '...' : 'NOT SET'));
console.log('');

if (!apiKey) {
  console.error('✗ DIDWW_API_KEY is not set in .env');
  process.exit(1);
}

// Step 1: Get token
const authData = JSON.stringify({
  aud: 'api.didww.com',
  scope: 'read',
  api_version: '2026-11-19'
});

console.log('Step 1: Getting access token...');

const authReq = https.request(authUrl, {
  method: 'POST',
  headers: {
    'Api-Key': apiKey,
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(authData)
  }
}, (res) => {
  let data = '';
  res.on('data', chunk => data += chunk);
  res.on('end', () => {
    if (res.statusCode !== 200) {
      console.error('✗ Auth failed: ' + res.statusCode);
      console.error('Response: ' + data.substring(0, 200));
      process.exit(1);
    }
    const token = JSON.parse(data).access_token;
    console.log('✓ Token obtained\n');
    testCountries(token);
  });
});
authReq.on('error', e => { console.error('✗ Auth error: ' + e.message); process.exit(1); });
authReq.write(authData);
authReq.end();

function testCountries(token) {
  console.log('Step 2: Fetching countries...');
  https.get(apiBaseUrl + '/countries', {
    headers: { 'Authorization': 'Bearer ' + token, 'Accept': 'application/vnd.api+json' }
  }, (res) => {
    let data = '';
    res.on('data', chunk => data += chunk);
    res.on('end', () => {
      if (res.statusCode !== 200) {
        console.error('✗ Countries failed: ' + res.statusCode);
        return testDidGroups(token);
      }
      const parsed = JSON.parse(data);
      const countries = parsed.data || [];
      console.log('✓ Found ' + countries.length + ' countries');
      // Show first 10 country codes
      const codes = countries.map(c => c.attributes.iso).filter(Boolean).sort();
      console.log('  Countries: ' + codes.slice(0, 20).join(', ') + (codes.length > 20 ? '...' : ''));
      console.log('');
      testDidGroups(token);
    });
  }).on('error', e => { console.error('✗ Countries error: ' + e.message); testDidGroups(token); });
}

function testDidGroups(token) {
  console.log('Step 3: Fetching mobile did_groups...');
  const params = new URLSearchParams({
    'filter[number_type]': 'mobile',
    'filter[is_available]': 'true',
    'include': 'country,stock_keeping_units',
    'page[size]': '100'
  });

  https.get(apiBaseUrl + '/did_groups?' + params, {
    headers: { 'Authorization': 'Bearer ' + token, 'Accept': 'application/vnd.api+json' }
  }, (res) => {
    let data = '';
    res.on('data', chunk => data += chunk);
    res.on('end', () => {
      if (res.statusCode !== 200) {
        console.error('✗ Did groups failed: ' + res.statusCode);
        console.error('Response: ' + data.substring(0, 300));
        return testAvailableDids(token);
      }
      const parsed = JSON.parse(data);
      const groups = parsed.data || [];
      const included = parsed.included || [];
      console.log('✓ Found ' + groups.length + ' mobile did_groups');

      // Build country lookup from included
      const countryMap = new Map();
      included.filter(i => i.type === 'countries').forEach(c => {
        countryMap.set(c.id, c.attributes.iso || c.attributes.code);
      });

      // Count groups by country
      const countryCounts = {};
      let availableDidsEnabled = 0;
      groups.forEach(g => {
        const countryId = g.relationships?.country?.data?.id;
        const countryCode = countryMap.get(countryId) || 'UNKNOWN';
        countryCounts[countryCode] = (countryCounts[countryCode] || 0) + 1;
        if (g.meta?.available_dids_enabled) availableDidsEnabled++;
      });

      console.log('  Groups by country: ' + JSON.stringify(countryCounts, null, 2));
      console.log('  Groups with available_dids_enabled: ' + availableDidsEnabled);
      console.log('');
      testAvailableDids(token);
    });
  }).on('error', e => { console.error('✗ Did groups error: ' + e.message); testAvailableDids(token); });
}

function testAvailableDids(token) {
  console.log('Step 4: Fetching available_dids...');
  const params = new URLSearchParams({
    'filter[did_group.number_type]': 'mobile',
    'include': 'did_group.stock_keeping_units'
  });

  https.get(apiBaseUrl + '/available_dids?' + params, {
    headers: { 'Authorization': 'Bearer ' + token, 'Accept': 'application/vnd.api+json' }
  }, (res) => {
    let data = '';
    res.on('data', chunk => data += chunk);
    res.on('end', () => {
      if (res.statusCode !== 200) {
        console.log('✗ Available dids failed: ' + res.statusCode);
        console.log('  Response: ' + data.substring(0, 300));
        console.log('');
        console.log('=== DIAGNOSIS ===');
        console.log('The /available_dids endpoint is not accessible.');
        console.log('This endpoint must be enabled for your DIDWW account.');
        console.log('Contact DIDWW support to enable available_dids.');
        return;
      }
      const parsed = JSON.parse(data);
      const dids = parsed.data || [];
      const included = parsed.included || [];
      console.log('✓ Found ' + dids.length + ' available DIDs');

      // Build lookups
      const countryMap = new Map();
      const groupMap = new Map();
      included.filter(i => i.type === 'countries').forEach(c => {
        countryMap.set(c.id, c.attributes.iso || c.attributes.code);
      });
      included.filter(i => i.type === 'did_groups').forEach(g => {
        groupMap.set(g.id, g);
      });

      // Count DIDs by country
      const countryCounts = {};
      dids.forEach(d => {
        const groupId = d.relationships?.did_group?.data?.id;
        const group = groupMap.get(groupId);
        const countryId = group?.relationships?.country?.data?.id;
        const countryCode = countryMap.get(countryId) || 'UNKNOWN';
        countryCounts[countryCode] = (countryCounts[countryCode] || 0) + 1;
      });

      console.log('  DIDs by country: ' + JSON.stringify(countryCounts, null, 2));
      console.log('');
      console.log('=== DIAGNOSIS ===');
      const countries = Object.keys(countryCounts);
      if (countries.length === 1 && countries[0] === 'US') {
        console.log('✗ ISSUE: Only US numbers available');
        console.log('  Your DIDWW account only has US numbers in inventory.');
        console.log('  Contact DIDWW to add more countries or check account settings.');
      } else if (countries.length === 0) {
        console.log('✗ ISSUE: No DIDs available');
        console.log('  Your account has no available DIDs in inventory.');
      } else {
        console.log('✓ Multiple countries available: ' + countries.join(', '));
        console.log('  If only US shows in the app, the issue is in catalog sync.');
      }
    });
  }).on('error', e => { console.error('✗ Available dids error: ' + e.message); });
}

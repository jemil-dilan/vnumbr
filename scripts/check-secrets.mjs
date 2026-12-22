#!/usr/bin/env node
/**
 * Repository secret scan.
 *
 * Scans tracked and untracked (not ignored) text files for credential shapes
 * that must never enter Git. On failure it prints the file and line only; the
 * matching value is never echoed, so CI logs stay clean.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { extname } from 'node:path';

const MAX_BYTES = 1024 * 1024;
const BINARY_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.pdf', '.zip', '.gz',
  '.woff', '.woff2', '.ttf', '.otf', '.mp4', '.webm', '.wasm',
]);

const PATTERNS = [
  { name: 'private-key', pattern: /-----BEGIN (?:RSA |EC |OPENSSH |PGP |DSA )?PRIVATE KEY-----/ },
  { name: 'aws-access-key', pattern: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'stripe-secret', pattern: /\bsk_(?:live|test)_[0-9A-Za-z]{16,}\b/ },
  { name: 'github-token', pattern: /\bgh[pousr]_[0-9A-Za-z]{36,}\b/ },
  { name: 'slack-token', pattern: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/ },
  { name: 'google-api-key', pattern: /\bAIza[0-9A-Za-z_-]{35}\b/ },
];

const FORBIDDEN_FILE = /^(?:\.env(?:\.(?!example$|test\.example$).+)?|id_(?:rsa|dsa|ecdsa|ed25519))$/;
const FORBIDDEN_EXTENSION = new Set(['.pem', '.key', '.p12', '.pfx', '.keystore']);

function gitFiles(args) {
  return execFileSync('git', args, { encoding: 'utf8' })
    .split('\0')
    .filter(Boolean);
}

const files = [...new Set([
  ...gitFiles(['ls-files', '-z']),
  ...gitFiles(['ls-files', '--others', '--exclude-standard', '-z']),
])];

const findings = [];

for (const file of files) {
  const name = file.split('/').pop() ?? file;
  if (FORBIDDEN_FILE.test(name) || FORBIDDEN_EXTENSION.has(extname(name).toLowerCase())) {
    // Templates and examples are expected to be tracked with empty values.
    if (name !== '.env.example' && name !== '.env.test.example') {
      findings.push(`${file}: forbidden secret/credential file`);
      continue;
    }
  }

  if (BINARY_EXTENSIONS.has(extname(name).toLowerCase())) continue;
  let size;
  try {
    size = statSync(file).size;
  } catch {
    continue;
  }
  if (size === 0 || size > MAX_BYTES) continue;

  const content = readFileSync(file);
  if (content.includes(0)) continue;
  const lines = content.toString('utf8').split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    for (const { name: patternName, pattern } of PATTERNS) {
      if (pattern.test(line)) findings.push(`${file}:${index + 1}: ${patternName}`);
    }
  }
}

if (findings.length > 0) {
  console.error('Secret scan failed. Remove or rotate the matched material before committing.');
  for (const finding of findings) console.error(`- ${finding}`);
  process.exit(1);
}

console.log(`Secret scan passed (${files.length} files checked).`);

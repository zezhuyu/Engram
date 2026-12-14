import { readFile } from 'node:fs/promises';
import { verifyReleaseAuthorization, type ReleaseAuthorizationTarget } from './lib/release-policy.js';
import { parseStrictJson } from './lib/strict-json.js';
import { currentSourceEvidence } from './lib/source-evidence.js';
import { gitCommit } from './lib/suite.js';

const fail = (reason: string): never => { console.error(`Release authorization rejected: ${reason}`); process.exit(1); };
const ref = process.env.GITHUB_REF;
if (!ref || !/^refs\/tags\/v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(ref)) fail('a semantic version tag ref is required');
const authorizationText = process.env.ENGRAM_RELEASE_AUTHORIZATION_JSON;
const publicKey = process.env.ENGRAM_RELEASE_AUTHORIZATION_PUBLIC_KEY;
if (!authorizationText || !publicKey) fail('owner-signed authorization and trusted public key are required');
let authorization: unknown;
try { authorization = parseStrictJson(authorizationText as string, 'release authorization'); } catch { fail('authorization is not valid strict JSON'); }
const profile = process.env.MDB_RELEASE_PROFILE;
async function authorizationTarget(): Promise<ReleaseAuthorizationTarget> {
  if (profile === 'installer-preview') return { profile, releaseLevel: 'BETA' };
  if (profile !== 'core-beta' && profile !== 'full-intelligence-beta' && profile !== 'ga') return fail('a supported release profile is required');
  const report = await readFile('verification/release-report.json', 'utf8')
    .then(text => parseStrictJson(text, 'release report'))
    .catch(() => undefined) as { releaseProfile?: string; releaseLevel?: string } | undefined;
  if (report?.releaseProfile !== profile) return fail('release report is missing or profile does not match');
  if (report.releaseLevel !== 'BETA' && report.releaseLevel !== 'GA_ELIGIBLE') return fail('selected profile is not eligible for publication');
  return { profile, releaseLevel: report.releaseLevel };
}

const target = await authorizationTarget();
const source = await currentSourceEvidence();
const commit = gitCommit();
if (process.env.GITHUB_SHA && process.env.GITHUB_SHA !== commit) fail('workflow commit does not match the checked out source');
if (!verifyReleaseAuthorization(authorization, {
  sourceFingerprint: source.fingerprint,
  ref: ref as string,
  commit,
  ...target,
}, publicKey as string)) fail('signature, source, tag, profile, level, or approval timestamp is invalid');
console.log(`Owner authorization verified for ${ref} (${target.profile}, ${target.releaseLevel}, ${source.fingerprint}).`);

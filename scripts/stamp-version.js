// Runs before `npm run deploy`: stamps package.json's version (+ git hash, if any) into the app and service worker.
import fs from 'node:fs';
import { execSync } from 'node:child_process';

let version = JSON.parse(fs.readFileSync('package.json', 'utf8')).version;
try { version += `+${execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim()}`; } catch {}
const stamp = (file, re, value) => fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(re, `$1${value}$2`));
stamp('public/app.js', /(const APP_VERSION = ')[^']*(')/, version);
stamp('public/sw.js', /(const CACHE = ')[^']*(')/, `director-${version}`); // new name = clients refetch the files
console.log(`Stamped version ${version}`);

// Reminder (not a failure): notable changes belong in the in-app changelog, which lists one entry per version.
const base = version.split('+')[0];
if (!fs.readFileSync('public/changelog.js', 'utf8').includes(`version: '${base}'`)) {
  console.warn(`\n! No changelog entry for v${base} in public/changelog.js. If this release has a notable change, add one (Settings -> What's new).\n`);
}

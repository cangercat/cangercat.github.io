import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';

const [, , repository, upstreamCommit, outputDirectory] = process.argv;
if (!repository || !outputDirectory || !/^[a-f0-9]{40}$/.test(upstreamCommit)) {
  throw new Error('Expected a repository, a full upstream commit and an output directory.');
}

const root = 'packages/utility/source/';
const license = 'packages/utility/LICENSE';
const exactFiles = new Set([license, ...[
  'cosmetics.ts', 'catalogue.ts', 'spirits.ts', 'season.ts', 'dates.ts',
  'models/area.ts', 'models/realm.ts', 'models/season.ts', 'models/spirits.ts',
  'utility/spirits.ts', 'utility/functions.ts', 'types/index.ts', 'utility/event.ts',
  'models/event.ts', 'models/event-family.ts', 'locales/en-gb.ts', 'locales/zh-cn.json',
  'locales/zh-tw.json', 'emojis/derive.ts', 'emojis/production.ts',
].map(name => root + name)]);
const recursiveRoots = [root + 'kingdom', root + 'events'];
const isWithin = (name, directory) => name === directory || name.startsWith(directory + '/');
const neededTree = name => recursiveRoots.some(root => isWithin(name, root) || isWithin(root, name))
  || [...exactFiles].some(file => file.startsWith(name + '/'));
const acceptedFile = name => exactFiles.has(name)
  || (name.endsWith('.ts') && recursiveRoots.some(root => isWithin(name, root)));

function git(...args) {
  return execFileSync('git', ['-C', repository, ...args], {maxBuffer:512 * 1024});
}

function checkedObject(type, oid, limit) {
  const bytes = git('cat-file', type, oid);
  if (bytes.length === 0 || bytes.length > limit) throw new Error('Unexpected Git object size.');
  const actual = createHash('sha1').update(type + ' ' + bytes.length + '\0').update(bytes).digest('hex');
  if (actual !== oid) throw new Error('Git object does not match its object ID.');
  return bytes;
}

const commit = checkedObject('commit', upstreamCommit, 16 * 1024);
const rootMatch = /^tree ([a-f0-9]{40})\n/.exec(commit.toString('utf8'));
if (!rootMatch) throw new Error('Missing commit tree.');

const trees = new Map();
const paths = new Set();
function walk(oid, prefix = '') {
  if (!trees.has(oid)) {
    if (trees.size >= 128) throw new Error('Too many Git trees.');
    trees.set(oid, checkedObject('tree', oid, 64 * 1024).toString('base64'));
  }
  for (const entry of git('ls-tree', '-z', oid).toString('utf8').split('\0').filter(Boolean)) {
    const fields = /^(\d+) (blob|tree|commit) ([a-f0-9]{40})\t([^/\r\n\t]+)$/.exec(entry);
    if (!fields) throw new Error('Invalid Git tree entry.');
    const [, mode, kind, id, name] = fields;
    const fullName = prefix ? prefix + '/' + name : name;
    if (kind === 'tree' && neededTree(fullName)) {
      walk(id, fullName);
    } else if (kind !== 'tree' && acceptedFile(fullName)) {
      if (kind !== 'blob' || !['100644', '100755'].includes(mode) || fullName.includes('..')
        || /[\\\x00-\x1f\ufffd]/.test(fullName) || paths.has(fullName)) throw new Error('Invalid catalogue path.');
      paths.add(fullName);
    }
  }
}
walk(rootMatch[1]);
if (!paths.has(license) || paths.size < 400 || paths.size > 1500) {
  throw new Error('Unexpected catalogue inventory.');
}

const manifest = JSON.stringify({
  version:1,
  upstream:'thatskyapplication/thatskyapplication',
  upstreamCommit,
  commit:commit.toString('base64'),
  trees:Object.fromEntries(trees),
}) + '\n';
if (Buffer.byteLength(manifest) > 128 * 1024) throw new Error('Catalogue proof exceeds its size limit.');
mkdirSync(outputDirectory, {recursive:true});
writeFileSync(path.join(outputDirectory, upstreamCommit + '.json'), manifest);
console.log('Verified catalogue inventory:', paths.size, 'files,', trees.size, 'tree objects.');

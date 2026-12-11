const { test, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Buffer } = require('node:buffer');
const { createHash } = require('node:crypto');
const { Readable } = require('node:stream');
const { setImmediate: nextTurn } = require('node:timers/promises');
const { gzipSync } = require('node:zlib');
const { execFileSync } = require('node:child_process');

const cliUtils = path.join(path.dirname(require.resolve('@expo/cli/package.json')), 'build/src/utils');
const { extractNpmTarballAsync } = require(path.join(cliUtils, 'npm.js'));
const templatePath = require.resolve('expo/template.tgz');
const template = fs.readFileSync(templatePath);
const temporaryEnvironment = {};
let workspace;
let spool;

before(() => {
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'expo-tar-test-'));
  spool = path.join(workspace, 'spool');
  fs.mkdirSync(spool);
  for (const key of ['TEMP', 'TMP', 'TMPDIR']) {
    temporaryEnvironment[key] = process.env[key];
    process.env[key] = spool;
  }
});

afterEach(async t => {
  // A failed upstream download can reject Expo's outer pipeline while its sink is still closing.
  await t.waitFor(() => assert.deepEqual(fs.readdirSync(spool), [], 'temporary archive files remain'), {
    interval: 20, timeout: 3000,
  });
});

after(() => {
  for (const [key, value] of Object.entries(temporaryEnvironment)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(workspace, { recursive: true, force: true });
});

test('Expo template extraction hashes the full download, applies selection and renaming, and finishes writing', async () => {
  const cwd = path.join(workspace, 'template');
  const trailer = gzipSync(Buffer.alloc(0)); // A valid empty gzip member after the tar end marker.
  const digest = createHash('sha256').update(template).update(trailer).digest('hex');
  async function* download() {
    for (let i = 0; i < template.length; i += 16384) yield template.subarray(i, i + 16384);
    await nextTurn();
    yield trailer;
  }

  const checksum = await extractNpmTarballAsync(Readable.from(download()), {
    cwd,
    checksumAlgorithm: 'sha256',
    strip: 2,
    name: 'TarProbe',
    fileList: [
      'package/android/gitignore',
      'package/android/app/src/main/java/com/helloworld/MainActivity.kt',
      'package/android/gradle/wrapper/gradle-wrapper.jar',
      'package/ios/HelloWorld/AppDelegate.swift',
      'package/ios/Podfile',
    ],
    filter: entryPath => entryPath !== 'package/ios/Podfile',
  });

  assert.equal(checksum, digest);
  assert.deepEqual(fs.readdirSync(spool), []);
  assert.deepEqual(fs.readdirSync(cwd).sort(), ['.gitignore', 'TarProbe', 'app', 'gradle'].sort());
  assert.match(fs.readFileSync(path.join(cwd, '.gitignore'), 'utf8'), /Android/i);
  assert.match(fs.readFileSync(path.join(cwd, 'TarProbe/AppDelegate.swift'), 'utf8'), /import Expo/);
  assert.match(fs.readFileSync(path.join(cwd, 'app/src/main/java/com/tarprobe/MainActivity.kt'), 'utf8'), /class MainActivity/);
  const jar = fs.readFileSync(path.join(cwd, 'gradle/wrapper/gradle-wrapper.jar'));
  assert.equal(jar.readUInt32LE(0), 0x04034b50);
  assert.equal(jar.readUInt32LE(jar.length - 22), 0x06054b50); // Complete ZIP end-of-directory record.
});

test('Expo file extraction preserves the complete archive tree through its JavaScript fallback', () => {
  const cwd = path.join(workspace, 'file');
  fs.mkdirSync(cwd);
  // On POSIX, hide the system tar only in this child to exercise the same fallback as Windows.
  execFileSync(process.execPath, ['-e', `
    require(process.argv[1]).extractAsync(process.argv[2], process.argv[3])
      .catch(error => { console.error(error); process.exitCode = 1; });
  `, path.join(cliUtils, 'tar.js'), templatePath, cwd], {
    env: { ...process.env, PATH: spool },
    stdio: 'pipe',
    timeout: 15000,
  });
  const manifest = JSON.parse(fs.readFileSync(path.join(cwd, 'package/package.json'), 'utf8'));
  assert.equal(manifest.name, 'expo-template-bare-minimum');
  assert.match(fs.readFileSync(path.join(cwd, 'package/ios/HelloWorld/AppDelegate.swift'), 'utf8'), /import Expo/);
});

test('Expo template extraction rejects an interrupted download and cleans up', { timeout: 10000 }, async () => {
  const failure = new Error('Template download interrupted');
  async function* interruptedDownload() {
    yield template.subarray(0, 1024);
    await nextTurn();
    throw failure;
  }
  await assert.rejects(extractNpmTarballAsync(Readable.from(interruptedDownload()), {
    cwd: path.join(workspace, 'interrupted'),
  }), error => error === failure);
});

test('Expo template extraction rejects an incomplete gzip archive and cleans up', { timeout: 10000 }, async () => {
  const incomplete = template.subarray(0, 12);
  await assert.rejects(extractNpmTarballAsync(Readable.from([incomplete]), {
    cwd: path.join(workspace, 'incomplete'),
  }));
});

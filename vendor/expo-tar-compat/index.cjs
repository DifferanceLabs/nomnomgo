const { createWriteStream } = require('node:fs');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { Duplex } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const tar = require('expo-cli-tar-upstream');

function extract({ onentry, ...options }, files) {
  if (onentry) options.onEntry = onentry;
  if (options.file) return tar.extract(options, files);

  // Expo hashes the complete input, including padding after the archive ends.
  // Finish the writable only after consuming every byte and extracting the file.
  return Duplex.from(async (source, { signal }) => {
    const directory = await mkdtemp(join(tmpdir(), 'nomnomgo-expo-tar-'));
    try {
      const file = join(directory, 'archive');
      await pipeline(source, createWriteStream(file, { flags: 'wx', mode: 0o600 }), { signal });
      await tar.extract({ ...options, file }, files);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
}

module.exports = { extract };

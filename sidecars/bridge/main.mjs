// Sidecar entry point when installed via `agy plugin install https://github.com/pink-lxf/dsh-hagemi-desktop`.
// Reuses the bundled core/lib modules and runs the localhost bridge on 127.0.0.1:17892.
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
process.env.HAGEMI_CORE_LIB_DIR = join(HERE, '..', '..', 'core', 'lib');
await import(pathToFileURL(join(HERE, '..', '..', 'bridge', 'main.mjs')).href);

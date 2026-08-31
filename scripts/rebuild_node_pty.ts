import { existsSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root = path.resolve(import.meta.dir, '..');
const electronPackage = await Bun.file(path.join(root, 'node_modules/electron/package.json')).json();
const moduleDirectory = path.join(root, 'node_modules/node-pty');
const nodeGyp = path.join(root, 'node_modules/.bin/node-gyp');
const targetArch = process.arch === 'arm64' ? 'arm64' : 'x64';

const result = spawnSync(
    nodeGyp,
    [
        'rebuild',
        `--target=${electronPackage.version}`,
        `--arch=${targetArch}`,
        '--dist-url=https://electronjs.org/headers',
    ],
    {
        cwd: moduleDirectory,
        stdio: 'inherit',
    },
);

if (result.status !== 0) {
    process.exit(result.status ?? 1);
}

const nativeModule = path.join(moduleDirectory, 'build/Release/pty.node');
if (!existsSync(nativeModule)) {
    throw new Error(`node-pty rebuild completed without creating ${nativeModule}`);
}

console.log(`Rebuilt node-pty ${targetArch} for Electron ${electronPackage.version}`);

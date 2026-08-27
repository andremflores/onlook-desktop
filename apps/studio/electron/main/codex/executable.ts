import type { CodexStatus } from '@onlook/models/chat';
import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { access, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const COMMAND_TIMEOUT_MS = 8_000;
const EXCLUDED_CREDENTIAL_ENVIRONMENT_KEYS = new Set([
    'OPENAI_API_KEY',
    'CODEX_API_KEY',
    'CODEX_ACCESS_TOKEN',
]);

interface DiscoveryOptions {
    env?: Record<string, string | undefined>;
    homeDirectory?: string;
    platform?: NodeJS.Platform;
}

interface CommandResult {
    code: number | null;
    stdout: string;
    stderr: string;
}

export interface ParsedLoginStatus {
    loggedIn: boolean;
    authMethod: string | null;
    recognized: boolean;
}

function unique(values: string[]): string[] {
    return [...new Set(values.filter(Boolean))];
}

export function getCodexChildEnvironment(
    source: Record<string, string | undefined> = process.env,
): NodeJS.ProcessEnv {
    const environment = {} as NodeJS.ProcessEnv;
    for (const key of Object.keys(source)) {
        if (!EXCLUDED_CREDENTIAL_ENVIRONMENT_KEYS.has(key)) {
            environment[key] = source[key];
        }
    }
    return environment;
}

export function createCodexExecArgs(projectPath: string): string[] {
    return [
        'exec',
        '--json',
        // Codex 0.150+ defines this as automatic approval review within workspace-write.
        '--approve-for-me',
        '--ephemeral',
        // Keep subscription chat on Codex's built-in provider while still using CODEX_HOME auth.
        '--ignore-user-config',
        '--cd',
        projectPath,
    ];
}

export function getCodexExecutableCandidates(options: DiscoveryOptions = {}): string[] {
    const env = options.env ?? process.env;
    const platform = options.platform ?? process.platform;
    const homeDirectory = options.homeDirectory ?? os.homedir();
    const executableName = platform === 'win32' ? 'codex.exe' : 'codex';
    const pathCandidates = (env.PATH ?? '')
        .split(path.delimiter)
        .filter(Boolean)
        .map((directory) => path.join(directory, executableName));

    const candidates = [env.ONLOOK_CODEX_PATH ?? '', ...pathCandidates];

    if (platform === 'darwin') {
        candidates.push(
            '/opt/homebrew/bin/codex',
            '/usr/local/bin/codex',
            path.join(homeDirectory, '.npm-global/bin/codex'),
            path.join(homeDirectory, '.local/bin/codex'),
            path.join(homeDirectory, '.bun/bin/codex'),
            path.join(homeDirectory, '.volta/bin/codex'),
            path.join(homeDirectory, 'Library/pnpm/codex'),
            path.join(homeDirectory, '.local/share/pnpm/codex'),
        );
    }

    return unique(candidates);
}

async function getVersionManagerCandidates(homeDirectory: string): Promise<string[]> {
    const roots = [
        path.join(homeDirectory, '.nvm/versions/node'),
        path.join(homeDirectory, '.fnm/node-versions'),
    ];
    const candidates: string[] = [];

    for (const root of roots) {
        try {
            const entries = await readdir(root, { withFileTypes: true });
            for (const entry of entries) {
                if (!entry.isDirectory()) {
                    continue;
                }
                candidates.push(
                    root.includes('.fnm')
                        ? path.join(root, entry.name, 'installation/bin/codex')
                        : path.join(root, entry.name, 'bin/codex'),
                );
            }
        } catch {
            // Most users only have one (or neither) of these version managers.
        }
    }

    return candidates;
}

export async function findFirstExecutable(
    candidates: string[],
    isExecutable: (candidate: string) => Promise<boolean> = async (candidate) => {
        try {
            await access(candidate, constants.X_OK);
            return true;
        } catch {
            return false;
        }
    },
): Promise<string | null> {
    for (const candidate of unique(candidates)) {
        if (path.isAbsolute(candidate) && (await isExecutable(candidate))) {
            return candidate;
        }
    }
    return null;
}

function runCapture(
    executable: string,
    args: string[],
    timeoutMs = COMMAND_TIMEOUT_MS,
): Promise<CommandResult> {
    return new Promise((resolve, reject) => {
        const child = spawn(executable, args, {
            env: getCodexChildEnvironment(),
            stdio: ['ignore', 'pipe', 'pipe'],
            windowsHide: true,
        });
        let stdout = '';
        let stderr = '';
        let settled = false;

        const finish = (result: CommandResult) => {
            if (settled) {
                return;
            }
            settled = true;
            clearTimeout(timeout);
            resolve(result);
        };
        const timeout = setTimeout(() => {
            child.kill();
            finish({ code: null, stdout, stderr: `${stderr}\nCommand timed out.` });
        }, timeoutMs);

        child.stdout.on('data', (chunk: Buffer) => {
            stdout = (stdout + chunk.toString()).slice(-64_000);
        });
        child.stderr.on('data', (chunk: Buffer) => {
            stderr = (stderr + chunk.toString()).slice(-64_000);
        });
        child.once('error', (error) => {
            if (!settled) {
                settled = true;
                clearTimeout(timeout);
                reject(error);
            }
        });
        child.once('close', (code) => finish({ code, stdout, stderr }));
    });
}

async function findFromLoginShell(): Promise<string | null> {
    if (process.platform !== 'darwin') {
        return null;
    }
    try {
        const result = await runCapture('/bin/zsh', ['-lc', 'command -v codex']);
        const candidate = result.stdout.trim().split(/\r?\n/).at(-1) ?? '';
        return findFirstExecutable([candidate]);
    } catch {
        return null;
    }
}

export async function findCodexExecutable(options: DiscoveryOptions = {}): Promise<string | null> {
    const homeDirectory = options.homeDirectory ?? os.homedir();
    const candidates = [
        ...getCodexExecutableCandidates(options),
        ...(await getVersionManagerCandidates(homeDirectory)),
    ];
    return (await findFirstExecutable(candidates)) ?? (await findFromLoginShell());
}

export function parseCodexLoginStatus(output: string): ParsedLoginStatus {
    if (/not logged in/i.test(output)) {
        return { loggedIn: false, authMethod: null, recognized: true };
    }

    const methodMatch = output.match(/logged in using\s+([^\r\n]+)/i);
    if (!methodMatch) {
        return { loggedIn: false, authMethod: null, recognized: false };
    }

    const rawMethod = methodMatch[1].trim().replace(/[.!]$/, '');
    let authMethod = 'Unknown';
    if (/chatgpt/i.test(rawMethod)) {
        authMethod = 'ChatGPT';
    } else if (/api[ -]?key/i.test(rawMethod)) {
        authMethod = 'API key';
    } else if (/access[ -]?token/i.test(rawMethod)) {
        authMethod = 'access token';
    }

    return { loggedIn: true, authMethod, recognized: true };
}

function parseVersion(output: string): string | null {
    const match = output.match(/codex(?:-cli)?\s+([^\s]+)/i);
    return match?.[1] ?? null;
}

export async function getCodexStatus(): Promise<CodexStatus> {
    const executablePath = await findCodexExecutable();
    if (!executablePath) {
        return {
            installed: false,
            loggedIn: false,
            authMethod: null,
            executablePath: null,
            version: null,
            error: 'Codex CLI was not found. Install it, then refresh this status.',
        };
    }

    try {
        const [versionResult, loginResult] = await Promise.all([
            runCapture(executablePath, ['--version']),
            runCapture(executablePath, ['login', 'status']),
        ]);
        const parsedLogin = parseCodexLoginStatus(`${loginResult.stdout}\n${loginResult.stderr}`);
        const version = parseVersion(`${versionResult.stdout}\n${versionResult.stderr}`);
        let error: string | null = null;

        if (!parsedLogin.recognized) {
            error = 'Could not determine Codex login status. Run `codex login status` in Terminal.';
        } else if (!parsedLogin.loggedIn) {
            error = 'Codex is logged out. Run `codex login` in Terminal.';
        }

        return {
            installed: true,
            loggedIn: parsedLogin.loggedIn,
            authMethod: parsedLogin.authMethod,
            executablePath,
            version,
            error,
        };
    } catch {
        return {
            installed: true,
            loggedIn: false,
            authMethod: null,
            executablePath,
            version: null,
            error: 'Codex could not be started. Run `codex doctor` in Terminal for details.',
        };
    }
}

import type { CompletedStreamResponse, PartialStreamResponse } from '@onlook/models/chat';
import { MainChannels } from '@onlook/models/constants';
import type { CoreMessage } from 'ai';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { mainWindow } from '..';
import { createCodexExecArgs, getCodexChildEnvironment, getCodexStatus } from './executable';
import { JsonlBuffer, parseCodexJsonlLine, type CodexUsage } from './jsonl';

const CODEX_MISSING_ERROR =
    'Codex CLI was not found. Install it with `npm install -g @openai/codex`, then refresh Codex status in Settings.';
const CODEX_LOGGED_OUT_ERROR =
    'Codex is not logged in with ChatGPT. Run `codex login` in Terminal, then refresh Codex status in Settings.';

function stringifyValue(value: unknown): string {
    if (typeof value === 'string') {
        return value;
    }
    try {
        return JSON.stringify(value);
    } catch {
        return String(value);
    }
}

function messageContentToText(content: unknown): string {
    if (typeof content === 'string') {
        return content;
    }
    if (!Array.isArray(content)) {
        return stringifyValue(content);
    }

    return content
        .map((part) => {
            if (!part || typeof part !== 'object') {
                return stringifyValue(part);
            }
            const record = part as Record<string, unknown>;
            if (record.type === 'text' && typeof record.text === 'string') {
                return record.text;
            }
            if (record.type === 'image') {
                return '[Image attachment omitted from this Codex CLI MVP.]';
            }
            if (record.type === 'tool-call') {
                return `[Earlier tool call: ${String(record.toolName)} ${stringifyValue(record.args)}]`;
            }
            if (record.type === 'tool-result') {
                return `[Earlier tool result: ${String(record.toolName)} ${stringifyValue(record.result)}]`;
            }
            return '';
        })
        .filter(Boolean)
        .join('\n');
}

export function createCodexPrompt(messages: CoreMessage[]): string {
    const history = messages
        .map(
            (message) => `${message.role.toUpperCase()}:\n${messageContentToText(message.content)}`,
        )
        .join('\n\n');

    return [
        'You are the local Codex provider inside Onlook.',
        'Work in the current project directory and follow its repository instructions.',
        'Use the conversation history only as context and respond to the final user request.',
        'When the user requests a code change, make it directly in the project and then summarize what changed.',
        'Return concise plain Markdown; do not use Onlook search/replace blocks.',
        '',
        '<conversation-history>',
        history,
        '</conversation-history>',
    ].join('\n');
}

function cleanProcessError(value: string): string {
    return value
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith('WARNING: proceeding'))
        .join('\n')
        .slice(0, 2_000);
}

class CodexManager {
    private activeChild: ChildProcessWithoutNullStreams | null = null;
    private wasCancelled = false;

    async stream(messages: CoreMessage[], projectPath: string): Promise<CompletedStreamResponse> {
        const projectError = await this.validateProjectPath(projectPath);
        if (projectError) {
            return { type: 'error', message: projectError };
        }
        if (this.activeChild) {
            return { type: 'error', message: 'A Codex chat request is already running.' };
        }

        const status = await getCodexStatus();
        if (!status.installed || !status.executablePath) {
            return { type: 'error', message: CODEX_MISSING_ERROR };
        }
        if (!status.loggedIn || status.authMethod !== 'ChatGPT') {
            return { type: 'error', message: CODEX_LOGGED_OUT_ERROR };
        }

        return this.run(status.executablePath, messages, projectPath);
    }

    abortStream(): boolean {
        const child = this.activeChild;
        if (!child) {
            return false;
        }

        this.wasCancelled = true;
        this.killChild(child, 'SIGTERM');
        const forceKill = setTimeout(() => {
            if (this.activeChild === child) {
                this.killChild(child, 'SIGKILL');
            }
        }, 1_500);
        forceKill.unref();
        return true;
    }

    private async validateProjectPath(projectPath: string): Promise<string | null> {
        if (!projectPath || !path.isAbsolute(projectPath)) {
            return 'No valid project folder was provided to Codex.';
        }
        try {
            const projectStat = await stat(projectPath);
            return projectStat.isDirectory()
                ? null
                : 'The selected Codex project path is not a folder.';
        } catch {
            return 'The selected Codex project folder no longer exists or cannot be accessed.';
        }
    }

    private run(
        executablePath: string,
        messages: CoreMessage[],
        projectPath: string,
    ): Promise<CompletedStreamResponse> {
        return new Promise((resolve) => {
            const child = spawn(executablePath, createCodexExecArgs(projectPath), {
                cwd: projectPath,
                env: getCodexChildEnvironment(),
                stdio: ['pipe', 'pipe', 'pipe'],
                windowsHide: true,
                detached: process.platform !== 'win32',
            });
            this.activeChild = child;
            this.wasCancelled = false;

            const jsonl = new JsonlBuffer();
            let assistantText = '';
            let stderr = '';
            let usage: CodexUsage | null = null;
            let eventError: string | null = null;
            let settled = false;

            const handleLine = (line: string) => {
                const event = parseCodexJsonlLine(line);
                if (event?.type === 'text') {
                    const textDelta = assistantText ? `\n\n${event.text}` : event.text;
                    assistantText += textDelta;
                    this.emitTextDelta(textDelta);
                } else if (event?.type === 'usage') {
                    usage = event.usage;
                } else if (event?.type === 'error') {
                    eventError ??= event.message;
                }
            };

            const finish = (response: CompletedStreamResponse) => {
                if (settled) {
                    return;
                }
                settled = true;
                if (this.activeChild === child) {
                    this.activeChild = null;
                }
                resolve(response);
            };

            child.stdout.on('data', (chunk: Buffer) => {
                for (const line of jsonl.push(chunk.toString())) {
                    handleLine(line);
                }
            });
            child.stderr.on('data', (chunk: Buffer) => {
                stderr = (stderr + chunk.toString()).slice(-16_000);
            });
            child.stdin.on('error', () => {
                // A fast startup failure can close stdin before the prompt is fully written.
            });
            child.once('error', (error) => {
                finish({
                    type: 'error',
                    message: `Codex could not be started: ${error.message}`,
                });
            });
            child.once('close', (code) => {
                for (const line of jsonl.finish()) {
                    handleLine(line);
                }

                if (this.wasCancelled) {
                    this.wasCancelled = false;
                    finish({ type: 'error', message: 'Request aborted' });
                    return;
                }
                if (eventError) {
                    finish({ type: 'error', message: `Codex error: ${eventError}` });
                    return;
                }
                if (code !== 0) {
                    const details = cleanProcessError(stderr);
                    finish({
                        type: 'error',
                        message: details
                            ? `Codex exited with code ${code}: ${details}`
                            : `Codex exited with code ${code}. Run \`codex doctor\` in Terminal for details.`,
                    });
                    return;
                }
                if (!assistantText) {
                    finish({
                        type: 'error',
                        message: 'Codex completed without returning an assistant message.',
                    });
                    return;
                }

                finish({
                    type: 'full',
                    payload: [{ role: 'assistant', content: assistantText }],
                    text: assistantText,
                    usage: usage
                        ? {
                              promptTokens: usage.inputTokens,
                              completionTokens: usage.outputTokens,
                              totalTokens: usage.inputTokens + usage.outputTokens,
                          }
                        : undefined,
                });
            });

            child.stdin.end(createCodexPrompt(messages));
        });
    }

    private emitTextDelta(textDelta: string) {
        const response: PartialStreamResponse = {
            type: 'partial',
            payload: { type: 'text-delta', textDelta },
        };
        mainWindow?.webContents.send(MainChannels.CHAT_STREAM_PARTIAL, response);
    }

    private killChild(child: ChildProcessWithoutNullStreams, signal: NodeJS.Signals) {
        if (process.platform !== 'win32' && child.pid) {
            try {
                process.kill(-child.pid, signal);
                return;
            } catch {
                // Fall back to signaling the launcher directly.
            }
        }
        child.kill(signal);
    }
}

export default new CodexManager();
export { createCodexExecArgs, findCodexExecutable, getCodexStatus } from './executable';
export { JsonlBuffer, parseCodexJsonlLine } from './jsonl';

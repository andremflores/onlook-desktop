export interface CodexUsage {
    inputTokens: number;
    outputTokens: number;
}

export type ParsedCodexEvent =
    | { type: 'text'; text: string }
    | { type: 'usage'; usage: CodexUsage }
    | { type: 'error'; message: string };

interface JsonRecord {
    [key: string]: unknown;
}

function isRecord(value: unknown): value is JsonRecord {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export class JsonlBuffer {
    private buffer = '';

    push(chunk: string): string[] {
        this.buffer += chunk;
        const lines = this.buffer.split(/\r?\n/);
        this.buffer = lines.pop() ?? '';
        return lines.filter((line) => line.trim().length > 0);
    }

    finish(): string[] {
        const remaining = this.buffer.trim();
        this.buffer = '';
        return remaining ? [remaining] : [];
    }
}

export function parseCodexJsonlLine(line: string): ParsedCodexEvent | null {
    let event: unknown;
    try {
        event = JSON.parse(line);
    } catch {
        return { type: 'error', message: 'Codex returned an invalid JSONL event.' };
    }

    if (!isRecord(event) || typeof event.type !== 'string') {
        return null;
    }

    if (event.type === 'item.completed' && isRecord(event.item)) {
        if (event.item.type === 'agent_message' && typeof event.item.text === 'string') {
            return { type: 'text', text: event.item.text };
        }
    }

    if (event.type === 'turn.completed' && isRecord(event.usage)) {
        return {
            type: 'usage',
            usage: {
                inputTokens:
                    typeof event.usage.input_tokens === 'number' ? event.usage.input_tokens : 0,
                outputTokens:
                    typeof event.usage.output_tokens === 'number' ? event.usage.output_tokens : 0,
            },
        };
    }

    if (event.type === 'error' && typeof event.message === 'string') {
        return { type: 'error', message: event.message };
    }

    if (event.type === 'turn.failed' && isRecord(event.error)) {
        const message =
            typeof event.error.message === 'string'
                ? event.error.message
                : 'Codex failed to complete the request.';
        return { type: 'error', message };
    }

    return null;
}

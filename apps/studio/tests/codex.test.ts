import { describe, expect, it } from 'bun:test';
import path from 'node:path';
import {
    createCodexExecArgs,
    findFirstExecutable,
    getCodexChildEnvironment,
    getCodexExecutableCandidates,
    parseCodexLoginStatus,
} from '../electron/main/codex/executable';
import { JsonlBuffer, parseCodexJsonlLine } from '../electron/main/codex/jsonl';

describe('Codex executable discovery', () => {
    it('forces built-in subscription config for chat execution', () => {
        const args = createCodexExecArgs('/Users/tester/project');
        expect(args).toContain('--ignore-user-config');
        expect(args).toContain('--approve-for-me');
        expect(args).not.toContain('--dangerously-bypass-approvals-and-sandbox');
    });

    it('prioritizes an explicit override and searches PATH', () => {
        const candidates = getCodexExecutableCandidates({
            env: {
                ONLOOK_CODEX_PATH: '/custom/bin/codex',
                PATH: ['/first/bin', '/second/bin'].join(path.delimiter),
            },
            homeDirectory: '/Users/tester',
            platform: 'darwin',
        });

        expect(candidates[0]).toBe('/custom/bin/codex');
        expect(candidates).toContain('/first/bin/codex');
        expect(candidates).toContain('/opt/homebrew/bin/codex');
        expect(candidates).toContain('/Users/tester/.npm-global/bin/codex');
    });

    it('returns the first executable absolute candidate', async () => {
        const result = await findFirstExecutable(
            ['/missing/codex', '/working/codex', '/later/codex'],
            async (candidate) => candidate !== '/missing/codex',
        );

        expect(result).toBe('/working/codex');
    });

    it('ignores relative executable candidates', async () => {
        const result = await findFirstExecutable(['bin/codex'], async () => true);
        expect(result).toBeNull();
    });

    it('does not pass API credentials to Codex child processes', () => {
        const environment = getCodexChildEnvironment({
            PATH: '/usr/bin',
            CODEX_HOME: '/Users/tester/.codex',
            OPENAI_API_KEY: 'not-forwarded',
            CODEX_ACCESS_TOKEN: 'not-forwarded',
        });

        expect(environment.PATH).toBe('/usr/bin');
        expect(environment.CODEX_HOME).toBe('/Users/tester/.codex');
        expect('OPENAI_API_KEY' in environment).toBe(false);
        expect('CODEX_ACCESS_TOKEN' in environment).toBe(false);
    });
});

describe('Codex login status parsing', () => {
    it('detects ChatGPT subscription login', () => {
        expect(parseCodexLoginStatus('Logged in using ChatGPT\n')).toEqual({
            loggedIn: true,
            authMethod: 'ChatGPT',
            recognized: true,
        });
    });

    it('detects a logged-out CLI', () => {
        expect(parseCodexLoginStatus('Not logged in')).toEqual({
            loggedIn: false,
            authMethod: null,
            recognized: true,
        });
    });

    it('reports API-key auth without retaining status details', () => {
        expect(parseCodexLoginStatus('Logged in using an API key')).toEqual({
            loggedIn: true,
            authMethod: 'API key',
            recognized: true,
        });
    });
});

describe('Codex JSONL parsing', () => {
    it('buffers JSONL split across process chunks', () => {
        const buffer = new JsonlBuffer();
        expect(buffer.push('{"type":"thread.started"}\n{"type":"item.')).toEqual([
            '{"type":"thread.started"}',
        ]);
        expect(buffer.push('completed","item":{"type":"agent_message","text":"Done"}}\n')).toEqual([
            '{"type":"item.completed","item":{"type":"agent_message","text":"Done"}}',
        ]);
        expect(buffer.finish()).toEqual([]);
    });

    it('extracts assistant text and token usage', () => {
        expect(
            parseCodexJsonlLine(
                '{"type":"item.completed","item":{"id":"item_0","type":"agent_message","text":"Updated."}}',
            ),
        ).toEqual({ type: 'text', text: 'Updated.' });
        expect(
            parseCodexJsonlLine(
                '{"type":"turn.completed","usage":{"input_tokens":42,"output_tokens":7}}',
            ),
        ).toEqual({
            type: 'usage',
            usage: { inputTokens: 42, outputTokens: 7 },
        });
    });

    it('extracts actionable failures and rejects malformed JSONL', () => {
        expect(
            parseCodexJsonlLine(
                '{"type":"turn.failed","error":{"message":"Authentication required"}}',
            ),
        ).toEqual({ type: 'error', message: 'Authentication required' });
        expect(parseCodexJsonlLine('not-json')).toEqual({
            type: 'error',
            message: 'Codex returned an invalid JSONL event.',
        });
    });
});

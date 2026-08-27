import { invokeMainChannel } from '@/lib/utils';
import type { CodexStatus } from '@onlook/models/chat';
import { MainChannels } from '@onlook/models/constants';
import { Button } from '@onlook/ui/button';
import { useCallback, useEffect, useState } from 'react';

export function CodexStatusSection() {
    const [status, setStatus] = useState<CodexStatus | null>(null);
    const [isRefreshing, setIsRefreshing] = useState(false);

    const refresh = useCallback(async () => {
        setIsRefreshing(true);
        try {
            const nextStatus = await invokeMainChannel<never, CodexStatus>(
                MainChannels.GET_CODEX_STATUS,
            );
            setStatus(nextStatus);
        } finally {
            setIsRefreshing(false);
        }
    }, []);

    useEffect(() => {
        void refresh();
    }, [refresh]);

    const isSubscriptionReady =
        status?.installed && status.loggedIn && status.authMethod === 'ChatGPT';

    return (
        <section className="flex flex-col gap-4 border-t pt-8" aria-live="polite">
            <div className="flex items-start justify-between gap-4">
                <div className="flex flex-col gap-2">
                    <p className="text-largePlus">Codex</p>
                    <p className="text-foreground-onlook text-small">
                        Normal project chat uses your local Codex CLI and ChatGPT subscription.
                        Onlook never reads or stores Codex credentials.
                    </p>
                </div>
                <Button variant="outline" size="sm" onClick={refresh} disabled={isRefreshing}>
                    {isRefreshing ? 'Refreshing…' : 'Refresh'}
                </Button>
            </div>

            <div className="grid grid-cols-[120px_1fr] gap-x-4 gap-y-2 text-smallPlus">
                <span className="text-muted-foreground">Installed</span>
                <span>
                    {status ? (status.installed ? 'Installed' : 'Not installed') : 'Checking…'}
                </span>
                <span className="text-muted-foreground">Login</span>
                <span>{status ? (status.loggedIn ? 'Logged in' : 'Logged out') : 'Checking…'}</span>
                <span className="text-muted-foreground">Auth method</span>
                <span>{status?.authMethod ?? '—'}</span>
                {status?.version && (
                    <>
                        <span className="text-muted-foreground">Version</span>
                        <span>{status.version}</span>
                    </>
                )}
            </div>

            {status && !status.installed && (
                <p className="text-small text-foreground-onlook">
                    Install the official CLI in Terminal:{' '}
                    <code className="rounded bg-background-secondary px-1.5 py-0.5">
                        npm install -g @openai/codex
                    </code>
                </p>
            )}
            {status?.installed && !status.loggedIn && (
                <p className="text-small text-foreground-onlook">
                    Sign in from Terminal:{' '}
                    <code className="rounded bg-background-secondary px-1.5 py-0.5">
                        codex login
                    </code>
                </p>
            )}
            {status?.loggedIn && status.authMethod !== 'ChatGPT' && (
                <p className="text-small text-foreground-onlook">
                    Project chat requires ChatGPT subscription login. In Terminal, run{' '}
                    <code className="rounded bg-background-secondary px-1.5 py-0.5">
                        codex logout
                    </code>{' '}
                    and then{' '}
                    <code className="rounded bg-background-secondary px-1.5 py-0.5">
                        codex login
                    </code>
                    .
                </p>
            )}
            {isSubscriptionReady && (
                <p className="text-small text-foreground-onlook">
                    Codex is ready for project chat.
                </p>
            )}
            {status?.error && status.loggedIn && status.authMethod === 'ChatGPT' && (
                <p className="text-small text-red-500">{status.error}</p>
            )}
        </section>
    );
}

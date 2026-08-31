export interface CodexStatus {
    installed: boolean;
    loggedIn: boolean;
    authMethod: string | null;
    executablePath: string | null;
    version: string | null;
    error: string | null;
}

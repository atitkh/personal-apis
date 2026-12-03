export interface ScopeDef { scope: string; label: string; text: string; write?: boolean }
export const CATALOGUE: { domain: string; title: string; scopes: ScopeDef[] }[];
export function explain(scope: string): { scope: string; domain: string; title: string; label: string; text: string; write?: boolean };

// Where a record opens in the new app, per domain (the old app's recordHref, in new URLs).
export function recordPath(domain: string, id: string | number, extra: { date?: string; title?: string } = {}): string {
  const s = String(id);
  switch (domain) {
    case 'digests': { const [kind, period] = s.split('/'); return `/digests?kind=${kind}&period=${period}`; }
    case 'deadlines': case 'preferences': case 'places': case 'flights': case 'trips': return `/${domain}?id=${s}`;
    case 'vehicles': return `/vehicles/${s}`;
    case 'wardrobe': return `/wardrobe/${s}`;
    case 'agent_tasks': return `/agent-tasks?id=${s}`;
    case 'lifelog': return `/lifelog?id=${s}${extra.date ? `&date=${extra.date}` : ''}`;
    case 'awards': return `/portfolio?tab=awards&award=${s}`;
    case 'portfolio': return `/portfolio?q=${encodeURIComponent(extra.title || s)}`;
    case 'entities': case 'notes': return `/${domain}/${s}`;
    case 'projects': case 'papers': case 'machines': return `/${domain}/${encodeURIComponent(s)}`;
    default: return `/${domain}`;
  }
}

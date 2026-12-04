import { Navigate, useParams } from 'react-router-dom';
import { recordPath } from './links';

// Old admin deep links: #/flights/12, #/deadlines/12, #/digests/daily/2026-11-08, #/lifelog/episode/5, #/machines/<name>.
export function LegacyRecord({ domain }: { domain: string }) {
  const { a, b } = useParams();
  if (domain === 'digests' && a && b) return <Navigate replace to={recordPath('digests', `${a}/${b}`)} />;
  if (domain === 'lifelog' && a === 'episode' && b) return <Navigate replace to={recordPath('lifelog', b)} />;
  if (domain === 'lifelog' && a) return <Navigate replace to={`/lifelog?date=${encodeURIComponent(a)}`} />;
  return <Navigate replace to={a ? recordPath(domain, a) : `/${domain}`} />;
}

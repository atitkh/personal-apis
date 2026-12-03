import { Spotlight, SpotlightActionData, SpotlightActionGroupData } from '@mantine/spotlight';
import { useQuery } from '@tanstack/react-query';
import { IconBook2, IconFolder, IconSearch } from '@tabler/icons-react';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api';
import { NAV } from './nav';

interface Named { slug: string; title: string; status: string }

// Cmd/Ctrl+K: pages, projects and papers. The lists load the first time it opens (same cache as their pages).
export function Search() {
  const navigate = useNavigate();
  const [used, setUsed] = useState(false);
  const projects = useQuery({ queryKey: ['projects', 'list'], queryFn: () => api<{ projects: Named[] }>('/projects?limit=200'), enabled: used });
  const papers = useQuery({ queryKey: ['papers', 'list'], queryFn: () => api<{ papers: Named[] }>('/papers?limit=200'), enabled: used });

  const records = (base: string, list: Named[] | undefined, Icon: typeof IconFolder): SpotlightActionData[] =>
    (list ?? []).map((r) => ({
      id: `${base}-${r.slug}`,
      label: r.title,
      description: r.status,
      leftSection: <Icon size={18} />,
      onClick: () => navigate(`/${base}/${encodeURIComponent(r.slug)}`),
    }));

  const actions: SpotlightActionGroupData[] = [
    { group: 'Pages', actions: NAV.map((n) => ({ id: n.to, label: n.label, leftSection: <n.icon size={18} />, onClick: () => navigate(n.to) })) },
    { group: 'Projects', actions: records('projects', projects.data?.projects, IconFolder) },
    { group: 'Papers', actions: records('papers', papers.data?.papers, IconBook2) },
  ];

  return (
    <Spotlight
      actions={actions}
      shortcut={['mod + K']}
      onSpotlightOpen={() => setUsed(true)}
      limit={12}
      scrollable
      maxHeight={420}
      nothingFound={projects.isFetching || papers.isFetching ? 'Loading…' : 'Nothing found'}
      highlightQuery
      searchProps={{ leftSection: <IconSearch size={18} />, placeholder: 'Search pages, projects, papers…' }}
    />
  );
}

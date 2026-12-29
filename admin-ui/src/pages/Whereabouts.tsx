// Where Atit was, on the map: one day (WhereaboutsDay) or one week (WhereaboutsWeek), over the same map.
import { useCallback, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { ReadyMap } from '../components/MapMarker';
import { isDate, type Open } from '../components/whereabouts';
import WorldMap from '../components/WorldMap';
import { WhereaboutsDay } from './WhereaboutsDay';
import { WhereaboutsWeek } from './WhereaboutsWeek';
import './whereabouts.css';

export function Whereabouts() {
  const [params, setParams] = useSearchParams();
  const asked = isDate(params.get('date') ?? '') ? params.get('date')! : '';
  const view = params.get('view') === 'week' ? 'week' : 'day';
  const [on, setOn] = useState<ReadyMap | null>(null);
  const ready = useCallback((map: ReadyMap['map'], library: ReadyMap['library']) => setOn({ map, library }), []);

  const open: Open = (date, as) => {
    const next = new URLSearchParams(params);
    if (date) next.set('date', date); else next.delete('date');
    if (as === 'week') next.set('view', 'week'); else next.delete('view');
    setParams(next);
  };
  const Shown = view === 'week' ? WhereaboutsWeek : WhereaboutsDay;
  return (
    <div className="wa">
      <WorldMap onReady={ready}>
        <Shown on={on} asked={asked} onOpen={open} />
        <div className="wa-panel wa-switch" role="group" aria-label="Show">
          <button type="button" aria-pressed={view === 'day'} onClick={() => open(asked, 'day')}>Day</button>
          <button type="button" aria-pressed={view === 'week'} onClick={() => open(asked, 'week')}>Week</button>
        </div>
      </WorldMap>
    </div>
  );
}

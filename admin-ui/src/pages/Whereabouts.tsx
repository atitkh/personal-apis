// Where Atit was, on the map: one day (WhereaboutsDay), one week (WhereaboutsWeek), or a longer time (WhereaboutsViews), over the same map.
import { useCallback, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { ReadyMap } from '../components/MapMarker';
import { isDate, type Open } from '../components/whereabouts';
import WorldMap from '../components/WorldMap';
import { WhereaboutsDay } from './WhereaboutsDay';
import { isLong, WhereaboutsViews, type LongView, type Range } from './WhereaboutsViews';
import { WhereaboutsWeek } from './WhereaboutsWeek';
import './whereabouts.css';

const VIEWS: ['week' | LongView, string][] = [['week', 'Routes'], ['heat', 'Heat'], ['habits', 'Habits'], ['explored', 'Explored']];
const RANGES: [Range, string][] = [['week', 'Week'], ['month', 'Month'], ['all', 'All time']];

export function Whereabouts() {
  const [params, setParams] = useSearchParams();
  const asked = isDate(params.get('date') ?? '') ? params.get('date')! : '';
  const wanted = params.get('view');
  const view = isLong(wanted) || wanted === 'week' ? wanted : 'day';
  const range = RANGES.find(([r]) => r === params.get('range'))?.[0] ?? 'month';
  const [on, setOn] = useState<ReadyMap | null>(null);
  const ready = useCallback((map: ReadyMap['map'], library: ReadyMap['library']) => setOn({ map, library }), []);

  const go = (date: string, as: 'day' | 'week' | LongView, over: Range = range) => {
    const next = new URLSearchParams(params);
    if (date) next.set('date', date); else next.delete('date');
    if (as === 'day') next.delete('view'); else next.set('view', as);
    if (isLong(as)) next.set('range', over); else next.delete('range');
    setParams(next);
  };
  const open: Open = (date, as) => go(date, as);
  return (
    <div className="wa">
      <WorldMap onReady={ready}>
        {view === 'day' && <WhereaboutsDay on={on} asked={asked} onOpen={open} />}
        {view === 'week' && <WhereaboutsWeek on={on} asked={asked} onOpen={open} />}
        {isLong(view) && <WhereaboutsViews key={view} on={on} view={view} range={range} asked={asked} onOpen={(date) => go(date, view)} />}
        <div className="wa-panel wa-switch" role="group" aria-label={isLong(view) ? 'Time' : 'Show'}>
          {isLong(view)
            ? RANGES.map(([r, label]) => <button key={r} type="button" aria-pressed={range === r} onClick={() => go(asked, view, r)}>{label}</button>)
            : (['day', 'week'] as const).map((v) => <button key={v} type="button" aria-pressed={view === v} onClick={() => go(asked, v)}>{v === 'day' ? 'Day' : 'Week'}</button>)}
        </div>
        {/* The day has its time bar there */}
        {view !== 'day' && (
          <div className="wa-panel wa-switch wa-views" data-week={view === 'week' || undefined} role="group" aria-label="View">
            {VIEWS.map(([v, label]) => <button key={v} type="button" aria-pressed={view === v} onClick={() => go(asked, v)}>{label}</button>)}
          </div>
        )}
      </WorldMap>
    </div>
  );
}

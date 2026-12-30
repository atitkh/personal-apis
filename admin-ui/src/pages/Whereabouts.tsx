// Where Atit was, on the map: one day (WhereaboutsDay), one week (WhereaboutsWeek), or a longer time (WhereaboutsViews), over the same map.
import { useCallback, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { ReadyMap } from '../components/MapMarker';
import { isDate, type Open } from '../components/whereabouts';
import WorldMap from '../components/WorldMap';
import { WhereaboutsDay } from './WhereaboutsDay';
import { isLong, WhereaboutsViews, type LongView, type Range } from './WhereaboutsViews';
import { WhereaboutsWeek } from './WhereaboutsWeek';
import './whereabouts.css';

const VIEWS: ['routes' | LongView, string][] = [['routes', 'Routes'], ['heat', 'Heat'], ['habits', 'Habits'], ['explored', 'Explored']];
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
  const routes = useRef<'day' | 'week'>('day'); // where Routes goes back to
  if (view === 'day' || view === 'week') routes.current = view;
  const open: Open = (date, as) => go(date, as);
  return (
    <div className="wa">
      <WorldMap onReady={ready}>
        {view === 'day' && <WhereaboutsDay on={on} asked={asked} onOpen={open} />}
        {view === 'week' && <WhereaboutsWeek on={on} asked={asked} onOpen={open} />}
        {isLong(view) && <WhereaboutsViews key={view} on={on} view={view} range={range} asked={asked} onOpen={(date) => go(date, view)} />}
        {/* The views keep their place; how much time there is to choose from depends on them */}
        <div className="wa-top">
          <div className="wa-panel wa-switch wa-views" role="group" aria-label="View">
            {VIEWS.map(([v, label]) => {
              const here = v === 'routes' ? !isLong(view) : view === v;
              return <button key={v} type="button" aria-pressed={here} onClick={() => { if (!here) go(asked, v === 'routes' ? routes.current : v); }}>{label}</button>;
            })}
          </div>
          <div className="wa-panel wa-switch" role="group" aria-label="Time">
            {isLong(view)
              ? RANGES.map(([r, label]) => <button key={r} type="button" aria-pressed={range === r} onClick={() => go(asked, view, r)}>{label}</button>)
              : (['day', 'week'] as const).map((v) => <button key={v} type="button" aria-pressed={view === v} onClick={() => go(asked, v)}>{v === 'day' ? 'Day' : 'Week'}</button>)}
          </div>
        </div>
      </WorldMap>
    </div>
  );
}

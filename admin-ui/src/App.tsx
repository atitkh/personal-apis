import { lazy } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { Shell } from './shell/Shell';
import { Consent } from './pages/Consent';
import { LegacyRecord } from './shell/Legacy';

// Each page is its own chunk, fetched on first visit.
const Overview = lazy(() => import('./pages/Overview').then((m) => ({ default: m.Overview })));
const Projects = lazy(() => import('./pages/Projects').then((m) => ({ default: m.Projects })));
const ProjectDetail = lazy(() => import('./pages/ProjectDetail').then((m) => ({ default: m.ProjectDetail })));
const Papers = lazy(() => import('./pages/Papers').then((m) => ({ default: m.Papers })));
const PaperDetail = lazy(() => import('./pages/PaperDetail').then((m) => ({ default: m.PaperDetail })));
const Deadlines = lazy(() => import('./pages/Deadlines').then((m) => ({ default: m.Deadlines })));
const AgentTasks = lazy(() => import('./pages/AgentTasks').then((m) => ({ default: m.AgentTasks })));
const Flights = lazy(() => import('./pages/Flights').then((m) => ({ default: m.Flights })));
const Trips = lazy(() => import('./pages/Trips').then((m) => ({ default: m.Trips })));
const Vehicles = lazy(() => import('./pages/Vehicles').then((m) => ({ default: m.Vehicles })));
const Connections = lazy(() => import('./pages/Connections').then((m) => ({ default: m.Connections })));
const ConnectionOverland = lazy(() => import('./pages/ConnectionOverland').then((m) => ({ default: m.ConnectionOverland })));
const Connection = lazy(() => import('./pages/Connection').then((m) => ({ default: m.Connection })));
const ConnectorPage = lazy(() => import('./pages/Connectors').then((m) => ({ default: m.ConnectorPage })));
const Wardrobe = lazy(() => import('./pages/Wardrobe').then((m) => ({ default: m.Wardrobe })));
const Preferences = lazy(() => import('./pages/Preferences').then((m) => ({ default: m.Preferences })));
const Portfolio = lazy(() => import('./pages/Portfolio').then((m) => ({ default: m.Portfolio })));
const Assets = lazy(() => import('./pages/Assets').then((m) => ({ default: m.Assets })));
const Apps = lazy(() => import('./pages/Apps').then((m) => ({ default: m.Apps })));
const Keys = lazy(() => import('./pages/Keys').then((m) => ({ default: m.Keys })));
const Agents = lazy(() => import('./pages/Agents').then((m) => ({ default: m.Agents })));
const AgentPage = lazy(() => import('./pages/AgentPage').then((m) => ({ default: m.AgentPage })));
const Places = lazy(() => import('./pages/Places').then((m) => ({ default: m.Places })));
const PlaceMap = lazy(() => import('./pages/PlaceMap').then((m) => ({ default: m.PlaceMap })));
const Whereabouts = lazy(() => import('./pages/Whereabouts').then((m) => ({ default: m.Whereabouts })));
const Health = lazy(() => import('./pages/Health').then((m) => ({ default: m.Health })));
const Lifelog = lazy(() => import('./pages/Lifelog').then((m) => ({ default: m.Lifelog })));
const Digests = lazy(() => import('./pages/Digests').then((m) => ({ default: m.Digests })));
const Notes = lazy(() => import('./pages/Notes').then((m) => ({ default: m.Notes })));
const NoteEditor = lazy(() => import('./pages/NoteEditor').then((m) => ({ default: m.NoteEditor })));
const Entities = lazy(() => import('./pages/Entities').then((m) => ({ default: m.Entities })));
const Machines = lazy(() => import('./pages/Machines').then((m) => ({ default: m.Machines })));
const MachineDetail = lazy(() => import('./pages/Machines').then((m) => ({ default: m.MachineDetail })));
const Graph = lazy(() => import('./pages/Graph').then((m) => ({ default: m.Graph })));
const Activity = lazy(() => import('./pages/Activity').then((m) => ({ default: m.Activity })));
const Stats = lazy(() => import('./pages/Stats').then((m) => ({ default: m.Stats })));
const HubSearch = lazy(() => import('./pages/HubSearch').then((m) => ({ default: m.HubSearch })));
const Settings = lazy(() => import('./pages/Settings').then((m) => ({ default: m.Settings })));

export function App() {
  if (useLocation().pathname === '/consent') return <Consent />;
  return (
    <Shell>
      <Routes>
        <Route path="/" element={<Navigate to="/overview" replace />} />
        <Route path="/overview" element={<Overview />} />
        <Route path="/projects" element={<Projects />} />
        <Route path="/projects/:slug" element={<ProjectDetail />} />
        <Route path="/papers" element={<Papers />} />
        <Route path="/papers/:slug" element={<PaperDetail />} />
        <Route path="/machines" element={<Machines />} />
        <Route path="/machines/:ref" element={<MachineDetail />} />
        <Route path="/search" element={<HubSearch />} />
        {['deadlines', 'flights', 'trips', 'preferences', 'places'].map((d) => <Route key={d} path={`/${d}/:a`} element={<LegacyRecord domain={d} />} />)}
        <Route path="/digests/:a/:b" element={<LegacyRecord domain="digests" />} />
        <Route path="/lifelog/:a/:b?" element={<LegacyRecord domain="lifelog" />} />
        <Route path="/deadlines" element={<Deadlines />} />
        <Route path="/agent-tasks" element={<AgentTasks />} />
        <Route path="/flights" element={<Flights />} />
        <Route path="/trips" element={<Trips />} />
        <Route path="/connections" element={<Connections />} />
        <Route path="/connections/tools/:id" element={<ConnectorPage />} />
        <Route path="/connections/overland" element={<ConnectionOverland />} />
        <Route path="/connections/:id" element={<Connection />} />
        <Route path="/connectors" element={<Navigate to="/connections" replace />} />
        <Route path="/vehicles" element={<Vehicles />} />
        <Route path="/vehicles/:id" element={<Vehicles />} />
        <Route path="/wardrobe" element={<Wardrobe />} />
        <Route path="/wardrobe/outfit/:oid" element={<Wardrobe />} />
        <Route path="/wardrobe/:id" element={<Wardrobe />} />
        <Route path="/Agents" element={<Agents />} />
        <Route path="/agents/:key" element={<AgentPage />} />
        <Route path="/Keys" element={<Keys />} />
        <Route path="/Apps" element={<Apps />} />
        <Route path="/assets" element={<Assets />} />
        <Route path="/Portfolio" element={<Portfolio />} />
        <Route path="/preferences" element={<Preferences />} />
        <Route path="/Places" element={<Places />} />
        <Route path="/places/map" element={<PlaceMap />} />
        <Route path="/whereabouts" element={<Whereabouts />} />
        <Route path="/health" element={<Health />} />
        <Route path="/Lifelog" element={<Lifelog />} />
        <Route path="/Digests" element={<Digests />} />
        <Route path="/notes" element={<Notes />} />
        <Route path="/notes/:id" element={<NoteEditor />} />
        <Route path="/entities/:id?" element={<Entities />} />
        <Route path="/graph" element={<Graph />} />
        <Route path="/activity" element={<Activity />} />
        <Route path="/stats" element={<Stats />} />
        <Route path="/settings/:section?" element={<Settings />} />
        <Route path="*" element={<Navigate to="/overview" replace />} />
      </Routes>
    </Shell>
  );
}

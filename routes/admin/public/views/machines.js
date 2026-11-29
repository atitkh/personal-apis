// Machines: what each device and network is (role, OS, CPU, RAM, GPU, storage, site, owner, access notes), which projects live or run on
// it and, for a device the Tailscale sync knows, whether it is online. A machine is made with its device or network entity and goes with
// it (Entities), so nothing here adds or deletes one.
//   #/machines                     the board: cards with the online dot, role, site and how many projects are on it (machinesBoard.js)
//   #/machines/docker-host         one machine (id, name, alias or slug): Hosts, Specs, Tailscale, History (machinesPage.js)
//   #/machines/docker-host?tab=specs
// Server text goes in as text, never as HTML.
import { renderBoard } from './machinesBoard.js';
import { renderPage } from './machinesPage.js';

export async function render(ctx) {
    const ref = ctx.route.parts[0];
    return ref ? renderPage(ctx, ref) : renderBoard(ctx);
}

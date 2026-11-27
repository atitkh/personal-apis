// Projects: the private source of truth for all of your projects (where the code lives, how to run it, where it runs,
// status, next step, notes) and, for each one, the fields of its public portfolio page.
//   #/projects                       the board: stats, filters, one column per status (projectsBoard.js)
//   #/projects/data-echo             that project's own page: Overview, Where it lives, Activity, Public page, Notes, History (projectsPage.js)
//   #/projects/data-echo?tab=where   the same page on a tab
//   #/projects?new=1                 the board with the quick add form open (the palette uses it)
// The list never loads page text or notes (the API's list rows are short). Server text goes in as text, never as HTML.
// The Public page tab holds the publish switch; the header has one too. Before it, the check of the saved public text for private
// details (GET /projects/:slug/lint): a clean result, or the findings. Publishing with findings, or saving a public field of a
// published project that would add some, asks for a confirm (the API answers 409 { code: 'lint', findings } until confirm: true is sent).
// Unpublishing is one click.
// Activity: what the hub read from the project's Gitea repos (admin only, private; the public site never gets it). The access token is
// never shown here. Machines: a location or deployment host is picked from the registry (device and network entities); one the registry
// does not know (legacy free text) is shown as unlinked with a Link to <machine> action.
import { navigate, href } from '../router.js';
import { renderBoard } from './projectsBoard.js';
import { renderPage } from './projectsPage.js';

export async function render(ctx) {
    const raw = ctx.route.parts[0];
    if (!raw) return renderBoard(ctx);
    if (!(/^[a-z0-9]+(-[a-z0-9]+)*$/i.test(raw) && raw.length <= 40)) {
        navigate(href('projects'), { replace: true });
        return renderBoard(ctx);
    }
    return renderPage(ctx, raw.toLowerCase());
}

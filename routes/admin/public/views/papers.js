// Papers: the papers Atit is writing. The board shows them by status; a paper's page has Overview (brief, facts, linked projects), Files (the
// paper's tree in the Papers-Hub clone with a read-only viewer) and Log. Agents edit the files through MCP; nothing here edits a file.
//   #/papers                       the board (papersBoard.js)
//   #/papers/sentineltwin          one paper (papersPage.js): ?tab=overview|files|log
// Server text goes in as text, never as HTML.
import { renderBoard } from './papersBoard.js';
import { renderPage } from './papersPage.js';

export async function render(ctx) {
    const ref = ctx.route.parts[0];
    return ref ? renderPage(ctx, ref) : renderBoard(ctx);
}

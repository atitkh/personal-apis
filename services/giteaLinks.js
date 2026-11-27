// Links to Gitea that open in a browser. Gitea's own html_url says http://localhost:9999 (where the hub container reaches it), so
// no link is taken from the API: every link is built here from the setting gitea_public_url plus owner and name.
// Pure helpers take the public url; the *Of(conn, ...) forms read the setting.
const settings = require('./settings');

const enc = encodeURIComponent;
const trim = (u) => String(u || '').replace(/\/+$/, '');

const repoUrl = (pub, owner, name) => `${trim(pub)}/${enc(owner)}/${enc(name)}`;
const commitUrl = (pub, owner, name, sha) => `${repoUrl(pub, owner, name)}/commit/${enc(sha)}`;
const branchUrl = (pub, owner, name, branch) => `${repoUrl(pub, owner, name)}/src/branch/${String(branch).split('/').map(enc).join('/')}`;
const tagUrl = (pub, owner, name, tag) => `${repoUrl(pub, owner, name)}/releases/tag/${enc(tag)}`;
const pullsUrl = (pub, owner, name) => `${repoUrl(pub, owner, name)}/pulls`;
const issuesUrl = (pub, owner, name) => `${repoUrl(pub, owner, name)}/issues`;

const publicOf = (conn) => settings.get(conn, 'gitea_public_url');

// Host names that mean "our Gitea": the public one and the one the hub reaches it at (legacy rows may carry either).
function giteaHosts(conn) {
    const out = [];
    for (const key of ['gitea_public_url', 'gitea_base_url']) {
        try { out.push(new URL(settings.get(conn, key)).hostname.toLowerCase()); } catch (e) { /* unset */ }
    }
    return out;
}

// A repo entry as it is shown or stored: a Gitea repo with owner and name gets the public link, whatever url it was saved with
// (a localhost or Docker-gateway link from older rows included). Anything else is returned as it is.
function publicRepo(pub, r) {
    if (!r || typeof r !== 'object' || r.host !== 'gitea' || !r.owner || !r.name) return r;
    return { ...r, url: repoUrl(pub, r.owner, r.name) };
}
const publicRepos = (pub, list) => (Array.isArray(list) ? list.map((r) => publicRepo(pub, r)) : list);

module.exports = { repoUrl, commitUrl, branchUrl, tagUrl, pullsUrl, issuesUrl, publicOf, giteaHosts, publicRepo, publicRepos };

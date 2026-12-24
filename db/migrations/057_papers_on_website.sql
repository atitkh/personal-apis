-- Papers as portfolio entries (hub note 26, services/portfolioProjection.js). show_on_website is the dashboard's switch, separate from status;
-- public_id is given at the first showing and never changes or gets reused (one number line with projects.public_id and the ids in atit.json).
-- pub_image and pub_pdf are names of stored portfolio media (portfolio_media.name).
ALTER TABLE papers ADD COLUMN show_on_website INTEGER NOT NULL DEFAULT 0 CHECK (show_on_website IN (0, 1));
ALTER TABLE papers ADD COLUMN public_id INTEGER;
ALTER TABLE papers ADD COLUMN pub_type TEXT;                -- conference-paper, journal-article, poster, ... (services/papers.js PUB_TYPES)
ALTER TABLE papers ADD COLUMN pub_url TEXT;                 -- the publisher's page
ALTER TABLE papers ADD COLUMN pub_image TEXT;
ALTER TABLE papers ADD COLUMN pub_pdf TEXT;
CREATE UNIQUE INDEX papers_public_id ON papers (public_id) WHERE public_id IS NOT NULL;

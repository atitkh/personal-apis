-- The featured entries of the public portfolio, in order (services/portfolioBoard.js). public_id is the number line projects, papers and
-- portfolio entries share, so any of them can be featured. A deleted record leaves the list (its id is retired, migration 058).
CREATE TABLE portfolio_featured (
    public_id   INTEGER PRIMARY KEY,
    position    INTEGER NOT NULL
);
CREATE TRIGGER portfolio_retired_unfeature AFTER INSERT ON portfolio_retired_ids BEGIN
    DELETE FROM portfolio_featured WHERE public_id = NEW.public_id;
END;

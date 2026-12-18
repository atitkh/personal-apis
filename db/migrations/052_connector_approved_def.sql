-- What a connector tool looked like when it was approved (description and input schema as JSON), so a later change can be shown
-- as before and after.
ALTER TABLE connector_tools ADD COLUMN approved_def TEXT;

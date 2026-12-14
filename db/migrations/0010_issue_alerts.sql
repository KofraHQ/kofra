-- Email the app's owner when a new kind of crash or error first appears, or a resolved one comes back.
ALTER TABLE apps ADD COLUMN alert_new_issues boolean NOT NULL DEFAULT true;

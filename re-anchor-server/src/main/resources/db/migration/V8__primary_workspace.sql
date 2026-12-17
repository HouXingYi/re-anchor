ALTER TABLE app_user ADD COLUMN workspace_id ${identifierType};
ALTER TABLE app_user ADD CONSTRAINT user_workspace FOREIGN KEY (workspace_id) REFERENCES environment(id);

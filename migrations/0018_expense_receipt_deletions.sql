CREATE TABLE expense_receipt_deletions (
  expense_id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL,
  file_key TEXT NOT NULL
);

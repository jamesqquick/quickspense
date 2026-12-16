-- Move keys using Better Auth's original default to the MCP request budget.
-- Preserve disabled limits and explicitly customized budgets.
UPDATE apikeys
SET rate_limit_time_window = 60000,
    rate_limit_max = 120,
    request_count = 0
WHERE config_id = 'default'
  AND rate_limit_enabled = 1
  AND rate_limit_time_window = 86400000
  AND rate_limit_max = 10;

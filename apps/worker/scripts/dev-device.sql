-- Local development only: register the token "dev-token" as an installed app (device), the way setup registers
-- a real install. Run after migrations: wrangler d1 execute DB --local --file scripts/dev-device.sql
INSERT INTO api_tokens (id, name, kind, token_hash, scopes, created_at)
VALUES ('dev_local', 'Local development', 'device', 'c91cbbedf8c712e8e2b7517ddeca8fe4fde839ebd8339e0b2001363002b37712', '["admin"]', '2026-01-01T00:00:00.000Z')
ON CONFLICT(token_hash) DO UPDATE SET revoked_at = NULL;

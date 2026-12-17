-- Domains connected to this workspace (same Cloudflare account). Mail for an unknown domain still lands;
-- it is recorded with status 'active' the first time it arrives.
CREATE TABLE IF NOT EXISTS domains (
  domain     TEXT PRIMARY KEY,
  zone_id    TEXT,
  status     TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused')),
  -- Sending, per carrier (one domain can be ready for both; the mode in settings picks which one is used).
  -- Cloudflare Email Sending: none = not onboarded, pending = onboarded while Cloudflare's DNS check is not
  -- ready yet (as last read), ready. Written by the host's onboarding and its status reads only.
  cf_sending    TEXT NOT NULL DEFAULT 'none' CHECK (cf_sending IN ('none', 'pending', 'ready')),
  -- Resend: none = not listed in the connected Resend account (or no Resend), unverified, verified. Written by
  -- the host from Resend's domain list (connect, domain add, Settings › Domains); disconnect sets none.
  resend_status TEXT NOT NULL DEFAULT 'none' CHECK (resend_status IN ('none', 'unverified', 'verified')),
  -- The zone's catch-all rule before the app took it (Cloudflare JSON), restored when the domain is removed.
  prev_catch_all TEXT,
  added_at   TEXT NOT NULL
);

-- Addresses registered in settings (shown by name in the sidebar). Anything else is "other addresses".
CREATE TABLE IF NOT EXISTS addresses (
  address      TEXT PRIMARY KEY,
  domain       TEXT NOT NULL,
  local_part   TEXT NOT NULL,
  display_name TEXT,
  -- JSON array of verified addresses that also get a copy (routing rule moved with "keep a copy").
  forward_to   TEXT NOT NULL DEFAULT '[]',
  created_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS threads (
  id         TEXT PRIMARY KEY,
  subject    TEXT NOT NULL DEFAULT '',
  last_date  TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS messages (
  id              TEXT PRIMARY KEY,
  thread_id       TEXT NOT NULL REFERENCES threads(id),
  direction       TEXT NOT NULL CHECK (direction IN ('in', 'out')),
  folder          TEXT NOT NULL DEFAULT 'inbox' CHECK (folder IN ('inbox', 'sent', 'archive', 'trash')),
  from_addr       TEXT NOT NULL,
  from_name       TEXT,
  our_addr        TEXT NOT NULL,
  our_domain      TEXT NOT NULL,
  our_local       TEXT NOT NULL,
  counterparty    TEXT NOT NULL,
  to_list         TEXT NOT NULL DEFAULT '[]',
  cc_list         TEXT NOT NULL DEFAULT '[]',
  subject         TEXT NOT NULL DEFAULT '',
  preview         TEXT,
  date            TEXT NOT NULL,
  header_date     TEXT,
  message_id      TEXT,
  in_reply_to     TEXT,
  refs            TEXT NOT NULL DEFAULT '[]',
  size            INTEGER NOT NULL DEFAULT 0,
  has_attachments INTEGER,
  spf             TEXT NOT NULL DEFAULT 'unknown',
  dkim            TEXT NOT NULL DEFAULT 'unknown',
  dmarc           TEXT NOT NULL DEFAULT 'unknown',
  bulk            INTEGER NOT NULL DEFAULT 0,
  raw_key         TEXT NOT NULL,
  read            INTEGER NOT NULL DEFAULT 0,
  replied         INTEGER NOT NULL DEFAULT 0,
  send_id         TEXT,
  -- JSON array of label ids.
  labels          TEXT NOT NULL DEFAULT '[]',
  created_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS messages_folder_date ON messages (folder, date DESC, id DESC);
CREATE INDEX IF NOT EXISTS messages_domain_date ON messages (our_domain, folder, date DESC, id DESC);
CREATE INDEX IF NOT EXISTS messages_addr_date ON messages (our_addr, folder, date DESC, id DESC);
CREATE INDEX IF NOT EXISTS messages_thread ON messages (thread_id, date);
CREATE INDEX IF NOT EXISTS messages_message_id ON messages (message_id);
CREATE INDEX IF NOT EXISTS messages_send ON messages (send_id, date);
-- One stored copy per mail and recipient address: a sender's retry or a second delivery is not stored again.
-- from_addr is part of the key so a forged mail reusing someone else's Message-ID cannot block or join the real one.
CREATE UNIQUE INDEX IF NOT EXISTS messages_dedupe ON messages (message_id, our_addr, from_addr)
  WHERE message_id IS NOT NULL AND direction = 'in';

-- Sidebar counts per (folder, our address, direction), kept current by the triggers below so the polled
-- /mailbox reads a few rows whatever the mailbox size. bytes = raw mail size, the R2 usage estimate.
CREATE TABLE IF NOT EXISTS mailbox_counts (
  folder     TEXT NOT NULL,
  our_addr   TEXT NOT NULL,
  direction  TEXT NOT NULL,
  our_domain TEXT NOT NULL,
  total      INTEGER NOT NULL DEFAULT 0,
  unread     INTEGER NOT NULL DEFAULT 0,
  bytes      INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (folder, our_addr, direction)
);
CREATE TRIGGER IF NOT EXISTS messages_counts_insert AFTER INSERT ON messages BEGIN
  INSERT OR IGNORE INTO mailbox_counts (folder, our_addr, direction, our_domain) VALUES (NEW.folder, NEW.our_addr, NEW.direction, NEW.our_domain);
  UPDATE mailbox_counts SET total = total + 1, unread = unread + (NEW.read = 0), bytes = bytes + NEW.size
   WHERE folder = NEW.folder AND our_addr = NEW.our_addr AND direction = NEW.direction;
END;
CREATE TRIGGER IF NOT EXISTS messages_counts_delete AFTER DELETE ON messages BEGIN
  UPDATE mailbox_counts SET total = total - 1, unread = unread - (OLD.read = 0), bytes = bytes - OLD.size
   WHERE folder = OLD.folder AND our_addr = OLD.our_addr AND direction = OLD.direction;
END;
CREATE TRIGGER IF NOT EXISTS messages_counts_update AFTER UPDATE OF folder, read, size ON messages
  WHEN OLD.folder IS NOT NEW.folder OR OLD.read IS NOT NEW.read OR OLD.size IS NOT NEW.size BEGIN
  UPDATE mailbox_counts SET total = total - 1, unread = unread - (OLD.read = 0), bytes = bytes - OLD.size
   WHERE folder = OLD.folder AND our_addr = OLD.our_addr AND direction = OLD.direction;
  INSERT OR IGNORE INTO mailbox_counts (folder, our_addr, direction, our_domain) VALUES (NEW.folder, NEW.our_addr, NEW.direction, NEW.our_domain);
  UPDATE mailbox_counts SET total = total + 1, unread = unread + (NEW.read = 0), bytes = bytes + NEW.size
   WHERE folder = NEW.folder AND our_addr = NEW.our_addr AND direction = NEW.direction;
END;

CREATE TABLE IF NOT EXISTS attachments (
  id           TEXT PRIMARY KEY,
  message_id   TEXT NOT NULL REFERENCES messages(id),
  part_index   INTEGER NOT NULL,
  filename     TEXT,
  content_type TEXT NOT NULL,
  size         INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS attachments_message ON attachments (message_id);

CREATE TABLE IF NOT EXISTS labels (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  color      TEXT NOT NULL DEFAULT 'gray',
  created_at TEXT NOT NULL
);

-- One-to-one drafts, and mail written by agents/AI that waits for approval (status pending_approval).
CREATE TABLE IF NOT EXISTS drafts (
  id           TEXT PRIMARY KEY,
  status       TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'pending_approval', 'rejected', 'sent')),
  from_addr    TEXT,
  from_name    TEXT,
  to_list      TEXT NOT NULL DEFAULT '[]',
  cc_list      TEXT NOT NULL DEFAULT '[]',
  bcc_list     TEXT NOT NULL DEFAULT '[]',
  subject      TEXT NOT NULL DEFAULT '',
  text         TEXT NOT NULL DEFAULT '',
  html         TEXT,
  reply_to_id  TEXT,
  forward_of_id TEXT,
  -- Quote the original below the text; quoted_text is the client's parsed text of it (the Worker never parses bodies).
  quote        INTEGER NOT NULL DEFAULT 0,
  quoted_text  TEXT,
  signature_id TEXT,
  -- JSON [{filename, contentType, size}] of files an agent attached (outbox). Contents wait in R2 at drafts/<id>/files.json.
  files        TEXT NOT NULL DEFAULT '[]',
  author_kind  TEXT NOT NULL DEFAULT 'user' CHECK (author_kind IN ('user', 'agent', 'ai')),
  author_name  TEXT,
  -- The api_tokens id of the agent that wrote it (NULL for the person's and AI drafts): an agent decides only its own outbox mail.
  author_id    TEXT,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS drafts_status ON drafts (status, updated_at DESC);

-- One mail per client idempotency key (services/compose/sendKeys.ts). scope 'send' = POST /send (required without a
-- draft), 'outbox' = POST /outbox (result = the approval id). A claim is 'pending' with a lease: a repeat while the
-- lease runs is 409 send_in_progress; a pending key past its lease (its request died) can be claimed again; 'sent'
-- (the carrier took the mail or did not answer in time, or the approval exists) answers already_sent (/outbox: the
-- same approval). A send refused before the carrier took it deletes its key. `claim` names the request holding it.
-- Kept 7 days (periodic sweep).
CREATE TABLE IF NOT EXISTS send_keys (
  actor       TEXT NOT NULL,
  scope       TEXT NOT NULL DEFAULT 'send' CHECK (scope IN ('send', 'outbox')),
  key         TEXT NOT NULL,
  -- What the key stands for (sendKeys.ts payloadHash): the same key for another mail is 409 idempotency_key_reused.
  payload_hash TEXT NOT NULL DEFAULT '',
  state       TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'sent')),
  claim       TEXT NOT NULL,
  lease_until TEXT NOT NULL,
  result      TEXT,
  created_at  TEXT NOT NULL,
  PRIMARY KEY (actor, scope, key)
);
CREATE INDEX IF NOT EXISTS send_keys_created ON send_keys (created_at);

CREATE TABLE IF NOT EXISTS signatures (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  text        TEXT NOT NULL DEFAULT '',
  logo_url    TEXT,
  -- JSON array of our addresses that use it by default.
  default_for TEXT NOT NULL DEFAULT '[]',
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

-- "이메일": messages made for bulk sends.
CREATE TABLE IF NOT EXISTS templates (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('html', 'text', 'studio')),
  subject      TEXT NOT NULL DEFAULT '',
  preheader    TEXT NOT NULL DEFAULT '',
  html         TEXT NOT NULL DEFAULT '',
  text         TEXT NOT NULL DEFAULT '',
  spec         TEXT,
  body         TEXT,
  signature_id TEXT,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);

-- Images hosted for email HTML (R2 key assets/<id>), served publicly by the Worker.
CREATE TABLE IF NOT EXISTS assets (
  id           TEXT PRIMARY KEY,
  r2_key       TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size         INTEGER NOT NULL,
  created_at   TEXT NOT NULL,
  -- The api_tokens id of the agent that uploaded it (NULL for the app): an agent deletes only its own images.
  author_id    TEXT
);
-- The image library (GET /api/assets) pages newest first.
CREATE INDEX IF NOT EXISTS assets_created ON assets (created_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS lists (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS list_members (
  list_id  TEXT NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
  email    TEXT NOT NULL,
  name     TEXT,
  fields   TEXT NOT NULL DEFAULT '{}',
  added_at TEXT NOT NULL,
  PRIMARY KEY (list_id, email)
);

-- Never sent to, whichever sender is used. A more severe reason replaces a milder one (core suppression rank).
CREATE TABLE IF NOT EXISTS suppressions (
  email      TEXT PRIMARY KEY,
  reason     TEXT NOT NULL CHECK (reason IN ('unsubscribe', 'bounce', 'complaint', 'manual')),
  source     TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS suppressions_created ON suppressions (created_at DESC, email);

-- Bulk sends. Content and recipients are copied at start/schedule time and never change after.
CREATE TABLE IF NOT EXISTS sends (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  template_id  TEXT,
  subject      TEXT NOT NULL,
  html         TEXT NOT NULL,
  text         TEXT NOT NULL,
  from_addr    TEXT NOT NULL,
  from_name    TEXT,
  reply_to     TEXT,
  list_ids     TEXT NOT NULL DEFAULT '[]',
  mode         TEXT NOT NULL CHECK (mode IN ('resend', 'cloudflare')),
  -- notice = service/transactional notice (unsubscribe line only); ad = advertising ("(광고) " subject prefix and the
  -- advertising statement; Resend only). Chosen for every send; subject/html/text above already carry it.
  purpose      TEXT NOT NULL DEFAULT 'notice' CHECK (purpose IN ('notice', 'ad')),
  status       TEXT NOT NULL CHECK (status IN ('draft', 'scheduled', 'sending', 'paused', 'done', 'stopped', 'failed')),
  alert        TEXT,
  timezone     TEXT NOT NULL DEFAULT 'UTC',
  scheduled_at TEXT,
  started_at   TEXT,
  finished_at  TEXT,
  -- Public origin of this Worker when the send was made: unsubscribe links point here.
  base_url     TEXT NOT NULL DEFAULT '',
  -- Set while one cron run works on the send; a value left behind means that run died mid-slice.
  lease_until  TEXT,
  -- Skip people who already received the template (applied at start, and again when a stopped send resumes).
  skip_prior   INTEGER NOT NULL DEFAULT 1,
  -- SHA-256 of the parsed request (template, sender, recipients, purpose, time): the same send twice within moments is refused.
  input_hash   TEXT,
  created_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS sends_status ON sends (status, scheduled_at);
CREATE INDEX IF NOT EXISTS sends_created ON sends (created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS sends_template ON sends (template_id);

CREATE TABLE IF NOT EXISTS send_recipients (
  send_id      TEXT NOT NULL REFERENCES sends(id) ON DELETE CASCADE,
  email        TEXT NOT NULL,
  name         TEXT,
  fields       TEXT NOT NULL DEFAULT '{}',
  status       TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'failed', 'skipped')),
  skip_reason  TEXT CHECK (skip_reason IN ('suppressed', 'prior', 'over_cap', 'canceled', 'missed')),
  error        TEXT,
  -- Claimed by a cron slice (attempt_at) and how many times; the idempotency key is per (send, recipient).
  attempts     INTEGER NOT NULL DEFAULT 0,
  attempt_at   TEXT,
  provider_id  TEXT,
  message_id   TEXT,
  sent_at      TEXT,
  delivered_at TEXT,
  delayed_at   TEXT,
  opened_at    TEXT,
  bounced_at   TEXT,
  -- Resend's bounce type ('permanent', 'temporary', …): only permanent bounces count toward the bounce rate.
  bounce_type  TEXT,
  complained_at TEXT,
  replied_at   TEXT,
  PRIMARY KEY (send_id, email)
);
-- Claims walk this index in (attempts, rowid) order: a row that failed for a moment goes behind the untried ones.
CREATE INDEX IF NOT EXISTS send_recipients_queue ON send_recipients (send_id, status, attempts);
CREATE INDEX IF NOT EXISTS send_recipients_provider ON send_recipients (provider_id);
CREATE INDEX IF NOT EXISTS send_recipients_message ON send_recipients (message_id);
CREATE INDEX IF NOT EXISTS send_recipients_email ON send_recipients (email);

-- Messages sent per day and mode (limits and the Resend plan bar count from here).
CREATE TABLE IF NOT EXISTS send_counts (
  day   TEXT NOT NULL,
  mode  TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, mode)
);

-- Short leases on whole jobs (name 'send_queue': one cron run sends at a time, so overlapping runs cannot overshoot a cap).
CREATE TABLE IF NOT EXISTS job_locks (
  name  TEXT PRIMARY KEY,
  until TEXT NOT NULL
);

-- Provider webhook deliveries already applied (svix-id), so retries are not applied twice. Pruned after 7 days.
CREATE TABLE IF NOT EXISTS webhook_events (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS webhook_events_at ON webhook_events (at);

CREATE TABLE IF NOT EXISTS notifications (
  id         TEXT PRIMARY KEY,
  kind       TEXT NOT NULL CHECK (kind IN ('mail', 'briefing', 'alert', 'send', 'approval')),
  title      TEXT NOT NULL,
  body       TEXT NOT NULL DEFAULT '',
  ref_type   TEXT,
  ref_id     TEXT,
  alert      TEXT,
  params     TEXT NOT NULL DEFAULT '{}',
  read       INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS notifications_created ON notifications (created_at DESC, id DESC);

-- Continuing problems. active = 1 until resolved; channel_refs keeps pinned Telegram/Discord message ids.
CREATE TABLE IF NOT EXISTS alerts (
  code         TEXT PRIMARY KEY,
  level        TEXT NOT NULL CHECK (level IN ('pinned', 'warning')),
  params       TEXT NOT NULL DEFAULT '{}',
  active       INTEGER NOT NULL DEFAULT 1,
  first_at     TEXT NOT NULL,
  last_at      TEXT NOT NULL,
  resolved_at  TEXT,
  channel_refs TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS ai_usage (
  id            TEXT PRIMARY KEY,
  day           TEXT NOT NULL,
  task          TEXT NOT NULL,
  provider      TEXT NOT NULL,
  model         TEXT NOT NULL,
  input_tokens  INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cost_micro    INTEGER NOT NULL DEFAULT 0,
  -- 0 = the price table did not know the model: cost_micro is at the provider's highest known prices
  price_known   INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ai_usage_day ON ai_usage (day);

CREATE TABLE IF NOT EXISTS ai_drafts (
  message_id    TEXT PRIMARY KEY,
  text          TEXT NOT NULL DEFAULT '',
  status        TEXT NOT NULL CHECK (status IN ('ready', 'failed')),
  alert         TEXT,
  model         TEXT,
  previous_text TEXT,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS briefings (
  id            TEXT PRIMARY KEY,
  period_from   TEXT NOT NULL,
  period_to     TEXT NOT NULL,
  text          TEXT NOT NULL,
  message_count INTEGER NOT NULL,
  created_at    TEXT NOT NULL
);

-- Replies or agent mail waiting for a person (app, Telegram, Discord).
CREATE TABLE IF NOT EXISTS approvals (
  id           TEXT PRIMARY KEY,
  kind         TEXT NOT NULL CHECK (kind IN ('reply', 'outbox')),
  status       TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'revising', 'sent', 'failed')),
  draft_id     TEXT NOT NULL,
  message_id   TEXT,
  summary      TEXT NOT NULL DEFAULT '',
  decided_via  TEXT,
  channel_refs TEXT NOT NULL DEFAULT '{}',
  -- SHA-256 of the draft as the person was shown it (services/compose/drafts.ts draftHash). Sending refuses a draft
  -- whose content no longer matches.
  content_hash TEXT NOT NULL DEFAULT '',
  -- 1: status 'sent' because the carrier did not answer in time (it may not have gone out). Never sent again;
  -- the app and channel cards say the result is unknown instead of sent.
  unconfirmed  INTEGER NOT NULL DEFAULT 0,
  created_at   TEXT NOT NULL,
  decided_at   TEXT,
  -- When a decision took the row (approved/revising); one still held after 2 minutes is reopened (services/approvals.ts).
  claimed_at   TEXT
);
CREATE INDEX IF NOT EXISTS approvals_status ON approvals (status, created_at DESC);

-- Access tokens: one per installed app (device) and one per agent (CLI/MCP, in-app chat sessions).
-- Only the SHA-256 of a token is stored; the value is shown once. Revoked tokens stay listed (revoked_at).
CREATE TABLE IF NOT EXISTS api_tokens (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  -- device: an installed app (Mac, Windows, server), all scopes, registered by setup through the D1 API.
  -- agent: a scoped token made in the app for the CLI, MCP or chat.
  kind         TEXT NOT NULL DEFAULT 'agent' CHECK (kind IN ('device', 'agent')),
  token_hash   TEXT NOT NULL UNIQUE,
  -- JSON array of scopes: read, draft, send, lists, admin
  scopes       TEXT NOT NULL DEFAULT '[]',
  created_at   TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at   TEXT
);

CREATE TABLE IF NOT EXISTS audit_log (
  id     INTEGER PRIMARY KEY AUTOINCREMENT,
  at     TEXT NOT NULL,
  actor  TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT,
  detail TEXT
);
CREATE INDEX IF NOT EXISTS audit_log_at ON audit_log (at DESC);
-- GET /api/audit?actor=… pages newest first by id.
CREATE INDEX IF NOT EXISTS audit_log_actor ON audit_log (actor, id DESC);

-- Plain settings readable by every client (workspace name, brand). Secrets never go here.
CREATE TABLE IF NOT EXISTS settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Karthikeya Finance — PostgreSQL Schema (MVP + Phase 2 foundation)
-- All operational tables are scoped by owner_id.
-- Amounts are stored as DOUBLE PRECISION / NUMERIC without intermediate wallet rounding.

CREATE TABLE IF NOT EXISTS profiles (
  id TEXT PRIMARY KEY,
  email VARCHAR(240) UNIQUE,
  password_hash TEXT NOT NULL,
  email_verified BOOLEAN NOT NULL DEFAULT FALSE,
  email_verify_token TEXT,
  email_verify_expires_at BIGINT,
  reset_token TEXT,
  reset_token_expires_at BIGINT,
  role VARCHAR(16) NOT NULL DEFAULT 'owner' CHECK (role IN ('owner', 'nested')),
  parent_owner_id TEXT,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  display_name VARCHAR(160) NOT NULL DEFAULT '',
  account_notes TEXT NOT NULL DEFAULT '',
  cash_opening_balance DOUBLE PRECISION NOT NULL DEFAULT 0 CHECK (cash_opening_balance >= 0),
  phonepe_opening_balance DOUBLE PRECISION NOT NULL DEFAULT 0 CHECK (phonepe_opening_balance >= 0),
  wallet_opening_date BIGINT,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  CONSTRAINT nested_requires_parent CHECK (
    (role = 'owner' AND parent_owner_id IS NULL) OR
    (role = 'nested' AND parent_owner_id IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_profiles_email ON profiles (LOWER(email));
CREATE INDEX IF NOT EXISTS idx_profiles_verify_token ON profiles (email_verify_token) WHERE email_verify_token IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_profiles_reset_token ON profiles (reset_token) WHERE reset_token IS NOT NULL;

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  expires_at BIGINT NOT NULL,
  created_at BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions (user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions (expires_at);

CREATE TABLE IF NOT EXISTS villages (
  id VARCHAR(80) PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  name VARCHAR(120) NOT NULL,
  day_of_week VARCHAR(20) NOT NULL,
  shift VARCHAR(16) NOT NULL CHECK (shift IN ('Morning', 'Evening')),
  route_history JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_villages_owner ON villages (owner_id);
CREATE INDEX IF NOT EXISTS idx_villages_owner_day_shift ON villages (owner_id, day_of_week, shift);

CREATE TABLE IF NOT EXISTS customers (
  id VARCHAR(80) PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  village_id VARCHAR(80) NOT NULL REFERENCES villages(id) ON DELETE CASCADE,
  numerical_id INTEGER CHECK (numerical_id IS NULL OR numerical_id >= 0),
  name VARCHAR(160) NOT NULL,
  phone VARCHAR(24) NOT NULL DEFAULT '',
  alt_phone VARCHAR(24) NOT NULL DEFAULT '',
  aadhaar VARCHAR(20) NOT NULL DEFAULT '',
  location_desc VARCHAR(300) NOT NULL DEFAULT '',
  latitude DOUBLE PRECISION CHECK (latitude IS NULL OR (latitude >= -90 AND latitude <= 90)),
  longitude DOUBLE PRECISION CHECK (longitude IS NULL OR (longitude >= -180 AND longitude <= 180)),
  id_doc_submitted BOOLEAN NOT NULL DEFAULT FALSE,
  photo_submitted BOOLEAN NOT NULL DEFAULT FALSE,
  cheque_required BOOLEAN NOT NULL DEFAULT FALSE,
  cheque_submitted BOOLEAN NOT NULL DEFAULT FALSE,
  co_borrower_name VARCHAR(160) NOT NULL DEFAULT '',
  co_borrower_id DOUBLE PRECISION CHECK (co_borrower_id IS NULL OR co_borrower_id >= 0),
  active BOOLEAN NOT NULL DEFAULT TRUE,
  is_blocked_tombstone BOOLEAN NOT NULL DEFAULT FALSE,
  created_at BIGINT NOT NULL,
  cycle_start_day SMALLINT NOT NULL DEFAULT 0 CHECK (cycle_start_day BETWEEN 0 AND 6),
  village_history JSONB NOT NULL DEFAULT '[]'::jsonb,
  move_meta JSONB,
  custom_recommended_amount BIGINT CHECK (
    custom_recommended_amount IS NULL OR
    (custom_recommended_amount > 0 AND custom_recommended_amount <= 50000000)
  ),
  renewal_revision INTEGER NOT NULL DEFAULT 0 CHECK (renewal_revision >= 0)
);

CREATE INDEX IF NOT EXISTS idx_customers_owner ON customers (owner_id);
CREATE INDEX IF NOT EXISTS idx_customers_village ON customers (owner_id, village_id);
CREATE INDEX IF NOT EXISTS idx_customers_aadhaar ON customers (owner_id, aadhaar) WHERE aadhaar <> '';

CREATE TABLE IF NOT EXISTS loans (
  id VARCHAR(80) PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  customer_id VARCHAR(80) NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  principal DOUBLE PRECISION NOT NULL CHECK (principal > 0),
  interest DOUBLE PRECISION NOT NULL CHECK (interest >= 0),
  total_payable DOUBLE PRECISION NOT NULL CHECK (total_payable >= 0),
  balance DOUBLE PRECISION NOT NULL CHECK (balance >= 0),
  start_date BIGINT NOT NULL CHECK (start_date >= 0),
  status VARCHAR(16) NOT NULL CHECK (status IN ('ACTIVE', 'CLOSED', 'RENEWED')),
  disbursement_mode VARCHAR(16) NOT NULL DEFAULT 'CASH' CHECK (disbursement_mode IN ('CASH', 'PHONE')),
  payment_mode VARCHAR(16) NOT NULL DEFAULT 'CASH' CHECK (payment_mode IN ('CASH', 'PHONE')),
  processing_fee_charged BOOLEAN,
  processing_fee_amount DOUBLE PRECISION CHECK (processing_fee_amount IS NULL OR processing_fee_amount >= 0),
  created_at BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_loans_owner ON loans (owner_id);
CREATE INDEX IF NOT EXISTS idx_loans_customer ON loans (owner_id, customer_id);
CREATE INDEX IF NOT EXISTS idx_loans_status ON loans (owner_id, status);

CREATE TABLE IF NOT EXISTS payments (
  id VARCHAR(80) PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  loan_id VARCHAR(80) NOT NULL REFERENCES loans(id) ON DELETE CASCADE,
  customer_id VARCHAR(80) NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  amount DOUBLE PRECISION NOT NULL CHECK (amount >= 0),
  date BIGINT NOT NULL,
  week_number INTEGER NOT NULL DEFAULT 0 CHECK (week_number >= 0),
  payment_type VARCHAR(24) NOT NULL CHECK (payment_type IN ('REGULAR', 'DUE', 'RENEWAL_CLOSURE')),
  payment_mode VARCHAR(16) NOT NULL DEFAULT 'CASH' CHECK (payment_mode IN ('CASH', 'PHONE')),
  type VARCHAR(16) NOT NULL CHECK (type IN ('CASH', 'PHONE', 'DUE')),
  notes VARCHAR(500) NOT NULL DEFAULT '',
  nested_user_id TEXT,
  auto_due BOOLEAN NOT NULL DEFAULT FALSE,
  idempotency_key VARCHAR(128),
  created_at BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_payments_owner ON payments (owner_id);
CREATE INDEX IF NOT EXISTS idx_payments_loan ON payments (owner_id, loan_id);
CREATE INDEX IF NOT EXISTS idx_payments_customer ON payments (owner_id, customer_id);
CREATE INDEX IF NOT EXISTS idx_payments_date ON payments (owner_id, date);
ALTER TABLE payments ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(128);
CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_owner_idempotency
  ON payments (owner_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS expenses (
  id VARCHAR(80) PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  amount DOUBLE PRECISION NOT NULL CHECK (amount > 0),
  date BIGINT NOT NULL,
  description VARCHAR(500) NOT NULL,
  mode VARCHAR(16) NOT NULL DEFAULT 'CASH' CHECK (mode IN ('CASH', 'PHONE')),
  created_at BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_expenses_owner_date ON expenses (owner_id, date);

CREATE TABLE IF NOT EXISTS investments (
  id VARCHAR(80) PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  amount DOUBLE PRECISION NOT NULL CHECK (amount > 0),
  date BIGINT NOT NULL,
  investor_name VARCHAR(160) NOT NULL DEFAULT '',
  mode VARCHAR(16) NOT NULL DEFAULT 'CASH' CHECK (mode IN ('CASH', 'PHONE')),
  created_at BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_investments_owner_date ON investments (owner_id, date);

CREATE TABLE IF NOT EXISTS balancing_funds (
  id VARCHAR(160) PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  nested_user_id TEXT,
  date_key VARCHAR(16),
  amount DOUBLE PRECISION NOT NULL CHECK (amount >= 0),
  is_nested BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_balancing_funds_owner ON balancing_funds (owner_id);

CREATE TABLE IF NOT EXISTS blocked_identities (
  owner_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  aadhaar VARCHAR(12) NOT NULL CHECK (aadhaar ~ '^[0-9]{12}$'),
  reason VARCHAR(500) NOT NULL DEFAULT '',
  blocked_by TEXT NOT NULL,
  blocked_at BIGINT NOT NULL,
  PRIMARY KEY (owner_id, aadhaar)
);

CREATE TABLE IF NOT EXISTS app_meta (
  owner_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  key VARCHAR(80) NOT NULL,
  value TEXT NOT NULL,
  updated_at BIGINT NOT NULL,
  PRIMARY KEY (owner_id, key)
);

CREATE TABLE IF NOT EXISTS nested_accounts (
  id TEXT PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  email VARCHAR(240) NOT NULL,
  label VARCHAR(120) NOT NULL DEFAULT 'Vacation Cover',
  opening_fund DOUBLE PRECISION NOT NULL DEFAULT 0 CHECK (opening_fund >= 0),
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_nested_accounts_owner ON nested_accounts (owner_id);

CREATE TABLE IF NOT EXISTS nested_temp_customers (
  id VARCHAR(120) PRIMARY KEY,
  numerical_id INTEGER NOT NULL DEFAULT 0 CHECK (numerical_id >= 0),
  name VARCHAR(160) NOT NULL,
  phone VARCHAR(24) NOT NULL DEFAULT '',
  alt_phone VARCHAR(24) NOT NULL DEFAULT '',
  aadhaar VARCHAR(20) NOT NULL DEFAULT '',
  co_borrower_name VARCHAR(160) NOT NULL DEFAULT '',
  co_borrower_id DOUBLE PRECISION CHECK (co_borrower_id IS NULL OR co_borrower_id >= 0),
  location_desc VARCHAR(300) NOT NULL DEFAULT '',
  latitude DOUBLE PRECISION CHECK (latitude IS NULL OR (latitude >= -90 AND latitude <= 90)),
  longitude DOUBLE PRECISION CHECK (longitude IS NULL OR (longitude >= -180 AND longitude <= 180)),
  village_id VARCHAR(80) NOT NULL,
  owner_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  nested_user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  created_at BIGINT NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  temporary BOOLEAN NOT NULL DEFAULT TRUE,
  principal DOUBLE PRECISION NOT NULL CHECK (principal > 0 AND principal <= 1000000000000),
  processing_fee_charged BOOLEAN NOT NULL DEFAULT TRUE,
  processing_fee_amount DOUBLE PRECISION NOT NULL DEFAULT 0 CHECK (processing_fee_amount >= 0),
  disbursement_mode VARCHAR(16) NOT NULL DEFAULT 'CASH' CHECK (disbursement_mode IN ('CASH', 'PHONE')),
  real_customer_id VARCHAR(80),
  real_loan_id VARCHAR(80)
);

CREATE INDEX IF NOT EXISTS idx_nested_temp_cust_owner ON nested_temp_customers (owner_id, nested_user_id);

CREATE TABLE IF NOT EXISTS nested_staging_transactions (
  id VARCHAR(120) PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  nested_user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  customer_id VARCHAR(120) NOT NULL,
  customer_name VARCHAR(160) NOT NULL DEFAULT '',
  amount DOUBLE PRECISION NOT NULL CHECK (amount >= 0 AND amount <= 1000000000000),
  date BIGINT NOT NULL CHECK (date >= 0),
  type VARCHAR(64) NOT NULL,
  notes VARCHAR(1000) NOT NULL DEFAULT '',
  exported BOOLEAN NOT NULL DEFAULT FALSE,
  processing_fee_charged BOOLEAN,
  processing_fee_amount DOUBLE PRECISION CHECK (processing_fee_amount IS NULL OR processing_fee_amount >= 0),
  created_at BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_nested_staging_owner ON nested_staging_transactions (owner_id, exported, date);

CREATE TABLE IF NOT EXISTS nested_staging_expenses (
  id VARCHAR(120) PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  nested_user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  amount DOUBLE PRECISION NOT NULL CHECK (amount > 0 AND amount <= 1000000000000),
  date BIGINT NOT NULL CHECK (date >= 0),
  note VARCHAR(1000) NOT NULL DEFAULT '',
  created_at BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_nested_staging_exp_owner ON nested_staging_expenses (owner_id, nested_user_id);

CREATE TABLE IF NOT EXISTS investment_plans (
  id VARCHAR(80) PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  name VARCHAR(120) NOT NULL,
  current_balance DOUBLE PRECISION NOT NULL DEFAULT 0 CHECK (current_balance >= 0 AND current_balance <= 1000000000000),
  monthly_contribution DOUBLE PRECISION NOT NULL DEFAULT 0 CHECK (monthly_contribution >= 0 AND monthly_contribution <= 1000000000000),
  annual_return_percent DOUBLE PRECISION NOT NULL DEFAULT 0 CHECK (annual_return_percent >= -99 AND annual_return_percent <= 100),
  withdrawal_start BIGINT NOT NULL CHECK (withdrawal_start > 0),
  monthly_withdrawal DOUBLE PRECISION NOT NULL CHECK (monthly_withdrawal > 0 AND monthly_withdrawal <= 1000000000000),
  end_date BIGINT,
  minimum_balance DOUBLE PRECISION NOT NULL DEFAULT 0 CHECK (minimum_balance >= 0 AND minimum_balance <= 1000000000000),
  notes VARCHAR(1000) NOT NULL DEFAULT '',
  status VARCHAR(16) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused')),
  updated_at BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_investment_plans_owner ON investment_plans (owner_id);

CREATE TABLE IF NOT EXISTS cashflow_settings (
  owner_id TEXT PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
  minimum_cash_reserve DOUBLE PRECISION NOT NULL DEFAULT 0 CHECK (minimum_cash_reserve >= 0 AND minimum_cash_reserve <= 1000000000000),
  updated_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS advisor_usage (
  user_id TEXT PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
  window_start BIGINT NOT NULL,
  request_count INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS auth_rate_limits (
  rate_key VARCHAR(200) PRIMARY KEY,
  window_start BIGINT NOT NULL,
  request_count INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS idempotency_keys (
  owner_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  scope VARCHAR(64) NOT NULL,
  idempotency_key VARCHAR(128) NOT NULL,
  status_code INTEGER NOT NULL,
  response_json JSONB NOT NULL,
  created_at BIGINT NOT NULL,
  PRIMARY KEY (owner_id, scope, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_idempotency_created ON idempotency_keys (created_at);
CREATE INDEX IF NOT EXISTS idx_customers_owner_village_book
  ON customers (owner_id, village_id, numerical_id)
  WHERE numerical_id IS NOT NULL;

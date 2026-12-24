# Karthikeya Finance — Product Requirements Document

Implementation-agnostic specification of the field-finance product as it behaves today. Rebuilders may choose any client, server, and database. Names below are domain names, not storage or library names.

**Product:** a private workspace for one finance owner who disburses weekly village micro-loans, collects repayments in Cash and PhonePe, and optionally lets temporary “nested” collectors record activity that the owner later accepts into the books.

**Primary user:** the account owner (field agent / proprietor).
**Secondary user:** a nested collector created by the owner (vacation cover or helper). Nested users see the owner’s operational books in a limited way and write staging records, not the owner’s final ledger, until the owner reconciles them.

**Money:** Indian rupees. Display with Indian grouping. Persist amounts as numbers. Do not round intermediate wallet math except where a rule explicitly says round or truncate.

**Time:**
- “Today”, calendar months, and Monday-start reporting weeks use the device’s local calendar.
- A customer’s personal collection cycle uses India Standard Time (UTC+5:30). The cycle weekday is fixed on the customer.

---

## 1. Goals

1. Organize customers onto a weekday and a Morning or Evening village route.
2. Register a customer and an initial loan together.
3. Collect weekly repayments in Cash or PhonePe, or mark a missed week as DUE.
4. Renew a loan by closing the previous balance and opening a new principal.
5. Keep two live wallets (Cash and PhonePe) from a user-chosen opening snapshot.
6. Produce statements and workbooks for a date range without leaking private account settings.
7. Let the owner review collector activity before it becomes real ledger entries.
8. Surface who is paid, pending, or overdue, and project cash without treating receivables as cash.

---

## 2. Roles and access

### 2.1 Owner

- Creates the account, owns every operational record, and is the only person who may change wallet openings, private notes, investment plans, and the minimum cash reserve.
- May create, deactivate, and delete nested accounts.
- May accept or discard nested staging transactions.
- Full access to routes, customers, loans, payments, expenses, investments, reports, analytics, backup, and blocked identity numbers.

### 2.2 Nested collector

- Signs in with email and password created by the owner.
- If the owner marks the account inactive, sign-in is rejected with “This nested account has been deactivated.” and the session is ended.
- May read the owner’s villages, customers, loans, and payments.
- May not read the owner’s investment plans or private cash-reserve settings.
- May not change their own role, owner link, or active flag.
- May not delete their own profile to recreate it under a different owner.
- Writes staging transactions, staging expenses, and temporary customers. Those stay out of the owner’s loan balances until the owner exports them.
- Sees their own recent staging expenses (newest ten on the dashboard) and their own unexported work.

### 2.3 Session

- Unauthenticated visitors see only sign-in, account creation, and password reset.
- A valid session persists across app restarts.
- Sign-out clears the cached profile for that user.
- Every operational record is stamped with the owner’s user id. A user cannot read or write another owner’s records.
- Nested identity fields (role, parent owner, nested user id, owner id) are immutable after creation except for the owner’s active/inactive control.

---

## 3. Authentication flows

### 3.1 Create owner account

Inputs: full name, email, password.
On success: store the display name, send an email verification message, and do not leave the user in an operational session until the email is verified.

### 3.2 Owner email sign-in

Inputs: email, password.
- Reject if the email is not verified: “Please verify your email before signing in.” End the session.
- If the account is a nested account, skip the email-verified check and apply the nested active check instead.
- On success, land on the dashboard.

### 3.3 Google sign-in

Optional. Shown when a Google client is configured. Completes with an identity token and creates a session. If Google is not configured, email and nested sign-in remain available.

### 3.4 Password reset

Input: email. Send a reset message. Confirmation copy tells the user to check email. Do not reveal whether the address exists beyond the provider’s own message.

### 3.5 Nested sign-in

Separate form: email and password of a collector account. Same session model. Dashboard adapts: nested users do not get owner-only planning data.

### 3.6 Profile bootstrap

On first successful owner sign-in, ensure a profile exists with role owner, no parent, and active. A nested profile may be created only by the owner, or recovered only when an owner-managed nested-account record already links that user id to that owner. A person must not be able to self-assign role nested and an arbitrary owner.

---

## 4. Information architecture

Persistent navigation for a signed-in user:

| Area | Purpose |
|---|---|
| Dashboard | Greeting, today’s numbers, weekday and shift picker, route list, search, filters, cash-flow radar, recent collections, follow-ups, nested activity |
| Village route | Villages for one weekday and one shift |
| Customer list | Customers in one village, collection actions, registration |
| Customer profile | Identity, loan, ledger, pay, due, renew, edit, move |
| Account | Balancing fund, wallets, expenses, investments, notes, period statement |
| Reports | Date-ranged collection workbook |
| Analytics | Trends, wallets, dues, predictions |
| History | Dated log of collections, disbursements, expenses, investments |
| Settings | Session, theme, language, backup, links to advisor, insights, blocked identities, calculator |
| AI advisor | Questions about the owner’s aggregate numbers |
| Insights | Portfolio counts and per-customer risk list |
| Blocked identities | Block or unblock a 12-digit identity number |

Deep links that must work: a village by weekday and shift; a customer list by village; a customer profile by customer, optionally opening renewal when the profile has finished loading.

Reduced-motion preference from the operating system disables decorative screen and list animation. Text fields on small-phone web layouts use at least 16px type so the browser does not zoom the page on focus. The layout is a single column on a phone and may use wider panels on a desktop. Do not lock the app to a fake phone frame.

Interface language is English or Telugu, persisted on the device. Theme is light, dark, or the system preference, persisted on the device. Default sentence case. Cash actions use a blue treatment. PhonePe actions use a purple treatment. Dues and destructive actions use red. Positive balances use green.

---

## 5. Domain model

Identifiers are opaque strings except customer book numbers, which are positive integers scoped to a village.

### 5.1 User profile

| Field | Rules |
|---|---|
| id | Same as the authenticated user id |
| email | Optional, max 240 characters |
| role | `owner` or `nested`. Absent means owner |
| parent owner id | Required for nested; empty for owner |
| active | Nested only. Missing means active. `false` blocks sign-in |
| display name | From the auth profile |
| account notes | **Private. Never export.** Max 20,000 characters |
| cash opening balance | **Private. Never export.** Number ≥ 0 |
| PhonePe opening balance | **Private. Never export.** Number ≥ 0 |
| wallet opening date | **Private. Never export.** Instant. Wallets ignore movements before this instant |

### 5.2 Village

| Field | Rules |
|---|---|
| id | Max 80 characters |
| owner id | Required |
| name | Required, 1–120 characters |
| day of week | Weekday name, max 20 characters |
| shift | `Morning` or `Evening` |
| route history | Ordered segments: weekday, shift, from instant, to instant or open |

Creating a village opens a route-history segment from “now” with no end. Renaming changes only the name. Moving a village to another day or shift closes the open segment at the start of the effective local day and appends a new open segment. If the new day and shift already match the open segment, do not append a duplicate. Historical reports must use the segment that covered the report date, not only the current day and shift.

Deleting a village removes the village record. The product copy warns that customers and their loans and payments in that village will be permanently deleted; a rebuild should either cascade-delete those records or refuse deletion while customers exist. Do not leave customers pointing at a missing village in normal use.

### 5.3 Customer

| Field | Rules |
|---|---|
| id | Max 80 |
| owner id | Required, immutable |
| village id | Required |
| book number (`numericalId`) | Integer ≥ 0. Display as `#` plus 4 digits (`#0007`). If missing, show `ID:` plus the first 6 characters of the internal id, or `NEW` |
| name | Required, 1–160 |
| phone | Required on create. Max 24 stored characters. Valid Indian mobile: 10 digits starting 6–9 |
| alternative phone | Optional, max 24 |
| identity number (`aadhaar`) | Optional at validation layer unless a flow requires it. When present, exactly 12 digits. Max stored length 20 |
| location description | Optional, max 300 |
| latitude, longitude | Optional. Latitude −90..90, longitude −180..180 |
| identity document submitted | Boolean |
| passport photo submitted | Boolean |
| cheque required / cheque submitted | Booleans |
| co-borrower name | Optional, max 160 |
| co-borrower book number | Optional number ≥ 0 |
| active | Default true. `false` means closed and hidden from the live route list |
| blocked tombstone | A reserved book-number placeholder, not a real person. Name `[Blocked ID]`, inactive, blocked |
| created at | Instant |
| cycle start weekday | Integer 0 (Sunday) through 6 (Saturday) |
| village history | Segments: village id, village name, from ISO week `YYYY-WW`, to ISO week or open, book number used in that village |
| move metadata | moved-at instant, previous village, previous book number, from/to village, moved-on personal-week date `YYYY-MM-DD`, moved-from book number |
| custom recommended loan amount | Optional positive whole number ≤ 50,000,000. Owner may set it. Unchanged values may be rewritten. New values must be whole rupees in range |
| renewal revision | Integer ≥ 0. Starts absent/0. Increases by exactly 1 per successful renewal. Must not jump or decrease |

Book numbers are unique among current customers in a village. When choosing the “current” holder of a village+number pair, prefer the current assignment, then an active customer, then the newer created-at, then the greater customer id. Customers with no book number are still listed.

Next book number is one higher than the highest number already used in that village, including tombstones.

### 5.4 Loan

| Field | Rules |
|---|---|
| id | Max 80 |
| customer id | Required |
| owner id | Required, immutable |
| principal | Number > 0 |
| interest | Exactly 20% of principal |
| total payable | Principal + interest = principal × 1.2 |
| balance | Number ≥ 0. Starts at total payable |
| start date | Instant ≥ 0 |
| status | `ACTIVE`, `CLOSED`, or `RENEWED` |
| disbursement mode | `CASH` or `PHONE`, stored under both the canonical and legacy names. Missing means Cash |
| processing fee charged | Optional boolean. **Missing means the standard fee applies** |
| processing fee amount | Optional number ≥ 0. Used only when “charged” is explicitly true; otherwise recompute the standard fee |

Legacy readers must also accept principal under `principal_amount`, `loanAmount`, or `amount`, balance under `balance_amount`, and start under `start_date`.

At most one loan for a customer should be `ACTIVE`. If several are active, do not rewrite them during a read. For current screens, show the active loan with the latest start date. For a historical date, show the newest loan whose start is on or before that date; if none, the oldest.

A non-active loan’s balance is treated as 0 if a reconciliation runs and finds a non-zero stored balance.

### 5.5 Payment

| Field | Rules |
|---|---|
| id | Max 80. Some flows use deterministic ids (see below) |
| loan id, customer id, owner id | Required for new writes |
| amount | Number ≥ 0 |
| date | Instant |
| week number | Integer ≥ 0. For ordinary collections: weeks since loan start, local calendar, 1-based; 0 if the date is before the loan start day. For dues: personal-cycle week number |
| payment type | `REGULAR`, `DUE`, or `RENEWAL_CLOSURE` |
| payment mode | `CASH` or `PHONE` |
| type | `CASH`, `PHONE`, or `DUE`. Mirrors mode, except dues use `DUE` |
| notes | Optional, max 500 |
| nested user id | Optional. Set when the entry came from a collector |
| auto-due flag | True when the system created the due |
| created at | Optional instant |

A payment is a **real collection** when:
- it is a renewal closure, or
- its kind is regular, cash, or phone, and it is not a due, or
- it is marked due but the amount is greater than 0 (legacy anomaly).

Zero-amount dues are not collections. They do not reduce loan balance and do not enter wallet inflows.

Deterministic ids:
- Manual or automatic due: `due_{loanId}_w{weekNumber}`
- Bulk collection: `bulk_{loanId}_{startOfThatLocalDay}_{cash|phone}`

### 5.6 Expense

Owner-scoped. Amount > 0, date instant, description required, 1–500 characters, mode `CASH` or `PHONE`. Missing mode means Cash.

### 5.7 Investment (capital in)

Owner-scoped. Amount > 0, date, optional investor name max 160, mode Cash or PhonePe. Missing mode means Cash. This is money **added** to a wallet, not a loan disbursement.

### 5.8 Balancing fund

A dated opening figure for the paper ledger, separate from wallet openings.

- Current/default fund: one amount for the owner.
- Dated fund: amount plus a `YYYY-MM-DD` key.
- Nested dated fund: owner id, nested user id, date, amount, flagged as a nested balancing fund. Document identity is `{owner}_nested_{nestedUser}_{date}`.

Amounts are ≥ 0.

### 5.9 Blocked identity

12-digit identity number, reason max 500, blocked-by user id, blocked-at instant. Scoped so an owner’s block list is that owner’s. Unblock deletes the block record.

### 5.10 Nested account

id = nested user id. Owner id, email, label (default “Vacation Cover” if blank), opening balancing-fund amount, active flag.

### 5.11 Nested staging transaction

Not a real payment until exported.

| Field | Rules |
|---|---|
| owner id, nested user id | Required and must match the established pair. Cannot be changed to another owner or collector |
| customer id | Max 120. May be a temporary id prefixed `temp_cust_` |
| customer name | Max 160 |
| amount | 0 .. 1,000,000,000,000 |
| date | Instant ≥ 0 |
| type | Non-empty, max 64. Known types: `payment`, `DUE`, `RENEWAL_CLOSURE`, `RENEWAL_DISBURSEMENT` |
| notes | Max 1,000 |
| exported | Boolean. Owner may set this while reconciling. The collector must not flip exported state |
| processing fee charged / amount | Optional; fee amount ≥ 0 |
| created at | Instant |

### 5.12 Temporary nested customer

A staging person, not a real customer until import.

Required fields only (unexpected fields are rejected): id, book number ≥ 0, name 1–160, phone, alternative phone, identity number, co-borrower name, co-borrower id (null or ≥ 0), location text, latitude (null or valid), longitude (null or valid), village id 1–80, owner id, nested user id equal to the signer, created-at > 0, active true, temporary true, principal > 0 and ≤ 1e12, processing-fee charged boolean, processing-fee amount ≥ 0 and ≤ principal, disbursement mode Cash or PhonePe.

Phone max 24, identity max 20, co-borrower name max 160, location max 300.

After import, store the real customer id and real loan id on the temporary record so a second export does not create a duplicate person.

### 5.13 Nested staging expense

Owner id, nested user id, amount > 0 and ≤ 1e12, date ≥ 0, note max 1,000. Tied to the established owner/collector pair.

### 5.14 Investment plan (owner private)

Stored per owner, not visible to nested users.

| Field | Rules |
|---|---|
| id | Matches the record id |
| name | 1–120 after trim |
| current balance | ≥ 0 and ≤ 1e12 |
| monthly contribution | ≥ 0 and ≤ 1e12 |
| annual return percent | −99 through 100 |
| withdrawal start | Instant > 0 |
| monthly withdrawal | > 0 and ≤ 1e12 |
| end date | Optional, must be ≥ withdrawal start |
| minimum balance | ≥ 0 and ≤ 1e12 |
| notes | ≤ 1,000 |
| status | `active` or `paused` |
| updated at | Instant > 0 |

No other fields.

### 5.15 Private cash-flow settings

Single settings record per owner: optional minimum cash reserve ≥ 0 and ≤ 1e12, optional updated-at instant. Cannot be deleted. Not readable by nested users.

### 5.16 AI suggestion cache and debug logs

Optional cached suggestion list for the owner. Debug logs, if written, are short sanitized records owned by the signed-in user. Usage counters for the advisor are server-only and invisible to clients.

---

## 6. Loan mathematics

### 6.1 Interest

Flat interest is 20% of principal for the life of the loan. There is no declining-balance interest schedule.

- Interest = principal × 0.2
- Total payable = principal × 1.2
- Opening balance = total payable

Changing a loan’s principal recomputes interest, total payable, and balance from the new principal (balance resets to the new total payable).

### 6.2 Weekly collection target

The suggested weekly collection is **not** total payable divided by 10.

`weekly = min(current balance, max(1, round(principal / 10)))`

Ten full weeks of this target collect about the principal, not the interest. The remaining interest stays in the balance until the customer pays more or the loan is renewed. Use this same figure for:

- the amount prefilled on a collection,
- “expected this week” (sum over active loans),
- due-rupee estimates (`min(balance, weekly × due-week count)`),
- route targets,
- cash-flow radar weekly pace.

Loans that start today are excluded from the radar’s weekly scheduled total. Loans with a start before today are included.

### 6.3 Processing fee (cash to hand)

Standard fee = `floor(principal / 1000) × 20` rupees. Example: 5,600 → fee 100 → cash to hand 5,500. Example: 999 → fee 0.

The fee is a deduction from what the customer physically receives. It does **not** reduce principal, interest, total payable, or the repayment balance.

Net disbursement:

- If `processingFeeCharged` is absent: apply the standard fee (legacy loans).
- If explicitly false: fee is 0 and net equals principal.
- If explicitly true: use the stored fee amount when it is a number (not below 0); otherwise the standard fee.
- Net = max(0, principal − fee).

Wallet **outflows** for disbursement use net cash to hand, not principal. The customer still owes total payable.

New loans and renewals ask whether to charge the fee. Default is charged. Show “cash to hand” before save.

### 6.4 Collection and balance

A real collection reduces the remaining balance by the amount paid, floored at 0. If the resulting balance is 0, status becomes `CLOSED`. If the balance is above 0, status stays or returns to `ACTIVE`.

After every collection write, edit, or delete, reconcile:

`balance = max(0, total payable − sum of real collections on that loan)`

If the stored balance disagrees after rounding to the nearest rupee, overwrite the stored balance and set status `CLOSED` when the calculated balance is 0, otherwise `ACTIVE`. Non-active loans are forced to balance 0.

Overpayment cannot make balance negative.

### 6.5 Dues

A due is a zero-amount ledger mark for a missed personal-cycle week. It does not change the loan balance.

Personal cycle:

- Weekday is `cycleStartDay` if it is 0–6.
- Otherwise derive it from the loan start weekday, else the customer created-at weekday, else today, using the local weekday of that instant.
- Week boundaries are computed in IST: shift the instant by +5:30, take UTC midnight, step back to the cycle weekday, then shift back by −5:30.
- The first week after disbursement is a grace week. Automatic dues start at the cycle boundary of `loan start + 7 days`.
- A completed cycle with no regular/cash/phone payment and no existing due receives one due.
- Due week number is 1-based from that first post-grace cycle. A payment on or before the first cycle boundary is week 1 for manual marking (`index 0`).
- Due date stored by the automatic job is the start of that cycle. Manual marking stores the date the user chose.
- Due mode is Cash and type is `DUE`, amount 0.
- If a regular payment and a due fall in the same personal cycle, a one-time cleanup may delete the coexisting due. Run that cleanup at most once per owner.

Automatic marking runs:

- about once a day on the server for every customer who is not explicitly inactive, using the first `ACTIVE` loan per customer in document-id order;
- on the client, at most once per hour, for the active loans currently loaded.

Do not create a second due when `due_{loanId}_w{n}` already exists.

Deleting a due removes only that record. Deleting a real collection adds the amount back onto the balance (or onto the renewal-closure amount if the loan is already `RENEWED`) and then reconciles.

### 6.6 Renewal

Preconditions, all required:

1. The customer’s identity number is not on the owner’s block list.
2. The customer still belongs to this owner (read from the server, not from a stale screen).
3. The customer’s `renewalRevision` still equals the revision read before the transaction.
4. No other loan for this customer is `ACTIVE`, and there is not more than one active loan. This applies even if the loan on screen is closed or stale.
5. The loan still exists, belongs to this owner and customer, and is not already `RENEWED`.
6. Status is `ACTIVE`, or `CLOSED` with a stored balance of 0. A closed loan with a positive balance is inconsistent and must be reloaded, not renewed.
7. New principal is a positive number.
8. The renewal screen opened only after this customer and this loan finished loading. A tap during refresh stays pending for that same customer and opens when loading ends. Switching customers cancels the pending tap. A second submit is ignored until the first confirmation and write finish, including when the user cancels or the write throws.

Effects, in one transaction:

- If current balance > 0, write a `RENEWAL_CLOSURE` collection for that exact balance, dated on the renewal date, in the chosen Cash or PhonePe mode, note “Loan renewed - old balance cleared”.
- Set the old loan balance to 0 and status to `RENEWED`.
- Set the customer active and increment `renewalRevision` by exactly 1.
- Create a new `ACTIVE` loan: new principal, 20% interest, balance = total payable, start = renewal date, disbursement mode = the same mode chosen for the closure, processing-fee choice as entered.

If the old loan is already `RENEWED` and a later real collection is recorded against it, adjust the renewal-closure amount down by the collection (not below 0) instead of reopening the old loan. If no closure record exists, fall back to adjusting the loan balance. Edits and deletes of collections on a renewed loan use the same closure-adjustment rule: increasing the collection reduces the closure amount; deleting a collection increases it.

Renewal confirmation must show the new principal, the old balance being cleared, whether the fee is charged, and the cash to hand.

Phone verification on renewal and on new loans is a decision, not a hard gate:

- `pending` until the agent verifies or skips,
- `verified` after a correct one-time code,
- `skipped` to continue without verification.

The code is sent only to a valid `+91` mobile. The customer message is: if they want to approve the loan (or the renewal) for the formatted amount, they should share the code with the agent, signed “Karthikeya Finance”. The agent can copy it or open WhatsApp/SMS. Changing the phone resets verification to pending. Skip is allowed.

### 6.7 Duplicate collection guard (bulk)

For a chosen calendar day and a set of loans, reject the whole batch if any selected loan already has a payment that day, or already has the deterministic due id when the row is a due. Error lists the customer names: “A payment or due is already recorded for {names} on this date.”

### 6.8 Customer lifecycle beside the loan

- Close: set inactive. The person leaves the live list and appears under Closed.
- Reopen: set active.
- Delete customer: remove the customer and their loans and payments for this owner.
- Move to another village: assign the next book number in the destination, append village history (ISO week), close the previous history segment on the move week, and insert an inactive tombstone in the old village that permanently reserves the old book number. Loan records stay with the customer id; they are not rewritten to the tombstone.
- Edit identity fields with the same validation as create. Editing principal follows §6.1.

### 6.9 Identity checks before create or renew

- Normalize to digits.
- If 12 digits, reject when this owner has blocked that number.
- If 12 digits, reject when another customer of this owner already has that number (exclude the customer being edited).
- Aadhaar scan may prefill name, number, phone, and location description. The agent must be able to type the 12 digits when scanning is unavailable. Show a review step before applying scanned values. An informational prompt can be dismissed.

---

## 7. Wallets

Two wallets: Cash and PhonePe. A movement with a missing or unrecognized mode counts as Cash. PhonePe is only the explicit `PHONE` value.

Include a loan, payment, expense, or investment only when its relevant date is **on or after** the wallet opening instant. If no opening date is stored, the opening instant is 0 (all history counts).

For each wallet, from the opening snapshot forward:

`current = opening + real collections + investments − net disbursements − expenses`

- Collections: real collections only, by their mode (`type === PHONE` counts as PhonePe; otherwise the payment mode, defaulting to Cash).
- Disbursements: net cash-to-hand of loans whose disbursement mode matches, by loan start date.
- Investments add. Expenses subtract.
- Dues do not move wallets.
- Total available = cash current + PhonePe current.

Opening balances and the opening date are private. They appear on the account screen for the owner and nowhere in PDF, spreadsheet, image, share text, or backup fields that are described as customer exports. The JSON account backup described in §12 is an owner restore file of operational collections; it must not be treated as a customer-facing export. Do not add the private fields to any generated report.

Wallet figures on screen come from a live subscription of loans, payments, expenses, investments, villages, customers, and the profile. Calculations must not write back into the opening balances.

Outstanding loan balances are receivables. They are never added to cash.

---

## 8. Balancing fund and account statement

The balancing fund is the ledger’s starting amount for a period, entered by the owner (“starting balance for your ledger books”). It can be updated, and a value can be stored per date. Nested collectors can have their own dated fund.

For a date range and an optional village filter, load collections, disbursements, expenses, and investments in range. Ignore collections and loans whose customer or village cannot be resolved. Ignore non-real collections.

Statement lines, English or Telugu:

1. Header: Karthikeya Finance, Account Statement, period, village or “All Villages”, and the account email when present.
2. `BF = {fund}`
3. Investments, grouped by investor/description, largest first. If any, show a subtotal = BF + investments.
4. One “Collections” line for the sum of real collections, and one “Payments” line for the sum of loan disbursements in range. If either exists, subtotal = BF + investments + collections − disbursements.
5. Expenses, grouped by description, largest first. Strip a redundant trailing expense suffix from labels before grouping, case-insensitively.
6. Final total = the period net (BF + investments + collections − disbursements − expenses).
7. If nothing but the BF exists, say “No transactions in this period” (Telugu equivalent when that language is selected).

Outputs: printable document (PDF via print), a JPG image of the same statement, and a WhatsApp share of the plain-text statement. Spreadsheet export of the period is also available from reports and from the whole-data export.

Indian digit grouping. Amount signs follow the line type (inflow vs outflow) according to the statement formatter.

---

## 9. Cash-flow radar

Decision support on the dashboard. It is not a promise of receipts.

Inputs:

- Current cash (wallet cash on hand, not receivables).
- Weekly scheduled collections from §6.2.
- On-time percent: among customers who are paid, pending, or overdue, the percent who are paid or pending. If there are no open customers, use 100.
- Outstanding receivables = sum of positive balances on active loans (pending amount).
- Minimum reserve from private settings, default 0.
- Active investment plans, for planned withdrawals. Paused plans do not withdraw.

Expected collections for 7, 30, and 90 days:

`min(receivables, weekly × days / 7 × on-time percent)`

On-time percent is clamped 0–100. Negative or non-numeric inputs become 0.

Projected cash = max(0, current cash) + expected collections − planned withdrawals.

Below minimum when projected cash < reserve. Shortfall = max(0, reserve − projected).

Copy must say expected collections are uncertain, discounted by the recent on-time rate, and that receivables are shown separately and are never added to cash. Future scheduled expenses are not recorded, so they are excluded. State that forecasts assume the current weekly pace and recent payment rate.

---

## 10. Investment-plan projection

Separate from wallet investments. This is a forward planner.

Each month, up to 240 months, from the first of the current month:

- Before the withdrawal-start month, add the monthly contribution, then apply the monthly compound rate.
- Monthly rate = `(1 + annualPercent/100) ^ (1/12) − 1`. Percent is clamped at −99 on the low side inside the projection.
- From the withdrawal-start month onward, contributions stop. If the plan is active, attempt one withdrawal.
- If balance − withdrawal would fall below the minimum balance, record the first shortfall month and stop. Do not take a partial withdrawal.
- Paused plans do not withdraw.
- Stop after the optional end month.

Results:

- Month rows: date, balance, contribution, withdrawal.
- Balance available at the first withdrawal month.
- Months until start.
- Count of successful withdrawal months.
- First shortfall date, or none.
- Estimated remaining balance.
- Sustainable only when there is no shortfall, the plan is active, and the projection actually reached the withdrawal start (a start more than 240 months away is incomplete, not sustainable).

Assumptions shown to the user:

- Contributions happen before the withdrawal start month.
- Returns compound monthly; 0% is used when no return is selected.
- Withdrawals are once a month and must leave the minimum balance.

Invalid plans are rejected with: “Review the plan fields. Amounts must be valid and the annual return must be between −99% and 100%.”

---

## 11. Credit score and risk score

These are two different numbers.

### 11.1 Credit score (customer profile), 300–900

Start at 720, then:

- +9 per paid collection event, capped at +95. A paid event is a regular or renewal-closure (or legacy cash/phone type) that is not a due and has amount > 0.
- + round(repayment progress × 80). Progress = (total payable − balance) / total payable, clamped 0–1. If there is no active loan but there is at least one paid event, progress is 1. If there is no loan and no paid events, progress is 0.
- − round(due rate × 260). Due rate = due count / (paid events + dues). 0 if there are no events.
- − 18 per due, capped at −90.
- − 55 if the latest due was within the last 14 days.
- + 25 if there is at least one due and the latest due was more than 45 days ago.
- + 35 if there is no active loan or its balance is ≤ 0.
- If there are no paid events and no dues: 680 when a loan is active, otherwise 750.

Clamp 300–900 and round.

Bands: ≥ 800 excellent, ≥ 700 good, ≥ 600 fair, otherwise needs attention.

Summary text:

- No dues and at least one paid event: “Clean repayment behavior with no due marks.”
- Any dues: “{n} due mark(s) found in repayment history.”
- Otherwise: “No repayment events yet; score uses the active loan baseline.”

### 11.2 Risk score (insights list), 0–100

Only customers with an active loan.

- Consistency: min(35, due-count × 10)
- Overdue: min(45, days overdue × 3). Days overdue = whole days since the last non-due payment, minus 7, not below 0. If they have never made a non-due payment, use 14.
- Amount: if the average active principal is above 0, min(20, max(0, (this principal / average − 1) × 20)); else 0.

Score = round(min(100, sum of the three)). Sort the list descending. Tone: under 40 calm, 40–70 warning, above 70 severe.

Insights also show: count of active loans, principal disbursed this calendar month, non-due amount recovered this calendar month, expected this week (§6.2 summed, without the “started before today” filter), actual non-due collections since local week start, and a 7-day strip of whether any non-due collection occurred on each day of the current week.

---

## 12. Customer states on the dashboard

For each customer:

- `closed` if they have no active loan or that loan’s balance is ≤ 0.
- Else `overdue` if their due-week count is > 0 and the latest due date (explicit or implied by a completed unpaid week) is within the last 30 days.
- Else `pending`.
- Upgrade `pending` to `paid` when a recent collection for them has a payment date on or after the start of today. The recent-collection list used for this upgrade is the latest collections that still resolve to a known customer (dashboard shows up to 8).

Due-week counting for alerts uses loan-start weeks, which is a second clock beside the personal cycle:

- Week index from the loan start day: 0 if the payment is on or before the start day, otherwise ceil(day difference / 7) − 1.
- A completed week with no real-collection amount is an implied due even without a due record.
- An explicit due record also counts.
- Due rupees = min(balance, weekly target × that count).
- Alerts sort by due count, then by latest due date, and the dashboard keeps up to 80.

On-time rate uses the state counts in §9.

Route progress for a village: target = sum of weekly amounts, collected = collections attributed to that route, due amount, customer count, paid count, due count.

---

## 13. Screens and flows

### 13.1 Dashboard

- Greeting by local hour: good morning before 12:00, good afternoon before 17:00, else good evening. Title treats the workspace as the finance dashboard.
- Collected today: sum of real collections whose date falls on the local calendar day.
- Distributed today is tappable and shows that day’s disbursements.
- Collected this month, distributed this month, and “collected minus pending”.
- Weekday selector (wraps onto extra rows on a narrow phone) and Morning/Evening. “Start collection” opens the route for that day and shift.
- Each village row shows enough to start work (name, and progress when analytics have loaded).
- Search opens a field. Debounce about 220ms. Match name, mobile, identity number, book number, and village name, case-insensitive. Empty result copy: “No customers found”.
- Filters: All, Pending, Overdue, Paid today, Closed. Filtering a list changes the totals to the filtered set and shows that the numbers are filtered.
- Smart insights are short sentences derived from existing totals (month-over-month collection change, overdue pressure). They are not a free-form model unless the user opens the advisor.
- Recent transactions: up to 8 real collections with customer, village, amount, date, mode, type.
- Budget alerts: the due list from §12.
- Cash-flow radar from §9.
- Owner sees nested activity grouped by collector. Group label is the account label, else the activity email, else “Nested Account”. Preserve transaction order and amounts. The first matching account wins.
- A nested user sees their own staging expenses and temporary customers mixed into search, not the owner’s private plans.

### 13.2 Village route

- List villages for the chosen day and shift.
- Add village: name required.
- Rename.
- Move to another day and shift (history in §5.2).
- Delete with the destructive warning in §5.2.
- Tap a village to open its customers.
- Bulk entry entry point: pick village, date, then per customer an amount or a due (see §6.7).

### 13.3 Customer list

Header identifies the village. Search within the village. Filters:

All, Pending, Paid, Due, New (created since Monday-start local week), Renewed today, Renewed this week, Docs (missing requested documents), Closed.

List stats (counts and amounts) follow the active search and filter.

Each active row shows book number, name, phone (tap to call, and a WhatsApp link when the number can be normalized), document flags, payment state, and balance. Two equal actions: **Cash** and **PhonePe**. Both open the same collection sheet with the mode preselected and a toggle. Suggested amount is the weekly target. The agent can change the amount and the date. Save creates one regular collection (§6.4). A Due action marks the personal-cycle due (§6.5).

If the loan balance is fully paid, offer Close or Renew instead of an ordinary pay.

Add customer, one form:

- Optional book number. If blank, assign the next number. If provided, reject when that number is already taken in the village.
- Name required.
- Phone required, Indian mobile rule.
- Alternative phone optional.
- Identity number: empty or 12 digits; duplicate and block checks.
- Location description.
- Capture location: ask permission, try a fast fix (about 2.5s) then a precise fix (about 8s). Permission denied and timeout have explicit messages. Remember the last known fix on the device. The captured point is scoped to this form instance; opening the form again must not reuse a previous customer’s coordinates.
- Directions later use the stored coordinates.
- Co-borrower name and book number.
- Principal required, positive. Show interest, total payable, fee, and cash to hand live.
- Disbursement mode Cash or PhonePe.
- Processing fee on by default, can be turned off.
- Checkboxes: identity document submitted, passport photo submitted, cheque submitted.
- One-time phone verification decision (§6.6).
- Save creates the customer and the active loan together. Failure of either must not leave one without the other.
- Cycle weekday is the weekday of the loan start date.
- Village history starts with an open segment from the ISO week of the start date.

Closed customers are listed only under the Closed filter, with reopen.

### 13.4 Customer profile

Loads the customer and the selected loan (§5.4). Errors are visible; a renew tap during a failed load does not proceed.

Shows:

- Book number, name, phones, identity (masked where a full number is not needed), village, co-borrower, document flags, coordinates and a directions action, active/closed.
- Credit score, band, and summary (§11.1).
- Principal, interest, total payable, balance, start date, status, disbursement mode, fee and cash to hand.
- Ledger in reverse chronological order. Each line is a cash payment, PhonePe payment, due (“Due Marked” or “Auto Due Marked”), or “Loan Renewal Closure”.
- Edit a real collection: new amount (positive), new date, new mode. Recomputes balance (§6.4, §6.6 closure rule).
- Delete a real collection with confirmation. Restores balance.
- Delete a due with confirmation. Does not change balance. The due-only delete action rejects non-dues.
- Mark due.
- Renew (§6.6), including date, amount, mode, fee toggle, cheque submitted, and phone decision. Custom recommended amount, if set, may prefill; the agent can type another positive amount.
- Edit customer and, when the loan is active, edit principal and start date and disbursement mode.
- Move to another of the owner’s villages.
- Close and reopen.
- Print or share a customer ledger: identity, loan, and payment lines. No private wallet fields.

Triple-tap the recommendation figure (three taps within 900ms of each other; a longer gap restarts the count) to edit the custom recommended amount. Persist only a positive whole number ≤ 50,000,000. Invalid input is rejected and not saved.

### 13.5 Account workspace

Tabs: summary, investments, expenses, notes, and bulk tools as present on that screen.

- Enter or update the dated balancing fund.
- Set cash opening, PhonePe opening, and the shared opening date once. Later edits are explicit corrections of the snapshot, not a second running balance.
- Live cash, PhonePe, and combined balances with the breakdown: opening, disbursed, collected, expenses, investments.
- Add, edit, delete investments: amount positive, date, optional investor name, mode.
- Add, edit, delete expenses: amount positive, description required, date, mode.
- Notes: free text up to the profile limit, saved on the profile, labeled private.
- Period calculator: start and end dates, then the statement (§8) and its PDF, JPG, and spreadsheet actions.
- Investment planning panel (§10) and minimum reserve used by the radar. Owner only.

### 13.6 Reports

- Choose a date range, and optionally a day, shift, or village. A village matches the range if any route-history segment (or the current day/shift when no history exists) overlaps that day and shift in the period.
- Collection dates for a village walk backward from the report end through each segment’s weekday.
- Workbook sheets include the payment lines and a summary by Cash, PhonePe, Regular, Due, and Renewal Closure (counts and amounts).
- Due rows do not count as collected money.
- A disbursement column that asks for “total disbursed” may show a 2% deduction from principal for that report column only. That 2% figure is a report presentation. It is not the ₹20-per-₹1,000 fee and it does not change stored loans or wallets.
- Loan week cells can stack, on separate lines: renewal-closure amount if any, the displayed disbursement amount, and regular amount paid in that week, plus an optional carry-forward note.
- Download as a spreadsheet file. Never include notes, opening balances, or wallet opening date.

### 13.7 Analytics

Lifetime and monthly disbursed and collected, investments, expenses, net cash position, both wallet balances, monthly and weekly trends (collected, distributed, dues, investments, expenses), daily inflow/outflow/net, expense breakdown by description with share of total, customer health (active, overdue, on-time rate), next-month style predictions from recent pace with a confidence figure, expected collection for the next day, the radar numbers, recent transactions, and due alerts.

Month-over-month sentence: if the previous period is 0 and the current collection is positive, say the period started with that amount; if both are 0, say there is no baseline; otherwise say increased or decreased by the absolute percent to one decimal.

Predictions must be labeled as estimates.

Net cash position on the analytics totals is an accounting view of collections, disbursements, investments, and expenses. It is not a substitute for the wallet formula, which also depends on the opening snapshot and the opening date. Show both, and do not silently mix them.

### 13.8 History

Filter by a start and end date typed `DD/MM/YYYY`. Include collections, loan disbursements, expenses, and investments in that inclusive range. Show date and time, party or description, amount, and mode.

### 13.9 Settings

- Signed-in email and display name.
- Theme and language.
- Links: AI advisor, blocked identities, insights, loan calculator, backup.
- Loan calculator: enter a principal and show interest at 20%, total payable, standard fee, cash to hand, and the weekly target. It writes nothing.
- Export whole data: a spreadsheet of this owner’s operational records for an optional date range and optional nested collector. Same privacy rules.
- Nested account management (§14).
- Sign out.

### 13.10 Backup and restore

Backup file version 1, JSON, named with an ISO timestamp. Contains only this owner’s villages, customers, loans, payments, balancing funds, investments, and expenses. Each record must carry this owner’s id.

Restore parses the file, rejects a different version, a different owner, a missing collection, or a record whose owner id does not match. Restore **merges** by id. It never deletes records that are absent from the file.

### 13.11 Blocked identities

Enter 12 digits and a reason. Save to this owner’s block list. List shows a masked number (not the full number in the default row), reason, and date. Unblock asks for confirmation, then deletes the block. Registration and renewal call the same check.

### 13.12 Advisor

The owner can ask about collections and dues. Two model backends may exist; both go through an authenticated server endpoint. The client must not hold a provider key.

Limits:

- Signed-in user required.
- Prompt text non-empty and length-bounded (chat messages: 1–20 messages, each content 1–4,000 characters, roles only user or assistant).
- 20 provider requests per user per rolling minute. A new window starts if the last window is ≥ 60 seconds old, or if stored counters are not finite, or if the window start is in the future.
- Context sent to the provider is aggregates only: the numeric dashboard totals listed in the analytics model, up to 5 recent transactions reduced to amount, date, mode, and type, and up to 5 due alerts reduced to balance, weekly amount, due amount, due count, and last due date. Strip customer names, ids, phone numbers, and village names.
- Usage counters are not readable by the client.

If the advisor is disabled because no server endpoint is configured, the screen must not call a provider directly.

### 13.13 Error and empty states

- Loading is explicit.
- Failed village load, move, payment, renewal, and unblock show the error message returned by the rule, or a short fallback.
- Empty villages: prompt to add one.
- Empty investments, expenses, and history: a sentence that nothing is recorded for that view.
- Offline or failed server reads during renewal fail closed: “Unable to verify the customer’s current loan state. Check your connection and try again.” Do not renew from cached data.
- A global error boundary catches a crashed screen and offers a way back rather than a blank page.

---

## 14. Nested collector workflow

### 14.1 Owner creates a collector

Inputs: email, password, label, opening balancing-fund amount (default 0).
Create the sign-in identity without switching the owner’s session. Write a nested-account record and a nested user profile whose parent is the owner. Store the opening fund as that collector’s dated balancing fund when an amount was entered.

### 14.2 Collector records work

The collector can:

- Register a temporary customer (§5.12) against one of the owner’s villages, including principal, fee choice, and disbursement mode.
- Record a staging payment, due, renewal closure, or renewal disbursement against a real customer or a temporary customer.
- Add staging expenses.
- See their own unexported items.

Staging writes do not change loan balances.

### 14.3 Owner reviews

The dashboard and settings list unexported staging rows, grouped by collector. The owner selects rows and either:

- **Discard:** delete the staging rows. No ledger change.
- **Accept (export):** in date order, oldest first:
  1. If the customer id is temporary, import it once: create a real customer and an active loan (20% interest, balance = total payable, fee fields when present, mode from the temporary record, book number from the staging record or 999999 if missing). Remember the real ids on the temporary record.
  2. `payment`: post a real collection for the amount and date. PhonePe if the notes contain “PhonePe”; otherwise Cash. Stamp the nested user id.
  3. `DUE`: mark a real due on the active loan.
  4. `RENEWAL_CLOSURE`: post a cash collection for the current balance and set the loan closed with balance 0, then reconcile. This import path does not use the full renewal transaction in §6.6; it only clears the old loan.
  5. `RENEWAL_DISBURSEMENT`: create a new active cash loan for the staged principal with 20% interest. It does not by itself close the previous loan; the closure row is a separate staged item and must be ordered first because rows are applied oldest-first.
  6. Mark the staging row exported.

Skip rows already exported. If no active loan can be found for a payment or due, skip the ledger write but still mark the row exported only after the attempt finishes; do not invent a loan for a payment.

The owner can edit a staging amount and notes, or delete one row, before accepting. The owner can edit or delete a staging expense. The owner can deactivate or delete the nested account. Deletion removes the nested-account record and the nested profile. It does not have to delete historical exported payments.

Collectors cannot change owner id, nested user id, or exported. They cannot point a new staging row at a different owner.

---

## 15. Search, call, and maps

- Global search fields: name, mobile, identity number, book number, village.
- Village search is the same fields limited to that village.
- Phone links use the digits on the customer. WhatsApp links are produced only when the number normalizes to a usable international form.
- Map directions require both latitude and longitude. Do not invent coordinates.

---

## 16. Reporting calendar details

- A reporting week starts Monday local time (if the local day is Sunday, the week starts the previous Monday).
- ISO week labels for village history use the ISO week-numbering year and week (`YYYY-WW`).
- Personal cycle labels display as `Mon 5 Jan – Sun 11 Jan` in English abbreviations, spanning the cycle start through six days later.
- Statement and history date entry is explicit. Invalid dates are rejected rather than silently shifted (a `YYYY-MM-DD` key must round-trip to the same civil date).
- “New this week” means created at or after the current Monday-start week.
- “Paid today” and “renewed today” use the local calendar day.

---

## 17. Validation catalog

| Input | Rule |
|---|---|
| Indian phone | Required where marked. Digits only for the check. Must match `^[6-9]\d{9}$`. Else “Enter a valid 10-digit Indian mobile number.” Empty: “Phone number is required.” |
| Identity number | If empty and not required, accept. Else exactly 12 digits: “Aadhaar must be exactly 12 digits.” |
| Positive amount | Finite and > 0. “{Label} must be a positive number.” Labels include Loan amount, Payment amount, Renewal amount |
| Customer name | Required after trim |
| Village name | Required after trim. “Village name is required.” |
| Book number | If entered, integer > 0 and not already used in that village |
| Coordinates | Each bound in §5.3, or both omitted |
| Custom recommendation | Safe integer, > 0, ≤ 50,000,000 |
| Investment plan | §5.14 |
| Minimum reserve | Number ≥ 0, ≤ 1e12 |
| Expense description | Required, ≤ 500 |
| Investor name | ≤ 160 |
| Notes on a payment | ≤ 500 |
| Account notes | ≤ 20,000 |
| Staging notes | ≤ 1,000 |
| Chat message | §13.12 |
| Renewal revision | Integer ≥ 0, and on update stays the same or increases by exactly 1 |
| Loan status | Only the three statuses |
| Modes | Only Cash and PhonePe; payment `type` may also be DUE |
| Nested temporary customer | Exact field set in §5.12 |

String limits in §5 are hard limits on write, not just UI hints.

---

## 18. Business rules that must not drift

1. Interest is always 20% of the full principal.
2. The weekly target is `round(principal / 10)`, capped by the balance, at least 1 when a loan exists. It is not total payable / 10.
3. The ₹20-per-₹1,000 fee reduces cash handed out and wallet disbursement. It does not reduce what the customer owes.
4. A missing fee flag on an old loan means the fee rule applies.
5. Dues are zero and are not collections. A due with a positive amount is treated as a collection only in the “is this real money?” test.
6. Renewal is serialized by `renewalRevision` and refused when any other active loan exists.
7. Renewal reads must come from the server.
8. Reads must not rewrite duplicate active loans.
9. Wallet investments add; expenses and net disbursements subtract; only movements on or after the opening date count; missing mode is Cash.
10. Receivables are not cash.
11. Private notes and wallet openings never appear in an export, image, print, or share payload.
12. Restore merges and never deletes.
13. Nested staging is not the ledger until the owner accepts it.
14. Nested users cannot widen their own authority.
15. Advisor calls are authenticated, rate-limited, and stripped of direct customer identifiers.
16. Personal due weeks use IST and a one-week grace. Dashboard overdue highlighting uses a separate loan-start week clock and a 30-day recency window. Do not collapse these into one definition without an explicit product change.
17. The 2% figure exists only in a disbursement report column.
18. Amounts use Indian grouping in user-visible text.
19. English and Telugu cover the same actions; missing a translation falls back to the key’s English string.
20. One owner’s data is never visible to another owner.

---

## 19. Non-goals

- No customer self-service portal.
- No multi-owner organization, branch, or staff permissions beyond one owner and that owner’s nested collectors.
- No declining-balance or daily interest product.
- No automatic debit from a bank or PhonePe account. PhonePe is a label on money the agent already moved.
- No credit-bureau report. The 300–900 score is internal.
- No inventory, payroll, or tax filing.
- No public marketing site inside the signed-in product.

---

## 20. Acceptance scenarios

1. **New loan.** Principal 10,000, fee on, Cash. Customer owes 12,000. Cash to hand is 9,800. Cash wallet falls by 9,800, not 10,000, and only if the start date is on or after the wallet opening date. Weekly suggestion is 1,000.
2. **Fee off.** Same principal. Cash to hand is 10,000. Amount owed is still 12,000.
3. **Legacy loan** with no fee flag. Wallet uses the standard fee even though the flag was never stored.
4. **Collection.** Pay 1,000 Cash. Balance becomes 11,000. A second PhonePe payment of 11,000 closes the loan. A further payment is rejected or cannot drive balance below 0.
5. **Due.** Marking due adds a zero line and leaves the balance unchanged. Deleting it removes the line only. The same week is not marked twice.
6. **Auto due.** After the grace week, a completed personal cycle with no payment grows exactly one auto due. A cycle that has a regular payment does not.
7. **Edit.** Changing a 1,000 payment to 1,500 reduces balance by 500 more. Deleting it restores 1,500. On a renewed loan the adjustment hits the closure line.
8. **Renewal race.** Two devices renew the same customer. One succeeds and bumps the revision by 1. The other fails and asks for a reload. A second active loan also fails renewal.
9. **Blocked identity.** A blocked 12-digit number cannot register or renew. Unblock allows it again. A duplicate number under the same owner is rejected.
10. **Move.** The customer appears in the new village with a new book number. The old number cannot be given to someone else. History shows both villages.
11. **Wallets.** Opening 5,000 cash on 1 June. A May disbursement is ignored. A June cash collection increases cash. A PhonePe expense does not change cash. An investment increases the matching wallet.
12. **Statement.** BF 1,000, investment 500, collections 200, disbursements 100, expenses 50. Subtotal after investments 1,500. Subtotal after collections and disbursements 1,600. Total 1,550. The PDF contains none of the wallet opening fields.
13. **Radar.** Receivables 10,000, weekly pace 1,000, on-time 50%, 7-day expected = 500. That 500 is not added to the cash balance display. If projected cash is under the reserve, the shortfall is shown.
14. **Plan.** A plan that would breach its minimum on the first withdrawal reports a shortfall and zero successful withdrawal months.
15. **Nested.** A collector’s payment does not change a balance. After the owner accepts it, the balance drops and the staging row is exported. Accepting again does not double-post. A deactivated collector cannot sign in.
16. **Backup.** Restoring a file from another account fails. Restoring a partial file updates matching ids and leaves other records in place.
17. **Advisor.** A request that includes a customer name in the context payload still reaches the provider without that name. The 21st request inside a minute is rejected.
18. **Search.** Filtering to overdue changes the header counts to the overdue subset and indicates that the view is filtered.
19. **Renewal tap during refresh.** The renewal sheet opens after the same customer’s loan loads, and does not open if the user has moved to a different customer.
20. **Language and theme.** Switching to Telugu and dark mode survives a new session. Reduced motion turns off entrance animation.

import type { PoolClient } from "pg";
import { startOfIstPersonalCycle } from "@/lib/domain/dates";
import {
  computeReconciledLoanState,
  findMissingAutoDues,
  isDuePayment,
  isRealCollection,
  makeDuePaymentId,
  resolveCycleStartDay,
} from "@/lib/domain/loans";
import { mapCustomerRow, mapLoanRow, mapPaymentRow } from "./mappers";

/**
 * Reconciles a loan balance/status inside an existing transaction (PRD §6.4).
 */
export async function reconcileLoanInTx(client: PoolClient, ownerId: string, loanId: string) {
  const loanRes = await client.query(
    `SELECT * FROM loans WHERE id = $1 AND owner_id = $2 FOR UPDATE`,
    [loanId, ownerId]
  );
  if (loanRes.rows.length === 0) return null;
  const loan = mapLoanRow(loanRes.rows[0]);

  const payRes = await client.query(
    `SELECT * FROM payments WHERE loan_id = $1 AND owner_id = $2`,
    [loanId, ownerId]
  );
  const payments = payRes.rows.map(mapPaymentRow);

  const next = computeReconciledLoanState(loan, payments);
  if (next.changed) {
    await client.query(
      `UPDATE loans SET balance = $1, status = $2 WHERE id = $3 AND owner_id = $4`,
      [next.balance, next.status, loanId, ownerId]
    );
  }
  return { ...loan, balance: next.balance, status: next.status };
}

/**
 * Checks whether an Aadhaar is blocked or duplicated for this owner (PRD §6.9).
 */
export async function assertAadhaarAllowed(
  client: PoolClient,
  ownerId: string,
  aadhaar: string,
  excludeCustomerId?: string
): Promise<string | null> {
  if (!aadhaar || aadhaar.length !== 12) return null;

  const blockedRes = await client.query(
    `SELECT 1 FROM blocked_identities WHERE owner_id = $1 AND aadhaar = $2 LIMIT 1`,
    [ownerId, aadhaar]
  );
  if (blockedRes.rows.length > 0) {
    return "This Aadhaar number is blocked and cannot be used for registration or renewal.";
  }

  const dupRes = excludeCustomerId
    ? await client.query(
        `SELECT name FROM customers WHERE owner_id = $1 AND aadhaar = $2 AND id <> $3 AND is_blocked_tombstone = FALSE LIMIT 1`,
        [ownerId, aadhaar, excludeCustomerId]
      )
    : await client.query(
        `SELECT name FROM customers WHERE owner_id = $1 AND aadhaar = $2 AND is_blocked_tombstone = FALSE LIMIT 1`,
        [ownerId, aadhaar]
      );

  if (dupRes.rows.length > 0) {
    return `A customer (${String(dupRes.rows[0].name)}) already exists with this Aadhaar number.`;
  }

  return null;
}

/**
 * Server-side automatic due marking (runs at most once per hour per owner, PRD §6.5).
 */
export async function runAutoDuesIfNeeded(client: PoolClient, ownerId: string, force = false): Promise<number> {
  const now = Date.now();
  const ONE_HOUR = 60 * 60 * 1000;

  if (!force) {
    const meta = await client.query(
      `SELECT value FROM app_meta WHERE owner_id = $1 AND key = 'last_auto_due_run'`,
      [ownerId]
    );
    if (meta.rows.length > 0) {
      const lastRun = Number(meta.rows[0].value);
      if (Number.isFinite(lastRun) && now - lastRun < ONE_HOUR) {
        return 0;
      }
    }
  }

  const custRes = await client.query(
    `SELECT * FROM customers WHERE owner_id = $1 AND active = TRUE AND is_blocked_tombstone = FALSE`,
    [ownerId]
  );
  const loanRes = await client.query(
    `SELECT * FROM loans WHERE owner_id = $1 AND status = 'ACTIVE' ORDER BY id ASC`,
    [ownerId]
  );
  const payRes = await client.query(
    `SELECT * FROM payments WHERE owner_id = $1`,
    [ownerId]
  );

  const customers = custRes.rows.map(mapCustomerRow);
  const customersById = new Map(customers.map((c) => [c.id, c]));
  const firstActiveLoanByCustomer = new Map<string, ReturnType<typeof mapLoanRow>>();
  for (const row of loanRes.rows) {
    const loan = mapLoanRow(row);
    if (!firstActiveLoanByCustomer.has(loan.customerId)) {
      firstActiveLoanByCustomer.set(loan.customerId, loan);
    }
  }

  const paymentsByLoan = new Map<string, ReturnType<typeof mapPaymentRow>[]>();
  for (const row of payRes.rows) {
    const p = mapPaymentRow(row);
    const list = paymentsByLoan.get(p.loanId) ?? [];
    list.push(p);
    paymentsByLoan.set(p.loanId, list);
  }

  // PRD §6.5: One-time cleanup of coexisting due + regular payment in the same personal cycle
  const cleanupMeta = await client.query(
    `SELECT 1 FROM app_meta WHERE owner_id = $1 AND key = 'coexisting_due_cleanup_done'`,
    [ownerId]
  );
  if (cleanupMeta.rows.length === 0) {
    const dueIdsToDelete: string[] = [];
    for (const [loanId, list] of paymentsByLoan) {
      const loan = [...firstActiveLoanByCustomer.values()].find((l) => l.id === loanId);
      if (!loan) continue;
      const customer = customersById.get(loan.customerId) ?? null;
      const cycleDay = resolveCycleStartDay(customer, loan);
      const regularCycleStarts = new Set<number>(
        list
          .filter((p) => isRealCollection(p) && p.paymentType === "REGULAR")
          .map((p) => startOfIstPersonalCycle(p.date, cycleDay))
      );
      for (const p of list) {
        if (isDuePayment(p)) {
          const dueCycle = startOfIstPersonalCycle(p.date, cycleDay);
          if (regularCycleStarts.has(dueCycle)) {
            dueIdsToDelete.push(p.id);
          }
        }
      }
    }
    if (dueIdsToDelete.length > 0) {
      await client.query(`DELETE FROM payments WHERE owner_id = $1 AND id = ANY($2::text[])`, [
        ownerId,
        dueIdsToDelete,
      ]);
      const delSet = new Set(dueIdsToDelete);
      for (const [loanId, list] of paymentsByLoan) {
        paymentsByLoan.set(
          loanId,
          list.filter((p) => !delSet.has(p.id))
        );
      }
    }
    await client.query(
      `INSERT INTO app_meta (owner_id, key, value, updated_at)
       VALUES ($1, 'coexisting_due_cleanup_done', $2, $3)
       ON CONFLICT (owner_id, key) DO NOTHING`,
      [ownerId, String(now), now]
    );
  }

  let created = 0;
  for (const customer of customers) {
    const loan = firstActiveLoanByCustomer.get(customer.id);
    if (!loan) continue;
    const loanPayments = paymentsByLoan.get(loan.id) ?? [];
    const missing = findMissingAutoDues(customer, loan, loanPayments, now);
    for (const m of missing) {
      const dueId = makeDuePaymentId(loan.id, m.weekNumber);
      const inserted = await client.query(
        `INSERT INTO payments (id, owner_id, loan_id, customer_id, amount, date, week_number, payment_type, payment_mode, type, notes, auto_due, created_at)
         VALUES ($1, $2, $3, $4, 0, $5, $6, 'DUE', 'CASH', 'DUE', 'Auto Due Marked', TRUE, $7)
         ON CONFLICT (id) DO NOTHING`,
        [dueId, ownerId, loan.id, customer.id, m.cycleStartMs, m.weekNumber, now]
      );
      created += inserted.rowCount ?? 0;
    }
  }

  await client.query(
    `INSERT INTO app_meta (owner_id, key, value, updated_at)
     VALUES ($1, 'last_auto_due_run', $2, $3)
     ON CONFLICT (owner_id, key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at`,
    [ownerId, String(now), now]
  );

  return created;
}

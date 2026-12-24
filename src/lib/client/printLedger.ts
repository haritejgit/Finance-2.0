import { formatBookNumber, formatINR, formatShortDate, isDuePayment } from "@/lib/domain";
import type { Customer, Loan, Payment } from "@/lib/domain/types";

function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Clean printable HTML customer ledger popup (zero private wallet fields!).
 */
export function openCustomerLedgerPrint(customer: Customer, loan: Loan | null, payments: Payment[]): boolean {
  if (typeof window === "undefined") return false;
  const win = window.open("", "_blank", "width=900,height=720");
  if (!win) return false;

  const rows = payments
    .map((p) => {
      const due = isDuePayment(p);
      return `
        <tr>
          <td>${escapeHtml(formatShortDate(p.date))}</td>
          <td>${escapeHtml(p.paymentType)}</td>
          <td>${escapeHtml(due ? "DUE" : p.paymentMode)}</td>
          <td>${escapeHtml(due ? "₹0" : formatINR(p.amount))}</td>
        </tr>
      `;
    })
    .join("");

  win.document.write(`<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>${escapeHtml(customer.name)} — Ledger</title>
    <style>
      body { margin: 0; padding: 32px 16px; font-family: system-ui, -apple-system, sans-serif; color: #0f172a; background: #f8fafc; display: flex; justify-content: center; }
      .sheet { width: 100%; max-width: 820px; background: #fff; border-top: 6px solid #0f172a; border-radius: 14px; padding: 32px; box-shadow: 0 10px 25px rgba(0,0,0,0.06); box-sizing: border-box; }
      h1 { margin: 0 0 4px; font-size: 24px; }
      .muted { color: #64748b; font-size: 13px; margin: 0; }
      .grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; margin: 20px 0; }
      .metric { border: 1px solid #e2e8f0; border-radius: 10px; padding: 12px; background: #f8fafc; }
      .metric span { display: block; font-size: 10px; font-weight: 700; color: #64748b; text-transform: uppercase; }
      .metric strong { display: block; font-size: 16px; margin-top: 4px; }
      table { width: 100%; border-collapse: collapse; margin-top: 12px; }
      th, td { text-align: left; padding: 10px 12px; border-bottom: 1px solid #e2e8f0; font-size: 13px; }
      th { background: #0f172a; color: #fff; font-size: 11px; text-transform: uppercase; }
      @media (max-width: 600px) { .grid { grid-template-columns: repeat(2, 1fr); } }
      @media print { body { background: #fff; padding: 0; } .sheet { box-shadow: none; padding: 0; } }
    </style>
  </head>
  <body>
    <main class="sheet">
      <h1>Karthikeya Finance — ${escapeHtml(customer.name)}</h1>
      <p class="muted">Customer ledger generated on ${escapeHtml(new Date().toLocaleString("en-IN"))}</p>
      <div class="grid">
        <div class="metric"><span>Book No</span><strong>${escapeHtml(formatBookNumber(customer.numericalId, customer.id))}</strong></div>
        <div class="metric"><span>Phone</span><strong>${escapeHtml(customer.phone)}</strong></div>
        <div class="metric"><span>Principal</span><strong>${escapeHtml(formatINR(loan?.principal ?? 0))}</strong></div>
        <div class="metric"><span>Outstanding</span><strong>${escapeHtml(formatINR(loan?.balance ?? 0))}</strong></div>
      </div>
      <table>
        <thead><tr><th>Date</th><th>Type</th><th>Mode</th><th>Amount</th></tr></thead>
        <tbody>${rows || `<tr><td colspan="4">No transactions found.</td></tr>`}</tbody>
      </table>
    </main>
    <script>setTimeout(function(){ window.print(); }, 250);</script>
  </body>
</html>`);
  win.document.close();
  return true;
}

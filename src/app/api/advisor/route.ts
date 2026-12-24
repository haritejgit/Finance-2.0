import { NextResponse } from "next/server";
import { z } from "zod";
import { requireOwnerSession } from "@/lib/server/auth";
import { query, withTransaction } from "@/lib/server/db";
import { apiError, badRequest } from "@/lib/server/http";
import {
  mapCustomerRow,
  mapExpenseRow,
  mapInvestmentRow,
  mapLoanRow,
  mapPaymentRow,
  mapVillageRow,
} from "@/lib/server/mappers";
import { buildDueAlerts, isRealCollection } from "@/lib/domain/loans";
import { startOfLocalDay, startOfLocalMonth } from "@/lib/domain/dates";
import { computeWallets } from "@/lib/domain/wallets";

const chatSchema = z.object({
  messages: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string().trim().min(1).max(4000),
      })
    )
    .min(1)
    .max(20),
});

const RATE_LIMIT_MAX = 20;
const WINDOW_MS = 60 * 1000;

/**
 * PRD §13.12: Authenticated, rate-limited (20/rolling min), PII-stripped aggregate-only AI Advisor.
 */
export async function POST(req: Request) {
  try {
    const { profile, ownerId } = await requireOwnerSession();
    const body = chatSchema.parse(await req.json());

    // Server-side rolling-window rate limit check (20 requests / minute)
    const allowed = await withTransaction(async (client) => {
      const now = Date.now();
      const res = await client.query(`SELECT window_start, request_count FROM advisor_usage WHERE user_id = $1 FOR UPDATE`, [
        profile.id,
      ]);

      let windowStart = now;
      let count = 0;

      if (res.rows.length > 0) {
        const storedStart = Number(res.rows[0].window_start);
        const storedCount = Number(res.rows[0].request_count);
        if (
          Number.isFinite(storedStart) &&
          Number.isFinite(storedCount) &&
          storedStart <= now &&
          now - storedStart < WINDOW_MS
        ) {
          windowStart = storedStart;
          count = storedCount;
        }
      }

      if (count >= RATE_LIMIT_MAX) {
        return false;
      }

      await client.query(
        `INSERT INTO advisor_usage (user_id, window_start, request_count)
         VALUES ($1, $2, $3)
         ON CONFLICT (user_id) DO UPDATE SET window_start = EXCLUDED.window_start, request_count = EXCLUDED.request_count`,
        [profile.id, windowStart, count + 1]
      );
      return true;
    });

    if (!allowed) {
      return badRequest("Rate limit reached: maximum 20 advisor requests per minute. Please wait briefly.", 429);
    }

    // Build STRICTLY ANONYMIZED aggregates (PRD §13.12 — no names, phones, ids, or village names!)
    const [villagesRes, customersRes, loansRes, paymentsRes, expensesRes, investmentsRes] = await Promise.all([
      query(`SELECT * FROM villages WHERE owner_id = $1`, [ownerId]),
      query(`SELECT * FROM customers WHERE owner_id = $1`, [ownerId]),
      query(`SELECT * FROM loans WHERE owner_id = $1`, [ownerId]),
      query(`SELECT * FROM payments WHERE owner_id = $1 ORDER BY date DESC`, [ownerId]),
      query(`SELECT * FROM expenses WHERE owner_id = $1`, [ownerId]),
      query(`SELECT * FROM investments WHERE owner_id = $1`, [ownerId]),
    ]);

    const villages = villagesRes.rows.map(mapVillageRow);
    const customers = customersRes.rows.map(mapCustomerRow);
    const loans = loansRes.rows.map(mapLoanRow);
    const payments = paymentsRes.rows.map(mapPaymentRow);
    const expenses = expensesRes.rows.map(mapExpenseRow);
    const investments = investmentsRes.rows.map(mapInvestmentRow);

    const now = Date.now();
    const todayStart = startOfLocalDay(now);
    const monthStart = startOfLocalMonth(now);

    const realCollections = payments.filter((p) => isRealCollection(p));
    const wallets = computeWallets({
      cashOpeningBalance: profile.cashOpeningBalance,
      phonepeOpeningBalance: profile.phonepeOpeningBalance,
      walletOpeningDate: profile.walletOpeningDate,
      loans,
      payments,
      expenses,
      investments,
    });

    const loansByCustomer = new Map<string, typeof loans>();
    for (const l of loans) {
      const list = loansByCustomer.get(l.customerId) ?? [];
      list.push(l);
      loansByCustomer.set(l.customerId, list);
    }
    const paymentsByLoan = new Map<string, typeof payments>();
    for (const p of payments) {
      const list = paymentsByLoan.get(p.loanId) ?? [];
      list.push(p);
      paymentsByLoan.set(p.loanId, list);
    }
    const villagesById = new Map(villages.map((v) => [v.id, v]));

    // Strip all direct customer/village identifiers!
    const topDueAlerts = buildDueAlerts(customers, loansByCustomer, paymentsByLoan, villagesById, now, 5).map((a) => ({
      balance: a.balance,
      weeklyAmount: a.weeklyAmount,
      dueAmount: a.dueAmount,
      dueCount: a.dueCount,
      lastDueDate: a.lastDueDate,
    }));

    const recentTx = realCollections.slice(0, 5).map((p) => ({
      amount: p.amount,
      date: p.date,
      mode: p.paymentMode,
      type: p.type,
    }));

    const aggregateContext = {
      activeLoans: loans.filter((l) => l.status === "ACTIVE" && l.balance > 0).length,
      outstandingReceivables: loans.filter((l) => l.status === "ACTIVE").reduce((s, l) => s + l.balance, 0),
      collectedToday: realCollections.filter((p) => p.date >= todayStart).reduce((s, p) => s + p.amount, 0),
      collectedThisMonth: realCollections.filter((p) => p.date >= monthStart).reduce((s, p) => s + p.amount, 0),
      disbursedThisMonth: loans.filter((l) => l.startDate >= monthStart).reduce((s, l) => s + l.principal, 0),
      totalExpenses: expenses.reduce((s, e) => s + e.amount, 0),
      cashBalance: wallets.cash.current,
      phonepeBalance: wallets.phone.current,
      recentTransactions: recentTx,
      topDueAlerts,
    };

    const geminiKey = process.env.GEMINI_API_KEY;
    const openaiKey = process.env.OPENAI_API_KEY;

    if (!geminiKey && !openaiKey) {
      return NextResponse.json({
        configured: false,
        reply:
          "AI advisor endpoint is currently disabled (no server provider key configured). Here is a quick anonymized snapshot of your aggregates:\n" +
          `• Active loans: ${aggregateContext.activeLoans}\n` +
          `• Outstanding receivables: ₹${Math.round(aggregateContext.outstandingReceivables).toLocaleString("en-IN")}\n` +
          `• Collected today: ₹${Math.round(aggregateContext.collectedToday).toLocaleString("en-IN")}\n` +
          `• Collected this month: ₹${Math.round(aggregateContext.collectedThisMonth).toLocaleString("en-IN")}\n` +
          `• Overdue alerts (top 5 checked): ${aggregateContext.topDueAlerts.length}`,
      });
    }

    const systemPrompt =
      "You are Karthikeya Finance's concise financial advisor. Answer using ONLY the anonymized aggregate JSON provided. Never invent customer names or promise collections. Receivables are not cash. Format rupee figures with Indian grouping (₹).";

    if (geminiKey) {
      const apiRes = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(geminiKey)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemPrompt }] },
            contents: [
              {
                role: "user",
                parts: [{ text: `Anonymized Aggregates: ${JSON.stringify(aggregateContext)}` }],
              },
              ...body.messages.map((m) => ({
                role: m.role === "assistant" ? "model" : "user",
                parts: [{ text: m.content }],
              })),
            ],
          }),
        }
      );
      if (!apiRes.ok) {
        return badRequest("Advisor provider returned an error. Please try again later.", 502);
      }
      const data = (await apiRes.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      const reply = data.candidates?.[0]?.content?.parts?.[0]?.text || "No response generated.";
      return NextResponse.json({ configured: true, reply });
    }

    const oaRes = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${openaiKey}`,
      },
      body: JSON.stringify({
        model: "gpt-4o-mini",
        messages: [
          { role: "system", content: `${systemPrompt}\n\nAnonymized Aggregates: ${JSON.stringify(aggregateContext)}` },
          ...body.messages,
        ],
      }),
    });
    if (!oaRes.ok) {
      return badRequest("Advisor provider returned an error. Please try again later.", 502);
    }
    const oaData = (await oaRes.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    return NextResponse.json({
      configured: true,
      reply: oaData.choices?.[0]?.message?.content || "No response generated.",
    });
  } catch (err) {
    return apiError(err);
  }
}

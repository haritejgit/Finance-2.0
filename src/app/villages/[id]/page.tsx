"use client";

import React, { useMemo, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import {
  ArrowLeft,
  Banknote,
  CalendarClock,
  CheckCircle2,
  LocateFixed,
  MapPin,
  MessageCircle,
  Navigation,
  Phone,
  Plus,
  QrCode,
  Repeat,
  ScanText,
  Search,
  Smartphone,
} from "lucide-react";
import { useApp } from "@/components/AppProviders";
import { ApiError, apiFetch, createIdempotencyKey } from "@/lib/client/api";
import { Badge, Button, Card, Field, inputClass, Modal } from "@/components/ui";
import { PhoneVerifyPanel, type PhoneVerifyStatus } from "@/components/PhoneVerifyPanel";
import { UpiQrModal } from "@/components/UpiQrModal";
import {
  calculateLoanTotals,
  calculateProcessingFeeAndNet,
  calculateStandardProcessingFee,
  calculateWeeklyTarget,
  classifyCustomerState,
  formatBookNumber,
  formatINR,
  isRealCollection,
  normalizeIndianPhoneForWhatsApp,
  parseStrictYmd,
  selectCurrentLoan,
  startOfLocalDay,
  startOfLocalMondayWeek,
  toDateInputValue,
} from "@/lib/domain";
import type { Customer, Loan, Payment, PaymentMode } from "@/lib/domain/types";

type VillageFilter =
  | "all"
  | "pending"
  | "paid"
  | "due"
  | "new"
  | "renewedToday"
  | "renewedWeek"
  | "docs"
  | "closed";

function parseAadhaarText(text: string): {
  name?: string;
  aadhaar?: string;
  phone?: string;
  locationDesc?: string;
} | null {
  const xmlAadhaar = text.match(/\b\d{12}\b/)?.[0] ?? null;
  const xmlName = text.match(/\bname=["']([^"']+)["']/i)?.[1] ?? null;
  const xmlPhone = text.match(/\b(?:phone|mobile|m)=["']([^"']+)["']/i)?.[1]?.replace(/\D/g, "") ?? null;
  const xmlAddress = ["co", "house", "street", "loc", "vtc", "dist", "state", "pc"]
    .map((key) => text.match(new RegExp(`\\b${key}=["']([^"']+)["']`, "i"))?.[1])
    .filter(Boolean)
    .join(", ");
  if (xmlAadhaar && xmlName) {
    return { name: xmlName, aadhaar: xmlAadhaar, phone: xmlPhone || undefined, locationDesc: xmlAddress || undefined };
  }
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const joined = lines.join(" ");
  const aadhaar = joined.match(/\b(?:\d[ -]?){12}\b/)?.[0]?.replace(/\D/g, "");
  if (!aadhaar || aadhaar.length !== 12) return null;
  const phone = joined.match(/\b(?:\+91[- ]?)?[6-9]\d{9}\b/)?.[0]?.replace(/\D/g, "").slice(-10);
  const name = lines.find((l) => /^[A-Za-z][A-Za-z .'-]{2,}$/.test(l) && !/government|india|aadhaar|uidai|male|female|dob|year/i.test(l));
  return { aadhaar, name, phone };
}

export default function VillageCustomersPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const villageId = params.id;
  const { workspace, t, refreshWorkspace, queuePendingPayment, toast } = useApp();

  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<VillageFilter>("all");
  const [updatingLocId, setUpdatingLocId] = useState<string | null>(null);
  const [qrTarget, setQrTarget] = useState<{ customer: Customer; loan: Loan } | null>(null);

  // Collection Modal
  const [payTarget, setPayTarget] = useState<{ customer: Customer; loan: Loan; paidThisWeek: number; idempotencyKey: string } | null>(null);
  const [payMode, setPayMode] = useState<PaymentMode>("CASH");
  const [payAmount, setPayAmount] = useState("");
  const [payDate, setPayDate] = useState(() => toDateInputValue(Date.now()));
  const [payNotes, setPayNotes] = useState("");
  const [submitting, setSubmitting] = useState(false);

  // Add Customer Modal (fresh form state per open — PRD §13.3!)
  const [addOpen, setAddOpen] = useState(false);
  const [bookNo, setBookNo] = useState("");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [altPhone, setAltPhone] = useState("");
  const [aadhaar, setAadhaar] = useState("");
  const [locationDesc, setLocationDesc] = useState("");
  const [latitude, setLatitude] = useState<number | null>(null);
  const [longitude, setLongitude] = useState<number | null>(null);
  const [gpsStatus, setGpsStatus] = useState<string>("");
  const [coName, setCoName] = useState("");
  const [coId, setCoId] = useState("");
  const [principal, setPrincipal] = useState("");
  const [startDate, setStartDate] = useState(() => toDateInputValue(Date.now()));
  const [disbMode, setDisbMode] = useState<PaymentMode>("CASH");
  const [chargeFee, setChargeFee] = useState(true);
  const [idDoc, setIdDoc] = useState(false);
  const [photoDoc, setPhotoDoc] = useState(false);
  const [chequeDoc, setChequeDoc] = useState(false);
  const [phoneVerify, setPhoneVerify] = useState<PhoneVerifyStatus>("pending");
  const [formError, setFormError] = useState<string | null>(null);

  // Aadhaar Scan / Paste review modal
  const [scanOpen, setScanOpen] = useState(false);
  const [scanRaw, setScanRaw] = useState("");
  const [scanPreview, setScanPreview] = useState<ReturnType<typeof parseAadhaarText>>(null);

  const village = workspace?.villages.find((v) => v.id === villageId) ?? null;
  const isOwner = workspace?.profile.role === "owner";

  const derived = useMemo(() => {
    if (!workspace || !village) return null;
    const now = Date.now();
    const todayStart = startOfLocalDay(now);
    const weekStart = startOfLocalMondayWeek(now);

    const loansByCustomer = new Map<string, Loan[]>();
    for (const l of workspace.loans) {
      const list = loansByCustomer.get(l.customerId) ?? [];
      list.push(l);
      loansByCustomer.set(l.customerId, list);
    }

    const paymentsByLoan = new Map<string, Payment[]>();
    for (const p of workspace.payments) {
      const list = paymentsByLoan.get(p.loanId) ?? [];
      list.push(p);
      paymentsByLoan.set(p.loanId, list);
    }

    const paidTodaySet = new Set<string>(
      workspace.payments.filter((p) => isRealCollection(p) && p.date >= todayStart).map((p) => p.customerId)
    );

    const allRows = workspace.customers
      .filter((c) => c.villageId === village.id && !c.isBlockedTombstone)
      .map((customer) => {
        const custLoans = loansByCustomer.get(customer.id) ?? [];
        const activeLoan = selectCurrentLoan(custLoans.filter((l) => l.status === "ACTIVE"));
        const latestLoan = selectCurrentLoan(custLoans);
        const loanPayments = activeLoan ? (paymentsByLoan.get(activeLoan.id) ?? []) : [];
        const cls = classifyCustomerState(customer, activeLoan, loanPayments, paidTodaySet, now);
        const hasRenewedLoan = custLoans.some((l) => l.status === "RENEWED");
        const renewedToday = hasRenewedLoan && custLoans.some((l) => l.status === "ACTIVE" && l.startDate >= todayStart);
        const renewedWeek = hasRenewedLoan && custLoans.some((l) => l.status === "ACTIVE" && l.startDate >= weekStart);
        const missingDocs = !customer.idDocSubmitted || !customer.photoSubmitted || (customer.chequeRequired && !customer.chequeSubmitted);
        const paidThisWeek = loanPayments
          .filter((p) => isRealCollection(p) && p.date >= weekStart)
          .reduce((s, p) => s + p.amount, 0);

        return {
          customer,
          activeLoan,
          latestLoan,
          balance: activeLoan?.balance ?? 0,
          weeklyTarget: activeLoan ? calculateWeeklyTarget(activeLoan.principal, activeLoan.balance) : 0,
          paidThisWeek,
          state: cls.state,
          dueCount: cls.dueCount,
          dueAmount: cls.dueAmount,
          isNew: customer.createdAt >= weekStart,
          renewedToday,
          renewedWeek,
          missingDocs,
        };
      });

    const q = search.trim().toLowerCase();
    const filtered = allRows.filter((row) => {
      if (filter === "closed") {
        if (row.customer.active && row.state !== "closed") return false;
      } else {
        if (!row.customer.active) return false;
        if (filter === "pending" && row.state !== "pending") return false;
        if (filter === "paid" && row.state !== "paid") return false;
        if (filter === "due" && row.state !== "overdue") return false;
        if (filter === "new" && !row.isNew) return false;
        if (filter === "renewedToday" && !row.renewedToday) return false;
        if (filter === "renewedWeek" && !row.renewedWeek) return false;
        if (filter === "docs" && !row.missingDocs) return false;
      }

      if (q) {
        const bookStr = formatBookNumber(row.customer.numericalId, row.customer.id).toLowerCase();
        const hay = `${row.customer.name} ${row.customer.phone} ${row.customer.aadhaar} ${bookStr}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const totalBalance = filtered.reduce((s, r) => s + r.balance, 0);
    const totalWeekly = filtered.reduce((s, r) => s + r.weeklyTarget, 0);
    const totalDue = filtered.reduce((s, r) => s + r.dueAmount, 0);

    return { filtered, totalBalance, totalWeekly, totalDue };
  }, [workspace, village, search, filter]);

  if (!workspace) return null;
  if (!village || !derived) {
    return (
      <Card className="p-8 text-center">
        <p className="text-sm text-[var(--text-muted)]">Village not found.</p>
        <Link href="/routes" className="mt-4 inline-block text-sm font-medium text-blue-600 hover:underline">
          {t("back")}
        </Link>
      </Card>
    );
  }

  function resetAddForm() {
    setBookNo("");
    setName("");
    setPhone("");
    setAltPhone("");
    setAadhaar("");
    setLocationDesc("");
    setLatitude(null);
    setLongitude(null);
    setGpsStatus("");
    setCoName("");
    setCoId("");
    setPrincipal("");
    setStartDate(toDateInputValue(Date.now()));
    setDisbMode("CASH");
    setChargeFee(true);
    setIdDoc(false);
    setPhotoDoc(false);
    setChequeDoc(false);
    setPhoneVerify("pending");
    setFormError(null);
  }

  function openAddModal() {
    resetAddForm();
    setAddOpen(true);
  }

  function captureGps() {
    if (!("geolocation" in navigator)) {
      setGpsStatus("Location services are not available in this browser.");
      return;
    }
    setGpsStatus("Capturing location…");
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLatitude(pos.coords.latitude);
        setLongitude(pos.coords.longitude);
        try {
          localStorage.setItem(
            "lastKnownLocation",
            JSON.stringify({ latitude: pos.coords.latitude, longitude: pos.coords.longitude })
          );
        } catch {
          // ignore
        }
        setGpsStatus(`Captured (${pos.coords.latitude.toFixed(5)}, ${pos.coords.longitude.toFixed(5)})`);
      },
      () => {
        navigator.geolocation.getCurrentPosition(
          (pos) => {
            setLatitude(pos.coords.latitude);
            setLongitude(pos.coords.longitude);
            try {
              localStorage.setItem(
                "lastKnownLocation",
                JSON.stringify({ latitude: pos.coords.latitude, longitude: pos.coords.longitude })
              );
            } catch {
              // ignore
            }
            setGpsStatus(`Captured (${pos.coords.latitude.toFixed(5)}, ${pos.coords.longitude.toFixed(5)})`);
          },
          (err) => {
            setGpsStatus(
              err.code === err.PERMISSION_DENIED
                ? "Location permission denied. Enable location access and try again."
                : "Location request timed out. Move to an open area or enter landmark manually."
            );
          },
          { enableHighAccuracy: true, timeout: 8000 }
        );
      },
      { enableHighAccuracy: false, timeout: 2500 }
    );
  }

  function useLastKnownGps() {
    try {
      const raw = localStorage.getItem("lastKnownLocation");
      if (!raw) {
        toast("No cached location found yet.", "info");
        return;
      }
      const parsed = JSON.parse(raw) as { latitude?: number; longitude?: number };
      if (typeof parsed.latitude === "number" && typeof parsed.longitude === "number") {
        setLatitude(parsed.latitude);
        setLongitude(parsed.longitude);
        setGpsStatus(`Last known (${parsed.latitude.toFixed(5)}, ${parsed.longitude.toFixed(5)})`);
      }
    } catch {
      toast("No cached location found yet.", "info");
    }
  }

  async function saveQuickLocationForCustomer(customer: Customer) {
    if (!("geolocation" in navigator)) {
      toast("Geolocation is not supported in this browser.", "error");
      return;
    }
    setUpdatingLocId(customer.id);
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        try {
          await apiFetch(`/api/customers/${customer.id}`, {
            method: "PATCH",
            body: JSON.stringify({
              latitude: pos.coords.latitude,
              longitude: pos.coords.longitude,
            }),
          });
          await refreshWorkspace();
          toast(`${customer.name}'s location saved.`, "success");
        } catch (err) {
          toast(err instanceof Error ? err.message : "Failed to save location.", "error");
        } finally {
          setUpdatingLocId(null);
        }
      },
      (err) => {
        setUpdatingLocId(null);
        toast(
          err.code === err.PERMISSION_DENIED
            ? "Location permission denied."
            : "Location timed out. Try again outside or edit coordinates in profile.",
          "error"
        );
      },
      { enableHighAccuracy: true, timeout: 8000 }
    );
  }

  const parsedPrincipal = Number(principal) || 0;
  const previewTotals = calculateLoanTotals(parsedPrincipal);
  const previewFee = chargeFee ? calculateStandardProcessingFee(parsedPrincipal) : 0;
  const previewNet = calculateProcessingFeeAndNet({
    principal: parsedPrincipal,
    processingFeeCharged: chargeFee,
  }).netDisbursement;
  const previewWeekly = calculateWeeklyTarget(parsedPrincipal, previewTotals.totalPayable);

  function openPaymentSheet(customer: Customer, loan: Loan, mode: PaymentMode, paidThisWeek: number) {
    setPayTarget({ customer, loan, paidThisWeek, idempotencyKey: createIdempotencyKey("pay") });
    setPayMode(mode);
    setPayAmount(String(calculateWeeklyTarget(loan.principal, loan.balance)));
    setPayDate(toDateInputValue(Date.now()));
    setPayNotes("");
  }

  async function handleSavePayment(e: React.FormEvent) {
    e.preventDefault();
    if (!payTarget || submitting) return;
    const amt = Number(payAmount);
    if (!Number.isFinite(amt) || amt <= 0) {
      toast("Payment amount must be a positive number.", "error");
      return;
    }
    const parsedDate = parseStrictYmd(payDate);
    if (!parsedDate) {
      toast("Enter a valid payment date.", "error");
      return;
    }

    const paymentDateMs = parsedDate.startMs + 12 * 3600 * 1000;
    const notesText = payNotes.trim();
    const idemKey = payTarget.idempotencyKey;

    setSubmitting(true);
    try {
      await apiFetch("/api/payments", {
        method: "POST",
        idempotencyKey: idemKey,
        body: JSON.stringify({
          loanId: payTarget.loan.id,
          customerId: payTarget.customer.id,
          amount: amt,
          date: paymentDateMs,
          mode: payMode,
          notes: notesText,
        }),
      });
      setPayTarget(null);
      await refreshWorkspace();
      toast("Payment confirmed and recorded.", "success");
    } catch (err) {
      if (err instanceof ApiError && err.isNetworkError) {
        queuePendingPayment({
          idempotencyKey: idemKey,
          loanId: payTarget.loan.id,
          customerId: payTarget.customer.id,
          customerName: payTarget.customer.name,
          amount: amt,
          date: paymentDateMs,
          mode: payMode,
          notes: notesText,
        });
        setPayTarget(null);
        toast("Connection weak/offline — payment queued locally for safe sync.", "info");
      } else {
        toast(err instanceof Error ? err.message : "Failed to record payment.", "error");
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function handleMarkDue(customer: Customer, loan: Loan) {
    if (submitting) return;
    setSubmitting(true);
    try {
      await apiFetch("/api/dues", {
        method: "POST",
        idempotencyKey: createIdempotencyKey("due"),
        body: JSON.stringify({
          loanId: loan.id,
          customerId: customer.id,
          date: Date.now(),
          notes: "Due Marked",
        }),
      });
      await refreshWorkspace();
      toast(`Due marked for ${customer.name}.`, "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not mark due.", "error");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCloseOrReopen(customer: Customer, active: boolean) {
    setSubmitting(true);
    try {
      await apiFetch(`/api/customers/${customer.id}`, {
        method: "PATCH",
        body: JSON.stringify({ active }),
      });
      await refreshWorkspace();
      toast(active ? "Customer reopened." : "Customer closed.", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Update failed.", "error");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleAddCustomer(e: React.FormEvent) {
    e.preventDefault();
    if (!village) return;
    const currentVillageId = village.id;
    setFormError(null);

    const parsedDate = parseStrictYmd(startDate);
    if (!parsedDate) {
      setFormError("Enter a valid start date.");
      return;
    }

    const numBook = bookNo.trim() ? Number(bookNo.trim()) : null;
    if (numBook !== null && (!Number.isInteger(numBook) || numBook <= 0)) {
      setFormError("Book number must be a positive integer.");
      return;
    }

    const numCoId = coId.trim() ? Number(coId.trim()) : null;
    if (numCoId !== null && (!Number.isFinite(numCoId) || numCoId < 0)) {
      setFormError("Co-borrower book number must be 0 or greater.");
      return;
    }

    setSubmitting(true);
    try {
      await apiFetch("/api/customers", {
        method: "POST",
        body: JSON.stringify({
          villageId: currentVillageId,
          numericalId: numBook,
          name: name.trim(),
          phone: phone.trim(),
          altPhone: altPhone.trim(),
          aadhaar: aadhaar.trim(),
          locationDesc: locationDesc.trim(),
          latitude,
          longitude,
          idDocSubmitted: idDoc,
          photoSubmitted: photoDoc,
          chequeRequired: false,
          chequeSubmitted: chequeDoc,
          coBorrowerName: coName.trim(),
          coBorrowerId: numCoId,
          principal: Number(principal),
          startDate: parsedDate.startMs + 10 * 3600 * 1000,
          disbursementMode: disbMode,
          processingFeeCharged: chargeFee,
          processingFeeAmount: chargeFee ? calculateStandardProcessingFee(Number(principal)) : 0,
        }),
      });
      setAddOpen(false);
      resetAddForm();
      await refreshWorkspace();
      toast("Customer and loan created.", "success");
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Failed to save customer.");
    } finally {
      setSubmitting(false);
    }
  }

  const filterChips: Array<{ id: VillageFilter; label: string }> = [
    { id: "all", label: t("filterAll") },
    { id: "pending", label: t("filterPending") },
    { id: "paid", label: t("filterPaid") },
    { id: "due", label: t("filterDue") },
    { id: "new", label: t("filterNew") },
    { id: "renewedToday", label: t("filterRenewedToday") },
    { id: "renewedWeek", label: t("filterRenewedThisWeek") },
    { id: "docs", label: t("filterDocs") },
    { id: "closed", label: t("filterClosed") },
  ];

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Link
            href="/routes"
            className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-2 hover:bg-[var(--surface-muted)]"
            aria-label={t("back")}
          >
            <ArrowLeft className="h-4.5 w-4.5" />
          </Link>
          <div>
            <h1 className="text-2xl font-bold tracking-tight">{village.name}</h1>
            <p className="text-sm text-[var(--text-muted)]">
              {village.dayOfWeek} · {t(village.shift === "Morning" ? "morning" : "evening")}
            </p>
          </div>
        </div>

        {isOwner && (
          <Button variant="cash" onClick={openAddModal}>
            <Plus className="h-4 w-4" />
            {t("addCustomer")}
          </Button>
        )}
      </div>

      {/* Search + Stats + Filters */}
      <Card className="space-y-3 p-4">
        <div className="relative">
          <Search className="pointer-events-none absolute top-3 left-3.5 h-4 w-4 text-[var(--text-muted)]" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search name, phone, Aadhaar, #book no.…"
            className={`${inputClass} pl-10`}
          />
        </div>

        <div className="no-scrollbar flex gap-1.5 overflow-x-auto pb-0.5 sm:flex-wrap">
          {filterChips.map((chip) => (
            <button
              key={chip.id}
              type="button"
              onClick={() => setFilter(chip.id)}
              className={`shrink-0 rounded-xl px-3 py-1.5 text-xs font-medium transition-colors ${
                filter === chip.id
                  ? "bg-slate-900 text-white dark:bg-white dark:text-slate-900"
                  : "bg-[var(--surface-muted)] text-[var(--text-muted)] hover:text-[var(--text)]"
              }`}
            >
              {chip.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap gap-4 border-t border-[var(--border)] pt-3 text-xs">
          <span>
            <span className="text-[var(--text-muted)]">Count: </span>
            <strong>{derived.filtered.length}</strong>
          </span>
          <span className="tabular-nums">
            <span className="text-[var(--text-muted)]">Balance: </span>
            <strong>{formatINR(derived.totalBalance)}</strong>
          </span>
          <span className="tabular-nums">
            <span className="text-[var(--text-muted)]">Weekly target: </span>
            <strong>{formatINR(derived.totalWeekly)}</strong>
          </span>
          {derived.totalDue > 0 && (
            <span className="tabular-nums text-red-600 dark:text-red-400">
              <span>Due est.: </span>
              <strong>{formatINR(derived.totalDue)}</strong>
            </span>
          )}
        </div>
      </Card>

      {/* Customer Cards */}
      {derived.filtered.length === 0 ? (
        <Card className="p-8 text-center text-sm text-[var(--text-muted)]">
          {t("noCustomersFound")}
        </Card>
      ) : (
        <div className="space-y-3">
          {derived.filtered.map(({ customer, activeLoan, balance, weeklyTarget, paidThisWeek, state, dueCount }) => {
            const waPhone = normalizeIndianPhoneForWhatsApp(customer.phone);
            const isPaidOff = !activeLoan || balance <= 0;
            const hasCoords = customer.latitude !== null && customer.longitude !== null;

            return (
              <Card key={customer.id} className="p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <Link href={`/customers/${customer.id}`} className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded-lg bg-[var(--surface-muted)] px-2 py-0.5 font-mono text-xs font-semibold">
                        {formatBookNumber(customer.numericalId, customer.id)}
                      </span>
                      <span className="truncate text-base font-semibold hover:text-blue-600 dark:hover:text-blue-400">
                        {customer.name}
                      </span>
                      <Badge
                        tone={
                          state === "overdue"
                            ? "due"
                            : state === "paid"
                              ? "positive"
                              : state === "closed"
                                ? "neutral"
                                : "warning"
                        }
                      >
                        {state === "overdue" ? `due (${dueCount})` : state}
                      </Badge>
                    </div>

                    <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-[var(--text-muted)]">
                      {customer.idDocSubmitted && <Badge tone="positive">ID</Badge>}
                      {customer.photoSubmitted && <Badge tone="positive">Photo</Badge>}
                      {customer.chequeSubmitted && <Badge tone="positive">Cheque</Badge>}
                      {!customer.idDocSubmitted && <Badge tone="neutral">No ID</Badge>}
                    </div>
                  </Link>

                  <div className="shrink-0 text-right">
                    <div className="text-xs text-[var(--text-muted)]">{t("balance")}</div>
                    <div className="tabular-nums text-lg font-bold">{formatINR(balance)}</div>
                    {weeklyTarget > 0 && (
                      <div className="tabular-nums text-xs text-[var(--text-muted)]">
                        Wk: {formatINR(weeklyTarget)}
                      </div>
                    )}
                  </div>
                </div>

                {/* Quick Call / WhatsApp / UPI QR / Inline Location Pill */}
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  {customer.phone && (
                    <a
                      href={`tel:${customer.phone.replace(/\D/g, "")}`}
                      className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-[var(--border)] px-2.5 py-1 text-xs font-medium hover:bg-[var(--surface-muted)]"
                    >
                      <Phone className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                      {customer.phone}
                    </a>
                  )}
                  {waPhone && (
                    <a
                      href={`https://wa.me/${waPhone}`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-700 hover:bg-emerald-100 dark:border-emerald-900/50 dark:bg-emerald-950/40 dark:text-emerald-300"
                    >
                      <MessageCircle className="h-3.5 w-3.5" />
                      {t("whatsapp")}
                    </a>
                  )}
                  {activeLoan && balance > 0 && (
                    <button
                      type="button"
                      onClick={() => setQrTarget({ customer, loan: activeLoan })}
                      className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-800 hover:bg-amber-100 dark:border-amber-900/50 dark:bg-amber-950/40 dark:text-amber-300"
                    >
                      <QrCode className="h-3.5 w-3.5" />
                      UPI QR
                    </button>
                  )}

                  {/* Inline Location Pill: opens Maps if saved, or captures GPS right here if missing */}
                  {hasCoords ? (
                    <a
                      href={`https://www.google.com/maps/dir/?api=1&destination=${customer.latitude},${customer.longitude}`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-amber-300/70 bg-amber-50/70 px-2.5 py-1 text-xs font-medium text-amber-900 hover:bg-amber-100 dark:border-amber-800/50 dark:bg-amber-950/30 dark:text-amber-200"
                    >
                      <Navigation className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
                      <span className="max-w-[160px] truncate">{customer.locationDesc || "Directions"}</span>
                    </a>
                  ) : (
                    isOwner && (
                      <button
                        type="button"
                        disabled={updatingLocId === customer.id}
                        onClick={() => void saveQuickLocationForCustomer(customer)}
                        className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)]/60 px-2.5 py-1 text-xs font-medium text-[var(--text-muted)] hover:border-blue-400 hover:text-[var(--text)]"
                      >
                        <MapPin className="h-3.5 w-3.5" />
                        <span className="max-w-[160px] truncate">
                          {updatingLocId === customer.id
                            ? "Saving GPS…"
                            : customer.locationDesc || "Tap to save GPS"}
                        </span>
                      </button>
                    )
                  )}
                </div>

                {/* Action Buttons */}
                {isOwner && (
                  <div className="mt-3.5 flex flex-wrap items-center gap-2 border-t border-[var(--border)] pt-3">
                    {!customer.active ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={submitting}
                        onClick={() => handleCloseOrReopen(customer, true)}
                      >
                        {t("reopen")}
                      </Button>
                    ) : isPaidOff ? (
                      <>
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={submitting}
                          onClick={() => handleCloseOrReopen(customer, false)}
                        >
                          <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                          {t("close")}
                        </Button>
                        <Button
                          variant="cash"
                          size="sm"
                          className="flex-1"
                          onClick={() => router.push(`/customers/${customer.id}?renew=1`)}
                        >
                          <Repeat className="h-4 w-4" />
                          {t("renew")}
                        </Button>
                      </>
                    ) : (
                      <>
                        <Button
                          variant="cash"
                          size="sm"
                          className="flex-1"
                          onClick={() => openPaymentSheet(customer, activeLoan, "CASH", paidThisWeek)}
                        >
                          <Banknote className="h-4 w-4" />
                          {t("cash")}
                        </Button>
                        <Button
                          variant="phonepe"
                          size="sm"
                          className="flex-1"
                          onClick={() => openPaymentSheet(customer, activeLoan, "PHONE", paidThisWeek)}
                        >
                          <Smartphone className="h-4 w-4" />
                          {t("phonepe")}
                        </Button>
                        <Button
                          variant="secondary"
                          size="sm"
                          className="border-red-200 text-red-600 hover:bg-red-50 dark:border-red-900/50 dark:text-red-400 dark:hover:bg-red-950/30"
                          disabled={submitting}
                          onClick={() => handleMarkDue(customer, activeLoan)}
                        >
                          <CalendarClock className="h-4 w-4" />
                          {t("due")}
                        </Button>
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => router.push(`/customers/${customer.id}?renew=1`)}
                          title="Renew loan"
                        >
                          <Repeat className="h-4 w-4 text-amber-600" />
                          {t("renew")}
                        </Button>
                      </>
                    )}
                  </div>
                )}
              </Card>
            );
          })}
        </div>
      )}

      {/* Collection Sheet Modal */}
      <Modal
        open={!!payTarget}
        onClose={() => setPayTarget(null)}
        title={payTarget ? `${t("recordPayment")} · ${payTarget.customer.name}` : ""}
      >
        {payTarget && (
          <form onSubmit={handleSavePayment} className="space-y-4">
            <div className="flex items-center justify-between rounded-xl bg-[var(--surface-muted)] px-4 py-3 text-sm">
              <span className="text-[var(--text-muted)]">{t("balance")}</span>
              <strong className="tabular-nums text-base">{formatINR(payTarget.loan.balance)}</strong>
            </div>

            {payTarget.paidThisWeek > 0 && (
              <div className="rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs font-medium text-amber-900 dark:border-amber-800/50 dark:bg-amber-950/40 dark:text-amber-200">
                Already paid {formatINR(payTarget.paidThisWeek)} this week. Saving will record an additional payment.
              </div>
            )}

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setPayMode("CASH")}
                className={`flex min-h-[44px] items-center justify-center gap-2 rounded-xl border px-3 py-2.5 text-sm font-semibold transition-colors ${
                  payMode === "CASH"
                    ? "border-blue-600 bg-blue-600 text-white"
                    : "border-[var(--border)] text-[var(--text-muted)]"
                }`}
              >
                <Banknote className="h-4 w-4" />
                {t("cash")}
              </button>
              <button
                type="button"
                onClick={() => setPayMode("PHONE")}
                className={`flex min-h-[44px] items-center justify-center gap-2 rounded-xl border px-3 py-2.5 text-sm font-semibold transition-colors ${
                  payMode === "PHONE"
                    ? "border-violet-600 bg-violet-600 text-white"
                    : "border-[var(--border)] text-[var(--text-muted)]"
                }`}
              >
                <Smartphone className="h-4 w-4" />
                {t("phonepe")}
              </button>
            </div>

            <Field label={t("paymentAmount")}>
              <input
                type="number"
                required
                min={1}
                step="any"
                value={payAmount}
                onChange={(e) => setPayAmount(e.target.value)}
                className={inputClass}
              />
            </Field>

            <Field label={t("paymentDate")}>
              <input
                type="date"
                required
                value={payDate}
                onChange={(e) => setPayDate(e.target.value)}
                className={inputClass}
              />
            </Field>

            <Field label={t("notes")}>
              <input
                type="text"
                maxLength={500}
                value={payNotes}
                onChange={(e) => setPayNotes(e.target.value)}
                className={inputClass}
                placeholder="Optional note"
              />
            </Field>

            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="secondary" onClick={() => setPayTarget(null)}>
                {t("cancel")}
              </Button>
              <Button type="submit" variant={payMode === "PHONE" ? "phonepe" : "cash"} disabled={submitting}>
                {submitting ? t("loading") : t("save")}
              </Button>
            </div>
          </form>
        )}
      </Modal>

      {/* UPI QR Modal */}
      <UpiQrModal
        target={qrTarget}
        initialAmount={qrTarget ? String(calculateWeeklyTarget(qrTarget.loan.principal, qrTarget.loan.balance)) : ""}
        onClose={() => setQrTarget(null)}
      />

      {/* Add Customer + Initial Loan Modal */}
      <Modal
        open={addOpen}
        onClose={() => setAddOpen(false)}
        title={t("addCustomer")}
        maxWidth="max-w-2xl"
      >
        <form onSubmit={handleAddCustomer} className="space-y-4">
          {formError && (
            <div className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-300">
              {formError}
            </div>
          )}

          {/* Aadhaar Scan / Text Prefill shortcut */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/40 p-3">
            <span className="text-xs text-[var(--text-muted)]">Prefill from Aadhaar QR/text or enter manually below</span>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => {
                setScanRaw("");
                setScanPreview(null);
                setScanOpen(true);
              }}
            >
              <ScanText className="h-4 w-4" />
              Scan / Parse Aadhaar
            </Button>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label={t("customerName")}>
              <input type="text" required value={name} onChange={(e) => setName(e.target.value)} className={inputClass} />
            </Field>
            <Field label={t("bookNumber")} hint={t("autoBookNumber")}>
              <input type="number" min={1} step={1} value={bookNo} onChange={(e) => setBookNo(e.target.value)} className={inputClass} placeholder="Auto" />
            </Field>
            <Field label={t("phone")}>
              <input type="tel" required value={phone} onChange={(e) => setPhone(e.target.value)} className={inputClass} placeholder="10-digit mobile" />
            </Field>
            <Field label={t("altPhone")}>
              <input type="tel" value={altPhone} onChange={(e) => setAltPhone(e.target.value)} className={inputClass} />
            </Field>
            <Field label={t("aadhaar")}>
              <input type="text" inputMode="numeric" maxLength={12} value={aadhaar} onChange={(e) => setAadhaar(e.target.value)} className={inputClass} placeholder="12 digits (optional)" />
            </Field>
            <Field label={t("locationDesc")}>
              <input type="text" maxLength={300} value={locationDesc} onChange={(e) => setLocationDesc(e.target.value)} className={inputClass} />
            </Field>
            <Field label={t("coBorrowerName")}>
              <input type="text" value={coName} onChange={(e) => setCoName(e.target.value)} className={inputClass} />
            </Field>
            <Field label={t("coBorrowerId")}>
              <input type="number" min={0} value={coId} onChange={(e) => setCoId(e.target.value)} className={inputClass} />
            </Field>
          </div>

          {/* GPS Capture + Use Last Location */}
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--border)] p-3">
            <Button type="button" variant="secondary" size="sm" onClick={captureGps}>
              <LocateFixed className="h-4 w-4" />
              {t("captureGps")}
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={useLastKnownGps}>
              Use Last Location
            </Button>
            <span className="text-xs text-[var(--text-muted)]">
              {gpsStatus || "Optional coordinates scoped to this form"}
            </span>
          </div>

          {/* Loan Details */}
          <div className="space-y-3 rounded-xl border border-blue-200/70 bg-blue-50/40 p-4 dark:border-blue-900/40 dark:bg-blue-950/20">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label={t("principal")}>
                <input type="number" required min={1} step="any" value={principal} onChange={(e) => setPrincipal(e.target.value)} className={inputClass} placeholder="10000" />
              </Field>
              <Field label={t("startDate")}>
                <input type="date" required value={startDate} onChange={(e) => setStartDate(e.target.value)} className={inputClass} />
              </Field>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setDisbMode("CASH")}
                  className={`min-h-[38px] rounded-xl px-3.5 py-2 text-xs font-semibold ${
                    disbMode === "CASH" ? "bg-blue-600 text-white" : "border border-[var(--border)] bg-[var(--surface)]"
                  }`}
                >
                  {t("cash")}
                </button>
                <button
                  type="button"
                  onClick={() => setDisbMode("PHONE")}
                  className={`min-h-[38px] rounded-xl px-3.5 py-2 text-xs font-semibold ${
                    disbMode === "PHONE" ? "bg-violet-600 text-white" : "border border-[var(--border)] bg-[var(--surface)]"
                  }`}
                >
                  {t("phonepe")}
                </button>
              </div>
              <label className="flex cursor-pointer items-center gap-2 text-sm font-medium">
                <input type="checkbox" checked={chargeFee} onChange={(e) => setChargeFee(e.target.checked)} className="h-4 w-4 rounded accent-blue-600" />
                {t("chargeFee")}
              </label>
            </div>

            {parsedPrincipal > 0 && (
              <div className="grid grid-cols-2 gap-2 border-t border-blue-200/70 pt-3 text-xs sm:grid-cols-4 dark:border-blue-900/40">
                <div>
                  <div className="text-[var(--text-muted)]">{t("interest20")}</div>
                  <div className="tabular-nums font-semibold">{formatINR(previewTotals.interest)}</div>
                </div>
                <div>
                  <div className="text-[var(--text-muted)]">{t("totalPayable")}</div>
                  <div className="tabular-nums font-semibold">{formatINR(previewTotals.totalPayable)}</div>
                </div>
                <div>
                  <div className="text-[var(--text-muted)]">Fee / {t("cashToHand")}</div>
                  <div className="tabular-nums font-bold text-blue-700 dark:text-blue-300">
                    {formatINR(previewFee)} / {formatINR(previewNet)}
                  </div>
                </div>
                <div>
                  <div className="text-[var(--text-muted)]">{t("weeklyTarget")}</div>
                  <div className="tabular-nums font-semibold">{formatINR(previewWeekly)}</div>
                </div>
              </div>
            )}
          </div>

          <div className="flex flex-wrap gap-4 text-sm">
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={idDoc} onChange={(e) => setIdDoc(e.target.checked)} className="h-4 w-4" />
              {t("idDoc")}
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={photoDoc} onChange={(e) => setPhotoDoc(e.target.checked)} className="h-4 w-4" />
              {t("passportPhoto")}
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={chequeDoc} onChange={(e) => setChequeDoc(e.target.checked)} className="h-4 w-4" />
              {t("cheque")}
            </label>
          </div>

          <PhoneVerifyPanel phone={phone} amount={parsedPrincipal} kind="loan" status={phoneVerify} onStatusChange={setPhoneVerify} />

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setAddOpen(false)}>
              {t("cancel")}
            </Button>
            <Button type="submit" variant="cash" disabled={submitting}>
              {submitting ? t("loading") : t("save")}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Aadhaar Scan / Paste Review Modal */}
      <Modal open={scanOpen} onClose={() => setScanOpen(false)} title="Parse Aadhaar QR / Text">
        <div className="space-y-4">
          <Field label="Paste Aadhaar QR XML or scanned card text">
            <textarea
              rows={4}
              value={scanRaw}
              onChange={(e) => {
                setScanRaw(e.target.value);
                setScanPreview(parseAadhaarText(e.target.value));
              }}
              className={inputClass}
              placeholder="Paste Aadhaar text or XML here…"
            />
          </Field>

          {scanPreview ? (
            <div className="space-y-1.5 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900 dark:border-emerald-900/50 dark:bg-emerald-950/30 dark:text-emerald-200">
              <div className="font-semibold">Review detected fields:</div>
              <div>Aadhaar: <strong>{scanPreview.aadhaar}</strong></div>
              {scanPreview.name && <div>Name: <strong>{scanPreview.name}</strong></div>}
              {scanPreview.phone && <div>Phone: <strong>{scanPreview.phone}</strong></div>}
              {scanPreview.locationDesc && <div>Address: <strong>{scanPreview.locationDesc}</strong></div>}
            </div>
          ) : (
            scanRaw.trim().length > 0 && (
              <p className="text-xs text-red-600">Could not detect a 12-digit Aadhaar number in the pasted text.</p>
            )
          )}

          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setScanOpen(false)}>
              {t("cancel")}
            </Button>
            <Button
              type="button"
              variant="cash"
              disabled={!scanPreview}
              onClick={() => {
                if (!scanPreview) return;
                if (scanPreview.name) setName(scanPreview.name);
                if (scanPreview.aadhaar) setAadhaar(scanPreview.aadhaar);
                if (scanPreview.phone) setPhone(scanPreview.phone);
                if (scanPreview.locationDesc) setLocationDesc(scanPreview.locationDesc);
                setScanOpen(false);
                toast("Aadhaar details applied — please review before saving.", "success");
              }}
            >
              Apply to form
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}

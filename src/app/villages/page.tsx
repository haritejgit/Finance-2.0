"use client";

import React, { Suspense, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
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
import { ApiError, apiFetch, createIdempotencyKey, customerHref } from "@/lib/client/api";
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

function VillageCustomersContent() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathId =
    typeof window !== "undefined"
      ? window.location.pathname.split("/").filter(Boolean)[1] || ""
      : "";
  const villageId = searchParams.get("id") || (pathId ? decodeURIComponent(pathId) : "");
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

    const activeRows = allRows.filter((r) => r.customer.active && r.state !== "closed");
    const routeStats = {
      total: activeRows.length,
      todayPaid: activeRows.filter((r) => r.state === "paid").length,
      newThisWeek: activeRows.filter((r) => r.isNew).length,
      dues: activeRows.filter((r) => r.state === "overdue").length,
      remaining: activeRows.filter((r) => r.state === "pending" || r.state === "overdue").length,
    };

    return { filtered, totalBalance, totalWeekly, totalDue, routeStats };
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

  const activeFilterLabel = filterChips.find((c) => c.id === filter)?.label ?? "All";

  return (
    <div className="space-y-3.5">
      {/* Reference Navy Brand Route Header (#12294A) */}
      <div className="rounded-2xl bg-[#12294A] px-4 py-4 text-white shadow-sm sm:px-5">
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <Link
              href="/routes"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#1E3A63] text-[#D4AF6A] transition-colors hover:bg-[#274a7d]"
              aria-label={t("back")}
            >
              <ArrowLeft className="h-4.5 w-4.5" />
            </Link>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <h1 className="truncate text-lg font-extrabold tracking-tight text-white sm:text-xl">
                  {village.name}
                </h1>
                <span className="shrink-0 rounded bg-[#1E3A63] px-1.5 py-0.5 text-[10px] font-black text-[#D4AF6A]">
                  v2
                </span>
              </div>
              <p className="truncate text-xs text-[#9FB2C9]">
                {derived.filtered.length} customer{derived.filtered.length !== 1 ? "s" : ""} · {village.dayOfWeek} ·{" "}
                {t(village.shift === "Morning" ? "morning" : "evening")}
              </p>
            </div>
          </div>

          {isOwner && (
            <Button
              size="sm"
              onClick={openAddModal}
              className="shrink-0 rounded-xl bg-[#D4AF6A] font-bold text-[#12294A] hover:bg-[#c8a059]"
            >
              <Plus className="h-4 w-4" />
              <span className="hidden sm:inline">{t("addCustomer")}</span>
              <span className="sm:hidden">Add</span>
            </Button>
          )}
        </div>

        {/* Search Input Inside Navy Header */}
        <div className="relative mt-3.5">
          <Search className="pointer-events-none absolute top-3 left-3.5 h-4 w-4 text-white/65" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by name, mobile, book no..."
            className="min-h-[42px] w-full rounded-xl bg-[#1E3A63] py-2 pr-4 pl-10 text-[16px] text-white placeholder:text-white/60 outline-none focus:ring-2 focus:ring-[#D4AF6A]/60 sm:text-sm"
          />
        </div>

        {/* Compact Filter Pills Row */}
        <div className="no-scrollbar mt-3 flex items-center gap-1.5 overflow-x-auto pb-0.5">
          {filterChips.map((chip) => {
            const active = filter === chip.id;
            return (
              <button
                key={chip.id}
                type="button"
                onClick={() => setFilter(chip.id)}
                className={`shrink-0 rounded-lg px-3 py-1.5 text-xs font-extrabold transition-colors ${
                  active
                    ? "bg-white text-[#12294A]"
                    : "bg-[#1E3A63] text-[#C4D2E2] hover:text-white"
                }`}
              >
                {chip.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* 5-Card Compact Horizontal Route Summary Strip */}
      <div className="no-scrollbar grid grid-flow-col auto-cols-[minmax(84px,1fr)] gap-2 overflow-x-auto sm:grid-flow-row sm:grid-cols-5">
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2.5 text-center">
          <div className="text-[10px] font-black uppercase tracking-wide text-[var(--text-muted)]">
            Total Cust.
          </div>
          <div className="tabular-nums mt-0.5 text-base font-black">{derived.routeStats.total}</div>
        </div>
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2.5 text-center">
          <div className="text-[10px] font-black uppercase tracking-wide text-[var(--text-muted)]">
            New Week
          </div>
          <div className="tabular-nums mt-0.5 text-base font-black text-amber-700 dark:text-amber-300">
            {derived.routeStats.newThisWeek}
          </div>
        </div>
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2.5 text-center">
          <div className="text-[10px] font-black uppercase tracking-wide text-[var(--text-muted)]">
            Paid
          </div>
          <div className="tabular-nums mt-0.5 text-base font-black text-[#1E7A4C] dark:text-emerald-400">
            {derived.routeStats.todayPaid}
          </div>
        </div>
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2.5 text-center">
          <div className="text-[10px] font-black uppercase tracking-wide text-[var(--text-muted)]">
            Total Dues
          </div>
          <div className="tabular-nums mt-0.5 text-base font-black text-[#B03A3A] dark:text-red-400">
            {derived.routeStats.dues}
          </div>
        </div>
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2.5 text-center">
          <div className="text-[10px] font-black uppercase tracking-wide text-[var(--text-muted)]">
            Remaining
          </div>
          <div className="tabular-nums mt-0.5 text-base font-black text-[#9A6B1E] dark:text-amber-300">
            {derived.routeStats.remaining}
          </div>
        </div>
      </div>

      {/* Compact Color Legend + Filtered Financial Totals */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-0.5 text-[11px] font-bold">
        <div className="flex flex-wrap items-center gap-3 text-[var(--text-muted)]">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-xs border border-[#1E7A4C] bg-[#E4F3EA]" />
            Paid
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-xs border border-[#B03A3A] bg-[#FBEAEA]" />
            Due
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-xs border border-[#D4AF6A] bg-[#FCF2E3]" />
            New
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-xs border border-[#CBD5E1] bg-white dark:bg-slate-800" />
            Regular ({activeFilterLabel})
          </span>
        </div>
        <div className="tabular-nums flex flex-wrap items-center gap-3 text-[var(--text-muted)]">
          <span>
            Bal: <strong className="text-[var(--text)]">{formatINR(derived.totalBalance)}</strong>
          </span>
          <span>
            Wk: <strong className="text-[var(--text)]">{formatINR(derived.totalWeekly)}</strong>
          </span>
        </div>
      </div>

      {/* Compact 3-Column Customer List Matching Reference App */}
      {derived.filtered.length === 0 ? (
        <Card className="p-8 text-center text-sm text-[var(--text-muted)]">
          {t("noCustomersFound")}
        </Card>
      ) : (
        <div className="space-y-2">
          {derived.filtered.map(({ customer, activeLoan, balance, weeklyTarget, paidThisWeek, state, dueCount, isNew }) => {
            const waPhone = normalizeIndianPhoneForWhatsApp(customer.phone);
            const isPaidOff = !activeLoan || balance <= 0;
            const hasCoords = customer.latitude !== null && customer.longitude !== null;

            const tone =
              !customer.active || state === "closed"
                ? {
                    card: "border-[#CBD5E1] border-l-[#6B7280] bg-slate-100/90 dark:border-slate-700 dark:border-l-slate-500 dark:bg-slate-900/80",
                    badge: "bg-[#6B7280] text-white",
                    divider: "bg-slate-300/70 dark:bg-slate-700",
                    pill: null as string | null,
                  }
                : state === "paid"
                  ? {
                      card: "border-[#BFE0CC] border-l-[#1E7A4C] bg-[#E4F3EA] dark:border-emerald-800/70 dark:border-l-emerald-400 dark:bg-emerald-950/35",
                      badge: "bg-[#1E7A4C] text-white",
                      divider: "bg-[#CBE7D4] dark:bg-emerald-800/60",
                      pill: "✓",
                    }
                  : state === "overdue"
                    ? {
                        card: "border-[#F0C7C7] border-l-[#B03A3A] bg-[#FBEAEA] dark:border-red-900/70 dark:border-l-red-400 dark:bg-red-950/35",
                        badge: "bg-[#B03A3A] text-white",
                        divider: "bg-[#F2D2D2] dark:bg-red-900/60",
                        pill: "✗",
                      }
                    : isNew
                      ? {
                          card: "border-[#F0DBB0] border-l-[#D4AF6A] bg-[#FCF2E3] dark:border-amber-800/70 dark:border-l-amber-400 dark:bg-amber-950/30",
                          badge: "bg-[#D4AF6A] text-[#12294A]",
                          divider: "bg-[#F2E2BE] dark:bg-amber-800/60",
                          pill: null,
                        }
                      : {
                          card: "border-[#E1E6ED] border-l-[#12294A] bg-[var(--surface)] dark:border-slate-700 dark:border-l-blue-400",
                          badge: "bg-[#12294A] text-white dark:bg-blue-600",
                          divider: "bg-[var(--border)]",
                          pill: null,
                        };

            return (
              <div
                key={customer.id}
                className={`flex items-stretch gap-2.5 rounded-xl border border-l-[3px] px-2.5 py-2 transition-colors ${tone.card}`}
              >
                {/* Column 1: Compact Book ID Badge + C/O */}
                <Link
                  href={customerHref(customer.id)}
                  className="flex w-13 shrink-0 flex-col items-center justify-center text-center"
                >
                  <span
                    className={`flex h-9 w-11 items-center justify-center rounded-lg font-mono text-xs font-black ${tone.badge}`}
                  >
                    {customer.numericalId !== null && customer.numericalId !== undefined
                      ? customer.numericalId
                      : formatBookNumber(customer.numericalId, customer.id)}
                  </span>
                  {customer.coBorrowerName && (
                    <span className="mt-1 line-clamp-2 w-full text-[9px] font-extrabold leading-tight text-[var(--text-muted)]">
                      {customer.coBorrowerName}
                    </span>
                  )}
                </Link>

                {/* Column 2: Core Customer Details, Phone + UPI QR, Balance, Location Pill */}
                <div className="min-w-0 flex-1 space-y-0.5 py-0.5">
                  <div className="flex items-center gap-1.5">
                    <Link
                      href={customerHref(customer.id)}
                      className="min-w-0 flex-1 truncate text-sm font-black text-[#12294A] hover:underline dark:text-slate-100"
                    >
                      {customer.name}
                    </Link>
                    {tone.pill && (
                      <span
                        className={`inline-flex h-4.5 w-4.5 shrink-0 items-center justify-center rounded-full text-[10px] font-black ${tone.badge}`}
                        title={state === "overdue" ? `Overdue (${dueCount})` : "Paid"}
                      >
                        {tone.pill}
                      </span>
                    )}
                    {state === "overdue" && dueCount > 1 && (
                      <span className="shrink-0 rounded bg-[#B03A3A] px-1 py-0.5 text-[9px] font-black text-white">
                        {dueCount}d
                      </span>
                    )}
                  </div>

                  {/* Phone + Inline UPI QR Pill + WhatsApp */}
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-bold">
                    {customer.phone ? (
                      <a
                        href={`tel:${customer.phone.replace(/\D/g, "")}`}
                        className="inline-flex items-center gap-1 text-[var(--text-muted)] hover:text-blue-600"
                      >
                        <Phone className="h-3 w-3" />
                        {customer.phone}
                      </a>
                    ) : (
                      <span className="text-[var(--text-muted)]">—</span>
                    )}
                    {activeLoan && balance > 0 && (
                      <button
                        type="button"
                        onClick={() => setQrTarget({ customer, loan: activeLoan })}
                        className="inline-flex items-center gap-1 rounded bg-[#D4AF6A]/25 px-1.5 py-0.5 text-[10px] font-black text-[#9A6B1E] hover:bg-[#D4AF6A]/40 dark:text-amber-300"
                      >
                        <QrCode className="h-2.5 w-2.5" />
                        UPI QR
                      </button>
                    )}
                    {waPhone && (
                      <a
                        href={`https://wa.me/${waPhone}`}
                        target="_blank"
                        rel="noreferrer"
                        aria-label="WhatsApp"
                        className="inline-flex h-5 w-5 items-center justify-center rounded-full border border-emerald-500/30 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                      >
                        <MessageCircle className="h-3 w-3" />
                      </a>
                    )}
                  </div>

                  {/* Balance + Weekly + Missing Doc Mini Icons */}
                  {activeLoan && (
                    <div className="flex flex-wrap items-center gap-1.5 text-xs">
                      <span className="tabular-nums font-black text-[#12294A] dark:text-slate-100">
                        {formatINR(balance)}
                      </span>
                      {balance > 0 && weeklyTarget > 0 && (
                        <span className="tabular-nums text-[11px] font-semibold text-[var(--text-muted)]">
                          ({Math.round(weeklyTarget)}/-)
                        </span>
                      )}
                      {(!customer.idDocSubmitted || !customer.photoSubmitted || (customer.chequeRequired && !customer.chequeSubmitted)) && (
                        <span className="inline-flex items-center gap-1">
                          {!customer.idDocSubmitted && (
                            <span className="rounded border border-red-300 bg-white px-1 text-[9px] font-bold text-red-600 dark:border-red-800 dark:bg-slate-900 dark:text-red-400">
                              No ID
                            </span>
                          )}
                          {!customer.photoSubmitted && (
                            <span className="rounded border border-slate-300 bg-white px-1 text-[9px] font-bold text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300">
                              No Photo
                            </span>
                          )}
                          {customer.chequeRequired && !customer.chequeSubmitted && (
                            <span className="rounded border border-amber-300 bg-white px-1 text-[9px] font-bold text-amber-700 dark:border-amber-800 dark:bg-slate-900 dark:text-amber-300">
                              Cheque
                            </span>
                          )}
                        </span>
                      )}
                    </div>
                  )}

                  {/* Compact Location Pill (Navy when saved, White/Outline to capture GPS) */}
                  <div className="pt-0.5">
                    {hasCoords ? (
                      <a
                        href={`https://www.google.com/maps/dir/?api=1&destination=${customer.latitude},${customer.longitude}`}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex max-w-full items-center gap-1 rounded-md bg-[#12294A] px-2 py-0.5 text-[10px] font-bold text-white hover:bg-[#1E3A63]"
                      >
                        <Navigation className="h-2.5 w-2.5 shrink-0 text-[#D4AF6A]" />
                        <span className="truncate">{customer.locationDesc || "Directions"}</span>
                      </a>
                    ) : isOwner ? (
                      <button
                        type="button"
                        disabled={updatingLocId === customer.id}
                        onClick={() => void saveQuickLocationForCustomer(customer)}
                        className="inline-flex max-w-full items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 py-0.5 text-[10px] font-bold text-[var(--text-muted)] hover:border-blue-400 hover:text-[var(--text)]"
                      >
                        <MapPin className="h-2.5 w-2.5 shrink-0" />
                        <span className="truncate">
                          {updatingLocId === customer.id
                            ? "Saving GPS…"
                            : customer.locationDesc || "Save GPS"}
                        </span>
                      </button>
                    ) : customer.locationDesc ? (
                      <span className="inline-flex max-w-full items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 py-0.5 text-[10px] font-bold text-[var(--text-muted)]">
                        <MapPin className="h-2.5 w-2.5 shrink-0" />
                        <span className="truncate">{customer.locationDesc}</span>
                      </span>
                    ) : null}
                  </div>
                </div>

                {/* Vertical Divider */}
                {isOwner && <div className={`my-0.5 w-px shrink-0 ${tone.divider}`} />}

                {/* Column 3: Compact Stacked Thumb Actions (Pay + DUE / Renew / Reopen) */}
                {isOwner && (
                  <div className="flex w-[68px] shrink-0 flex-col items-stretch justify-center gap-1.5 sm:w-[88px]">
                    {!customer.active ? (
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => handleCloseOrReopen(customer, true)}
                        className="min-h-[34px] rounded-full bg-emerald-600 px-2 py-1 text-[11px] font-black text-white hover:bg-emerald-700 disabled:opacity-50"
                      >
                        {t("reopen")}
                      </button>
                    ) : isPaidOff ? (
                      <>
                        <button
                          type="button"
                          onClick={() => router.push(`${customerHref(customer.id)}&renew=1`)}
                          className="min-h-[32px] rounded-full bg-[#1565C0] px-2 py-1 text-[11px] font-black text-white hover:bg-blue-700"
                        >
                          {t("renew")}
                        </button>
                        <button
                          type="button"
                          disabled={submitting}
                          onClick={() => handleCloseOrReopen(customer, false)}
                          className="min-h-[28px] rounded-full border border-[var(--border)] bg-[var(--surface)] px-2 py-0.5 text-[10px] font-bold text-[var(--text-muted)] hover:bg-[var(--surface-muted)]"
                        >
                          {t("close")}
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => openPaymentSheet(customer, activeLoan, "CASH", paidThisWeek)}
                          className="min-h-[32px] rounded-full bg-[#1E7A4C] px-2 py-1 text-xs font-black text-white shadow-xs hover:bg-emerald-700 active:scale-[0.98]"
                        >
                          Pay
                        </button>
                        <button
                          type="button"
                          disabled={submitting}
                          onClick={() => handleMarkDue(customer, activeLoan)}
                          className="min-h-[30px] rounded-full bg-[#B03A3A] px-2 py-1 text-[11px] font-black text-white hover:bg-red-700 disabled:opacity-50"
                        >
                          DUE
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>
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

export default function VillageCustomersPage() {
  return (
    <Suspense fallback={<div className="p-8 text-center text-sm text-[var(--text-muted)]">Loading…</div>}>
      <VillageCustomersContent />
    </Suspense>
  );
}

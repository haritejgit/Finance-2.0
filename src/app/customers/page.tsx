"use client";

import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  ArrowLeft,
  Banknote,
  CalendarClock,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  LocateFixed,
  MapPin,
  MessageCircle,
  Navigation,
  Pencil,
  Phone,
  Printer,
  QrCode,
  RefreshCw,
  Repeat,
  Share2,
  Smartphone,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { useApp } from "@/components/AppProviders";
import { ApiError, apiFetch, createIdempotencyKey, villageHref } from "@/lib/client/api";
import { openCustomerLedgerPrint } from "@/lib/client/printLedger";
import { Badge, Button, Card, Field, inputClass, Modal } from "@/components/ui";
import { PhoneVerifyPanel, type PhoneVerifyStatus } from "@/components/PhoneVerifyPanel";
import { UpiQrModal } from "@/components/UpiQrModal";
import {
  calculateLoanTotals,
  calculateProcessingFeeAndNet,
  calculateStandardProcessingFee,
  calculateWeeklyTarget,
  computePersonalCycleWeekNumber,
  formatBookNumber,
  formatINR,
  formatPersonalCycleLabel,
  formatShortDate,
  isDuePayment,
  isRealCollection,
  MS_PER_DAY,
  normalizeIndianPhoneForWhatsApp,
  parseStrictYmd,
  resolveCycleStartDay,
  startOfIstPersonalCycle,
  startOfLocalMondayWeek,
  toDateInputValue,
} from "@/lib/domain";
import type { CreditScoreResult, Customer, Loan, Payment, PaymentMode, Village } from "@/lib/domain/types";

interface CustomerProfilePayload {
  customer: Customer;
  village: Village | null;
  villages: Village[];
  loans: Loan[];
  selectedLoan: Loan | null;
  payments: Payment[];
  creditScore: CreditScoreResult;
}

function CustomerProfileContent() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathId =
    typeof window !== "undefined"
      ? window.location.pathname.split("/").filter(Boolean)[1] || ""
      : "";
  const customerId = searchParams.get("id") || (pathId ? decodeURIComponent(pathId) : "");
  const { workspace, t, refreshWorkspace, queuePendingPayment, toast } = useApp();

  const [data, setData] = useState<CustomerProfilePayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Pending renew guard (PRD §6.6 #8 & Acceptance Scenario 19)
  const pendingRenewCustomerRef = useRef<string | null>(
    searchParams.get("renew") === "1" ? customerId : null
  );
  const renewInFlightRef = useRef(false);

  // Triple-tap recommendation counter (within 900ms)
  const tapTimesRef = useRef<number[]>([]);
  const [recModalOpen, setRecModalOpen] = useState(false);
  const [recValue, setRecValue] = useState("");

  // Timeline tooltip + previous history toggle
  const [selectedTimelineWeek, setSelectedTimelineWeek] = useState<number | null>(null);
  const [showPrevHistory, setShowPrevHistory] = useState(false);

  // UPI QR + WhatsApp share menu
  const [qrOpen, setQrOpen] = useState(false);
  const [shareMenuOpen, setShareMenuOpen] = useState(false);

  // Pay Modal
  const [payOpen, setPayOpen] = useState(false);
  const [payMode, setPayMode] = useState<PaymentMode>("CASH");
  const [payAmount, setPayAmount] = useState("");
  const [payDate, setPayDate] = useState(() => toDateInputValue(Date.now()));
  const [payNotes, setPayNotes] = useState("");

  // Edit Payment Modal
  const [editingPayment, setEditingPayment] = useState<Payment | null>(null);
  const [editPayAmount, setEditPayAmount] = useState("");
  const [editPayDate, setEditPayDate] = useState("");
  const [editPayMode, setEditPayMode] = useState<PaymentMode>("CASH");
  const [editPayNotes, setEditPayNotes] = useState("");

  // Renew Modal
  const [renewOpen, setRenewOpen] = useState(false);
  const [renewPrincipal, setRenewPrincipal] = useState("");
  const [renewDate, setRenewDate] = useState(() => toDateInputValue(Date.now()));
  const [renewMode, setRenewMode] = useState<PaymentMode>("CASH");
  const [renewFeeOn, setRenewFeeOn] = useState(true);
  const [renewCheque, setRenewCheque] = useState(false);
  const [renewVerify, setRenewVerify] = useState<PhoneVerifyStatus>("pending");

  // Full Edit Customer + Location + Active Loan Modal
  const [editOpen, setEditOpen] = useState(false);
  const [editBookNo, setEditBookNo] = useState("");
  const [editName, setEditName] = useState("");
  const [editPhone, setEditPhone] = useState("");
  const [editAltPhone, setEditAltPhone] = useState("");
  const [editAadhaar, setEditAadhaar] = useState("");
  const [editCoName, setEditCoName] = useState("");
  const [editCoId, setEditCoId] = useState("");
  const [editLoc, setEditLoc] = useState("");
  const [editLat, setEditLat] = useState("");
  const [editLng, setEditLng] = useState("");
  const [editGpsStatus, setEditGpsStatus] = useState("");
  const [editIdDoc, setEditIdDoc] = useState(false);
  const [editPhotoDoc, setEditPhotoDoc] = useState(false);
  const [editChequeDoc, setEditChequeDoc] = useState(false);
  const [editPrincipal, setEditPrincipal] = useState("");
  const [editLoanDate, setEditLoanDate] = useState("");
  const [editLoanMode, setEditLoanMode] = useState<PaymentMode>("CASH");

  const [moveOpen, setMoveOpen] = useState(false);
  const [moveVillageId, setMoveVillageId] = useState("");

  const [submitting, setSubmitting] = useState(false);

  const loadCustomer = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const payload = await apiFetch<CustomerProfilePayload>(`/api/customers/${customerId}`);
      setData(payload);
      if (pendingRenewCustomerRef.current === customerId && payload.selectedLoan && payload.selectedLoan.status !== "RENEWED") {
        pendingRenewCustomerRef.current = null;
        setRenewPrincipal(
          String(payload.customer.customRecommendedAmount ?? payload.selectedLoan.principal)
        );
        setRenewDate(toDateInputValue(Date.now()));
        setRenewMode(payload.selectedLoan.disbursementMode || "CASH");
        setRenewFeeOn(true);
        setRenewCheque(payload.customer.chequeSubmitted);
        setRenewVerify("pending");
        setRenewOpen(true);
      }
    } catch (err) {
      setLoadError(
        err instanceof Error
          ? err.message
          : "Unable to verify the customer's current loan state. Check your connection and try again."
      );
      pendingRenewCustomerRef.current = null;
    } finally {
      setLoading(false);
    }
  }, [customerId]);

  useEffect(() => {
    if (searchParams.get("renew") === "1") {
      pendingRenewCustomerRef.current = customerId;
    } else {
      pendingRenewCustomerRef.current = null;
    }
    void loadCustomer();
  }, [customerId, loadCustomer, searchParams]);

  const timelineAndSplit = useMemo(() => {
    if (!data) return null;
    const { customer, selectedLoan, payments } = data;
    const now = Date.now();
    const weekStartMs = startOfLocalMondayWeek(now);

    const paidThisWeekAmount = payments
      .filter((p) => isRealCollection(p) && p.date >= weekStartMs)
      .reduce((s, p) => s + p.amount, 0);

    const regularPays = payments.filter((p) => isRealCollection(p) && p.amount > 0);
    const totalPaid = regularPays.reduce((s, p) => s + p.amount, 0);
    const avgPayment = regularPays.length > 0 ? totalPaid / regularPays.length : 0;
    const dueCount = payments.filter((p) => isDuePayment(p)).length;
    const lastPayDate = regularPays.length > 0 ? formatShortDate(Math.max(...regularPays.map((p) => p.date))) : "No payments yet";
    const dueRate = payments.length > 0 ? dueCount / payments.length : 0;
    const behavior =
      dueRate >= 0.3 ? "Delays frequently" : dueRate > 0 ? "Occasional delay" : "Clean repayment";

    const currentLoanPayments: Payment[] = [];
    const previousLoanPayments: Payment[] = [];
    for (const p of payments) {
      if (selectedLoan && p.loanId !== selectedLoan.id) {
        previousLoanPayments.push(p);
      } else {
        currentLoanPayments.push(p);
      }
    }

    // Weekly personal-cycle timeline
    const timeline: Array<{ index: number; date: number; status: "paid" | "overdue" | "upcoming"; amount: number }> = [];
    if (selectedLoan) {
      const cycleDay = resolveCycleStartDay(customer, selectedLoan);
      const firstPostGrace = startOfIstPersonalCycle(selectedLoan.startDate + 7 * MS_PER_DAY, cycleDay);
      const paidByWeek = new Map<number, number>();
      const dueWeeks = new Set<number>();

      for (const p of currentLoanPayments) {
        const { weekNumber } = computePersonalCycleWeekNumber(selectedLoan.startDate, p.date, cycleDay);
        const idx = weekNumber - 1;
        if (isDuePayment(p)) {
          dueWeeks.add(idx);
        } else if (isRealCollection(p)) {
          paidByWeek.set(idx, (paidByWeek.get(idx) ?? 0) + p.amount);
        }
      }

      const completed = Math.max(0, Math.floor((now - firstPostGrace) / (7 * MS_PER_DAY)));
      const maxPaidIdx = paidByWeek.size > 0 ? Math.max(...paidByWeek.keys()) : 0;
      const totalWeeks = Math.max(12, completed + 1, maxPaidIdx + 1);

      for (let i = 0; i < totalWeeks; i++) {
        const date = firstPostGrace + i * 7 * MS_PER_DAY;
        const amt = paidByWeek.get(i) ?? 0;
        const deadline = date + 7 * MS_PER_DAY;
        const status: "paid" | "overdue" | "upcoming" =
          amt > 0 ? "paid" : dueWeeks.has(i) || deadline < now ? "overdue" : "upcoming";
        timeline.push({ index: i, date, status, amount: amt });
      }
    }

    return {
      paidThisWeekAmount,
      totalPaid,
      avgPayment,
      dueCount,
      lastPayDate,
      behavior,
      currentLoanPayments,
      previousLoanPayments,
      timeline,
    };
  }, [data]);

  if (loading && !data) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center text-sm text-[var(--text-muted)]">
        {t("loading")}
      </div>
    );
  }

  if (loadError || !data || !timelineAndSplit) {
    return (
      <Card className="p-8 text-center">
        <p className="text-sm font-medium text-red-600 dark:text-red-400">
          {loadError || "Unable to verify the customer's current loan state. Check your connection and try again."}
        </p>
        <div className="mt-4 flex justify-center gap-3">
          <Button variant="secondary" size="sm" onClick={() => void loadCustomer()}>
            <RefreshCw className="h-4 w-4" />
            {t("refresh")}
          </Button>
          <Link href="/routes">
            <Button variant="ghost" size="sm">
              {t("back")}
            </Button>
          </Link>
        </div>
      </Card>
    );
  }

  const { customer, village, villages, selectedLoan, payments, creditScore } = data;
  const isOwner = workspace?.profile.role === "owner";
  const waPhone = normalizeIndianPhoneForWhatsApp(customer.phone);
  const feeInfo = selectedLoan ? calculateProcessingFeeAndNet(selectedLoan) : null;
  const weeklyTarget = selectedLoan ? calculateWeeklyTarget(selectedLoan.principal, selectedLoan.balance) : 0;

  // Smart recommendation based on credit score, overridden if customRecommendedAmount is set
  let smartRecommended = selectedLoan?.principal ?? 10000;
  let smartReason = "Standard baseline";
  if (creditScore.score >= 800) {
    smartRecommended = Math.round((smartRecommended * 1.5) / 1000) * 1000;
    smartReason = "Excellent repayment history";
  } else if (creditScore.score >= 700) {
    smartRecommended = Math.round((smartRecommended * 1.25) / 1000) * 1000;
    smartReason = "Good payment track record";
  } else if (creditScore.score >= 600) {
    smartReason = "Average payment history";
  } else {
    smartRecommended = Math.max(1000, Math.round((smartRecommended * 0.75) / 1000) * 1000);
    smartReason = "Needs payment improvement";
  }
  const recommendationDisplay = customer.customRecommendedAmount ?? smartRecommended;

  const repaymentPaid = selectedLoan ? Math.max(0, selectedLoan.totalPayable - selectedLoan.balance) : 0;
  const repaymentPercent =
    selectedLoan && selectedLoan.totalPayable > 0
      ? Math.min(100, (repaymentPaid / selectedLoan.totalPayable) * 100)
      : 0;

  function handleRecommendationTap() {
    if (!isOwner) return;
    const now = Date.now();
    const recent = tapTimesRef.current.filter((ts) => now - ts <= 900);
    recent.push(now);
    tapTimesRef.current = recent;
    if (recent.length >= 3) {
      tapTimesRef.current = [];
      setRecValue(customer.customRecommendedAmount ? String(customer.customRecommendedAmount) : String(recommendationDisplay));
      setRecModalOpen(true);
    }
  }

  async function saveRecommendation(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = recValue.trim();
    const nextVal = trimmed === "" ? null : Number(trimmed);
    if (nextVal !== null && (!Number.isSafeInteger(nextVal) || nextVal <= 0 || nextVal > 50_000_000)) {
      toast("Enter a positive whole number up to 50,000,000.", "error");
      return;
    }
    setSubmitting(true);
    try {
      await apiFetch(`/api/customers/${customer.id}`, {
        method: "PATCH",
        body: JSON.stringify({ customRecommendedAmount: nextVal }),
      });
      setRecModalOpen(false);
      await loadCustomer();
      await refreshWorkspace();
      toast("Recommended amount updated.", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Failed to save recommendation.", "error");
    } finally {
      setSubmitting(false);
    }
  }

  function openRenew() {
    if (loading) {
      pendingRenewCustomerRef.current = customer.id;
      toast("Renewal will open after loading completes…", "info");
      return;
    }
    if (!selectedLoan) {
      toast("No loan found to renew.", "error");
      return;
    }
    setRenewPrincipal(String(customer.customRecommendedAmount ?? selectedLoan.principal));
    setRenewDate(toDateInputValue(Date.now()));
    setRenewMode(selectedLoan.disbursementMode || "CASH");
    setRenewFeeOn(true);
    setRenewCheque(customer.chequeSubmitted);
    setRenewVerify("pending");
    setRenewOpen(true);
  }

  async function handleRenew(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedLoan || renewInFlightRef.current) return;
    const p = Number(renewPrincipal);
    if (!Number.isFinite(p) || p <= 0) {
      toast("Renewal amount must be a positive number.", "error");
      return;
    }
    const d = parseStrictYmd(renewDate);
    if (!d) {
      toast("Enter a valid renewal date.", "error");
      return;
    }

    renewInFlightRef.current = true;
    setSubmitting(true);
    try {
      await apiFetch("/api/loans/renew", {
        method: "POST",
        idempotencyKey: createIdempotencyKey("renew"),
        body: JSON.stringify({
          customerId: customer.id,
          loanId: selectedLoan.id,
          expectedRevision: customer.renewalRevision,
          newPrincipal: p,
          date: d.startMs + 10 * 3600 * 1000,
          mode: renewMode,
          processingFeeCharged: renewFeeOn,
          processingFeeAmount: renewFeeOn ? calculateStandardProcessingFee(p) : 0,
          chequeSubmitted: renewCheque,
        }),
      });
      setRenewOpen(false);
      await loadCustomer();
      await refreshWorkspace();
      toast("Loan renewed successfully.", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Renewal failed.", "error");
    } finally {
      setSubmitting(false);
      renewInFlightRef.current = false;
    }
  }

  async function handlePay(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedLoan || submitting) return;
    const d = parseStrictYmd(payDate);
    if (!d) return toast("Invalid date.", "error");
    const amt = Number(payAmount);
    if (!Number.isFinite(amt) || amt <= 0) return toast("Enter a valid positive amount.", "error");
    const paymentDateMs = d.startMs + 12 * 3600 * 1000;
    const notesText = payNotes.trim();
    const idemKey = createIdempotencyKey("pay");

    setSubmitting(true);
    try {
      await apiFetch("/api/payments", {
        method: "POST",
        idempotencyKey: idemKey,
        body: JSON.stringify({
          loanId: selectedLoan.id,
          customerId: customer.id,
          amount: amt,
          date: paymentDateMs,
          mode: payMode,
          notes: notesText,
        }),
      });
      setPayOpen(false);
      await loadCustomer();
      await refreshWorkspace();
      toast("Payment confirmed and recorded.", "success");
    } catch (err) {
      if (err instanceof ApiError && err.isNetworkError) {
        queuePendingPayment({
          idempotencyKey: idemKey,
          loanId: selectedLoan.id,
          customerId: customer.id,
          customerName: customer.name,
          amount: amt,
          date: paymentDateMs,
          mode: payMode,
          notes: notesText,
        });
        setPayOpen(false);
        toast("Connection weak/offline — payment queued locally for safe sync.", "info");
      } else {
        toast(err instanceof Error ? err.message : "Payment failed.", "error");
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function handleMarkDue() {
    if (!selectedLoan || submitting) return;
    setSubmitting(true);
    try {
      await apiFetch("/api/dues", {
        method: "POST",
        idempotencyKey: createIdempotencyKey("due"),
        body: JSON.stringify({ loanId: selectedLoan.id, customerId: customer.id, date: Date.now() }),
      });
      await loadCustomer();
      await refreshWorkspace();
      toast("Due marked.", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not mark due.", "error");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleEditPaymentSave(e: React.FormEvent) {
    e.preventDefault();
    if (!editingPayment) return;
    const d = parseStrictYmd(editPayDate);
    if (!d) return toast("Invalid date.", "error");
    setSubmitting(true);
    try {
      await apiFetch(`/api/payments/${editingPayment.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          amount: Number(editPayAmount),
          date: d.startMs + 12 * 3600 * 1000,
          mode: editPayMode,
          notes: editPayNotes.trim(),
        }),
      });
      setEditingPayment(null);
      await loadCustomer();
      await refreshWorkspace();
      toast("Payment updated.", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Failed to update payment.", "error");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDeletePayment(p: Payment) {
    const due = isDuePayment(p);
    if (!confirm(due ? "Delete this due mark? Balance will not change." : "Delete this payment? Loan balance will be restored.")) {
      return;
    }
    setSubmitting(true);
    try {
      await apiFetch(`/api/payments/${p.id}${due ? "?dueOnly=1" : ""}`, { method: "DELETE" });
      await loadCustomer();
      await refreshWorkspace();
      toast(due ? "Due mark deleted." : "Payment deleted.", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Delete failed.", "error");
    } finally {
      setSubmitting(false);
    }
  }

  function captureEditGps() {
    if (!("geolocation" in navigator)) {
      setEditGpsStatus("Geolocation is not supported in this browser.");
      return;
    }
    setEditGpsStatus("Capturing GPS…");
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setEditLat(pos.coords.latitude.toFixed(6));
        setEditLng(pos.coords.longitude.toFixed(6));
        setEditGpsStatus("Location captured — save changes to update.");
      },
      (err) => {
        setEditGpsStatus(err.code === err.PERMISSION_DENIED ? "Location permission denied." : "Location timed out. Try entering coordinates manually.");
      },
      { enableHighAccuracy: true, timeout: 8000 }
    );
  }

  async function handleEditCustomerSave(e: React.FormEvent) {
    e.preventDefault();
    const latTrim = editLat.trim();
    const lngTrim = editLng.trim();
    if ((latTrim === "") !== (lngTrim === "")) {
      toast("Enter both latitude and longitude, or leave both blank.", "error");
      return;
    }
    const parsedLat = latTrim ? Number(latTrim) : null;
    const parsedLng = lngTrim ? Number(lngTrim) : null;
    if (parsedLat !== null && (!Number.isFinite(parsedLat) || parsedLat < -90 || parsedLat > 90)) {
      toast("Latitude must be between -90 and 90.", "error");
      return;
    }
    if (parsedLng !== null && (!Number.isFinite(parsedLng) || parsedLng < -180 || parsedLng > 180)) {
      toast("Longitude must be between -180 and 180.", "error");
      return;
    }

    const parsedBook = editBookNo.trim() ? Number(editBookNo.trim()) : undefined;
    const parsedCoId = editCoId.trim() ? Number(editCoId.trim()) : null;

    setSubmitting(true);
    try {
      const payload: Record<string, unknown> = {
        numericalId: parsedBook,
        name: editName.trim(),
        phone: editPhone.trim(),
        altPhone: editAltPhone.trim(),
        aadhaar: editAadhaar.trim().length > 0 ? editAadhaar.trim() : undefined,
        coBorrowerName: editCoName.trim(),
        coBorrowerId: parsedCoId,
        locationDesc: editLoc.trim(),
        latitude: parsedLat,
        longitude: parsedLng,
        idDocSubmitted: editIdDoc,
        photoSubmitted: editPhotoDoc,
        chequeSubmitted: editChequeDoc,
      };
      if (selectedLoan && selectedLoan.status === "ACTIVE") {
        payload.loanId = selectedLoan.id;
        payload.principal = Number(editPrincipal);
        const d = parseStrictYmd(editLoanDate);
        if (d) payload.startDate = d.startMs + 10 * 3600 * 1000;
        payload.disbursementMode = editLoanMode;
      }
      await apiFetch(`/api/customers/${customer.id}`, {
        method: "PATCH",
        body: JSON.stringify(payload),
      });
      setEditOpen(false);
      await loadCustomer();
      await refreshWorkspace();
      toast("Customer updated.", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Update failed.", "error");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleMoveVillage(e: React.FormEvent) {
    e.preventDefault();
    if (!moveVillageId) return;
    setSubmitting(true);
    try {
      await apiFetch(`/api/customers/${customer.id}/move`, {
        method: "POST",
        body: JSON.stringify({ targetVillageId: moveVillageId }),
      });
      setMoveOpen(false);
      await loadCustomer();
      await refreshWorkspace();
      toast("Customer moved. Old book number reserved.", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Move failed.", "error");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleToggleActive() {
    setSubmitting(true);
    try {
      await apiFetch(`/api/customers/${customer.id}`, {
        method: "PATCH",
        body: JSON.stringify({ active: !customer.active }),
      });
      await loadCustomer();
      await refreshWorkspace();
      toast(customer.active ? "Customer closed." : "Customer reopened.", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Failed.", "error");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDeleteCustomer() {
    if (!confirm(`Permanently delete ${customer.name} and all their loans and payments?`)) return;
    setSubmitting(true);
    try {
      await apiFetch(`/api/customers/${customer.id}`, { method: "DELETE" });
      await refreshWorkspace();
      toast("Customer deleted.", "success");
      router.replace(village ? villageHref(village.id) : "/routes");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Delete failed.", "error");
    } finally {
      setSubmitting(false);
    }
  }

  function buildReceiptWhatsAppUrl(p: Payment) {
    if (!waPhone) return null;
    const msg =
      `*Karthikeya Finance - Payment Receipt*\n` +
      `Customer: ${customer.name} (${formatBookNumber(customer.numericalId, customer.id)})\n` +
      `Date: ${formatShortDate(p.date)}\n` +
      `Amount Paid: ${formatINR(p.amount)}\n` +
      `Mode: ${p.paymentMode === "PHONE" ? "PhonePe" : "Cash"}\n` +
      `Outstanding Balance: ${formatINR(selectedLoan?.balance ?? 0)}\n` +
      `Thank you!`;
    return `https://wa.me/${waPhone}?text=${encodeURIComponent(msg)}`;
  }

  const reminderMessage = `Hi ${customer.name}, this is a payment reminder. Please pay this week's amount ${formatINR(weeklyTarget)} at your earliest convenience. - Karthikeya Finance`;
  const statementMessage =
    `*Karthikeya Finance - Account Statement*\n` +
    `Customer: ${customer.name} (${formatBookNumber(customer.numericalId, customer.id)})\n` +
    `Principal: ${formatINR(selectedLoan?.principal ?? 0)}\n` +
    `Disbursed Cash: ${formatINR(feeInfo?.netDisbursement ?? 0)}\n` +
    `Total Paid: ${formatINR(timelineAndSplit.totalPaid)}\n` +
    `Outstanding Balance: ${formatINR(selectedLoan?.balance ?? 0)}\n` +
    `Credit Score: ${creditScore.score} (${creditScore.band})`;

  const renewPreviewNum = Number(renewPrincipal) || 0;
  const renewFeePreview = renewFeeOn ? calculateStandardProcessingFee(renewPreviewNum) : 0;
  const renewNetPreview = Math.max(0, renewPreviewNum - renewFeePreview);
  const renewNetToGive = renewNetPreview - (selectedLoan?.balance ?? 0);
  const renewTotalsPreview = calculateLoanTotals(renewPreviewNum);

  const scoreTone =
    creditScore.band === "excellent" || creditScore.band === "good"
      ? "positive"
      : creditScore.band === "fair"
        ? "warning"
        : "due";

  const docsComplete =
    customer.idDocSubmitted &&
    customer.photoSubmitted &&
    (!customer.chequeRequired || customer.chequeSubmitted);

  const initials =
    customer.name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase() ?? "")
      .join("") || "CU";

  const hasCoords = customer.latitude !== null && customer.longitude !== null;

  const renderPaymentRows = (rows: Payment[]) => (
    <div className="mt-3 space-y-2.5">
      {rows.map((p) => {
        const due = isDuePayment(p);
        const isClosure = p.paymentType === "RENEWAL_CLOSURE";
        const isPhone = p.type === "PHONE" || p.paymentMode === "PHONE";
        const label = due
          ? p.autoDue
            ? "Auto Due Marked"
            : "Due Marked"
          : isClosure
            ? "Loan Renewal Closure"
            : isPhone
              ? "PhonePe Payment"
              : "Cash Payment";
        const receiptUrl = !due ? buildReceiptWhatsAppUrl(p) : null;
        const iconStyle = due
          ? "bg-[#FEE2E2] text-[#B03A3A] dark:bg-red-950/60 dark:text-red-300"
          : isClosure
            ? "bg-[#FCF2E3] text-[#9A6B1E] dark:bg-amber-950/60 dark:text-amber-300"
            : "bg-[#E4F3EA] text-[#1E7A4C] dark:bg-emerald-950/60 dark:text-emerald-300";

        return (
          <div
            key={p.id}
            className="rounded-xl border border-[var(--border)] bg-[var(--bg)] p-3"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex min-w-0 items-start gap-2.5">
                <span className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${iconStyle}`}>
                  {due ? (
                    <X className="h-4 w-4" />
                  ) : isClosure ? (
                    <Repeat className="h-4 w-4" />
                  ) : isPhone ? (
                    <Smartphone className="h-4 w-4" />
                  ) : (
                    <Banknote className="h-4 w-4" />
                  )}
                </span>
                <div className="min-w-0">
                  <div className="text-sm font-bold">{label}</div>
                  <div className="text-xs text-[var(--text-muted)]">
                    {formatShortDate(p.date)} · Wk {p.weekNumber}
                    {p.notes && p.notes !== label ? ` · ${p.notes}` : ""}
                  </div>
                </div>
              </div>

              <div className="shrink-0 text-right">
                {due ? (
                  <span className="inline-block rounded-full bg-[#B03A3A] px-2.5 py-0.5 text-[10px] font-black text-white">
                    DUE
                  </span>
                ) : (
                  <span className="tabular-nums text-sm font-black text-[#1E7A4C] dark:text-emerald-400">
                    +{formatINR(p.amount)}
                  </span>
                )}
              </div>
            </div>

            {(isOwner || receiptUrl) && (
              <div className="no-print mt-2.5 flex flex-wrap items-center gap-1.5 border-t border-[var(--border)] pt-2">
                {isOwner && !due && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditingPayment(p);
                      setEditPayAmount(String(p.amount));
                      setEditPayDate(toDateInputValue(p.date));
                      setEditPayMode(isPhone ? "PHONE" : "CASH");
                      setEditPayNotes(p.notes);
                    }}
                    className="inline-flex min-h-[30px] items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-xs font-semibold hover:bg-[var(--surface-muted)]"
                  >
                    <Pencil className="h-3 w-3" />
                    Edit
                  </button>
                )}
                {isOwner && (
                  <button
                    type="button"
                    onClick={() => void handleDeletePayment(p)}
                    className="inline-flex min-h-[30px] items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-2.5 py-1 text-xs font-semibold text-red-700 hover:bg-red-100 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-300"
                  >
                    <Trash2 className="h-3 w-3" />
                    Delete
                  </button>
                )}
                {receiptUrl && (
                  <a
                    href={receiptUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex min-h-[30px] items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700 hover:bg-emerald-100 dark:border-emerald-900/50 dark:bg-emerald-950/40 dark:text-emerald-300"
                  >
                    <Share2 className="h-3 w-3" />
                    Share
                  </a>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );

  return (
    <div className="space-y-4">
      {/* Top Bar Navigation */}
      <div className="no-print flex items-center justify-between gap-2">
        <Link
          href={village ? villageHref(village.id) : "/routes"}
          className="inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-sm font-semibold hover:bg-[var(--surface-muted)]"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>{village?.name ?? t("back")}</span>
        </Link>

        <div className="flex items-center gap-2">
          <Badge tone={customer.active ? "positive" : "neutral"}>
            {customer.active ? "Active" : "Closed"}
          </Badge>
          <Button variant="secondary" size="sm" onClick={() => void loadCustomer()} aria-label="Refresh">
            <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
          </Button>
        </div>
      </div>

      {/* Reference Navy Hero Profile Card (#12294A) */}
      <div className="rounded-2xl bg-[#12294A] p-4 text-white shadow-sm sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-[#1E3A63] text-base font-black text-[#D4AF6A]">
              {initials}
            </div>
            <div className="min-w-0">
              <h1 className="truncate text-lg font-black tracking-tight text-white sm:text-xl">
                {customer.name}
              </h1>
              <p className="truncate text-xs font-semibold text-[#C4D2E2]">
                Book no. {formatBookNumber(customer.numericalId, customer.id)}
                {customer.coBorrowerName ? ` | C/O ${customer.coBorrowerName}` : ""}
                {customer.coBorrowerId !== null ? ` (#${customer.coBorrowerId})` : ""}
              </p>
            </div>
          </div>

          <span
            className={`shrink-0 rounded-full px-2.5 py-1 text-[11px] font-black ${
              docsComplete ? "bg-[#E4F3EA] text-[#1E7A4C]" : "bg-[#FCF2E3] text-[#9A6B1E]"
            }`}
          >
            {docsComplete ? "Docs complete" : "Docs pending"}
          </span>
        </div>

        <div className="mt-4 space-y-1.5 text-xs text-[#C4D2E2] sm:grid sm:grid-cols-2 sm:gap-2 sm:space-y-0">
          <div className="flex flex-wrap items-center gap-2">
            <Phone className="h-3.5 w-3.5 shrink-0 text-[#D4AF6A]" />
            <a href={`tel:${customer.phone}`} className="font-semibold text-white hover:underline">
              {customer.phone || "—"}
            </a>
            {customer.altPhone && (
              <a href={`tel:${customer.altPhone}`} className="text-[#9FB2C9] hover:underline">
                · Alt: {customer.altPhone}
              </a>
            )}
          </div>

          <div className="flex items-center gap-2 font-mono">
            <span className="text-[#D4AF6A]">ID</span>
            <span>{customer.aadhaar ? `Aadhaar ${customer.aadhaar}` : "Aadhaar not set"}</span>
          </div>

          {(customer.locationDesc || hasCoords) && (
            <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
              <MapPin className="h-3.5 w-3.5 shrink-0 text-[#D4AF6A]" />
              <span>{customer.locationDesc || "Saved GPS coordinates"}</span>
              {hasCoords && (
                <a
                  href={`https://www.google.com/maps/dir/?api=1&destination=${customer.latitude},${customer.longitude}`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 rounded-md bg-[#1E3A63] px-2 py-0.5 text-[11px] font-bold text-[#D4AF6A] hover:bg-[#274a7d]"
                >
                  <Navigation className="h-3 w-3" />
                  {t("directions")}
                </a>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Reference 2-Column Stats Row: CIBIL SCORE | CURRENT BALANCE */}
      <div className="grid grid-cols-2 gap-3">
        <Card className="p-3.5 sm:p-4">
          <div className="text-[10px] font-black uppercase tracking-wider text-[var(--text-muted)]">
            CIBIL Score
          </div>
          <div className="mt-1 flex flex-wrap items-baseline gap-2">
            <span className="tabular-nums text-2xl font-black sm:text-3xl">{creditScore.score}</span>
            <Badge tone={scoreTone}>{creditScore.band}</Badge>
          </div>
        </Card>

        <Card className="p-3.5 sm:p-4">
          <div className="text-[10px] font-black uppercase tracking-wider text-[var(--text-muted)]">
            Current Balance
          </div>
          <div className="tabular-nums mt-1 text-2xl font-black text-blue-600 dark:text-blue-400 sm:text-3xl">
            {formatINR(selectedLoan?.balance ?? 0)}
          </div>
        </Card>
      </div>

      {/* Repayment Progress + Disbursement Meta */}
      {selectedLoan && feeInfo && (
        <Card className="space-y-3 p-4">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="font-semibold text-[var(--text-muted)]">
              {formatINR(repaymentPaid)} paid of {formatINR(selectedLoan.totalPayable)}
            </span>
            <span className="tabular-nums font-black text-[#12294A] dark:text-[#D4AF6A]">
              {repaymentPercent.toFixed(0)}%
            </span>
          </div>
          <div className="h-2.5 overflow-hidden rounded-full bg-[var(--surface-muted)]">
            <div
              className="h-full rounded-full bg-[#D4AF6A] transition-all"
              style={{ width: `${repaymentPercent}%` }}
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--text-muted)]">
            <span className="inline-flex items-center gap-1.5 font-medium">
              {selectedLoan.disbursementMode === "PHONE" ? (
                <Smartphone className="h-3.5 w-3.5 text-violet-600" />
              ) : (
                <Banknote className="h-3.5 w-3.5 text-blue-600" />
              )}
              Disbursed via {selectedLoan.disbursementMode === "PHONE" ? "PhonePe" : "Cash"} · {formatINR(selectedLoan.principal)} (In hand: {formatINR(feeInfo.netDisbursement)})
            </span>
            <span>Taken {formatShortDate(selectedLoan.startDate)}</span>
          </div>
        </Card>
      )}

      {/* Payment Timeline (W1..Wn) */}
      {selectedLoan && timelineAndSplit.timeline.length > 0 && (
        <Card className="p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold">Payment Timeline</h2>
              <p className="text-xs text-[var(--text-muted)]">
                {timelineAndSplit.timeline.filter((w) => w.status === "paid").length} paid ·{" "}
                {timelineAndSplit.timeline.filter((w) => w.status === "overdue").length} due ·{" "}
                {timelineAndSplit.timeline.filter((w) => w.status === "upcoming").length} upcoming
              </p>
            </div>
            <div className="flex items-center gap-2.5 text-[11px] font-semibold text-[var(--text-muted)]">
              <span className="inline-flex items-center gap-1">
                <span className="h-2 w-2 rounded-full bg-[#1E7A4C]" /> Paid
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="h-2 w-2 rounded-full bg-[#B03A3A]" /> Due
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="h-2 w-2 rounded-full bg-[#9AA6B2]" /> Pending
              </span>
            </div>
          </div>

          <div className="no-scrollbar mt-3 flex gap-2 overflow-x-auto pb-1">
            {timelineAndSplit.timeline.map((week) => {
              const selected = selectedTimelineWeek === week.index;
              return (
                <button
                  key={week.index}
                  type="button"
                  onClick={() => setSelectedTimelineWeek(selected ? null : week.index)}
                  className={`flex shrink-0 flex-col items-center gap-1 rounded-xl border px-2.5 py-2 transition-colors ${
                    selected ? "border-blue-500 ring-2 ring-blue-500/20" : "border-[var(--border)]"
                  }`}
                >
                  <span
                    className={`flex h-7 w-7 items-center justify-center rounded-full ${
                      week.status === "paid"
                        ? "bg-[#E4F3EA] text-[#1E7A4C] dark:bg-emerald-950/60 dark:text-emerald-300"
                        : week.status === "overdue"
                          ? "bg-[#FEE2E2] text-[#B03A3A] dark:bg-red-950/60 dark:text-red-300"
                          : "bg-[var(--surface-muted)] text-[var(--text-muted)]"
                    }`}
                  >
                    {week.status === "paid" ? (
                      <Check className="h-3.5 w-3.5" />
                    ) : week.status === "overdue" ? (
                      <X className="h-3.5 w-3.5" />
                    ) : (
                      <Clock className="h-3.5 w-3.5" />
                    )}
                  </span>
                  <span className="text-[11px] font-bold">W{week.index + 1}</span>
                </button>
              );
            })}
          </div>

          {selectedTimelineWeek !== null && timelineAndSplit.timeline[selectedTimelineWeek] && (
            <div className="mt-3 flex items-center justify-between rounded-xl bg-[var(--surface-muted)] px-3.5 py-2 text-xs">
              <span>
                Week {selectedTimelineWeek + 1}:{" "}
                <strong>{formatPersonalCycleLabel(timelineAndSplit.timeline[selectedTimelineWeek].date)}</strong>
              </span>
              <strong className="tabular-nums">
                {formatINR(timelineAndSplit.timeline[selectedTimelineWeek].amount)}
              </strong>
            </div>
          )}
        </Card>
      )}

      {/* Primary Action Grid (Pay / Due / Renew / Close) */}
      {isOwner && selectedLoan && selectedLoan.status !== "RENEWED" && (
        <div className="no-print grid grid-cols-3 gap-2.5">
          {selectedLoan.status === "ACTIVE" && selectedLoan.balance > 0 ? (
            <button
              type="button"
              onClick={() => {
                setPayMode("CASH");
                setPayAmount(String(weeklyTarget));
                setPayDate(toDateInputValue(Date.now()));
                setPayNotes("");
                setPayOpen(true);
              }}
              className="flex min-h-[48px] items-center justify-center gap-1.5 rounded-xl bg-[#1E7A4C] px-3 py-2.5 text-sm font-black text-white shadow-xs hover:bg-emerald-700"
            >
              <Banknote className="h-4 w-4" />
              Pay
            </button>
          ) : (
            <button
              type="button"
              disabled={submitting}
              onClick={handleToggleActive}
              className="flex min-h-[48px] items-center justify-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-xs font-black hover:bg-[var(--surface-muted)]"
            >
              {customer.active ? "Close Acct" : t("reopen")}
            </button>
          )}

          <button
            type="button"
            disabled={submitting || selectedLoan.balance <= 0}
            onClick={handleMarkDue}
            className="flex min-h-[48px] items-center justify-center gap-1.5 rounded-xl border border-red-200 bg-[#FEE2E2] px-3 py-2.5 text-sm font-black text-[#B03A3A] hover:bg-red-200/70 disabled:opacity-45 dark:border-red-900/50 dark:bg-red-950/50 dark:text-red-300"
          >
            <CalendarClock className="h-4 w-4" />
            Due
          </button>

          <button
            type="button"
            onClick={openRenew}
            className="flex min-h-[48px] items-center justify-center gap-1.5 rounded-xl border border-amber-300 bg-[#FCF2E3] px-3 py-2.5 text-sm font-black text-[#9A6B1E] hover:bg-amber-100 dark:border-amber-800/50 dark:bg-amber-950/40 dark:text-amber-300"
          >
            <Repeat className="h-4 w-4" />
            Renew
          </button>
        </div>
      )}

      {/* Compact Icon Toolbar (Edit, UPI QR, WhatsApp, Ledger, Map, Move, Delete) */}
      <Card className="no-print p-2">
        <div className="no-scrollbar flex items-center justify-around gap-1 overflow-x-auto">
          {isOwner && (
            <button
              type="button"
              onClick={() => {
                setEditBookNo(customer.numericalId ? String(customer.numericalId) : "");
                setEditName(customer.name);
                setEditPhone(customer.phone);
                setEditAltPhone(customer.altPhone);
                setEditAadhaar("");
                setEditCoName(customer.coBorrowerName);
                setEditCoId(customer.coBorrowerId !== null ? String(customer.coBorrowerId) : "");
                setEditLoc(customer.locationDesc);
                setEditLat(customer.latitude !== null ? String(customer.latitude) : "");
                setEditLng(customer.longitude !== null ? String(customer.longitude) : "");
                setEditGpsStatus("");
                setEditIdDoc(customer.idDocSubmitted);
                setEditPhotoDoc(customer.photoSubmitted);
                setEditChequeDoc(customer.chequeSubmitted);
                setEditPrincipal(selectedLoan ? String(selectedLoan.principal) : "");
                setEditLoanDate(selectedLoan ? toDateInputValue(selectedLoan.startDate) : "");
                setEditLoanMode(selectedLoan?.disbursementMode ?? "CASH");
                setEditOpen(true);
              }}
              className="flex min-h-[48px] min-w-[54px] flex-col items-center justify-center gap-1 rounded-xl px-2 py-1.5 text-[11px] font-bold hover:bg-[var(--surface-muted)]"
            >
              <Pencil className="h-4.5 w-4.5 text-blue-600 dark:text-blue-400" />
              <span>Edit</span>
            </button>
          )}
          {selectedLoan && selectedLoan.balance > 0 && (
            <button
              type="button"
              onClick={() => setQrOpen(true)}
              className="flex min-h-[48px] min-w-[54px] flex-col items-center justify-center gap-1 rounded-xl px-2 py-1.5 text-[11px] font-bold hover:bg-[var(--surface-muted)]"
            >
              <QrCode className="h-4.5 w-4.5 text-[#1E7A4C] dark:text-emerald-400" />
              <span>UPI QR</span>
            </button>
          )}
          {waPhone && (
            <button
              type="button"
              onClick={() => setShareMenuOpen(true)}
              className="flex min-h-[48px] min-w-[54px] flex-col items-center justify-center gap-1 rounded-xl px-2 py-1.5 text-[11px] font-bold hover:bg-[var(--surface-muted)]"
            >
              <MessageCircle className="h-4.5 w-4.5 text-emerald-600" />
              <span>WhatsApp</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              if (!openCustomerLedgerPrint(customer, selectedLoan, payments)) {
                window.print();
              }
            }}
            className="flex min-h-[48px] min-w-[54px] flex-col items-center justify-center gap-1 rounded-xl px-2 py-1.5 text-[11px] font-bold hover:bg-[var(--surface-muted)]"
          >
            <Printer className="h-4.5 w-4.5 text-blue-600 dark:text-blue-400" />
            <span>Ledger</span>
          </button>
          <a
            href={
              hasCoords
                ? `https://www.google.com/maps/dir/?api=1&destination=${customer.latitude},${customer.longitude}`
                : undefined
            }
            target="_blank"
            rel="noreferrer"
            aria-disabled={!hasCoords}
            className={`flex min-h-[48px] min-w-[54px] flex-col items-center justify-center gap-1 rounded-xl px-2 py-1.5 text-[11px] font-bold ${
              hasCoords ? "hover:bg-[var(--surface-muted)]" : "pointer-events-none opacity-40"
            }`}
          >
            <Navigation className="h-4.5 w-4.5 text-teal-600 dark:text-teal-400" />
            <span>Map</span>
          </a>
          {isOwner && (
            <>
              <button
                type="button"
                onClick={() => {
                  const other = villages.find((v) => v.id !== customer.villageId);
                  setMoveVillageId(other?.id ?? "");
                  setMoveOpen(true);
                }}
                className="flex min-h-[48px] min-w-[54px] flex-col items-center justify-center gap-1 rounded-xl px-2 py-1.5 text-[11px] font-bold hover:bg-[var(--surface-muted)]"
              >
                <MapPin className="h-4.5 w-4.5 text-amber-600" />
                <span>Move</span>
              </button>
              <button
                type="button"
                onClick={handleDeleteCustomer}
                className="flex min-h-[48px] min-w-[54px] flex-col items-center justify-center gap-1 rounded-xl px-2 py-1.5 text-[11px] font-bold text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/30"
              >
                <Trash2 className="h-4.5 w-4.5" />
                <span>Delete</span>
              </button>
            </>
          )}
        </div>
      </Card>

      {/* Customer Analytics Summary */}
      <Card className="p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-bold">Customer Analytics</h2>
          <Badge tone={timelineAndSplit.dueCount === 0 ? "positive" : "warning"}>{timelineAndSplit.behavior}</Badge>
        </div>
        <p className="mt-1 text-xs text-[var(--text-muted)]">{creditScore.summary}</p>
        <div className="mt-3 grid grid-cols-2 gap-2.5 text-sm sm:grid-cols-4">
          <div className="rounded-xl bg-[var(--surface-muted)]/60 p-3 text-center">
            <div className="tabular-nums font-black">{formatINR(timelineAndSplit.totalPaid)}</div>
            <div className="text-[11px] text-[var(--text-muted)]">Total paid</div>
          </div>
          <div className="rounded-xl bg-[var(--surface-muted)]/60 p-3 text-center">
            <div className="tabular-nums font-black">{formatINR(Math.round(timelineAndSplit.avgPayment))}</div>
            <div className="text-[11px] text-[var(--text-muted)]">Avg payment</div>
          </div>
          <div className="rounded-xl bg-[var(--surface-muted)]/60 p-3 text-center">
            <div className="tabular-nums font-black text-red-600 dark:text-red-400">{timelineAndSplit.dueCount}</div>
            <div className="text-[11px] text-[var(--text-muted)]">Due marks</div>
          </div>
          <div className="rounded-xl bg-[var(--surface-muted)]/60 p-3 text-center">
            <div className="font-black">{timelineAndSplit.lastPayDate}</div>
            <div className="text-[11px] text-[var(--text-muted)]">Last paid</div>
          </div>
        </div>
      </Card>

      {/* Smart Loan Recommendation (Triple-tap owner override) */}
      {selectedLoan && (
        <div
          onClick={handleRecommendationTap}
          className="no-print cursor-pointer select-none rounded-2xl border border-emerald-200/80 bg-[#E4F3EA]/70 p-4 dark:border-emerald-900/50 dark:bg-emerald-950/25"
          title={t("tapTip")}
        >
          <div className="flex items-center gap-1.5 text-xs font-bold text-[#1E7A4C] dark:text-emerald-300">
            <Sparkles className="h-4 w-4" />
            <span>Smart Loan Recommendation</span>
            <span className="ml-auto text-[10px] font-medium text-[var(--text-muted)]">{t("tapTip")}</span>
          </div>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-[11px] text-[var(--text-muted)]">Next Loan Eligible For</div>
              <div className="tabular-nums text-2xl font-black text-[#12294A] dark:text-white">
                {formatINR(recommendationDisplay)}
              </div>
            </div>
            <Badge tone={creditScore.score >= 700 ? "positive" : "warning"}>
              {customer.customRecommendedAmount ? "Custom owner amount" : smartReason}
            </Badge>
          </div>
        </div>
      )}

      {/* Transaction History */}
      <Card className="p-4 sm:p-5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-base font-bold">Transaction History</h2>
          <span className="text-xs text-[var(--text-muted)]">
            {timelineAndSplit.currentLoanPayments.length} current
          </span>
        </div>
        {timelineAndSplit.currentLoanPayments.length === 0 ? (
          <p className="py-6 text-center text-sm text-[var(--text-muted)]">{t("nothingRecorded")}</p>
        ) : (
          renderPaymentRows(timelineAndSplit.currentLoanPayments)
        )}

        {timelineAndSplit.previousLoanPayments.length > 0 && (
          <div className="no-print mt-4 border-t border-[var(--border)] pt-3">
            <button
              type="button"
              onClick={() => setShowPrevHistory((v) => !v)}
              className="flex w-full items-center justify-between rounded-xl bg-[var(--surface-muted)] px-3.5 py-2.5 text-xs font-bold"
            >
              <span>Previous loan history ({timelineAndSplit.previousLoanPayments.length} entries)</span>
              {showPrevHistory ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
            </button>
            {showPrevHistory && renderPaymentRows(timelineAndSplit.previousLoanPayments)}
          </div>
        )}
      </Card>

      {/* UPI QR Modal */}
      <UpiQrModal
        target={qrOpen && selectedLoan ? { customer, loan: selectedLoan } : null}
        initialAmount={String(weeklyTarget)}
        onClose={() => setQrOpen(false)}
      />

      {/* WhatsApp Share Options Modal */}
      <Modal open={shareMenuOpen} onClose={() => setShareMenuOpen(false)} title="WhatsApp Share">
        <div className="space-y-3">
          {waPhone && (
            <>
              <a
                href={`https://wa.me/${waPhone}?text=${encodeURIComponent(reminderMessage)}`}
                target="_blank"
                rel="noreferrer"
                className="flex min-h-[44px] items-center justify-between rounded-xl border border-[var(--border)] px-4 py-3 text-sm font-medium hover:bg-[var(--surface-muted)]"
              >
                <span>Send payment reminder ({formatINR(weeklyTarget)})</span>
                <MessageCircle className="h-4 w-4 text-emerald-600" />
              </a>
              <a
                href={`https://wa.me/${waPhone}?text=${encodeURIComponent(statementMessage)}`}
                target="_blank"
                rel="noreferrer"
                className="flex min-h-[44px] items-center justify-between rounded-xl border border-[var(--border)] px-4 py-3 text-sm font-medium hover:bg-[var(--surface-muted)]"
              >
                <span>Send passbook statement</span>
                <Share2 className="h-4 w-4 text-blue-600" />
              </a>
            </>
          )}
        </div>
      </Modal>

      {/* Pay Modal */}
      <Modal open={payOpen} onClose={() => setPayOpen(false)} title={t("recordPayment")}>
        <form onSubmit={handlePay} className="space-y-4">
          {timelineAndSplit.paidThisWeekAmount > 0 && (
            <div className="rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs font-medium text-amber-900 dark:border-amber-800/50 dark:bg-amber-950/40 dark:text-amber-200">
              Already paid {formatINR(timelineAndSplit.paidThisWeekAmount)} this week. Confirming records an additional payment.
            </div>
          )}
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setPayMode("CASH")}
              className={`min-h-[44px] rounded-xl py-2.5 text-sm font-semibold ${payMode === "CASH" ? "bg-blue-600 text-white" : "border border-[var(--border)]"}`}
            >
              {t("cash")}
            </button>
            <button
              type="button"
              onClick={() => setPayMode("PHONE")}
              className={`min-h-[44px] rounded-xl py-2.5 text-sm font-semibold ${payMode === "PHONE" ? "bg-violet-600 text-white" : "border border-[var(--border)]"}`}
            >
              {t("phonepe")}
            </button>
          </div>
          <Field label={t("paymentAmount")}>
            <input type="number" required min={1} step="any" value={payAmount} onChange={(e) => setPayAmount(e.target.value)} className={inputClass} />
          </Field>
          <Field label={t("paymentDate")}>
            <input type="date" required value={payDate} onChange={(e) => setPayDate(e.target.value)} className={inputClass} />
          </Field>
          <Field label={t("notes")}>
            <input type="text" maxLength={500} value={payNotes} onChange={(e) => setPayNotes(e.target.value)} className={inputClass} />
          </Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setPayOpen(false)}>{t("cancel")}</Button>
            <Button type="submit" variant={payMode === "PHONE" ? "phonepe" : "cash"} disabled={submitting}>{t("save")}</Button>
          </div>
        </form>
      </Modal>

      {/* Edit Payment Modal */}
      <Modal open={!!editingPayment} onClose={() => setEditingPayment(null)} title="Edit payment">
        <form onSubmit={handleEditPaymentSave} className="space-y-4">
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setEditPayMode("CASH")}
              className={`min-h-[44px] rounded-xl py-2.5 text-sm font-semibold ${editPayMode === "CASH" ? "bg-blue-600 text-white" : "border border-[var(--border)]"}`}
            >
              {t("cash")}
            </button>
            <button
              type="button"
              onClick={() => setEditPayMode("PHONE")}
              className={`min-h-[44px] rounded-xl py-2.5 text-sm font-semibold ${editPayMode === "PHONE" ? "bg-violet-600 text-white" : "border border-[var(--border)]"}`}
            >
              {t("phonepe")}
            </button>
          </div>
          <Field label={t("paymentAmount")}>
            <input type="number" required min={1} step="any" value={editPayAmount} onChange={(e) => setEditPayAmount(e.target.value)} className={inputClass} />
          </Field>
          <Field label={t("paymentDate")}>
            <input type="date" required value={editPayDate} onChange={(e) => setEditPayDate(e.target.value)} className={inputClass} />
          </Field>
          <Field label={t("notes")}>
            <input type="text" maxLength={500} value={editPayNotes} onChange={(e) => setEditPayNotes(e.target.value)} className={inputClass} />
          </Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setEditingPayment(null)}>{t("cancel")}</Button>
            <Button type="submit" variant="cash" disabled={submitting}>{t("save")}</Button>
          </div>
        </form>
      </Modal>

      {/* Renew Modal */}
      <Modal open={renewOpen} onClose={() => setRenewOpen(false)} title={t("renewalConfirmTitle")} maxWidth="max-w-xl">
        <form onSubmit={handleRenew} className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label={t("newPrincipal")}>
              <input type="number" required min={1} step="any" value={renewPrincipal} onChange={(e) => setRenewPrincipal(e.target.value)} className={inputClass} />
            </Field>
            <Field label={t("startDate")}>
              <input type="date" required value={renewDate} onChange={(e) => setRenewDate(e.target.value)} className={inputClass} />
            </Field>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setRenewMode("CASH")}
              className={`min-h-[44px] rounded-xl py-2.5 text-sm font-semibold ${renewMode === "CASH" ? "bg-blue-600 text-white" : "border border-[var(--border)]"}`}
            >
              {t("cash")}
            </button>
            <button
              type="button"
              onClick={() => setRenewMode("PHONE")}
              className={`min-h-[44px] rounded-xl py-2.5 text-sm font-semibold ${renewMode === "PHONE" ? "bg-violet-600 text-white" : "border border-[var(--border)]"}`}
            >
              {t("phonepe")}
            </button>
          </div>

          <div className="flex flex-wrap gap-4 text-sm">
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={renewFeeOn} onChange={(e) => setRenewFeeOn(e.target.checked)} className="h-4 w-4" />
              {t("chargeFee")}
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={renewCheque} onChange={(e) => setRenewCheque(e.target.checked)} className="h-4 w-4" />
              {t("cheque")} submitted
            </label>
          </div>

          {/* PRD §6.6 + Reference App Net-to-Give breakdown */}
          <div className="space-y-2 rounded-xl bg-[var(--surface-muted)] p-3.5 text-sm">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div>
                <div className="text-xs text-[var(--text-muted)]">{t("newPrincipal")}</div>
                <div className="tabular-nums font-bold">{formatINR(renewPreviewNum)}</div>
              </div>
              <div>
                <div className="text-xs text-[var(--text-muted)]">Fee ({renewFeeOn ? "On" : "Off"})</div>
                <div className="tabular-nums font-semibold">{formatINR(renewFeePreview)}</div>
              </div>
              <div>
                <div className="text-xs text-[var(--text-muted)]">{t("cashToHand")}</div>
                <div className="tabular-nums font-bold text-blue-600 dark:text-blue-400">{formatINR(renewNetPreview)}</div>
              </div>
              <div>
                <div className="text-xs text-[var(--text-muted)]">{t("oldBalanceCleared")}</div>
                <div className="tabular-nums font-bold text-red-600 dark:text-red-400">
                  {formatINR(selectedLoan?.balance ?? 0)}
                </div>
              </div>
            </div>
            <div className="flex items-center justify-between border-t border-[var(--border)] pt-2 font-bold">
              <span>{renewNetToGive >= 0 ? "Net cash to give customer" : "Net cash to collect from customer"}</span>
              <span className={`tabular-nums ${renewNetToGive >= 0 ? "text-emerald-600 dark:text-emerald-400" : "text-red-600 dark:text-red-400"}`}>
                {formatINR(Math.abs(renewNetToGive))}
              </span>
            </div>
          </div>

          {renewPreviewNum > 0 && (
            <p className="text-xs text-[var(--text-muted)]">
              New total payable: <strong>{formatINR(renewTotalsPreview.totalPayable)}</strong> (revision {customer.renewalRevision} → {customer.renewalRevision + 1})
            </p>
          )}

          <PhoneVerifyPanel
            phone={customer.phone}
            amount={renewPreviewNum}
            kind="renewal"
            status={renewVerify}
            onStatusChange={setRenewVerify}
          />

          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setRenewOpen(false)}>{t("cancel")}</Button>
            <Button type="submit" variant={renewMode === "PHONE" ? "phonepe" : "cash"} disabled={submitting}>
              {submitting ? t("loading") : t("confirm")}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Triple-tap custom recommendation modal */}
      <Modal open={recModalOpen} onClose={() => setRecModalOpen(false)} title={t("customRecommendation")}>
        <form onSubmit={saveRecommendation} className="space-y-4">
          <Field label="Whole rupee amount (≤ 50,000,000)" hint="Leave blank to clear custom value.">
            <input type="number" min={1} max={50000000} step={1} value={recValue} onChange={(e) => setRecValue(e.target.value)} className={inputClass} />
          </Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setRecModalOpen(false)}>{t("cancel")}</Button>
            <Button type="submit" variant="cash" disabled={submitting}>{t("save")}</Button>
          </div>
        </form>
      </Modal>

      {/* Full Edit Customer, Location & Active Loan Modal */}
      <Modal open={editOpen} onClose={() => setEditOpen(false)} title={t("editCustomer")} maxWidth="max-w-xl">
        <form onSubmit={handleEditCustomerSave} className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label={t("bookNumber")}>
              <input type="number" min={1} step={1} required value={editBookNo} onChange={(e) => setEditBookNo(e.target.value)} className={inputClass} />
            </Field>
            <Field label={t("customerName")}>
              <input type="text" required value={editName} onChange={(e) => setEditName(e.target.value)} className={inputClass} />
            </Field>
            <Field label={t("phone")}>
              <input type="tel" required value={editPhone} onChange={(e) => setEditPhone(e.target.value)} className={inputClass} />
            </Field>
            <Field label={t("altPhone")}>
              <input type="tel" value={editAltPhone} onChange={(e) => setEditAltPhone(e.target.value)} className={inputClass} />
            </Field>
            <Field label={t("aadhaar")} hint="Stored masked; enter 12 digits only to replace">
              <input
                type="text"
                maxLength={12}
                inputMode="numeric"
                value={editAadhaar}
                placeholder={customer.aadhaar ? `${customer.aadhaar} (unchanged)` : "12 digits (optional)"}
                onChange={(e) => setEditAadhaar(e.target.value)}
                className={inputClass}
              />
            </Field>
            <Field label={t("locationDesc")}>
              <input type="text" value={editLoc} onChange={(e) => setEditLoc(e.target.value)} className={inputClass} />
            </Field>
            <Field label={t("coBorrowerName")}>
              <input type="text" value={editCoName} onChange={(e) => setEditCoName(e.target.value)} className={inputClass} />
            </Field>
            <Field label={t("coBorrowerId")}>
              <input type="number" min={0} value={editCoId} onChange={(e) => setEditCoId(e.target.value)} className={inputClass} />
            </Field>
          </div>

          {/* Coordinates + Capture GPS */}
          <div className="space-y-2 rounded-xl border border-[var(--border)] p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold uppercase text-[var(--text-muted)]">GPS Coordinates</span>
              <Button type="button" variant="secondary" size="sm" onClick={captureEditGps}>
                <LocateFixed className="h-3.5 w-3.5" />
                Capture current GPS
              </Button>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Latitude">
                <input type="text" value={editLat} onChange={(e) => setEditLat(e.target.value)} placeholder="-90..90" className={inputClass} />
              </Field>
              <Field label="Longitude">
                <input type="text" value={editLng} onChange={(e) => setEditLng(e.target.value)} placeholder="-180..180" className={inputClass} />
              </Field>
            </div>
            {editGpsStatus && <p className="text-xs text-[var(--text-muted)]">{editGpsStatus}</p>}
          </div>

          <div className="flex flex-wrap gap-4 text-sm">
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={editIdDoc} onChange={(e) => setEditIdDoc(e.target.checked)} className="h-4 w-4" />
              {t("idDoc")}
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={editPhotoDoc} onChange={(e) => setEditPhotoDoc(e.target.checked)} className="h-4 w-4" />
              {t("passportPhoto")}
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={editChequeDoc} onChange={(e) => setEditChequeDoc(e.target.checked)} className="h-4 w-4" />
              {t("cheque")}
            </label>
          </div>

          {selectedLoan && selectedLoan.status === "ACTIVE" && (
            <div className="space-y-3 border-t border-[var(--border)] pt-3">
              <div className="text-xs font-semibold uppercase text-[var(--text-muted)]">{t("editLoan")}</div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <Field label={t("principal")}>
                  <input type="number" required min={1} step="any" value={editPrincipal} onChange={(e) => setEditPrincipal(e.target.value)} className={inputClass} />
                </Field>
                <Field label={t("startDate")}>
                  <input type="date" value={editLoanDate} onChange={(e) => setEditLoanDate(e.target.value)} className={inputClass} />
                </Field>
                <Field label={t("disbursementMode")}>
                  <select value={editLoanMode} onChange={(e) => setEditLoanMode(e.target.value as PaymentMode)} className={inputClass}>
                    <option value="CASH">{t("cash")}</option>
                    <option value="PHONE">{t("phonepe")}</option>
                  </select>
                </Field>
              </div>
            </div>
          )}

          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setEditOpen(false)}>{t("cancel")}</Button>
            <Button type="submit" variant="cash" disabled={submitting}>{t("save")}</Button>
          </div>
        </form>
      </Modal>

      {/* Move Village Modal */}
      <Modal open={moveOpen} onClose={() => setMoveOpen(false)} title="Move customer to village">
        <form onSubmit={handleMoveVillage} className="space-y-4">
          <p className="text-xs text-[var(--text-muted)]">
            A new book number will be assigned in the destination village. The old number ({formatBookNumber(customer.numericalId)}) will be permanently reserved with a tombstone.
          </p>
          <Field label="Destination village">
            <select required value={moveVillageId} onChange={(e) => setMoveVillageId(e.target.value)} className={inputClass}>
              {villages
                .filter((v) => v.id !== customer.villageId)
                .map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name} ({v.dayOfWeek} · {v.shift})
                  </option>
                ))}
            </select>
          </Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setMoveOpen(false)}>{t("cancel")}</Button>
            <Button type="submit" variant="cash" disabled={submitting || !moveVillageId}>{t("move")}</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

export default function CustomerProfilePage() {
  return (
    <Suspense fallback={<div className="p-8 text-center text-sm text-[var(--text-muted)]">Loading…</div>}>
      <CustomerProfileContent />
    </Suspense>
  );
}

"use client";

/**
 * AeroPark Direct — Admin command center.
 * Palette: #0B1120 / #0F1523 / #131A2B with a blue accent.
 */

import { logger } from "@/app/lib/logger";
import { useEffect, useState, useMemo, Suspense, type ReactNode } from "react";
import { supabase } from "@/app/lib/supabase";
import { recordAdminAction } from "@/app/lib/audit-client";
import {
  MESSAGE_TEMPLATES, renderTemplate, smsInfo, toWhatsAppNumber,
  type TemplateId,
} from "@/app/lib/messageTemplates";
import { detectAirport, operatesAt, assignableTo, operatorLabel, instructionsFor, AIRPORT_NAME } from "@/app/lib/airport";
import { sanitizeHtml } from "@/app/lib/sanitizeHtml";
import { useRouter, useSearchParams } from "next/navigation";
import { AdminSidebar, AdminMobileNav } from "@/components/admin/AdminNav";

import {
  Trash2, Phone, Car, Plane, MessageCircle, Search,
  TrendingUp, MapPin, Loader2, Filter, Plus, Building2, X,
  Save, Clock, CheckCircle2, AlertCircle, PlaneLanding, PlaneTakeoff, XCircle, ChevronDown,
  Download, Briefcase, Receipt, Star, Database, Smartphone, Wallet, Settings2,
  Tags, Zap, Link2, Copy, Mail, Send, RefreshCw,
  Megaphone,
} from "lucide-react";

function DashboardContent() {
  // --- 1. CORE APPLICATION STATE ---
  const [bookings, setBookings] = useState<any[]>([]);
  const [companies, setCompanies] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  
  // --- 2. SEARCH & FILTER STATE ---
  // ?search=REF (e.g. "Open booking" on the Messages page) pre-fills the search.
  const searchParams = useSearchParams();
  const [searchTerm, setSearchTerm] = useState(() => searchParams.get("search") || "");
  const [airportFilter, setAirportFilter] = useState("ALL");
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [timeFilter, setTimeFilter] = useState("ALL"); 
  const [companyFilter, setCompanyFilter] = useState("ALL"); 
  const [serviceFilter, setServiceFilter] = useState("ALL");
  
  const router = useRouter();

  // --- 3. MODAL STATE ---
  const [editingBooking, setEditingBooking] = useState<any>(null);
  const [showManualModal, setShowManualModal] = useState(false);

  // --- 3a. DOSSIER + SORT STATE (new design) ---
  const [viewBooking, setViewBooking] = useState<any>(null); // booking shown in the dossier modal
  const [sortKey, setSortKey] = useState<string>("NEWEST"); // NEW FEATURE 1: sortable grid
  const [assignSel, setAssignSel] = useState<Record<string, string>>({}); // per-booking provider pick for manual transfer

  const defaultNewBooking = {
    full_name: "",
    email: "",
    phone_number: "",
    license_plate: "",
    car_make: "",
    car_color: "",
    flight_number: "",
    dropoff_date: "",
    dropoff_time: "",
    pickup_date: "",
    pickup_time: "",
    total_price: 0,
    status: "confirmed",
    airport: "Luton Airport (LTN)",
    terminal: "Main Terminal",
    company_id: "ALL",
    service_type: "Meet & Greet",
    fast_track_count: 0,
    attendant_commission: 0,
    commission_percentage: 30,
  };
  
  const [newBooking, setNewBooking] = useState<any>(defaultNewBooking);

  // --- 3a-bis. PAYMENT LINK GENERATOR STATE ---
  const defaultPayLink = {
    full_name: "", email: "", phone_number: "", license_plate: "",
    car_make: "", car_color: "", flight_number: "",
    dropoff_date: "", dropoff_time: "10:00", pickup_date: "", pickup_time: "10:00",
    total_price: "", airport: "Luton Airport (LTN)", terminal: "Main Terminal",
    company_id: "ALL", service_type: "Meet & Greet", fast_track_count: 0,
    attendant_commission: 0,
    commission_percentage: 30,
  };
  const [showPayLinkModal, setShowPayLinkModal] = useState(false);
  const [payLink, setPayLink] = useState<any>(defaultPayLink);
  const [payLinkSendEmail, setPayLinkSendEmail] = useState(true);
  const [isGeneratingLink, setIsGeneratingLink] = useState(false);
  const [payLinkResult, setPayLinkResult] = useState<{ url: string; ref: string; emailSent: boolean } | null>(null);
  const [linkCopied, setLinkCopied] = useState(false);

  // --- 3b. TOAST + CONFIRM STATE ---
  // --- MESSAGE CENTRE ---
  const [msgBooking, setMsgBooking] = useState<any>(null);          // booking being messaged
  const [msgTemplate, setMsgTemplate] = useState<TemplateId>("dropoff");
  const [msgBody, setMsgBody] = useState("");
  const [msgSending, setMsgSending] = useState(false);
  const [msgHistory, setMsgHistory] = useState<any[]>([]);
  const [msgHistoryLoading, setMsgHistoryLoading] = useState(false);
  const [msgHistoryError, setMsgHistoryError] = useState<string | null>(null);

  const [toasts, setToasts] = useState<{ id: number; type: "success" | "error" | "info"; msg: string }[]>([]);
  const [confirmState, setConfirmState] = useState<{ title: string; body: string; confirmLabel: string; danger: boolean; onConfirm: () => void } | null>(null);

  const notify = (type: "success" | "error" | "info", msg: string) => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setToasts((prev) => [...prev, { id, type, msg }]);
    setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 4000);
  };

  const askConfirm = (opts: { title: string; body: string; confirmLabel?: string; danger?: boolean; onConfirm: () => void }) => {
    setConfirmState({
      title: opts.title,
      body: opts.body,
      confirmLabel: opts.confirmLabel || "Confirm",
      danger: opts.danger || false,
      onConfirm: opts.onConfirm,
    });
  };

  // --- 4. DATA FETCHING & REAL-TIME SYNC ---
  useEffect(() => {
    const checkUser = async () => {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) {
        router.replace("/admin/login"); 
      } else {
        fetchDashboardData();
      }
    };
    checkUser();

    const subscription = supabase
      .channel('ops-dispatch-channel')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'bookings' }, () => {
        fetchDashboardData(); 
      })
      .subscribe();

    return () => { supabase.removeChannel(subscription); };
  }, [router]);

  const fetchDashboardData = async () => {
    try {
      const [bookingsRes, companiesRes] = await Promise.all([
        supabase.from("bookings").select("*").order("created_at", { ascending: false }),
        supabase.from("companies").select("*").order("name", { ascending: true })
      ]);
      
      if (bookingsRes.data) setBookings(bookingsRes.data);
      if (companiesRes.data) setCompanies(companiesRes.data);
    } catch (err) {
      logger.error("Critical System Fetch Error:", err);
    } finally {
      setLoading(false);
    }
  };

  // --- 5. 🧮 DYNAMIC PRICING CALCULATOR ---
  useEffect(() => {
    if (newBooking.dropoff_date && newBooking.pickup_date) {
      const start = new Date(newBooking.dropoff_date);
      const end = new Date(newBooking.pickup_date);
      const diffTime = Math.abs(end.getTime() - start.getTime());
      const totalDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24)) + 1;

      if (totalDays > 0) {
        let baseRate = 52.98; 
        let t1Rate = 1.99;
        let t2Rate = 2.99;

        if (newBooking.company_id !== "ALL") {
          const comp = companies.find(c => c.id === newBooking.company_id);
          if (comp) {
            baseRate = newBooking.airport.includes("Heathrow") 
              ? Number(comp.heathrow_price || baseRate) 
              : Number(comp.luton_price || baseRate);
            t1Rate = Number(comp.tier1_extra_rate ?? 1.99);
            t2Rate = Number(comp.tier2_extra_rate ?? 2.99);
          }
        }

        let calculatedTotal = baseRate;
        const extraDays = totalDays - 1;
        
        if (extraDays > 0) {
          const t1Days = Math.min(extraDays, 5);
          calculatedTotal += t1Days * t1Rate;
          
          if (extraDays > 5) {
            const t2Days = extraDays - 5;
            calculatedTotal += t2Days * t2Rate;
          }
        }

        if (newBooking.total_price !== Number(calculatedTotal.toFixed(2))) {
          setNewBooking((prev: any) => ({...prev, total_price: Number(calculatedTotal.toFixed(2))}));
        }
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [newBooking.dropoff_date, newBooking.pickup_date, newBooking.company_id, newBooking.airport]);

  // --- 6. CORE LOGIC HANDLERS ---
  const deleteBooking = (id: string, ref?: string) => {
    askConfirm({
      title: "Permanent Deletion",
      body: `This will permanently delete booking ${ref || id}. This cannot be undone.`,
      confirmLabel: "Delete Record",
      danger: true,
      onConfirm: async () => {
        const { error } = await supabase.from("bookings").delete().eq("id", id);
        if (error) {
          notify("error", `Delete failed: ${error.message}`);
        } else {
          recordAdminAction({
            actionType: "booking.delete",
            entityType: "booking",
            entityId: id,
            metadata: { label: `Booking ${ref || id}`, before: "on record", after: "permanently deleted" },
          });
          setBookings(bookings.filter((b) => b.id !== id));
          notify("success", "Booking deleted.");
        }
      },
    });
  };

  const handleUpdateBooking = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSaving(true);
    try {
      const updatedCompanyId = editingBooking?.company_id === "ALL" ? null : (editingBooking?.company_id || null);

      // Changing the airport on a booking that already has a provider can leave
      // the two disagreeing, and the customer is then told to drive to whichever
      // airport the provider serves. Refuse before it reaches the database.
      const editCode = detectAirport(editingBooking?.airport);
      const editComp = updatedCompanyId ? companies.find((c) => c.id === updatedCompanyId) : null;
      if (editComp && editCode && !operatesAt(editComp, editCode)) {
        notify("error", `${editComp.name} does not operate at ${AIRPORT_NAME[editCode]}. Change the provider or the airport before saving.`);
        setIsSaving(false);
        return;
      }

      const { error } = await supabase.from('bookings').update({
        full_name: editingBooking?.full_name || null,
        email: editingBooking?.email || null,
        phone_number: editingBooking?.phone_number || null,
        license_plate: editingBooking?.license_plate || null,
        car_make: editingBooking?.car_make || null,
        car_color: editingBooking?.car_color || null,
        flight_number: editingBooking?.flight_number || null,
        dropoff_date: editingBooking?.dropoff_date || null,
        dropoff_time: editingBooking?.dropoff_time || null,
        pickup_date: editingBooking?.pickup_date || null,
        pickup_time: editingBooking?.pickup_time || null,
        total_price: Number(editingBooking?.total_price || 0),
        status: editingBooking?.status || 'pending',
        airport: editingBooking?.airport || null,
        terminal: editingBooking?.terminal || null,
        company_id: updatedCompanyId,
        service_type: editingBooking?.service_type || "Meet & Greet",
        fast_track_count: Number(editingBooking?.fast_track_count || 0),
        attendant_commission: Number(editingBooking?.attendant_commission || 0),
        commission_percentage: Number(editingBooking?.commission_percentage || 30),
        fees_covered: !!editingBooking?.fees_covered
      }).eq('id', editingBooking.id);

      if (error) throw error;

      // Audit: flag a status change distinctly, else a generic booking edit.
      const prevB: any = bookings.find((x: any) => x.id === editingBooking.id);
      const statusChanged = !!prevB && (prevB.status || "pending") !== (editingBooking?.status || "pending");
      recordAdminAction({
        actionType: statusChanged ? "booking.status.update" : "booking.update",
        entityType: "booking",
        entityId: editingBooking.id,
        metadata: {
          label: `Booking ${editingBooking.booking_ref ?? editingBooking.id}${editingBooking.full_name ? ` · ${editingBooking.full_name}` : ""}`,
          before: statusChanged ? (prevB.status || "pending") : undefined,
          after: statusChanged ? (editingBooking?.status || "pending") : undefined,
        },
      });

      setEditingBooking(null);
      await fetchDashboardData();
      notify("success", "Booking updated.");
    } catch (error: any) {
      notify("error", `Update error: ${error.message}`);
    } finally {
      setIsSaving(false); 
    }
  };

  const handleCreateManualBooking = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSaving(true);
    try {
      const booking_ref = generateRef();
      const payload = { ...newBooking, booking_ref };
      if (payload.company_id === "ALL") payload.company_id = null; 
      
      if (!payload.dropoff_date) payload.dropoff_date = null;
      if (!payload.dropoff_time) payload.dropoff_time = null;
      if (!payload.pickup_date) payload.pickup_date = null;
      if (!payload.pickup_time) payload.pickup_time = null;
      payload.fast_track_count = Number(payload.fast_track_count || 0); 
      
      const { error } = await supabase.from('bookings').insert([payload]);
      
      if (error) throw error;

      if (!payload.flight_number || payload.flight_number.trim() === "") {
        fetch('/api/twilio', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            full_name: payload.full_name,
            phone_number: payload.phone_number,
            booking_ref: payload.booking_ref,
            flight_number: payload.flight_number,
            car_make: payload.car_make
          })
        }).catch(err => logger.error("Twilio API failed:", err));
      }
      
      recordAdminAction({
        actionType: "booking.create",
        entityType: "booking",
        metadata: {
          label: `Booking ${booking_ref}${payload.full_name ? ` · ${payload.full_name}` : ""}`,
          after: `manual booking · £${Number(payload.total_price || 0).toFixed(2)}`,
        },
      });
      setShowManualModal(false);
      setNewBooking(defaultNewBooking);
      await fetchDashboardData();
      notify("success", `Booking ${booking_ref} created.`);
    } catch (error: any) {
      notify("error", error.message);
    } finally {
      setIsSaving(false); 
    }
  };

  // --- PAYMENT LINK GENERATOR ---
  // Mints a Stripe Checkout link via the admin-only API route. Every field is
  // operator-editable; when the customer pays, the existing webhook fulfils it
  // exactly like a normal booking (DB row, emails, conversion).
  const handleGeneratePayLink = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsGeneratingLink(true);
    try {
      const comp = companies.find((c) => c.id === payLink.company_id);
      const res = await fetch("/api/admin/payment-link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...payLink,
          total_price: Number(payLink.total_price),
          provider_name: comp?.name || "AeroPark Direct",
          sendEmail: payLinkSendEmail,
        }),
      });
      const data = await res.json();
      if (!res.ok || data.error) throw new Error(data.error || `Server error ${res.status}`);
      setPayLinkResult({ url: data.url, ref: data.bookingRef, emailSent: !!data.emailSent });
      setLinkCopied(false);
      notify("success", `Payment link ${data.bookingRef} created${data.emailSent ? " & emailed to customer" : ""}.`);
    } catch (err: any) {
      notify("error", err.message || "Failed to create payment link.");
    } finally {
      setIsGeneratingLink(false);
    }
  };

  const copyPayLink = async () => {
    if (!payLinkResult) return;
    try {
      await navigator.clipboard.writeText(payLinkResult.url);
      setLinkCopied(true);
      setTimeout(() => setLinkCopied(false), 2500);
    } catch {
      notify("error", "Copy failed — select the link text manually.");
    }
  };

  const sharePayLinkWhatsApp = () => {
    if (!payLinkResult) return;
    const msg = `*AeroPark Direct — Secure Payment Link*\nRef: ${payLinkResult.ref}\nAmount: £${Number(payLink.total_price).toFixed(2)}\n${payLink.airport} · ${payLink.service_type}\n${payLink.dropoff_date} → ${payLink.pickup_date}\n\nPay securely here (valid 24h):\n${payLinkResult.url}`;
    window.open(`https://wa.me/?text=${encodeURIComponent(msg)}`, "_blank");
  };

  const openPayLinkModal = () => {
    setPayLink(defaultPayLink);
    setPayLinkResult(null);
    setPayLinkSendEmail(true);
    setShowPayLinkModal(true);
  };

  const sendManualEmail = (booking: any, type: 'provider' | 'customer') => {
    const label = type === 'provider' ? 'Provider' : 'Customer';
    askConfirm({
      title: `Dispatch ${label} Email`,
      body: `Send a manual ${type} email for booking ${booking.booking_ref}?`,
      confirmLabel: "Send Email",
      onConfirm: async () => {
        try {
          const payload = {
            booking: booking,
            manual_provider_notify: type === 'provider',
            manual_customer_notify: type === 'customer',
          };
          const response = await fetch('/api/send', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          });
          if (response.ok) {
            notify("success", `${label} email dispatched.`);
            recordAdminAction({
              actionType: `booking.email.${type}`,
              entityType: "booking",
              entityId: booking.id,
              metadata: { label: `Booking ${booking.booking_ref}`, after: `${type} email dispatched` },
            });
          } else {
            notify("error", `Failed to send ${type} email. Check server logs.`);
          }
        } catch (error) {
          logger.error("Manual Email Error:", error);
          notify("error", "Critical routing error while sending email.");
        }
      },
    });
  };

  // Manually transfer a booking to a chosen provider and email them the job in
  // one action — used for AeroPark Direct bookings you assign after payment.
  const assignAndNotify = (booking: any, companyId: string) => {
    if (!companyId) { notify("error", "Pick a provider first."); return; }
    const comp = companies.find((c) => c.id === companyId);
    if (!comp) { notify("error", "Provider not found."); return; }
    // The dropdown is filtered, but a stale selection or an older booking can
    // still carry a provider from the other airport. Refuse it here too: this is
    // the call that emails the operator and changes what the customer is told.
    const code = detectAirport(booking.airport);
    if (code && !operatesAt(comp, code)) {
      notify("error", `${comp.name} does not operate at ${AIRPORT_NAME[code]}. Assigning them would send this customer to the wrong airport.`);
      return;
    }
    askConfirm({
      title: "Assign & Notify Provider",
      body: `Assign ${booking.booking_ref} to ${comp.name} and email them the job${comp.email ? ` at ${comp.email}` : " (no operator email set — will go to info@)"}?`,
      confirmLabel: "Assign & Email",
      onConfirm: async () => {
        try {
          const { error } = await supabase.from("bookings").update({ company_id: companyId }).eq("id", booking.id);
          if (error) { notify("error", `Assign failed: ${error.message}`); return; }

          const prevComp = companies.find((c) => c.id === booking.company_id);
          recordAdminAction({
            actionType: "booking.assign",
            entityType: "booking",
            entityId: booking.id,
            metadata: {
              label: `Booking ${booking.booking_ref}`,
              before: prevComp?.name ?? "unassigned",
              after: comp.name,
            },
          });

          const res = await fetch("/api/send", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ booking: { ...booking, company_id: companyId }, manual_provider_notify: true }),
          });

          if (res.ok) notify("success", `Assigned to ${comp.name} & emailed${comp.email ? "" : " (to info@ — set their email!)"}.`);
          else notify("error", "Assigned, but the email failed. Check server logs.");

          fetchDashboardData();
        } catch (e: any) {
          notify("error", "Critical error during assignment.");
          logger.error("assignAndNotify error:", e);
        }
      },
    });
  };

  const sendToWhatsApp = (booking: any) => {
    const message = `*AERO OPS DISPATCH: ${booking.booking_ref}*\n👤 Name: ${booking.full_name}\n🚗 Car: ${booking.car_color || ''} ${booking.car_make} [${booking.license_plate}]\n📱 Mob: ${booking.phone_number}\n📍 Airport: ${booking.airport}\n📅 Inbound: ${formatDate(booking.dropoff_date)} @ ${booking.dropoff_time}\n📅 Return: ${formatDate(booking.pickup_date)} @ ${booking.pickup_time}`;
    window.open(`https://wa.me/?text=${encodeURIComponent(message)}`, '_blank');
  };

  const handleRequestReview = (booking: any) => {
    if (!booking.email) {
      notify("error", "This booking has no email address on file.");
      return;
    }
    askConfirm({
      title: "Request Customer Review",
      body: `Send a review request email to ${booking.full_name || "the customer"} (${booking.email})?`,
      confirmLabel: "Send Request",
      onConfirm: async () => {
        try {
          const response = await fetch('/api/send', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ review_request: true, booking }),
          });
          if (response.ok) {
            notify("success", `Review request sent to ${booking.email}.`);
          } else {
            notify("error", "Failed to send review request. Check server logs.");
          }
        } catch (error) {
          logger.error("Review Request Error:", error);
          notify("error", "Critical routing error while sending review request.");
        }
      },
    });
  };

  const handleRequestReviewSMS = (booking: any) => {
    if (!booking.phone_number) {
      notify("error", "This booking has no phone number on file.");
      return;
    }
    askConfirm({
      title: "Request Review by SMS",
      body: `Send a review request text to ${booking.full_name || "the customer"} (${booking.phone_number})?`,
      confirmLabel: "Send SMS",
      onConfirm: async () => {
        try {
          const response = await fetch('/api/send', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ review_request_sms: true, booking }),
          });
          if (response.ok) {
            notify("success", `Review SMS sent to ${booking.phone_number}.`);
          } else {
            const data = await response.json().catch(() => ({}));
            notify("error", data.error || "Failed to send review SMS. Check server logs.");
          }
        } catch (error) {
          logger.error("Review SMS Error:", error);
          notify("error", "Critical routing error while sending review SMS.");
        }
      },
    });
  };

  // --- MESSAGE CENTRE ---------------------------------------------------
  // Templates render from the same module the automated senders use, so a
  // message typed here matches the automated ones word for word.

  /** 24/7 Meet & Greet is the only operator whose instructions show on the booking panel. */
  const is247Operator = (c: { name?: string | null } | null) => /^\s*24\s*\/\s*7\b/i.test(String(c?.name ?? ""));

  const companyForBooking = (b: any) =>
    b?.company_id ? companies.find((c) => c.id === b.company_id) || null : null;

  /** Sensible opening template for the booking's current stage. */
  const defaultTemplateFor = (b: any): TemplateId => {
    const status = (b?.status || "").toLowerCase();
    if (status === "completed") return "review";
    if (!b?.flight_number || !String(b.flight_number).trim()) return "flight";
    if (status === "parked") return "return";
    return "dropoff";
  };

  const loadMessageHistory = async (ref: string) => {
    setMsgHistoryLoading(true);
    setMsgHistoryError(null);
    try {
      const res = await fetch(`/api/admin/messages?ref=${encodeURIComponent(ref)}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to load history");
      setMsgHistory(data.messages || []);
      if (data.error) setMsgHistoryError(data.error);
    } catch (err: any) {
      setMsgHistory([]);
      setMsgHistoryError(err.message || "Could not load message history");
    } finally {
      setMsgHistoryLoading(false);
    }
  };

  const openMessageCentre = (booking: any) => {
    const tpl = defaultTemplateFor(booking);
    setMsgBooking(booking);
    setMsgTemplate(tpl);
    setMsgBody(renderTemplate(tpl, booking, companyForBooking(booking)));
    setMsgHistory([]);
    setMsgHistoryError(null);
    if (booking?.booking_ref) loadMessageHistory(booking.booking_ref);
  };

  const applyTemplate = (id: TemplateId) => {
    setMsgTemplate(id);
    if (id !== "custom") setMsgBody(renderTemplate(id, msgBooking, companyForBooking(msgBooking)));
  };

  const sendMessageSMS = async () => {
    if (!msgBooking?.booking_ref || !msgBody.trim()) return;
    setMsgSending(true);
    try {
      const res = await fetch("/api/admin/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ref: msgBooking.booking_ref, body: msgBody.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to send");
      notify("success", `SMS sent to ${msgBooking.full_name || msgBooking.phone_number}.`);
      recordAdminAction({
        actionType: "message.sms.sent",
        entityType: "booking",
        entityId: msgBooking.id,
        metadata: { label: `SMS · ${msgBooking.booking_ref}`, after: msgTemplate },
      });
      loadMessageHistory(msgBooking.booking_ref);
    } catch (err: any) {
      notify("error", err.message || "Failed to send SMS.");
    } finally {
      setMsgSending(false);
    }
  };

  /** Hands the same text to WhatsApp Web, addressed to the customer. */
  const sendMessageWhatsApp = () => {
    if (!msgBooking?.phone_number || !msgBody.trim()) return;
    const number = toWhatsAppNumber(msgBooking.phone_number);
    window.open(`https://wa.me/${number}?text=${encodeURIComponent(msgBody.trim())}`, "_blank");
  };

  // Process Refund: marks booking as cancelled (refund must be issued manually in Stripe)
  const processRefund = (b: any) => {
    askConfirm({
      title: "Process Refund",
      body: `Mark booking ${b.booking_ref} as voided and issue a refund of £${Number(b.total_price || 0).toFixed(2)}? You will need to complete the refund manually in the Stripe Dashboard.`,
      confirmLabel: "Void & Flag for Refund",
      danger: true,
      onConfirm: async () => {
        await quickStatus(b, "cancelled");
        recordAdminAction({
          actionType: "booking.refund.initiated",
          entityType: "booking",
          entityId: b.id,
          metadata: { label: `Booking ${b.booking_ref}`, after: `refund initiated · £${Number(b.total_price || 0).toFixed(2)}` },
        });
        notify("info", `${b.booking_ref} voided. Process the £${Number(b.total_price || 0).toFixed(2)} refund in Stripe.`);
      },
    });
  };

  // Force API Sync: re-dispatches provider notification email as a sync proxy
  const forceApiSync = async (b: any) => {
    if (!b.company_id) {
      notify("error", "No partner assigned — assign a provider before syncing.");
      return;
    }
    notify("info", `Re-syncing ${b.booking_ref} to partner API…`);
    try {
      const res = await fetch("/api/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ booking: b, manual_provider_notify: true }),
      });
      if (res.ok) {
        recordAdminAction({
          actionType: "booking.api.sync",
          entityType: "booking",
          entityId: b.id,
          metadata: { label: `Booking ${b.booking_ref}`, after: "force API sync dispatched" },
        });
        notify("success", `${b.booking_ref} re-dispatched to provider.`);
      } else {
        notify("error", "Sync failed — check server logs.");
      }
    } catch {
      notify("error", "Sync request error.");
    }
  };

  const exportToCSV = () => {
    let csv = "Reference,Customer,Email,Phone,Plate,Make,Airport,Terminal,Flight,Inbound Date,Inbound Time,Outbound Date,Outbound Time,Total Paid,Status,Service Type,Partner,Fast Track\n";
    
    filteredBookings.forEach(b => {
      const partner = getCompanyName(b.company_id);
      csv += `"${b.booking_ref}","${b.full_name}","${b.email}","${b.phone_number}","${b.license_plate}","${b.car_make}","${b.airport}","${b.terminal}","${b.flight_number}","${b.dropoff_date}","${b.dropoff_time}","${b.pickup_date}","${b.pickup_time}","${b.total_price}","${b.status}","${b.service_type || 'Meet & Greet'}","${partner}","${b.fast_track_count || 0}"\n`;
    });
    
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = window.URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `AeroPark_Registry_${todayStrISO}.csv`);
    link.click();
  };

  // NEW FEATURE 2: inline quick-status change (no full edit modal needed)
  const quickStatus = async (b: any, newStatus: string) => {
    if (!b || (b.status?.toLowerCase() || "pending") === newStatus.toLowerCase()) return;
    const prevStatus = b.status || "pending";
    // optimistic local update
    setBookings((prev) => prev.map((x) => (x.id === b.id ? { ...x, status: newStatus } : x)));
    if (viewBooking?.id === b.id) setViewBooking({ ...viewBooking, status: newStatus });
    const { error } = await supabase.from("bookings").update({ status: newStatus }).eq("id", b.id);
    if (error) {
      notify("error", `Status update failed: ${error.message}`);
      await fetchDashboardData();
    } else {
      notify("success", `${b.booking_ref} → ${newStatus}`);
      recordAdminAction({
        actionType: "booking.status.update",
        entityType: "booking",
        entityId: b.id,
        metadata: {
          label: `Booking ${b.booking_ref}${b.full_name ? ` · ${b.full_name}` : ""}`,
          before: prevStatus,
          after: newStatus,
        },
      });
    }
  };

  // --- 7. UI HELPERS ---
  const todayDate = new Date();
  const todayStrISO = `${todayDate.getFullYear()}-${String(todayDate.getMonth() + 1).padStart(2, '0')}-${String(todayDate.getDate()).padStart(2, '0')}`;

  // 🟢 Collision-safe, browser-native booking ref
  const generateRef = (): string => {
    try {
      const bytes = new Uint8Array(4);
      crypto.getRandomValues(bytes);
      return "APD-" + Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
    } catch {
      return "APD-" + Date.now().toString(36).toUpperCase();
    }
  };

  const getCompanyName = (id: string) => {
    if (!id) return "AeroPark Direct";
    const match = companies.find(c => c.id === id);
    return match ? match.name : "AeroPark Direct";
  };

  /**
   * A booking already saved with a provider from the other airport. The
   * dropdowns now prevent new ones, but bookings made before that are still in
   * the table, and nothing showed them.
   */
  const airportMismatch = (b: any): string | null => {
    if (!b?.company_id) return null;
    const comp = companies.find((c) => c.id === b.company_id);
    const code = detectAirport(b.airport);
    if (!comp || !code || operatesAt(comp, code)) return null;
    return `${comp.name} does not operate at ${AIRPORT_NAME[code]}`;
  };

  const formatDate = (dateStr: string) => {
    if (!dateStr) return "TBC";
    // Parse YYYY-MM-DD as a LOCAL date to avoid UTC day-shift
    const isoMatch = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateStr);
    const d = isoMatch
      ? new Date(Number(isoMatch[1]), Number(isoMatch[2]) - 1, Number(isoMatch[3]))
      : new Date(dateStr);
    if (isNaN(d.getTime())) return "TBC";
    return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
  };

  // Status → row "spine" colour (lets operators scan status down the table at a glance)
  const statusAccentColor = (status: string) => {
    const s = status?.toLowerCase() || "pending";
    if (s === "confirmed") return "#3b82f6"; // blue
    if (s === "parked") return "#a855f7";    // purple
    if (s === "completed") return "#10b981"; // emerald
    if (s === "cancelled") return "#ef4444"; // red
    return "#f59e0b";                          // amber (pending)
  };

  // Real aggregator commission — same rules as the Financials page:
  //  • attendant fee is netted off the parking value BEFORE commission
  //  • a per-booking commission_percentage (set on the pay-link / booking /
  //    edit forms) overrides the partner's default commission_rate
  //  • direct / in-house bookings (no partner) are 100% ours.
  const getCommission = (b: any): { amount: number; label: string } => {
    const attendant = Number(b.attendant_commission || 0);
    const base = Math.max(0, Number(b.total_price || 0) - attendant);
    if (!b.company_id) return { amount: base, label: "100% direct" };
    const hasCustom = b.commission_percentage !== null && b.commission_percentage !== undefined;
    const comp = companies.find((c) => c.id === b.company_id);
    const rate = hasCustom ? Number(b.commission_percentage) : Number(comp?.commission_rate ?? 15);
    return { amount: base * (rate / 100), label: `${rate}% fee` };
  };

  // Compact table status pill — no glow, no backdrop blur; pure semantic colour.
  const getTableStatusPill = (status: string) => {
    const s = status?.toLowerCase() || "pending";
    const base = "inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-semibold whitespace-nowrap";
    if (s === "confirmed") return <span className={`${base} bg-blue-500/10 text-blue-400`}><CheckCircle2 className="w-2.5 h-2.5" />Confirmed</span>;
    if (s === "parked")    return <span className={`${base} bg-violet-500/10 text-violet-400`}><Car className="w-2.5 h-2.5" />Parked</span>;
    if (s === "completed") return <span className={`${base} bg-emerald-500/10 text-emerald-400`}><CheckCircle2 className="w-2.5 h-2.5" />Completed</span>;
    if (s === "cancelled") return <span className={`${base} bg-red-500/10 text-red-400`}><XCircle className="w-2.5 h-2.5" />Voided</span>;
    return <span className={`${base} bg-amber-500/10 text-amber-400`}><Clock className="w-2.5 h-2.5" />Pending</span>;
  };

  // API sync status chip — reflects whether this booking has been routed to a partner.
  const getApiSyncBadge = (b: any) => {
    const s = b.status?.toLowerCase() || "pending";
    const base = "inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-xs font-semibold whitespace-nowrap";
    if (s === "cancelled") return <span className="text-xs text-fg-4 font-medium">N/A</span>;
    if (!b.company_id)
      return <span className={`${base} bg-amber-500/10 text-amber-500`}><AlertCircle className="w-2.5 h-2.5" />Unrouted</span>;
    if (s === "confirmed" || s === "parked" || s === "completed")
      return <span className={`${base} bg-emerald-500/10 text-emerald-400`}><CheckCircle2 className="w-2.5 h-2.5" />Synced</span>;
    return <span className={`${base} bg-fg/5 text-fg-3`}><Clock className="w-2.5 h-2.5" />Queued</span>;
  };

  // --- 8. FILTER ENGINE ---
  const filteredBookings = useMemo(() => {
    return bookings.filter(b => {
      const safeSearch = searchTerm.trim().toLowerCase();
      const matchText = !safeSearch || 
                        (b.full_name || '').toLowerCase().includes(safeSearch) ||
                        (b.booking_ref || '').toLowerCase().includes(safeSearch) ||
                        (b.license_plate || '').toLowerCase().includes(safeSearch) ||
                        (b.email || '').toLowerCase().includes(safeSearch) ||
                        (b.phone_number || '').toLowerCase().includes(safeSearch);
                        
      if (!matchText) return false;
      if (airportFilter !== "ALL" && !b.airport?.toLowerCase().includes(airportFilter.toLowerCase())) return false;
      if (statusFilter !== "ALL" && (b.status?.toLowerCase() || "pending") !== statusFilter.toLowerCase()) return false;
      if (timeFilter === "TODAY_DROP" && !String(b.dropoff_date).startsWith(todayStrISO)) return false;
      if (timeFilter === "TODAY_PICK" && !String(b.pickup_date).startsWith(todayStrISO)) return false;
      
      if (serviceFilter !== "ALL") {
        const sType = b.service_type || "Meet & Greet";
        if (sType.toLowerCase() !== serviceFilter.toLowerCase()) return false;
      }

      if (companyFilter !== "ALL") {
        const isDirect = !b.company_id || !companies.some(c => c.id === b.company_id);
        if (companyFilter === "DIRECT") { 
          if (!isDirect) return false; 
        } else { 
          if (b.company_id !== companyFilter) return false; 
        }
      }
      return true;
    });
  }, [bookings, searchTerm, airportFilter, statusFilter, timeFilter, companyFilter, serviceFilter, todayStrISO, companies]);

  // NEW FEATURE 1: sort the filtered grid by the chosen key
  const displayBookings = useMemo(() => {
    const arr = [...filteredBookings];
    const t = (d?: string) => (d ? new Date(d).getTime() || 0 : 0);
    switch (sortKey) {
      case "PRICE_HIGH":
        return arr.sort((a, b) => Number(b.total_price || 0) - Number(a.total_price || 0));
      case "PRICE_LOW":
        return arr.sort((a, b) => Number(a.total_price || 0) - Number(b.total_price || 0));
      case "INBOUND":
        return arr.sort((a, b) => t(a.dropoff_date) - t(b.dropoff_date));
      case "RETURN":
        return arr.sort((a, b) => t(a.pickup_date) - t(b.pickup_date));
      case "NAME":
        return arr.sort((a, b) => (a.full_name || "").localeCompare(b.full_name || ""));
      case "NEWEST":
      default:
        return arr.sort((a, b) => t(b.created_at) - t(a.created_at));
    }
  }, [filteredBookings, sortKey]);

  // Derived Metrics
  const totalRevenue = filteredBookings
    .filter(b => ['confirmed', 'completed', 'parked'].includes(b.status?.toLowerCase()))
    .reduce((sum, b) => sum + Number(b.total_price || 0), 0);
    
  const arrivalsToday = filteredBookings.filter(b => b.dropoff_date && String(b.dropoff_date).startsWith(todayStrISO) && b.status !== 'cancelled').length;
  const returnsToday = filteredBookings.filter(b => b.pickup_date && String(b.pickup_date).startsWith(todayStrISO) && b.status !== 'cancelled').length;

  // --- Extra context metrics (presentational only) ---
  const paidCount = filteredBookings.filter(b => ['confirmed', 'completed', 'parked'].includes(b.status?.toLowerCase())).length;
  const pendingCount = filteredBookings.filter(b => (b.status?.toLowerCase() || 'pending') === 'pending').length;
  const avgBookingValue = paidCount > 0 ? totalRevenue / paidCount : 0;
  const activeFilterCount = [
    searchTerm.trim() !== "",
    airportFilter !== "ALL",
    statusFilter !== "ALL",
    timeFilter !== "ALL",
    companyFilter !== "ALL",
    serviceFilter !== "ALL",
  ].filter(Boolean).length;
  const resetFilters = () => {
    setSearchTerm("");
    setAirportFilter("ALL");
    setStatusFilter("ALL");
    setTimeFilter("ALL");
    setCompanyFilter("ALL");
    setServiceFilter("ALL");
  };
  const todayPretty = todayDate.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

  if (loading) return (
    <div className="min-h-screen bg-canvas flex flex-col items-center justify-center text-fg">
      <Loader2 className="w-8 h-8 text-blue-500 animate-spin" />
      <p className="font-semibold text-fg-4 text-sm mt-5">Loading bookings…</p>
    </div>
  );

  // Flat enterprise input styles — solid deep colour, subtle 1px borders, no blur.
  const inputStyle = "w-full bg-canvas border border-fg/10 hover:border-fg/20 rounded-lg px-4 py-3 text-sm text-fg font-medium outline-none focus:ring-1 focus:ring-blue-500/50 focus:border-blue-500/50 transition-colors [-webkit-text-fill-color:rgb(var(--admin-fg))] placeholder:text-fg-4";
  const selectStyle = "w-full appearance-none bg-canvas border border-fg/10 hover:border-fg/20 rounded-lg px-4 py-3 text-sm text-fg font-medium outline-none cursor-pointer focus:ring-1 focus:ring-blue-500/50 transition-colors [-webkit-text-fill-color:rgb(var(--admin-fg))]";
  const yellowInputStyle = "w-full bg-amber-400 border border-amber-500 rounded-lg px-4 py-3 text-black text-lg text-center font-bold font-mono uppercase outline-none focus:ring-2 focus:ring-amber-500/40 transition-colors [-webkit-text-fill-color:black] placeholder:text-amber-700/50 tracking-wider";

  // ── BOOKING DETAIL (opens when a booking is tapped) ──────────────────────
  const detailRow = (label: string, value: any, accent = "text-fg") => (
    <div className="flex items-start justify-between gap-4 py-2.5 border-b border-fg/[0.06] last:border-0">
      <span className="text-sm text-fg-3 shrink-0">{label}</span>
      <span className={`text-sm font-medium text-right min-w-0 break-words ${accent}`}>{value || <span className="text-fg-4">—</span>}</span>
    </div>
  );

  const detailSection = (title: string, children: ReactNode) => (
    <section>
      <h4 className="text-sm font-semibold text-fg mb-2">{title}</h4>
      <div className="rounded-xl border border-fg/[0.08] bg-panel-2 px-4">{children}</div>
    </section>
  );

  const actionBtn = "flex items-center justify-center gap-2 h-11 px-3 rounded-lg border border-fg/10 bg-panel-3 hover:bg-panel-4 text-sm font-medium text-fg-2 hover:text-fg transition-colors";

  const renderDetail = (b: any) => {
    if (!b) return null;
    const status = b.status?.toLowerCase() || "pending";
    const commission = getCommission(b);
    const bookedOn = b.created_at
      ? new Date(b.created_at).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })
      : "";
    const tel = String(b.phone_number || "").replace(/[^\d+]/g, "");
    return (
      <div className="flex flex-col h-full">
        {/* HEADER */}
        <div className="px-5 pt-5 pb-4 border-b border-fg/[0.08] bg-panel-2">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <p className="font-mono text-sm text-blue-400">{b.booking_ref}</p>
              <h3 className="mt-1 text-xl font-semibold text-fg truncate">{b.full_name || "Unnamed customer"}</h3>
              <p className="mt-1 text-sm text-fg-3 tabular-nums">
                £{Number(b.total_price || 0).toFixed(2)}
                {bookedOn && <> · booked {bookedOn}</>}
              </p>
            </div>
            <button type="button" onClick={() => setViewBooking(null)} aria-label="Close" className="p-2 -mr-2 rounded-lg text-fg-3 hover:text-fg hover:bg-fg/[0.06] shrink-0">
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-2">
            <label className="relative inline-flex items-center">
              <span className="sr-only">Status</span>
              <span className="absolute left-3 w-2 h-2 rounded-full pointer-events-none" style={{ background: statusAccentColor(b.status) }} aria-hidden="true" />
              <select
                value={status}
                onChange={(e) => quickStatus(b, e.target.value)}
                className="appearance-none h-9 rounded-lg border border-fg/10 bg-panel pl-7 pr-8 text-sm font-medium text-fg outline-none focus:ring-2 focus:ring-blue-500/40 cursor-pointer"
              >
                <option value="pending">Pending</option>
                <option value="confirmed">Confirmed</option>
                <option value="parked">Parked</option>
                <option value="completed">Completed</option>
                <option value="cancelled">Voided</option>
              </select>
              <ChevronDown className="absolute right-2.5 w-4 h-4 text-fg-4 pointer-events-none" aria-hidden="true" />
            </label>
            {b.fast_track_count > 0 && (
              <span className="inline-flex items-center gap-1 h-9 px-3 rounded-lg bg-amber-500/10 text-sm text-amber-400">
                <Zap className="w-3.5 h-3.5" aria-hidden="true" /> {b.fast_track_count}× Fast Track
              </span>
            )}
            {String(b.gclid || "").trim() && (
              <span className="inline-flex items-center gap-1 h-9 px-3 rounded-lg bg-sky-500/10 text-sm text-sky-400">
                <Megaphone className="w-3.5 h-3.5" aria-hidden="true" /> Google Ads
              </span>
            )}
          </div>
        </div>

        {/* BODY */}
        <div className="flex-1 overflow-y-auto custom-scrollbar p-5 space-y-5">
          {(airportMismatch(b) || !b.company_id || b.fees_covered) && (
            <div className="space-y-2">
              {airportMismatch(b) && (
                <p className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-sm text-amber-300">
                  <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />
                  Wrong airport: {airportMismatch(b)}. Reassign it before the customer is told where to go.
                </p>
              )}
              {!b.company_id && (
                <p className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-sm text-amber-300">
                  <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />
                  No operator yet. Choose one under Operator below.
                </p>
              )}
              {b.fees_covered && (
                <p className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-sm text-amber-300">
                  <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />
                  Fees covered by AeroPark. Don&apos;t send the customer the standard fee note, whichever operator has it.
                </p>
              )}
            </div>
          )}

          {detailSection("Customer", <>
            {detailRow("Phone", b.phone_number && (
              <a href={`tel:${tel}`} className="text-blue-400 hover:underline underline-offset-4 tabular-nums">{b.phone_number}</a>
            ))}
            {detailRow("Email", b.email && (
              <a href={`mailto:${b.email}`} className="text-blue-400 hover:underline underline-offset-4 break-all">{b.email}</a>
            ))}
          </>)}

          {detailSection("Trip", <>
            {detailRow("Drop-off", <span className="tabular-nums">{formatDate(b.dropoff_date)} {b.dropoff_time || ""}</span>)}
            {detailRow("Return", <span className="tabular-nums">{formatDate(b.pickup_date)} {b.pickup_time || ""}</span>)}
            {detailRow("Airport", b.airport)}
            {detailRow("Terminal", b.terminal)}
            {detailRow("Flight", b.flight_number)}
            {detailRow("Service", b.service_type || "Meet & Greet")}
          </>)}

          {detailSection("Vehicle", <>
            {detailRow("Registration", b.license_plate && (
              <span className="inline-block px-2 py-0.5 rounded bg-amber-400 font-mono font-bold text-black tracking-wider">{b.license_plate}</span>
            ))}
            {detailRow("Car", [b.car_color, b.car_make].filter(Boolean).join(" "))}
          </>)}

          {b.additional_notes && detailSection("Customer notes",
            <p className="py-3 text-sm text-fg-2 whitespace-pre-wrap">{b.additional_notes}</p>
          )}

          {detailSection("Payment", <>
            {detailRow("Total", <span className="tabular-nums">£{Number(b.total_price || 0).toFixed(2)}</span>)}
            {detailRow("Our commission", <span className="tabular-nums">£{commission.amount.toFixed(2)} <span className="text-fg-4 font-normal">({commission.label})</span></span>, "text-emerald-400")}
            {Number(b.attendant_commission) > 0 && detailRow("Attendant fee", <span className="tabular-nums">£{Number(b.attendant_commission).toFixed(2)}</span>)}
            {b.promo_code && detailRow("Promo code", <span className="font-mono">{b.promo_code}</span>)}
            {detailRow("Paid by", b.stripe_session_id ? "Card (Stripe)" : "Added manually")}
          </>)}

          {/* Arrival and return instructions, shown only for 24/7 Meet & Greet.
              Same resolver the customer emails use, so staff read exactly what
              the customer was sent. Stored as HTML, so sanitise before render. */}
          {(() => {
            const comp = companyForBooking(b);
            if (!is247Operator(comp)) return null;
            const code = detectAirport(b.airport);
            return (["arrival", "return"] as const).map((kind) => {
              const res = instructionsFor(comp, code, kind);
              return <div key={kind}>{detailSection(kind === "arrival" ? "Arrival instructions" : "Return instructions",
                <div className="py-3 space-y-2">
                  {res.source === "none" && (
                    <p className="flex items-start gap-2 text-xs text-amber-300">
                      <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0" aria-hidden="true" />
                      {res.warning || `No ${kind} instructions saved for ${code ? AIRPORT_NAME[code] : "this airport"}. Customers see the fallback below.`}
                    </p>
                  )}
                  <div
                    className="text-sm leading-relaxed text-fg-2 [&_b]:text-fg [&_strong]:text-fg [&_a]:text-blue-400 [&_a]:underline [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:mb-2"
                    dangerouslySetInnerHTML={{ __html: sanitizeHtml(res.text) }}
                  />
                </div>
              )}</div>;
            });
          })()}

          <section>
            <h4 className="text-sm font-semibold text-fg mb-2">Operator</h4>
            <div className="rounded-xl border border-fg/[0.08] bg-panel-2 p-4 space-y-3">
              <p className="text-sm text-fg-2">
                Currently: <span className="font-medium text-fg">{b.company_id ? getCompanyName(b.company_id) : "not assigned"}</span>
              </p>
              <div className="flex flex-col sm:flex-row gap-2">
                <div className="relative flex-1">
                  <select
                    aria-label="Operator"
                    value={assignSel[b.id] ?? (b.company_id || "")}
                    onChange={(e) => setAssignSel((s) => ({ ...s, [b.id]: e.target.value }))}
                    className="w-full appearance-none h-11 rounded-lg border border-fg/10 bg-panel pl-3 pr-9 text-sm text-fg outline-none focus:ring-2 focus:ring-blue-500/40"
                  >
                    <option value="">Choose an operator</option>
                    {assignableTo(companies, detectAirport(b.airport)).map((c: any) => (
                      <option key={c.id} value={c.id}>{operatorLabel(c, companies)}{c.email ? "" : " (no email)"}</option>
                    ))}
                  </select>
                  <ChevronDown className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-fg-4 pointer-events-none" aria-hidden="true" />
                </div>
                <button
                  type="button"
                  onClick={() => assignAndNotify(b, assignSel[b.id] ?? (b.company_id || ""))}
                  className="h-11 px-4 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium inline-flex items-center justify-center gap-2"
                >
                  <Briefcase className="w-4 h-4" aria-hidden="true" /> Assign and email
                </button>
              </div>
            </div>
          </section>
        </div>

        {/* ACTIONS */}
        <div className="p-4 pb-[calc(env(safe-area-inset-bottom)+16px)] border-t border-fg/[0.08] bg-panel-2 space-y-2">
          <div className="grid grid-cols-2 gap-2">
            {tel && (
              <a href={`tel:${tel}`} className={actionBtn}>
                <Phone className="w-4 h-4" aria-hidden="true" /> Call
              </a>
            )}
            <button type="button" onClick={() => openMessageCentre(b)} className={actionBtn}>
              <Send className="w-4 h-4" aria-hidden="true" /> Message
            </button>
            <button type="button" onClick={() => sendManualEmail(b, "customer")} className={actionBtn}>
              <Receipt className="w-4 h-4" aria-hidden="true" /> Email confirmation
            </button>
            <button type="button" onClick={() => sendManualEmail(b, "provider")} className={actionBtn}>
              <Briefcase className="w-4 h-4" aria-hidden="true" /> Email operator
            </button>
            <button type="button" onClick={() => sendToWhatsApp(b)} className={actionBtn}>
              <MessageCircle className="w-4 h-4" aria-hidden="true" /> Share on WhatsApp
            </button>
            {status === "completed" && (
              <>
                <button type="button" onClick={() => handleRequestReview(b)} className={actionBtn}>
                  <Star className="w-4 h-4" aria-hidden="true" /> Ask for review
                </button>
                <button type="button" onClick={() => handleRequestReviewSMS(b)} className={actionBtn}>
                  <Smartphone className="w-4 h-4" aria-hidden="true" /> Review by SMS
                </button>
              </>
            )}
            <button type="button" onClick={() => setEditingBooking(b)} className={actionBtn}>
              <Settings2 className="w-4 h-4" aria-hidden="true" /> Edit booking
            </button>
          </div>
          <button type="button" onClick={() => deleteBooking(b.id, b.booking_ref)} className="w-full h-10 rounded-lg text-sm font-medium text-red-400 hover:bg-red-500/10 inline-flex items-center justify-center gap-2">
            <Trash2 className="w-4 h-4" aria-hidden="true" /> Delete booking
          </button>
        </div>
      </div>
    );
  };

  return (
    <div className="dark-ui-deep min-h-screen bg-canvas font-sans flex flex-col md:flex-row text-fg antialiased selection:bg-blue-600/30">

      <AdminSidebar />

      {/* PRIMARY WORKSPACE */}
      <main className="flex-1 p-4 md:p-8 w-full overflow-y-auto h-screen pb-32 md:pb-10 custom-scrollbar">

        {/* HEADER + STAT RAIL */}
        <div className="mb-6 rounded-xl border border-fg/[0.06] bg-panel overflow-hidden ring-1 ring-inset ring-fg/[0.04]">
          {/* ROW 1 — title + actions */}
          <div className="p-5 md:p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-fg/[0.06]">
            <div>
              <h1 className="text-2xl font-semibold text-fg">Live board</h1>
              <p className="mt-1 flex items-center gap-2 text-sm text-fg-3">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" aria-hidden="true"></span>
                Updates live · {todayPretty}
              </p>
            </div>
            <div className="grid grid-cols-2 sm:flex gap-2 shrink-0">
              <button onClick={exportToCSV} className="px-4 py-2.5 bg-fg/[0.04] hover:bg-fg/[0.08] border border-fg/10 text-fg-2 rounded-lg text-sm font-medium transition-colors flex items-center justify-center gap-2">
                <Download className="w-4 h-4" /> Export
              </button>
              <button onClick={openPayLinkModal} className="px-4 py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg text-sm font-medium transition-colors flex items-center justify-center gap-2">
                <Link2 className="w-4 h-4" /> Payment link
              </button>
              <button onClick={() => setShowManualModal(true)} className="hidden sm:flex px-4 py-2.5 bg-blue-600 hover:bg-blue-500 text-white rounded-lg text-sm font-medium transition-colors flex items-center justify-center gap-2">
                <Plus className="w-4 h-4" /> New booking
              </button>
            </div>
          </div>

          {/* ROW 2 — stat rail */}
          <div className="grid grid-cols-2 lg:grid-cols-4 divide-x divide-fg/[0.06]">
            {[
              { label: "Revenue", value: `£${totalRevenue.toFixed(2)}`, sub: `${paidCount} paid · avg £${avgBookingValue.toFixed(0)}`, color: "#10b981", Icon: Wallet },
              { label: "Bookings", value: `${filteredBookings.length}`, sub: pendingCount > 0 ? `${pendingCount} awaiting action` : "none awaiting action", color: "#3b82f6", Icon: Zap },
              { label: "Drop-offs today", value: `${arrivalsToday}`, sub: "cars in today", color: "#6366f1", Icon: PlaneLanding },
              { label: "Returns today", value: `${returnsToday}`, sub: "cars out today", color: "#f59e0b", Icon: PlaneTakeoff },
            ].map((s, i) => (
              <div key={i} className="p-4 md:p-5 border-t border-fg/[0.06] lg:border-t-0">
                <div className="flex items-center justify-between mb-2">
                  <p className="text-sm text-fg-3">{s.label}</p>
                  <s.Icon className="w-3.5 h-3.5" style={{ color: s.color }} />
                </div>
                <p className="text-xl md:text-2xl font-semibold text-fg tabular-nums">{s.value}</p>
                <p className="text-xs text-fg-4 mt-1 tabular-nums truncate">{s.sub}</p>
              </div>
            ))}
          </div>
        </div>

        {/* TOOLBAR */}
        <div className="mb-5">
          <div className="relative mb-2.5">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-fg-4 pointer-events-none" />
            <input
              type="text"
              autoComplete="off"
              placeholder="Search ref, name, plate, email or phone"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full bg-panel border border-fg/[0.06] hover:border-fg/15 rounded-lg py-2.5 pl-10 pr-4 text-base md:text-sm text-fg outline-none focus:ring-1 focus:ring-blue-500/40 focus:border-blue-500/40 transition-colors placeholder:text-fg-4"
            />
          </div>

          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-2.5">
            {[
              { id: 'time', icon: Filter, state: timeFilter, set: setTimeFilter, opts: [{v: "ALL", l: "All dates"}, {v: "TODAY_DROP", l: "Drop-offs today"}, {v: "TODAY_PICK", l: "Returns today"}] },
              { id: 'air', icon: MapPin, state: airportFilter, set: setAirportFilter, opts: [{v: "ALL", l: "All airports"}, {v: "Luton", l: "Luton (LTN)"}, {v: "Heathrow", l: "Heathrow (LHR)"}] },
              { id: 'srv', icon: Car, state: serviceFilter, set: setServiceFilter, opts: [{v: "ALL", l: "All services"}, {v: "Meet & Greet", l: "Meet & Greet"}, {v: "Park & Ride", l: "Park & Ride"}, {v: "Hotel & Parking", l: "Hotel Parking"}] },
              { id: 'stat', icon: AlertCircle, state: statusFilter, set: setStatusFilter, opts: [{v: "ALL", l: "All statuses"}, {v: "PENDING", l: "Pending"}, {v: "CONFIRMED", l: "Confirmed"}, {v: "PARKED", l: "Parked"}, {v: "COMPLETED", l: "Completed"}] },
              { id: 'comp', icon: Building2, state: companyFilter, set: setCompanyFilter, opts: [{v: "ALL", l: "All operators"}, {v: "DIRECT", l: "No operator yet"}, ...companies.map(c => ({v: c.id, l: c.name}))] }
            ].map((f) => (
              <div key={f.id} className="relative group/sel">
                <f.icon className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-fg-4 z-10 pointer-events-none" />
                <select
                  value={f.state}
                  onChange={(e) => f.set(e.target.value)}
                  className="w-full appearance-none bg-panel border border-fg/[0.06] hover:border-fg/15 rounded-lg py-2.5 pl-9 pr-8 text-sm text-fg-2 outline-none cursor-pointer transition-colors focus:ring-1 focus:ring-blue-500/40 truncate"
                >
                  {f.opts.map((o, idx) => <option key={idx} value={o.v} className="bg-panel text-fg">{o.l}</option>)}
                </select>
                <ChevronDown className="absolute right-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-fg-4 pointer-events-none" />
              </div>
            ))}
          </div>
        </div>

        {/* RESULTS BAR + SORT */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-3 px-0.5">
          <div className="flex items-center gap-2.5 text-sm text-fg-3">
            <span className="text-fg font-bold tabular-nums">{displayBookings.length}</span>
            <span className="text-fg-3">booking{displayBookings.length === 1 ? "" : "s"}</span>
            {activeFilterCount > 0 && (
              <span className="flex items-center gap-1.5 text-blue-400 bg-blue-500/10 px-2 py-0.5 rounded-md text-xs">
                <Filter className="w-2.5 h-2.5" /> {activeFilterCount} filter{activeFilterCount === 1 ? "" : "s"}
              </span>
            )}
            <span className="hidden md:flex items-center gap-1.5 text-emerald-400 bg-emerald-500/10 px-2 py-0.5 rounded-md">
              <Wallet className="w-2.5 h-2.5" /> <span className="tabular-nums">£{totalRevenue.toFixed(2)}</span>
            </span>
          </div>
          <div className="flex items-center gap-2.5">
            {activeFilterCount > 0 && (
              <button onClick={resetFilters} className="flex items-center gap-1.5 text-sm text-fg-2 hover:text-red-400 border border-fg/10 hover:border-red-500/30 px-2.5 py-2 rounded-lg transition-colors">
                <X className="w-3 h-3" /> Clear filters
              </button>
            )}
            <div className="relative group/sort flex-1 sm:flex-none">
              <TrendingUp className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-fg-4 z-10 pointer-events-none" />
              <select
                value={sortKey}
                onChange={(e) => setSortKey(e.target.value)}
                className="w-full appearance-none bg-panel border border-fg/[0.06] hover:border-fg/15 rounded-lg py-2 pl-9 pr-8 text-sm text-fg-2 outline-none cursor-pointer transition-colors focus:ring-1 focus:ring-blue-500/40"
              >
                <option value="NEWEST" className="bg-panel text-fg">Sort: Newest</option>
                <option value="PRICE_HIGH" className="bg-panel text-fg">Sort: Highest price</option>
                <option value="PRICE_LOW" className="bg-panel text-fg">Sort: Lowest price</option>
                <option value="INBOUND" className="bg-panel text-fg">Sort: Drop-off date</option>
                <option value="RETURN" className="bg-panel text-fg">Sort: Return date</option>
                <option value="NAME" className="bg-panel text-fg">Sort: Name A–Z</option>
              </select>
              <ChevronDown className="absolute right-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-fg-4 pointer-events-none" />
            </div>
          </div>
        </div>

        {/* ── PHONE LIST ── */}
        <div className="md:hidden mb-6 rounded-xl border border-fg/[0.06] bg-panel divide-y divide-fg/[0.06] overflow-hidden">
          {displayBookings.length === 0 ? (
            <p className="px-4 py-12 text-center text-sm text-fg-3">No bookings match these filters.</p>
          ) : (
            displayBookings.map((b) => (
              <button
                key={b.id}
                type="button"
                onClick={() => setViewBooking(b)}
                className="w-full text-left px-4 py-3.5 active:bg-fg/[0.04]"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-[15px] font-semibold text-fg truncate">{b.full_name || "Unnamed"}</p>
                    <p className="mt-0.5 font-mono text-xs text-blue-300">{b.booking_ref || "—"}</p>
                  </div>
                  <div className="text-right shrink-0">
                    <p className="text-[15px] font-semibold text-fg tabular-nums">£{Number(b.total_price || 0).toFixed(2)}</p>
                    <p className="mt-0.5 flex items-center justify-end gap-1.5 text-xs text-fg-2 capitalize">
                      <span className="w-1.5 h-1.5 rounded-full" style={{ background: statusAccentColor(b.status) }} aria-hidden="true" />
                      {String(b.status || "pending").toLowerCase() === "cancelled" ? "voided" : String(b.status || "pending").toLowerCase()}
                    </p>
                  </div>
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-3 tabular-nums">
                  {b.license_plate && (
                    <span className="font-mono font-bold text-fg-4 bg-amber-400 px-1.5 py-0.5 rounded">{b.license_plate}</span>
                  )}
                  <span>{formatDate(b.dropoff_date)} {b.dropoff_time || ""} → {formatDate(b.pickup_date)} {b.pickup_time || ""}</span>
                </div>
                <p className="mt-1 text-xs text-fg-4 truncate">
                  {[detectAirport(b.airport), b.service_type, b.company_id && getCompanyName(b.company_id)].filter(Boolean).join(" · ")}
                  {!b.company_id && <span className="text-amber-400"> · needs routing</span>}
                </p>
              </button>
            ))
          )}
        </div>

        {/* ── BOOKINGS TABLE (tablet and desktop) ── */}
        <div className="hidden md:block mb-24 rounded-xl border border-fg/[0.06] overflow-hidden bg-panel ring-1 ring-inset ring-fg/[0.04]">

          {/* Sticky column header */}
          <div className="overflow-x-auto">
            <table className="w-full text-sm min-w-[1240px] border-collapse">
              <thead>
                <tr className="border-b border-fg/[0.08] bg-panel-2">
                  {[
                    { label: "Booking Ref",    cls: "w-[130px] pl-5" },
                    { label: "Customer",        cls: "w-[200px]" },
                    { label: "Vehicle / Reg",   cls: "w-[120px]" },
                    { label: "Drop-off / Return", cls: "w-[170px]" },
                    { label: "Partner",         cls: "w-[140px]" },
                    { label: "Revenue",         cls: "w-[90px] text-right" },
                    { label: "Commission",      cls: "w-[100px] text-right" },
                    { label: "Status",          cls: "w-[110px] text-center" },
                    { label: "API Sync",        cls: "w-[90px] text-center" },
                    { label: "",                cls: "w-[150px] pr-4" },
                  ].map((h) => (
                    <th key={h.label} className={`py-2.5 px-3 text-xs font-semibold text-fg-4 text-left ${h.cls}`}>
                      {h.label}
                    </th>
                  ))}
                </tr>
              </thead>

              <tbody>
                {displayBookings.length === 0 ? (
                  <tr>
                    <td colSpan={10} className="py-24 text-center">
                      <div className="flex flex-col items-center gap-3 opacity-40">
                        <Search className="w-7 h-7 text-fg-4" />
                        <p className="text-xs font-semibold text-fg-3">No bookings match</p>
                        <p className="text-[11px] text-fg-4">Try clearing a filter.</p>
                      </div>
                    </td>
                  </tr>
                ) : (
                  displayBookings.map((b, idx) => (
                    <tr
                      key={b.id}
                      onClick={() => setViewBooking(b)}
                      className={[
                        "group/row cursor-pointer transition-colors duration-75",
                        "hover:bg-fg/[0.025]",
                        idx !== displayBookings.length - 1 ? "border-b border-fg/[0.05]" : "",
                      ].join(" ")}
                    >
                      {/* ── REF ── */}
                      <td className="py-3 px-3 pl-5 align-middle">
                        <div className="flex flex-col gap-0.5">
                          <span
                            className="font-mono text-[11px] font-semibold text-blue-400 tracking-wider"
                            style={{ borderLeft: `2px solid ${statusAccentColor(b.status)}`, paddingLeft: "6px" }}
                          >
                            {b.booking_ref || "—"}
                          </span>
                          {b.fast_track_count > 0 && (
                            <span className="inline-flex items-center gap-0.5 text-xs font-semibold text-amber-500 pl-[8px]">
                              <Zap className="w-2 h-2" />{b.fast_track_count}× Fast Track
                            </span>
                          )}
                        </div>
                      </td>

                      {/* ── CUSTOMER ── */}
                      <td className="py-3 px-3 align-middle max-w-[200px]">
                        <div className="text-[13px] font-semibold text-fg truncate leading-snug">
                          {b.full_name || <span className="text-fg-4 italic">Unnamed</span>}
                        </div>
                        <div className="text-[11px] text-fg-4 truncate tabular-nums mt-0.5">
                          {b.email || b.phone_number || "—"}
                        </div>
                      </td>

                      {/* ── VEHICLE / REG ── */}
                      <td className="py-3 px-3 align-middle">
                        <span className="inline-block font-mono text-[11px] font-bold text-fg-4 bg-amber-400 px-1.5 py-0.5 rounded tracking-wider whitespace-nowrap">
                          {b.license_plate || "—"}
                        </span>
                        <div className="flex items-center gap-1.5 text-xs text-fg-4 mt-1 max-w-[110px]">
                          <span className="w-2 h-2 rounded-full border border-fg/20 shrink-0" style={{ background: b.car_color || "#3f3f46" }} />
                          <span className="truncate">{b.car_make || "—"}</span>
                        </div>
                      </td>

                      {/* ── DATES ── */}
                      <td className="py-3 px-3 align-middle">
                        <div className="flex items-start gap-1.5 tabular-nums">
                          <div>
                            <div className="text-[12px] font-semibold text-fg-2 leading-snug">{formatDate(b.dropoff_date)}</div>
                            <div className="text-xs text-fg-4">{b.dropoff_time || "—"}</div>
                          </div>
                          <span className="text-fg-4 text-xs mt-1 font-bold">→</span>
                          <div>
                            <div className="text-[12px] font-semibold text-fg-2 leading-snug">{formatDate(b.pickup_date)}</div>
                            <div className="text-xs text-fg-4">{b.pickup_time || "—"}</div>
                          </div>
                        </div>
                        <div className="text-xs text-fg-4 mt-1 tabular-nums">
                          {detectAirport(b.airport) ?? "—"}
                          {b.service_type ? ` · ${b.service_type.length > 15 ? b.service_type.slice(0, 14) + "…" : b.service_type}` : ""}
                        </div>
                      </td>

                      {/* ── PARTNER ── */}
                      <td className="py-3 px-3 align-middle max-w-[150px]">
                        <div className="text-[12px] font-semibold text-fg-2 truncate leading-snug">
                          {getCompanyName(b.company_id)}
                        </div>
                        {airportMismatch(b) && (
                          <span className="inline-flex items-center gap-0.5 text-xs font-bold text-amber-400 mt-0.5" title={airportMismatch(b) ?? ""}>
                            <AlertCircle className="w-2.5 h-2.5" />wrong airport
                          </span>
                        )}
                        {!b.company_id && (
                          <span className="inline-flex items-center gap-0.5 text-xs font-semibold text-amber-500 mt-0.5">
                            <AlertCircle className="w-2.5 h-2.5" />needs routing
                          </span>
                        )}
                        {b.fees_covered && (
                          <span className="inline-flex items-center gap-0.5 text-xs font-bold text-amber-400 mt-0.5" title="Barrier/exit fee is covered by AeroPark, regardless of operator">
                            <CheckCircle2 className="w-2.5 h-2.5" />fees covered
                          </span>
                        )}
                        {String(b.gclid || "").trim() && (
                          <div>
                            <span className="inline-flex items-center gap-0.5 text-xs font-bold text-sky-400 mt-0.5" title="Came from a Google Ads click (click ID saved). Counts toward Ads conversions.">
                              <Megaphone className="w-2.5 h-2.5" />from Google Ads
                            </span>
                          </div>
                        )}
                      </td>

                      {/* ── REVENUE ── */}
                      <td className="py-3 px-3 align-middle text-right">
                        <span className="text-[13px] font-bold text-fg tabular-nums">
                          £{Number(b.total_price || 0).toFixed(2)}
                        </span>
                      </td>

                      {/* ── COMMISSION ── */}
                      <td className="py-3 px-3 align-middle text-right">
                        <span className="text-[12px] font-semibold text-emerald-400 tabular-nums">
                          £{getCommission(b).amount.toFixed(2)}
                        </span>
                        <div className="text-xs text-fg-4 mt-0.5 tabular-nums">
                          {getCommission(b).label}
                        </div>
                      </td>

                      {/* ── STATUS (inline quick-change select) ── */}
                      <td className="py-3 px-3 align-middle" onClick={(e) => e.stopPropagation()}>
                        <div className="relative flex justify-center">
                          <select
                            value={b.status?.toLowerCase() || "pending"}
                            onChange={(e) => quickStatus(b, e.target.value)}
                            className="absolute inset-0 opacity-0 cursor-pointer w-full h-full z-10"
                            title="Change status"
                          >
                            <option value="pending">Pending</option>
                            <option value="confirmed">Confirmed</option>
                            <option value="parked">Parked</option>
                            <option value="completed">Completed</option>
                            <option value="cancelled">Voided</option>
                          </select>
                          <div className="pointer-events-none flex items-center gap-1">
                            {getTableStatusPill(b.status)}
                            <ChevronDown className="w-2.5 h-2.5 text-fg-4 shrink-0" />
                          </div>
                        </div>
                      </td>

                      {/* ── API SYNC ── */}
                      <td className="py-3 px-3 align-middle">
                        <div className="flex justify-center">
                          {getApiSyncBadge(b)}
                        </div>
                      </td>

                      {/* ── ACTIONS (visible on row hover) ── */}
                      <td className="py-3 px-3 pr-4 align-middle" onClick={(e) => e.stopPropagation()}>
                        <div className="flex items-center justify-end gap-0.5 opacity-60 group-hover/row:opacity-100 transition-opacity duration-100">
                          <button
                            title="Process Refund"
                            onClick={() => processRefund(b)}
                            className="h-7 w-7 rounded-md flex items-center justify-center text-fg-4 hover:text-red-400 hover:bg-red-500/10 transition-colors"
                          >
                            <RefreshCw className="w-3.5 h-3.5" />
                          </button>
                          <button
                            title="Resend Confirmation"
                            onClick={() => sendManualEmail(b, "customer")}
                            className="h-7 w-7 rounded-md flex items-center justify-center text-fg-4 hover:text-blue-400 hover:bg-blue-500/10 transition-colors"
                          >
                            <Mail className="w-3.5 h-3.5" />
                          </button>
                          <button
                            title="Message customer"
                            onClick={() => openMessageCentre(b)}
                            className="h-7 w-7 rounded-md flex items-center justify-center text-fg-4 hover:text-blue-400 hover:bg-blue-500/10 transition-colors"
                          >
                            <Send className="w-3.5 h-3.5" />
                          </button>
                          <button
                            title="Force API Sync"
                            onClick={() => forceApiSync(b)}
                            className="h-7 w-7 rounded-md flex items-center justify-center text-fg-4 hover:text-emerald-400 hover:bg-emerald-500/10 transition-colors"
                          >
                            <Database className="w-3.5 h-3.5" />
                          </button>
                          {b.status?.toLowerCase() === "completed" && (
                            <>
                              <button
                                title="Request review by email"
                                onClick={() => handleRequestReview(b)}
                                className="h-7 w-7 rounded-md flex items-center justify-center text-fg-4 hover:text-amber-400 hover:bg-amber-500/10 transition-colors"
                              >
                                <Star className="w-3.5 h-3.5" />
                              </button>
                              <button
                                title="Request review by SMS"
                                onClick={() => handleRequestReviewSMS(b)}
                                className="h-7 w-7 rounded-md flex items-center justify-center text-fg-4 hover:text-amber-400 hover:bg-amber-500/10 transition-colors"
                              >
                                <Smartphone className="w-3.5 h-3.5" />
                              </button>
                            </>
                          )}
                          <div className="w-px h-4 bg-fg/10 mx-1" />
                          <button
                            title="Edit / amend booking"
                            onClick={() => setEditingBooking(b)}
                            className="h-7 w-7 rounded-md flex items-center justify-center text-fg-4 hover:text-blue-400 hover:bg-blue-500/10 transition-colors"
                          >
                            <Settings2 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            title="Delete record"
                            onClick={() => deleteBooking(b.id, b.booking_ref)}
                            className="h-7 w-7 rounded-md flex items-center justify-center text-fg-4 hover:text-red-400 hover:bg-red-500/10 transition-colors"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {/* Table footer — record count + revenue summary */}
          {displayBookings.length > 0 && (
            <div className="flex items-center justify-between px-5 py-3 border-t border-fg/[0.06] bg-panel-2">
              <span className="text-[11px] text-fg-4 tabular-nums">
                <span className="font-semibold text-fg-2">{displayBookings.length}</span> record{displayBookings.length === 1 ? "" : "s"}
                {activeFilterCount > 0 && <span className="text-blue-500 ml-2">({activeFilterCount} filter{activeFilterCount === 1 ? "" : "s"} active)</span>}
              </span>
              <span className="text-[11px] text-fg-4 tabular-nums flex items-center gap-3">
                <span>Revenue <span className="font-semibold text-fg">£{totalRevenue.toFixed(2)}</span></span>
                <span className="w-px h-3 bg-fg/10" />
                <span>Commission <span className="font-semibold text-emerald-400">£{displayBookings.filter(b => ['confirmed','completed','parked'].includes(b.status?.toLowerCase())).reduce((s, b) => s + getCommission(b).amount, 0).toFixed(2)}</span></span>
              </span>
            </div>
          )}
        </div>

        {/* 🟢 DOSSIER MODAL — full record + all dispatch actions */}
        {viewBooking && (
          <div className="fixed inset-0 z-[200] bg-[#060A14]/80 flex items-center justify-center p-0 sm:p-6 animate-in fade-in duration-150" onClick={() => setViewBooking(null)}>
            <div className="bg-panel border border-fg/10 w-full max-w-2xl sm:rounded-2xl h-full sm:h-auto sm:max-h-[92vh] flex flex-col overflow-hidden relative animate-in zoom-in-95 duration-200" onClick={(e) => e.stopPropagation()}>
              {renderDetail(viewBooking)}
            </div>
          </div>
        )}

        <AdminMobileNav action={{ label: "New booking", Icon: Plus, onClick: () => setShowManualModal(true) }} />
      </main>

      {/* --- 🟢 MODAL: MANUAL BOOKING ENTRY --- */}
      {/* ── PAYMENT LINK GENERATOR MODAL ───────────────────────────────────── */}
      {showPayLinkModal && (
        <div className="fixed inset-0 bg-[#060A14]/80 z-[300] flex items-center justify-center p-0 sm:p-8 overflow-hidden">
          <div className="bg-panel sm:border border-fg/10 w-full max-w-5xl h-full sm:h-auto sm:rounded-2xl sm:max-h-[95vh] flex flex-col overflow-hidden relative">
            <div className="px-5 py-4 sm:px-8 sm:py-6 pt-[calc(env(safe-area-inset-top)+16px)] sm:pt-6 border-b border-fg/[0.08] flex justify-between items-start gap-4 bg-panel-2">
              <div>
                <h2 className="text-xl font-semibold text-fg">Payment link</h2>
                <p className="text-sm text-fg-3 mt-1">Card payment through Stripe. The link lasts 24 hours, and the booking is created when the customer pays.</p>
              </div>
              <button onClick={() => setShowPayLinkModal(false)} aria-label="Close" className="p-2 -mr-2 rounded-lg text-fg-3 hover:text-fg hover:bg-fg/[0.06] shrink-0"><X className="w-5 h-5" /></button>
            </div>

            {payLinkResult ? (
              /* ── RESULT PANEL ── */
              <div className="flex-1 overflow-y-auto p-5 sm:p-8 space-y-8 custom-scrollbar text-fg">
                <div className="bg-emerald-500/10 border border-emerald-500/30 rounded-2xl p-6 flex items-center gap-4">
                  <div className="w-12 h-12 bg-emerald-500/20 rounded-xl flex items-center justify-center shrink-0">
                    <CheckCircle2 className="w-6 h-6 text-emerald-400" />
                  </div>
                  <div>
                    <p className="font-semibold text-lg text-fg">Link ready — {payLinkResult.ref}</p>
                    <p className="text-xs font-bold text-fg-3 mt-0.5">
                      £{Number(payLink.total_price).toFixed(2)} · {payLink.airport} · {payLink.service_type}
                      {payLinkResult.emailSent
                        ? <span className="text-emerald-400"> · ✓ Emailed to {payLink.email}</span>
                        : payLinkSendEmail ? <span className="text-amber-400"> · ⚠ Email failed — share manually</span> : null}
                    </p>
                  </div>
                </div>

                <div className="space-y-2">
                  <label className="text-sm font-medium text-fg-2 block">Payment link</label>
                  <input readOnly value={payLinkResult.url} onFocus={(e) => e.target.select()} className={`${inputStyle} font-mono text-xs`} />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <button onClick={copyPayLink} className="h-14 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-semibold text-xs flex items-center justify-center gap-2 transition-colors">
                    {linkCopied ? <><CheckCircle2 className="w-4 h-4" /> Copied!</> : <><Copy className="w-4 h-4" /> Copy Link</>}
                  </button>
                  <button onClick={sharePayLinkWhatsApp} className="h-14 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-semibold text-xs flex items-center justify-center gap-2 transition-colors">
                    <Send className="w-4 h-4" /> WhatsApp
                  </button>
                  <button onClick={() => { setPayLinkResult(null); }} className="h-14 rounded-xl bg-panel-3 border border-fg/[0.12] hover:border-emerald-500/50 text-fg-2 hover:text-fg font-semibold text-xs flex items-center justify-center gap-2 transition-colors">
                    <Link2 className="w-4 h-4" /> Edit &amp; Regenerate
                  </button>
                </div>

                <p className="text-center text-xs font-bold text-fg-4">
                  When the customer pays, the booking auto-creates on the Live Board with confirmation emails.
                </p>
              </div>
            ) : (
              /* ── EDITABLE FORM — every field ── */
              <form onSubmit={handleGeneratePayLink} autoComplete="off" className="flex-1 overflow-y-auto p-5 sm:p-8 space-y-8 custom-scrollbar text-fg">
                <section className="space-y-6">
                  <div className="flex items-center gap-3">
                    <h3 className="text-base font-semibold text-fg">Customer</h3>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4 md:gap-6">
                    <div className="space-y-2">
                      <label className="text-sm font-medium text-fg-2 block">Full name</label>
                      <input required type="text" value={payLink.full_name} onChange={(e) => setPayLink({ ...payLink, full_name: e.target.value })} className={inputStyle} />
                    </div>
                    <div className="space-y-2">
                      <label className="text-sm font-medium text-fg-2 block">Email</label>
                      <input type="email" required={payLinkSendEmail} value={payLink.email} onChange={(e) => setPayLink({ ...payLink, email: e.target.value })} className={inputStyle} />
                    </div>
                    <div className="space-y-2">
                      <label className="text-sm font-medium text-fg-2 block">Mobile</label>
                      <input type="text" value={payLink.phone_number} onChange={(e) => setPayLink({ ...payLink, phone_number: e.target.value })} className={inputStyle} />
                    </div>
                  </div>
                </section>

                <section className="space-y-6">
                  <div className="flex items-center gap-3">
                    <h3 className="text-base font-semibold text-fg">Vehicle and flight</h3>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-4 gap-6">
                    <div className="space-y-2">
                      <label className="text-sm font-medium text-fg-2 block">Registration</label>
                      <input type="text" value={payLink.license_plate} onChange={(e) => setPayLink({ ...payLink, license_plate: e.target.value.toUpperCase() })} className={inputStyle} />
                    </div>
                    <div className="space-y-2">
                      <label className="text-sm font-medium text-fg-2 block">Make and model</label>
                      <input type="text" value={payLink.car_make} onChange={(e) => setPayLink({ ...payLink, car_make: e.target.value })} className={inputStyle} />
                    </div>
                    <div className="space-y-2">
                      <label className="text-sm font-medium text-fg-2 block">Colour</label>
                      <input type="text" value={payLink.car_color} onChange={(e) => setPayLink({ ...payLink, car_color: e.target.value })} className={inputStyle} />
                    </div>
                    <div className="space-y-2">
                      <label className="text-sm font-medium text-fg-2 block">Return flight</label>
                      <input type="text" value={payLink.flight_number} onChange={(e) => setPayLink({ ...payLink, flight_number: e.target.value.toUpperCase() })} className={inputStyle} />
                    </div>
                  </div>
                </section>

                <section className="space-y-6">
                  <div className="flex items-center gap-3">
                    <h3 className="text-base font-semibold text-fg">Trip</h3>
                  </div>
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-6 tabular-nums">
                    <div className="space-y-2">
                      <label className="text-sm font-medium text-fg-2 block">Drop-off date</label>
                      <input required type="date" value={payLink.dropoff_date} onChange={(e) => setPayLink({ ...payLink, dropoff_date: e.target.value })} className={`${inputStyle} `} />
                    </div>
                    <div className="space-y-2">
                      <label className="text-sm font-medium text-fg-2 block">Time</label>
                      <input type="time" value={payLink.dropoff_time} onChange={(e) => setPayLink({ ...payLink, dropoff_time: e.target.value })} className={`${inputStyle} `} />
                    </div>
                    <div className="space-y-2">
                      <label className="text-sm font-medium text-fg-2 block">Return date</label>
                      <input required type="date" value={payLink.pickup_date} onChange={(e) => setPayLink({ ...payLink, pickup_date: e.target.value })} className={`${inputStyle} `} />
                    </div>
                    <div className="space-y-2">
                      <label className="text-sm font-medium text-fg-2 block">Time</label>
                      <input type="time" value={payLink.pickup_time} onChange={(e) => setPayLink({ ...payLink, pickup_time: e.target.value })} className={`${inputStyle} `} />
                    </div>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4 md:gap-6">
                    <div className="space-y-2">
                      <label className="text-sm font-medium text-fg-2 block">Airport</label>
                      <div className="relative">
                        <select value={payLink.airport} onChange={(e) => setPayLink({ ...payLink, airport: e.target.value, terminal: e.target.value.includes("Luton") ? "Main Terminal" : "Terminal 2" })} className={`${inputStyle} appearance-none cursor-pointer pr-10`}>
                          <option value="Luton Airport (LTN)">Luton (LTN)</option>
                          <option value="Heathrow (LHR)">Heathrow (LHR)</option>
                        </select>
                        <ChevronDown className="absolute right-4 top-1/2 -translate-y-1/2 w-4 h-4 text-fg-4 pointer-events-none" />
                      </div>
                    </div>
                    <div className="space-y-2">
                      <label className="text-sm font-medium text-fg-2 block">Terminal</label>
                      <input type="text" value={payLink.terminal} onChange={(e) => setPayLink({ ...payLink, terminal: e.target.value })} className={inputStyle} />
                    </div>
                    <div className="space-y-2">
                      <label className="text-sm font-medium text-fg-2 block">Service</label>
                      <div className="relative">
                        <select value={payLink.service_type} onChange={(e) => setPayLink({ ...payLink, service_type: e.target.value })} className={`${inputStyle} appearance-none cursor-pointer pr-10`}>
                          <option value="Meet & Greet">Meet &amp; Greet</option>
                          <option value="Park & Ride">Park &amp; Ride</option>
                          <option value="AeroPark Exclusive">AeroPark Exclusive (VIP)</option>
                          <option value="Hotel & Parking">Hotel &amp; Parking</option>
                        </select>
                        <ChevronDown className="absolute right-4 top-1/2 -translate-y-1/2 w-4 h-4 text-fg-4 pointer-events-none" />
                      </div>
                    </div>
                  </div>
                </section>

                <section className="space-y-6">
                  <div className="flex items-center gap-3">
                    <h3 className="text-base font-semibold text-fg">Price and operator</h3>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4 md:gap-6">
                    <div className="space-y-2">
                      <label className="text-sm font-medium text-fg-2 block">Amount to charge (£)</label>
                      <input required type="number" min="1" max="3000" step="0.01" value={payLink.total_price} onChange={(e) => setPayLink({ ...payLink, total_price: e.target.value })} className={`${inputStyle} text-lg`} placeholder="0.00" />
                    </div>
                    <div className="space-y-2">
                      <label className="text-sm font-medium text-fg-2 block">Operator</label>
                      <div className="relative">
                        <select value={payLink.company_id} onChange={(e) => setPayLink({ ...payLink, company_id: e.target.value })} className={`${inputStyle} appearance-none cursor-pointer pr-10`}>
                          <option value="ALL">Not assigned yet</option>
                          {assignableTo(companies, detectAirport(payLink.airport)).map((c: any) => <option key={c.id} value={c.id}>{operatorLabel(c, companies)}</option>)}
                        </select>
                        <ChevronDown className="absolute right-4 top-1/2 -translate-y-1/2 w-4 h-4 text-fg-4 pointer-events-none" />
                      </div>
                    </div>
                    <div className="space-y-2">
                      <label className="text-sm font-medium text-fg-2 block">Fast Track passes</label>
                      <input type="number" min="0" max="9" value={payLink.fast_track_count} onChange={(e) => setPayLink({ ...payLink, fast_track_count: Number(e.target.value) || 0 })} className={inputStyle} />
                    </div>
                  </div>

                  <div className="space-y-2 lg:col-span-1 mt-4">
                    <label className="text-sm font-medium text-fg-2 block">Attendant fee (£)</label>
                    <div className="relative">
                      <Wallet className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-blue-600" />
                      <input type="number" step="0.01" min="0" value={payLink.attendant_commission || 0} onChange={(e) => setPayLink({ ...payLink, attendant_commission: parseFloat(e.target.value) || 0 })} className={`${inputStyle} pl-12 text-blue-400 text-lg`} />
                    </div>
                    <p className="text-xs text-fg-4 leading-snug">Hidden from provider; shown in financials only.</p>
                  </div>

                  <div className="space-y-2 lg:col-span-1 mt-4">
                    <label className="text-sm font-medium text-fg-2 block">Our commission (%)</label>
                    <div className="relative">
                      <Wallet className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-emerald-600" />
                      <input type="number" step="1" min="0" max="100" value={payLink.commission_percentage || 30} onChange={(e) => setPayLink({ ...payLink, commission_percentage: Number(e.target.value) || 30 })} className={`${inputStyle} pl-12 text-emerald-400 text-lg`} />
                    </div>
                    <p className="text-xs text-fg-4 leading-snug">Shown on invoice + provider email. Operator keeps the rest.</p>
                  </div>

                  <label className="flex items-center gap-3 bg-panel-3 border border-fg/[0.12] rounded-xl px-5 py-4 cursor-pointer hover:border-emerald-500/40 transition-colors mt-4 lg:col-span-full">
                    <input type="checkbox" checked={payLinkSendEmail} onChange={(e) => setPayLinkSendEmail(e.target.checked)} className="w-4 h-4 accent-emerald-500" />
                    <Mail className="w-4 h-4 text-emerald-400" />
                    <span className="text-xs font-bold text-fg-2">Email the payment link to the customer automatically</span>
                  </label>
                </section>

                <div className="pt-2 pb-4">
                  <button type="submit" disabled={isGeneratingLink} className="w-full h-16 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:bg-panel-4 disabled:text-fg-4 text-white font-semibold text-sm flex items-center justify-center gap-3 transition-colors">
                    {isGeneratingLink
                      ? <><Loader2 className="w-5 h-5 animate-spin" /> Creating secure link…</>
                      : <><Link2 className="w-5 h-5" /> Generate Payment Link{payLink.total_price ? ` — £${Number(payLink.total_price).toFixed(2)}` : ""}</>}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {showManualModal && (
        <div className="fixed inset-0 bg-[#060A14]/80 z-[300] flex items-center justify-center p-0 sm:p-8 overflow-hidden">
          <div className="bg-panel sm:border border-fg/10 w-full max-w-5xl h-full sm:h-auto sm:rounded-2xl sm:max-h-[95vh] flex flex-col overflow-hidden relative">
            <div className="px-5 py-4 sm:px-8 sm:py-6 pt-[calc(env(safe-area-inset-top)+16px)] sm:pt-6 border-b border-fg/[0.08] flex justify-between items-start gap-4 bg-panel-2">
              <div>
                <h2 className="text-xl font-semibold text-fg">New booking</h2>
                <p className="text-sm text-fg-3 mt-1">For bookings taken by phone or paid another way. No payment is taken.</p>
              </div>
              <button onClick={() => setShowManualModal(false)} aria-label="Close" className="p-2 -mr-2 rounded-lg text-fg-3 hover:text-fg hover:bg-fg/[0.06] shrink-0"><X className="w-5 h-5" /></button>
            </div>
            
            <form onSubmit={handleCreateManualBooking} autoComplete="off" className="flex-1 overflow-y-auto p-5 sm:p-8 space-y-8 custom-scrollbar text-fg">
              <section className="space-y-6">
                <div className="flex items-center gap-3">
                   <h3 className="text-base font-semibold text-fg">Customer</h3>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4 md:gap-6">
                  <div className="space-y-2">
                    <label className="text-sm font-medium text-fg-2 block">Full name</label>
                    <input required type="text" value={newBooking.full_name || ''} onChange={(e) => setNewBooking({...newBooking, full_name: e.target.value})} className={inputStyle} />
                  </div>
                  <div className="space-y-2">
                    <label className="text-sm font-medium text-fg-2 block">Email</label>
                    <input type="email" value={newBooking.email || ''} onChange={(e) => setNewBooking({...newBooking, email: e.target.value})} className={inputStyle} />
                  </div>
                  <div className="space-y-2">
                    <label className="text-sm font-medium text-fg-2 block">Mobile</label>
                    <input type="text" value={newBooking.phone_number || ''} onChange={(e) => setNewBooking({...newBooking, phone_number: e.target.value})} className={inputStyle} />
                  </div>
                </div>
              </section>

              <section className="space-y-6">
                <div className="flex items-center gap-3">
                   <h3 className="text-base font-semibold text-fg">Vehicle and flight</h3>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4 md:gap-6">
                  <div className="space-y-2">
                    <label className="text-sm font-medium text-fg-2 block">Registration</label>
                    <input required type="text" value={newBooking.license_plate || ''} onChange={(e) => setNewBooking({...newBooking, license_plate: e.target.value.toUpperCase()})} className={yellowInputStyle} />
                  </div>
                  <div className="space-y-2">
                    <label className="text-sm font-medium text-fg-2 block">Make, model and colour</label>
                    <input type="text" value={newBooking.car_make || ''} onChange={(e) => setNewBooking({...newBooking, car_make: e.target.value})} className={inputStyle} />
                  </div>
                  <div className="space-y-2">
                    <label className="text-sm font-medium text-fg-2 block">Outbound flight</label>
                    <input type="text" value={newBooking.flight_number || ''} onChange={(e) => setNewBooking({...newBooking, flight_number: e.target.value.toUpperCase()})} className={inputStyle} />
                  </div>
                </div>
              </section>

              <section className="space-y-6 pt-2">
                <div className="flex items-center gap-3">
                   <h3 className="text-base font-semibold text-fg">Trip</h3>
                </div>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-6 tabular-nums">
                  <div className="space-y-2">
                    <label className="text-sm font-medium text-fg-2 block">Drop-off date</label>
                    <input required type="date" value={newBooking.dropoff_date || ''} onChange={(e) => setNewBooking({...newBooking, dropoff_date: e.target.value})} className={`${inputStyle} `} />
                  </div>
                  <div className="space-y-2">
                    <label className="text-sm font-medium text-fg-2 block">Time</label>
                    <input type="time" value={newBooking.dropoff_time || ''} onChange={(e) => setNewBooking({...newBooking, dropoff_time: e.target.value})} className={`${inputStyle} `} />
                  </div>
                  <div className="space-y-2">
                    <label className="text-sm font-medium text-fg-2 block">Return date</label>
                    <input required type="date" value={newBooking.pickup_date || ''} onChange={(e) => setNewBooking({...newBooking, pickup_date: e.target.value})} className={`${inputStyle} `} />
                  </div>
                  <div className="space-y-2">
                    <label className="text-sm font-medium text-fg-2 block">Time</label>
                    <input type="time" value={newBooking.pickup_time || ''} onChange={(e) => setNewBooking({...newBooking, pickup_time: e.target.value})} className={`${inputStyle} `} />
                  </div>
                </div>
              </section>

              <section className="space-y-6 pt-2">
                <div className="flex items-center gap-3">
                   <h3 className="text-base font-semibold text-fg">Price and operator</h3>
                </div>
                
                <div className="grid grid-cols-2 md:grid-cols-4 gap-6">
                  <div className="space-y-2">
                    <label className="text-sm font-medium text-fg-2 block">Operator</label>
                    <div className="relative">
                      <select value={newBooking.company_id || ''} onChange={(e) => setNewBooking({...newBooking, company_id: e.target.value})} className={selectStyle}>
                        <option value="ALL">Not assigned yet</option>
                        {assignableTo(companies, detectAirport(newBooking.airport)).map((c: any) => <option key={c.id} value={c.id}>{operatorLabel(c, companies)}</option>)}
                      </select>
                      <ChevronDown className="absolute right-4 top-1/2 -translate-y-1/2 w-4 h-4 text-fg-4 pointer-events-none" />
                    </div>
                  </div>
                  <div className="space-y-2">
                    <label className="text-sm font-medium text-fg-2 block">Service</label>
                    <div className="relative">
                      <select value={newBooking.service_type || ''} onChange={(e) => setNewBooking({...newBooking, service_type: e.target.value})} className={selectStyle}>
                        <option value="Meet & Greet">Meet & Greet</option>
                        <option value="Park & Ride">Park & Ride</option>
                        <option value="Hotel & Parking">Hotel & Parking</option>
                      </select>
                      <ChevronDown className="absolute right-4 top-1/2 -translate-y-1/2 w-4 h-4 text-fg-4 pointer-events-none" />
                    </div>
                  </div>

                  <div className="space-y-2">
                    <label className="text-sm font-medium text-fg-2 block">Fast Track passes</label>
                    <div className="relative">
                       <Zap className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-amber-600" />
                       <input type="number" min="0" value={newBooking.fast_track_count || 0} onChange={(e) => setNewBooking({...newBooking, fast_track_count: parseInt(e.target.value) || 0})} className={`${inputStyle} pl-12 text-amber-400 text-xl`} />
                    </div>
                  </div>

                  <div className="space-y-2">
                    <label className="text-sm font-medium text-fg-2 block">Price (£)</label>
                    <div className="relative">
                       <Wallet className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-emerald-600" />
                       <input type="number" step="0.01" value={newBooking.total_price || 0} onChange={(e) => setNewBooking({...newBooking, total_price: parseFloat(e.target.value) || 0})} className={`${inputStyle} pl-12 text-emerald-400 text-xl`} />
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-2 md:grid-cols-3 gap-6 pt-2">
                  <div className="space-y-2">
                    <label className="text-sm font-medium text-fg-2 block">Attendant fee (£)</label>
                    <div className="relative">
                      <Wallet className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-blue-600" />
                      <input type="number" step="0.01" min="0" value={newBooking.attendant_commission || 0} onChange={(e) => setNewBooking({...newBooking, attendant_commission: parseFloat(e.target.value) || 0})} className={`${inputStyle} pl-12 text-blue-400`} />
                    </div>
                    <p className="text-xs text-fg-4 font-bold ml-1">Not shown to the operator</p>
                  </div>

                  <div className="space-y-2">
                    <label className="text-sm font-medium text-fg-2 block">Our commission (%)</label>
                    <div className="relative">
                      <Wallet className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-emerald-600" />
                      <input type="number" step="1" min="0" max="100" value={newBooking.commission_percentage || 30} onChange={(e) => setNewBooking({...newBooking, commission_percentage: Number(e.target.value) || 30})} className={`${inputStyle} pl-12 text-emerald-400`} />
                    </div>
                    <p className="text-xs text-fg-4 font-bold ml-1">On invoice + email</p>
                  </div>
                </div>
              </section>
            </form>
            
            <div className="p-4 sm:p-6 pb-[calc(env(safe-area-inset-bottom)+16px)] bg-panel-2 border-t border-fg/[0.08] flex gap-3">
               <button onClick={() => setShowManualModal(false)} className="px-8 py-4 text-fg-3 font-bold text-xs hover:text-fg transition-colors">Cancel</button>
               <button disabled={isSaving} onClick={handleCreateManualBooking} className="flex-1 bg-blue-600 hover:bg-blue-500 py-4 rounded-xl font-bold text-sm text-white transition-colors flex items-center justify-center gap-2">
                {isSaving ? <Loader2 className="animate-spin w-4 h-4" /> : <Save className="w-4 h-4"/>} Commit Deployment
              </button>
            </div>
          </div>
        </div>
      )}

      {/* --- 🟢 MODAL: MODIFY LIVE RECORD --- */}
      {editingBooking && (
        <div className="fixed inset-0 bg-[#060A14]/80 z-[300] flex items-center justify-center p-0 sm:p-8 overflow-hidden">
          <div className="bg-panel sm:border border-fg/10 w-full max-w-4xl h-full sm:h-auto sm:rounded-2xl sm:max-h-[95vh] flex flex-col overflow-hidden relative">
            <div className="px-5 py-4 sm:px-8 sm:py-6 pt-[calc(env(safe-area-inset-top)+16px)] sm:pt-6 border-b border-fg/[0.08] flex justify-between items-start gap-4 bg-panel-2">
              <div>
                <h2 className="text-xl font-semibold text-fg">Edit booking</h2>
                <p className="text-sm text-fg-3 mt-1"><span className="font-mono">{editingBooking?.booking_ref || ''}</span></p>
              </div>
              <button onClick={() => setEditingBooking(null)} aria-label="Close" className="p-2 -mr-2 rounded-lg text-fg-3 hover:text-fg hover:bg-fg/[0.06] shrink-0"><X className="w-5 h-5" /></button>
            </div>
            
            <form onSubmit={handleUpdateBooking} className="flex-1 overflow-y-auto p-5 sm:p-8 space-y-8 custom-scrollbar text-fg">
               <div className="grid grid-cols-1 md:grid-cols-3 gap-4 md:gap-6">
                  <div className="space-y-2"><label className="text-sm font-medium text-fg-2 block">Full name</label><input required type="text" value={editingBooking?.full_name || ''} onChange={(e) => setEditingBooking({...editingBooking, full_name: e.target.value})} className={inputStyle} /></div>
                  <div className="space-y-2"><label className="text-sm font-medium text-fg-2 block">Email</label><input type="email" value={editingBooking?.email || ''} onChange={(e) => setEditingBooking({...editingBooking, email: e.target.value})} className={inputStyle} /></div>
                  <div className="space-y-2"><label className="text-sm font-medium text-fg-2 block">Registration</label><input required type="text" value={editingBooking?.license_plate || ''} onChange={(e) => setEditingBooking({...editingBooking, license_plate: e.target.value.toUpperCase()})} className={yellowInputStyle} /></div>
               </div>
              
               <div className="grid grid-cols-2 md:grid-cols-4 gap-6 pt-6 border-t border-fg/[0.08]">
                 <div className="space-y-2">
                   <label className="text-sm font-medium text-fg-2">Drop-off date</label>
                   <input type="date" value={editingBooking?.dropoff_date || ''} onChange={(e) => setEditingBooking({...editingBooking, dropoff_date: e.target.value})} className={`${inputStyle} `} />
                 </div>
                 <div className="space-y-2">
                   <label className="text-sm font-medium text-fg-2">Drop-off time</label>
                   <input type="time" value={editingBooking?.dropoff_time || ''} onChange={(e) => setEditingBooking({...editingBooking, dropoff_time: e.target.value})} className={`${inputStyle} `} />
                 </div>
                 <div className="space-y-2">
                   <label className="text-sm font-medium text-fg-2">Return date</label>
                   <input type="date" value={editingBooking?.pickup_date || ''} onChange={(e) => setEditingBooking({...editingBooking, pickup_date: e.target.value})} className={`${inputStyle} `} />
                 </div>
                 <div className="space-y-2">
                   <label className="text-sm font-medium text-fg-2">Return time</label>
                   <input type="time" value={editingBooking?.pickup_time || ''} onChange={(e) => setEditingBooking({...editingBooking, pickup_time: e.target.value})} className={`${inputStyle} `} />
                 </div>
               </div>

              <div className="grid grid-cols-2 lg:grid-cols-5 gap-6 pt-6 border-t border-fg/[0.08]">
                <div className="space-y-2 lg:col-span-1">
                  <label className="text-sm font-medium text-fg-2 block">Operator</label>
                  <div className="relative">
                    <select value={editingBooking?.company_id || 'ALL'} onChange={(e) => setEditingBooking({...editingBooking, company_id: e.target.value === 'ALL' ? null : e.target.value})} className={selectStyle}>
                      <option value="ALL">Not assigned yet</option>
                      {assignableTo(companies, detectAirport(editingBooking?.airport)).map((c: any) => <option key={c.id} value={c.id}>{operatorLabel(c, companies)}</option>)}
                    </select>
                    <ChevronDown className="absolute right-4 top-1/2 -translate-y-1/2 w-4 h-4 text-fg-4 pointer-events-none" />
                  </div>
                </div>

                <div className="space-y-2 lg:col-span-1">
                  <label className="text-sm font-medium text-fg-2 block">Service</label>
                  <div className="relative">
                    <select value={editingBooking?.service_type || "Meet & Greet"} onChange={(e) => setEditingBooking({...editingBooking, service_type: e.target.value})} className={selectStyle}>
                      <option value="Meet & Greet">Meet &amp; Greet</option>
                      <option value="Park & Ride">Park &amp; Ride</option>
                      <option value="Hotel & Parking">Hotel</option>
                    </select>
                    <ChevronDown className="absolute right-4 top-1/2 -translate-y-1/2 w-4 h-4 text-fg-4 pointer-events-none" />
                  </div>
                </div>

                <div className="space-y-2 lg:col-span-1">
                  <label className="text-sm font-medium text-fg-2 block">Status</label>
                  <div className="relative">
                    <select value={editingBooking?.status || ''} onChange={(e) => setEditingBooking({...editingBooking, status: e.target.value})} className={selectStyle}>
                      <option value="pending">Pending</option>
                      <option value="confirmed">Confirmed</option>
                      <option value="parked">Parked</option>
                      <option value="completed">Completed</option>
                      <option value="cancelled">Voided</option>
                    </select>
                    <ChevronDown className="absolute right-4 top-1/2 -translate-y-1/2 w-4 h-4 text-fg-4 pointer-events-none" />
                  </div>
                </div>

                <div className="space-y-2 lg:col-span-1">
                  <label className="text-sm font-medium text-fg-2 block">Fast Track</label>
                  <div className="relative">
                     <Zap className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-amber-600" />
                     <input type="number" min="0" value={editingBooking?.fast_track_count || 0} onChange={(e) => setEditingBooking({...editingBooking, fast_track_count: parseInt(e.target.value) || 0})} className={`${inputStyle} pl-12 text-amber-400 text-xl`} />
                  </div>
                </div>

                <div className="space-y-2 lg:col-span-1">
                  <label className="text-sm font-medium text-fg-2 block">Price (£)</label>
                  <div className="relative group">
                    <Wallet className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-emerald-600" />
                    <input type="number" step="0.01" value={editingBooking?.total_price || 0} onChange={(e) => setEditingBooking({...editingBooking, total_price: parseFloat(e.target.value) || 0})} className={`${inputStyle} pl-12 text-emerald-400 text-xl`} />
                  </div>
                </div>

                <div className="space-y-2 lg:col-span-1">
                  <label className="text-sm font-medium text-fg-2 block">Attendant fee (£)</label>
                  <div className="relative">
                    <Wallet className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-blue-600" />
                    <input type="number" step="0.01" min="0" value={editingBooking?.attendant_commission || 0} onChange={(e) => setEditingBooking({...editingBooking, attendant_commission: parseFloat(e.target.value) || 0})} className={`${inputStyle} pl-12 text-blue-400 text-xl`} />
                  </div>
                  <p className="text-xs text-fg-4 leading-snug">Deducted from the provider&rsquo;s payout &amp; hidden from them. Leave 0 if none.</p>
                </div>

                <div className="space-y-2 lg:col-span-1">
                  <label className="text-sm font-medium text-fg-2 block">Our commission (%)</label>
                  <div className="relative">
                    <Wallet className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-emerald-600" />
                    <input type="number" step="1" min="0" max="100" value={editingBooking?.commission_percentage || 30} onChange={(e) => setEditingBooking({...editingBooking, commission_percentage: Number(e.target.value) || 30})} className={`${inputStyle} pl-12 text-emerald-400 text-xl`} />
                  </div>
                  <p className="text-xs text-fg-4 leading-snug">Shown on invoice &amp; provider email. Operator keeps the rest.</p>
                </div>

                <div className="space-y-2 lg:col-span-1">
                  <label className="text-sm font-medium text-fg-2 block">Fees covered</label>
                  <label className={`${inputStyle} flex items-center gap-2 cursor-pointer select-none`}>
                    <input type="checkbox" checked={!!editingBooking?.fees_covered} onChange={(e) => setEditingBooking({...editingBooking, fees_covered: e.target.checked})} className="w-4 h-4 accent-amber-500" />
                    <CheckCircle2 className="w-4 h-4 text-amber-500" />
                    <span className="text-amber-300 text-[13px] font-bold">{editingBooking?.fees_covered ? "On" : "Off"}</span>
                  </label>
                  <p className="text-xs text-fg-4 leading-snug">Barrier/exit fee is on us, whoever ends up handling the car. Set automatically for Exclusive bookings.</p>
                </div>
              </div>

              <div className="grid grid-cols-2 md:grid-cols-4 gap-6 pt-6 border-t border-fg/[0.08]">
                {[
                  {l: 'Terminal', k: 'terminal', icon: MapPin},
                  {l: 'Flight number', k: 'flight_number', icon: Plane},
                  {l: 'Make and model', k: 'car_make', icon: Car},
                  {l: 'Colour', k: 'car_color', icon: Tags}
                ].map(field => (
                  <div key={field.k} className="space-y-2">
                    <label className="text-sm font-medium text-fg-2 flex items-center gap-1.5"><field.icon className="w-3 h-3"/> {field.l}</label>
                    <input type="text" value={editingBooking?.[field.k] || ''} onChange={(e) => setEditingBooking({...editingBooking, [field.k]: e.target.value})} className={inputStyle} />
                  </div>
                ))}
              </div>
            </form>
            
            <div className="p-4 sm:p-6 pb-[calc(env(safe-area-inset-bottom)+16px)] bg-panel-2 border-t border-fg/[0.08] flex gap-3">
               <button onClick={() => setEditingBooking(null)} className="px-8 py-4 text-fg-3 font-bold text-xs hover:text-fg transition-colors">Cancel</button>
               <button disabled={isSaving} onClick={handleUpdateBooking} className="flex-1 bg-amber-600 hover:bg-amber-500 py-4 rounded-xl font-bold text-sm text-white transition-colors flex items-center justify-center gap-2">
                {isSaving ? <Loader2 className="animate-spin w-4 h-4" /> : <Save className="w-4 h-4"/>} Authorize Update
              </button>
            </div>
          </div>
        </div>
      )}

      {/* --- 🟢 MESSAGE CENTRE --- */}
      {msgBooking && (
        <div className="fixed inset-0 bg-canvas/95 z-[300] flex items-start md:items-center justify-center p-4 overflow-y-auto">
          <div className="bg-panel border border-fg/[0.08] w-full max-w-3xl rounded-xl overflow-hidden animate-in zoom-in-95 duration-200 my-8">

            {/* Header */}
            <div className="p-6 border-b border-fg/[0.08] flex justify-between items-center bg-panel-2 relative">
              <div>
                <h2 className="text-xl font-semibold text-fg tracking-tight flex items-center gap-2">
                  <MessageCircle className="w-5 h-5 text-blue-400" /> Message Centre
                </h2>
                <p className="text-xs font-bold text-fg-3 mt-1">
                  {msgBooking.full_name || "Customer"} · {msgBooking.booking_ref} · {msgBooking.phone_number || "no number"}
                </p>
              </div>
              <button onClick={() => setMsgBooking(null)} className="p-2 bg-panel-3 rounded-xl text-fg-3 hover:text-fg border border-fg/[0.12]">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 md:p-8 space-y-6">

              {!(msgBooking.phone_number || "").trim() && (
                <div className="p-4 bg-amber-500/10 border border-amber-500/20 rounded-xl text-amber-400 text-xs font-bold">
                  This booking has no phone number — add one in Edit before messaging.
                </div>
              )}

              {/* Template picker */}
              <div>
                <label className="text-xs font-semibold text-fg-4 block mb-3">Template</label>
                <div className="flex flex-wrap gap-2">
                  {MESSAGE_TEMPLATES.map((t) => (
                    <button
                      key={t.id}
                      onClick={() => applyTemplate(t.id)}
                      title={t.hint}
                      className={`px-3 py-2 rounded-lg text-xs font-semibold border transition-colors ${
                        msgTemplate === t.id
                          ? "bg-blue-600 border-blue-500 text-white"
                          : "bg-panel-3 border-fg/[0.12] text-fg-3 hover:text-fg hover:border-fg/[0.18]"
                      }`}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>
                <p className="text-xs text-fg-4 font-bold mt-2">
                  {MESSAGE_TEMPLATES.find((t) => t.id === msgTemplate)?.hint}
                </p>
              </div>

              {/* Editable body */}
              <div>
                <label className="text-xs font-semibold text-fg-4 block mb-2">Message</label>
                <textarea
                  value={msgBody}
                  onChange={(e) => { setMsgBody(e.target.value); if (msgTemplate !== "custom") setMsgTemplate("custom"); }}
                  rows={6}
                  placeholder="Write your message…"
                  className="w-full bg-panel-3 border border-fg/[0.12] hover:border-blue-500/50 rounded-xl px-5 py-4 text-sm text-fg font-medium leading-relaxed outline-none focus:ring-2 focus:ring-blue-500/50 transition-colors resize-y placeholder:text-fg-4"
                />
                {(() => {
                  const info = smsInfo(msgBody);
                  return (
                    <div className="flex flex-wrap items-center gap-3 mt-2 text-xs font-bold">
                      <span className="text-fg-4">{info.chars} chars</span>
                      <span className={info.segments > 2 ? "text-amber-400" : "text-fg-4"}>
                        {info.segments} SMS segment{info.segments === 1 ? "" : "s"}
                      </span>
                      {info.unicode && (
                        <span className="text-amber-400">
                          Contains emoji/special characters — halves the SMS limit and costs more
                        </span>
                      )}
                    </div>
                  );
                })()}
              </div>

              {/* Actions */}
              <div className="flex flex-col sm:flex-row gap-3">
                <button
                  onClick={sendMessageSMS}
                  disabled={msgSending || !msgBody.trim() || !(msgBooking.phone_number || "").trim()}
                  className="flex-1 bg-blue-600 hover:bg-blue-500 disabled:opacity-40 disabled:cursor-not-allowed text-white py-4 rounded-xl text-xs font-semibold transition-colors flex items-center justify-center gap-2"
                >
                  {msgSending ? <Loader2 className="animate-spin w-4 h-4" /> : <Send className="w-4 h-4" />} Send SMS
                </button>
                <button
                  onClick={sendMessageWhatsApp}
                  disabled={!msgBody.trim() || !(msgBooking.phone_number || "").trim()}
                  className="flex-1 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 disabled:cursor-not-allowed text-white py-4 rounded-xl text-xs font-semibold transition-colors flex items-center justify-center gap-2"
                >
                  <MessageCircle className="w-4 h-4" /> Open In WhatsApp
                </button>
                <button
                  onClick={() => { navigator.clipboard?.writeText(msgBody.trim()); notify("success", "Message copied."); }}
                  disabled={!msgBody.trim()}
                  className="px-6 py-4 bg-panel-3 hover:bg-panel-4 disabled:opacity-40 border border-fg/[0.12] text-fg-2 rounded-xl text-xs font-semibold transition-colors flex items-center justify-center gap-2"
                >
                  <Copy className="w-4 h-4" /> Copy
                </button>
              </div>

              {/* History */}
              <div className="border-t border-fg/[0.08] pt-6">
                <div className="flex items-center justify-between mb-4">
                  <h3 className="text-xs font-semibold text-fg-3">SMS history</h3>
                  <button
                    onClick={() => msgBooking.booking_ref && loadMessageHistory(msgBooking.booking_ref)}
                    className="text-xs font-semibold text-fg-4 hover:text-fg flex items-center gap-1.5"
                  >
                    <RefreshCw className={`w-3 h-3 ${msgHistoryLoading ? "animate-spin" : ""}`} /> Refresh
                  </button>
                </div>

                {msgHistoryLoading && msgHistory.length === 0 && (
                  <p className="text-fg-4 text-xs font-bold py-6 text-center">Loading…</p>
                )}
                {!msgHistoryLoading && msgHistoryError && (
                  <p className="text-amber-400 text-xs font-bold py-4 text-center">{msgHistoryError}</p>
                )}
                {!msgHistoryLoading && !msgHistoryError && msgHistory.length === 0 && (
                  <p className="text-fg-4 text-xs font-bold py-6 text-center">No SMS sent to this customer yet.</p>
                )}

                <div className="space-y-3 max-h-[30vh] overflow-y-auto">
                  {msgHistory.map((m) => {
                    const failed = ["failed", "undelivered"].includes(String(m.status));
                    const inbound = m.direction === "inbound";
                    return (
                      <div
                        key={m.sid}
                        className={`p-4 rounded-xl border text-xs leading-relaxed ${
                          inbound
                            ? "bg-panel-2 border-fg/[0.12] text-fg-2"
                            : failed
                            ? "bg-red-500/5 border-red-500/20 text-fg-2"
                            : "bg-panel-3 border-fg/[0.08] text-fg-2"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-3 mb-1.5">
                          <span className={`text-xs font-semibold ${inbound ? "text-emerald-400" : "text-fg-4"}`}>
                            {inbound ? "Customer replied" : "Sent"}
                          </span>
                          <span className={`text-xs font-semibold ${failed ? "text-red-400" : "text-fg-4"}`}>
                            {m.status}{m.sentAt ? ` · ${new Date(m.sentAt).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}` : ""}
                          </span>
                        </div>
                        <p className="whitespace-pre-wrap">{m.body}</p>
                        {failed && m.errorMessage && (
                          <p className="text-red-400 text-xs font-bold mt-2">{m.errorMessage}</p>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

            </div>
          </div>
        </div>
      )}

      {/* --- 🟢 CONFIRM DIALOG --- */}
      {confirmState && (
        <div className="fixed inset-0 bg-[#060A14]/80 z-[400] flex items-center justify-center p-4">
          <div className="bg-panel border border-fg/10 w-full max-w-md rounded-2xl overflow-hidden animate-in zoom-in-95 duration-200">
            <div className="p-7">
              <div className="flex items-start gap-4">
                <div className={`w-11 h-11 shrink-0 rounded-xl flex items-center justify-center border ${confirmState.danger ? 'bg-red-500/10 border-red-500/20 text-red-400' : 'bg-blue-500/10 border-blue-500/20 text-blue-400'}`}>
                  <AlertCircle className="w-6 h-6" />
                </div>
                <div className="flex-1">
                  <h3 className="text-lg font-semibold text-fg tracking-tight">{confirmState.title}</h3>
                  <p className="text-sm font-medium text-fg-3 mt-1.5 leading-relaxed">{confirmState.body}</p>
                </div>
              </div>
            </div>
            <div className="px-7 py-5 bg-panel-2 border-t border-fg/[0.08] flex gap-3 justify-end">
              <button onClick={() => setConfirmState(null)} className="px-5 py-3 text-fg-3 font-bold text-xs hover:text-fg transition-colors">Cancel</button>
              <button
                onClick={() => { const fn = confirmState.onConfirm; setConfirmState(null); fn(); }}
                className={`px-6 py-3 rounded-xl font-semibold text-xs text-white transition-colors ${confirmState.danger ? 'bg-red-600 hover:bg-red-500' : 'bg-blue-600 hover:bg-blue-500'}`}
              >
                {confirmState.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* --- 🟢 TOAST STACK --- */}
      <div className="fixed bottom-6 right-6 z-[500] flex flex-col gap-3 pointer-events-none">
        {toasts.map((t) => (
          <div
            key={t.id}
            className={`pointer-events-auto flex items-center gap-3 px-5 py-4 rounded-xl border bg-panel-2 animate-in slide-in-from-right-8 duration-300 max-w-sm ${
              t.type === 'success' ? 'border-emerald-500/30 text-emerald-300'
              : t.type === 'error' ? 'border-red-500/30 text-red-300'
              : 'border-blue-500/30 text-blue-300'
            }`}
          >
            {t.type === 'success' ? <CheckCircle2 className="w-5 h-5 shrink-0" />
              : t.type === 'error' ? <XCircle className="w-5 h-5 shrink-0" />
              : <AlertCircle className="w-5 h-5 shrink-0" />}
            <span className="text-xs font-bold tracking-wide">{t.msg}</span>
            <button onClick={() => setToasts((prev) => prev.filter((x) => x.id !== t.id))} className="ml-auto text-current/60 hover:text-current transition-colors shrink-0">
              <X className="w-4 h-4" />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

// 🟢 NEXT.JS 14+ SUSPENSE WRAPPER
export default function AdminDashboard() {
  return (
    <Suspense fallback={
      <div className="min-h-screen bg-canvas flex flex-col items-center justify-center text-fg">
        <div className="relative">
          <div className="absolute inset-0 border-t-2 border-blue-500 rounded-full animate-spin"></div>
          <Plane className="w-10 h-10 text-blue-500 m-4 animate-pulse rotate-45" />
        </div>
        <p className="font-semibold text-fg-3 text-xs mt-6">Loading…</p>
      </div>
    }>
      <DashboardContent />
    </Suspense>
  );
}
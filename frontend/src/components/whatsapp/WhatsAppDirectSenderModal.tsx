// frontend/src/components/whatsapp/WhatsAppDirectSenderModal.tsx
"use client";

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, useTransition } from "react";
import {
  AlertCircle,
  Award,
  Briefcase,
  Building2,
  Calendar,
  Check,
  CheckCircle2,
  CheckSquare,
  Clock,
  Coins,
  Copy,
  CreditCard,
  ExternalLink,
  FileCheck,
  FileDown,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  Gift,
  Handshake,
  KeyRound,
  MessageCircle,
  PackageCheck,
  Paperclip,
  Phone,
  QrCode,
  Receipt,
  RefreshCw,
  Search,
  Send,
  Share2,
  ShieldCheck,
  Sparkles,
  Trash2,
  Truck,
  UploadCloud,
  User,
  Users,
  Wrench,
  X,
} from "lucide-react";

import { openDynamicUpiQrModal } from "@/components/payments/DynamicUpiQrModal";
import ModalShell from "@/components/ui/ModalShell";
import { downloadAuthenticatedFile, fetchAuthenticatedFile } from "@/lib/export/auth-download";
import { cn } from "@/lib/utils";
import {
  buildClientDirectWhatsAppUrl,
  composeWhatsAppDirect,
  listWhatsAppPartyDocuments,
  normalizePhone,
  openWhatsAppUrl,
  searchWhatsAppParties,
  type DirectWhatsAppComposePayload,
  type WhatsAppPartyDocumentsResponse,
  type WhatsAppPartySearchItem,
} from "@/services/whatsapp";
import {
  uploadDocument,
  type DocumentCategory,
  type DocumentRecord,
} from "@/services/documents";

export type PartyCategory = "CUSTOMER" | "VENDOR" | "PARTNER" | "STAFF" | "DIRECT";

export type CustomerDocKind =
  | "INVOICE"
  | "RECEIPT"
  | "CONTRACT_EMI"
  | "CONTRACT_RENT_LEASE"
  | "OUTSTANDING"
  | "DELIVERY"
  | "SERVICE"
  | "VENDOR_PO"
  | "VENDOR_BILL"
  | "VENDOR_PAYMENT"
  | "PARTNER_PAYMENT"
  | "PARTNER_COMMISSION"
  | "STAFF_SLIP"
  | "STAFF_PAYMENT"
  | "STAFF_ADVANCE";

export type CustomerDocItem = {
  id: string;
  kind: CustomerDocKind;
  categoryLabel: string;
  documentNo: string;
  date: string;
  amount: string;
  balance?: string;
  status: string;
  title: string;
  docUrl: string;
  previewUrl: string;
  recommendedTemplate: string;
  amountToApply: string;
  refToApply: string;
  receiptToApply?: string;
  isRegistered?: boolean;
  pdfApiPath?: string;
  pdfFilename?: string;
  extraFields?: Partial<WhatsAppDirectInitialData>;
};

export type WhatsAppDirectInitialData = {
  partyType?: PartyCategory;
  partyId?: number | null;
  phone?: string;
  name?: string;
  customerId?: number | null;
  isRegistered?: boolean;
  eventType?: string;
  amount?: string | number;
  ref?: string;
  receipt?: string;
  docUrl?: string;
  pdfApiPath?: string;
  pdfFilename?: string;
  itemsSummary?: string;
  product?: string;
  date?: string;
  offerText?: string;
  text?: string;
  deliveryDate?: string;
  paymentMode?: string;
  balance?: string | number;
  recoveredAmount?: string | number;
  presentDays?: string | number;
  absentDays?: string | number;
  overtimeHours?: string | number;
  customerName?: string;
  period?: string;
  username?: string;
  passwordHint?: string;
  portalUrl?: string;
  tenure?: string | number;
  sfemiId?: string;
  status?: string;
  reason?: string;
  poRef?: string;
  customerCount?: string | number;
  activeContracts?: string | number;
  customerSummary?: string;
  paidAmount?: string | number;
  month?: string | number;
  planLabel?: string;
  sourceModel?: string;
  sourceId?: string;
};

export const WHATSAPP_DIRECT_EVENT_NAME = "subidha:open-whatsapp-direct";

/** Dispatch custom event so any button in the app can open the sender modal */
export function openWhatsAppDirectModal(data?: WhatsAppDirectInitialData) {
  if (typeof window !== "undefined") {
    window.dispatchEvent(
      new CustomEvent<WhatsAppDirectInitialData>(WHATSAPP_DIRECT_EVENT_NAME, {
        detail: data || {},
      })
    );
  }
}

type EventTemplateOption = {
  value: string;
  label: string;
  icon: typeof FileText;
  description: string;
  category: PartyCategory | "ALL";
};

const TEMPLATE_OPTIONS: EventTemplateOption[] = [
  // --- Customer Templates ---
  {
    value: "BILL_INVOICE",
    label: "Bill / Invoice",
    icon: FileText,
    description: "Send direct sale bill, tax invoice, or estimate link.",
    category: "CUSTOMER",
  },
  {
    value: "PAYMENT_RECEIPT",
    label: "Payment Receipt",
    icon: Receipt,
    description: "Send payment confirmation and receipt details.",
    category: "CUSTOMER",
  },
  {
    value: "CUSTOMER_WELCOME",
    label: "Account & User ID",
    icon: KeyRound,
    description: "Send new customer registration details, User ID & portal access.",
    category: "CUSTOMER",
  },
  {
    value: "CONTRACT_CREATED",
    label: "Contract Created",
    icon: FileCheck,
    description: "Send SFEMI / Rent / Lease creation summary & contract link.",
    category: "CUSTOMER",
  },
  {
    value: "CONTRACT_ACTIVATED",
    label: "Contract Active",
    icon: ShieldCheck,
    description: "Notify customer that contract is active with monthly schedule.",
    category: "CUSTOMER",
  },
  {
    value: "OUTSTANDING_REMINDER",
    label: "Outstanding / Due",
    icon: AlertCircle,
    description: "Send reminder for unpaid invoice, EMI, or legacy balance.",
    category: "CUSTOMER",
  },
  {
    value: "DUE_REMINDER",
    label: "Instalment Due",
    icon: Clock,
    description: "Upcoming monthly EMI or rent instalment reminder.",
    category: "CUSTOMER",
  },
  {
    value: "DELIVERY_SCHEDULED",
    label: "Delivery Scheduled",
    icon: Calendar,
    description: "Confirm furniture delivery dispatch date to customer.",
    category: "CUSTOMER",
  },
  {
    value: "OUT_FOR_DELIVERY",
    label: "Out For Delivery",
    icon: Truck,
    description: "Inform customer the vehicle/van is on the way today.",
    category: "CUSTOMER",
  },
  {
    value: "DELIVERED",
    label: "Delivered / Handover",
    icon: PackageCheck,
    description: "Confirm delivery completion & feedback support.",
    category: "CUSTOMER",
  },
  {
    value: "REVIEW_REQUEST",
    label: "Review Request (Google + Webapp)",
    icon: Sparkles,
    description: "Ask customer for a review on our Webapp & Google Business Profile.",
    category: "CUSTOMER",
  },
  {
    value: "WARRANTY_CLAIM",
    label: "Warranty / Repair",
    icon: Wrench,
    description: "Share warranty verification or repair case status.",
    category: "CUSTOMER",
  },
  {
    value: "SERVICE_UPDATE",
    label: "Service Job Update",
    icon: Wrench,
    description: "Send technician visit, service charge, or completion sheet.",
    category: "CUSTOMER",
  },
  {
    value: "DRAW_WINNER",
    label: "SFEMI Benefit",
    icon: Award,
    description: "Congratulate SFEMI Monthly Promotional Benefit recipient.",
    category: "CUSTOMER",
  },
  {
    value: "HANDOVER_RETURNED",
    label: "Rental Returned",
    icon: PackageCheck,
    description: "Confirm rental furniture pickup & security deposit assessment.",
    category: "CUSTOMER",
  },
  {
    value: "BROCHURE_CATALOG",
    label: "Catalog & Brochure",
    icon: Sparkles,
    description: "Share digital product catalog & easy plan link.",
    category: "CUSTOMER",
  },
  {
    value: "OFFER_PROMOTION",
    label: "Offer & Promo",
    icon: Gift,
    description: "Seasonal showroom discount or promotional broadcast.",
    category: "CUSTOMER",
  },
  {
    value: "CRM_FOLLOW_UP",
    label: "CRM Follow-up",
    icon: User,
    description: "Follow up on furniture inquiries or store visits.",
    category: "CUSTOMER",
  },

  // --- Vendor Templates ---
  {
    value: "VENDOR_PO",
    label: "Purchase Order (PO)",
    icon: Truck,
    description: "Send formal Purchase Order with PO number & expected delivery.",
    category: "VENDOR",
  },
  {
    value: "VENDOR_PURCHASE_BILL",
    label: "Purchase Bill",
    icon: FileText,
    description: "Share recorded purchase bill summary & PO reconciliation ref.",
    category: "VENDOR",
  },
  {
    value: "VENDOR_PAYMENT",
    label: "Payment Advice",
    icon: CreditCard,
    description: "Send supplier payment voucher & UTR reference.",
    category: "VENDOR",
  },
  {
    value: "VENDOR_LEDGER",
    label: "Vendor Ledger",
    icon: FileSpreadsheet,
    description: "Send payable ledger balance & statement to vendor.",
    category: "VENDOR",
  },

  // --- Partner Templates ---
  {
    value: "PARTNER_CUSTOMER_LIST",
    label: "Customer List",
    icon: Users,
    description: "Send summary of attached customers & active contracts.",
    category: "PARTNER",
  },
  {
    value: "PARTNER_CUSTOMER_PAYMENT",
    label: "Customer Payment",
    icon: Receipt,
    description: "Notify partner when an attached customer pays against a contract.",
    category: "PARTNER",
  },
  {
    value: "PARTNER_COMMISSION",
    label: "Commission Payout",
    icon: Coins,
    description: "Send commission payout summary & voucher.",
    category: "PARTNER",
  },
  {
    value: "PARTNER_REFERRAL",
    label: "New Enrollment",
    icon: CheckSquare,
    description: "Confirm newly enrolled customer & contract plan.",
    category: "PARTNER",
  },
  {
    value: "PARTNER_LEDGER",
    label: "Partner Ledger",
    icon: FileSpreadsheet,
    description: "Send partner commission ledger statement.",
    category: "PARTNER",
  },

  // --- Staff Templates ---
  {
    value: "STAFF_SALARY",
    label: "Monthly Salary Slip",
    icon: Coins,
    description: "Send monthly payslip summary, net pay & balance.",
    category: "STAFF",
  },
  {
    value: "STAFF_SALARY_PAYMENT",
    label: "Salary Payment Receipt",
    icon: Receipt,
    description: "Send salary disbursement receipt with UTR / Cash voucher ref.",
    category: "STAFF",
  },
  {
    value: "STAFF_ATTENDANCE",
    label: "Attendance Report",
    icon: Calendar,
    description: "Send monthly present/absent days & overtime hours.",
    category: "STAFF",
  },
  {
    value: "STAFF_ADVANCE",
    label: "Advance Balance",
    icon: CreditCard,
    description: "Send staff advance sanction & pending recovery balance.",
    category: "STAFF",
  },
  {
    value: "STAFF_JOINING_WELCOME",
    label: "Onboarding & Agreement",
    icon: KeyRound,
    description: "Send employee code, login ID, portal access & salary agreement.",
    category: "STAFF",
  },

  // --- Universal ---
  {
    value: "CUSTOM",
    label: "Custom Message",
    icon: Send,
    description: "Write any custom message to send via WhatsApp Web.",
    category: "ALL",
  },
];

type UnifiedPartyItem = {
  id: number | null;
  customerId?: number | null;
  name: string;
  phone: string;
  code?: string;
  username?: string;
  sourceKind?: string;
  sourceLabel?: string;
  isRegistered?: boolean;
  role: PartyCategory;
  subtitle?: string;
};

type Props = {
  open?: boolean;
  onClose?: () => void;
  initialData?: WhatsAppDirectInitialData;
};

function resolveOriginUrl(url: string | undefined): string {
  if (!url) return "";
  if (url.startsWith("/") && typeof window !== "undefined") {
    return `${window.location.origin}${url}`;
  }
  return url;
}

export default function WhatsAppDirectSenderModal({
  open: controlledOpen,
  onClose: controlledOnClose,
  initialData,
}: Props) {
  const [internalOpen, setInternalOpen] = useState(false);
  const isOpen = controlledOpen !== undefined ? controlledOpen : internalOpen;

  const handleClose = useCallback(() => {
    if (controlledOnClose) {
      controlledOnClose();
    } else {
      setInternalOpen(false);
    }
  }, [controlledOnClose]);

  const [partyCategory, setPartyCategory] = useState<PartyCategory>("CUSTOMER");
  const [phone, setPhone] = useState("");
  const [recipientName, setRecipientName] = useState("");
  const [selectedParty, setSelectedParty] = useState<UnifiedPartyItem | null>(null);

  const [searchQuery, setSearchQuery] = useState("");
  const [searchFocused, setSearchFocused] = useState(false);
  const [searchResults, setSearchResults] = useState<UnifiedPartyItem[]>([]);
  const [isSearching, setIsSearching] = useState(false);

  const [eventType, setEventType] = useState("BILL_INVOICE");

  // Template fields
  const [amount, setAmount] = useState("");
  const [refNo, setRefNo] = useState("");
  const [receiptNo, setReceiptNo] = useState("");
  const [docUrl, setDocUrl] = useState("");
  const [productName, setProductName] = useState("");
  const [dateStr, setDateStr] = useState("");
  const [offerText, setOfferText] = useState("");
  const [customText, setCustomText] = useState("");
  const [deliveryDate, setDeliveryDate] = useState("");
  const [paymentMode, setPaymentMode] = useState("UPI / Bank Transfer");
  const [balance, setBalance] = useState("");
  const [recoveredAmount, setRecoveredAmount] = useState("");
  const [presentDays, setPresentDays] = useState("");
  const [absentDays, setAbsentDays] = useState("");
  const [overtimeHours, setOvertimeHours] = useState("");
  const [referredCustomerName, setReferredCustomerName] = useState("");
  const [period, setPeriod] = useState("");
  const [username, setUsername] = useState("");
  const [passwordHint, setPasswordHint] = useState("Use your registered password / OTP at login");
  const [portalUrl, setPortalUrl] = useState("");
  const [tenure, setTenure] = useState("");
  const [sfemiId, setSfemiId] = useState("");
  const [statusLabel, setStatusLabel] = useState("");
  const [reasonText, setReasonText] = useState("");
  const [poRef, setPoRef] = useState("");
  const [customerCount, setCustomerCount] = useState("");
  const [activeContracts, setActiveContracts] = useState("");
  const [customerSummary, setCustomerSummary] = useState("");
  const [paidAmount, setPaidAmount] = useState("");
  const [benefitMonth, setBenefitMonth] = useState("");
  const [planLabel, setPlanLabel] = useState("");
  const [itemsSummary, setItemsSummary] = useState("");
  const [isRegisteredCustomer, setIsRegisteredCustomer] = useState<boolean | null>(null);
  const [pdfApiPath, setPdfApiPath] = useState("");
  const [pdfFilename, setPdfFilename] = useState("");
  const [isPreparingPdf, setIsPreparingPdf] = useState(false);
  const isLinuxDesktop = useSyncExternalStore(
    () => () => {},
    () => {
      if (typeof navigator === "undefined") return false;
      const platform = `${navigator.platform || ""} ${navigator.userAgent || ""}`.toLowerCase();
      return platform.includes("linux") && !platform.includes("android");
    },
    () => false
  );
  const canNativeFileShare = useSyncExternalStore(
    () => () => {},
    () => {
      if (typeof navigator === "undefined" || typeof navigator.share !== "function") return false;
      try {
        const probe = new File([""], "probe.pdf", { type: "application/pdf" });
        return !navigator.canShare || navigator.canShare({ files: [probe] });
      } catch {
        return false;
      }
    },
    () => false
  );

  const [sourceModel, setSourceModel] = useState("Customer");
  const [sourceId, setSourceId] = useState("");

  const [copied, setCopied] = useState(false);
  const [, startLoggingTransition] = useTransition();
  const [statusMessage, setStatusMessage] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  // Party Documents Workbench (Unified across Registered Customer, Snapshots, Legacy, Vendor, Partner, Staff)
  const [customerDocs, setCustomerDocs] = useState<CustomerDocItem[]>([]);
  const [partyRawPayload, setPartyRawPayload] = useState<WhatsAppPartyDocumentsResponse | null>(null);
  const [isLoadingDocs, setIsLoadingDocs] = useState(false);
  const [selectedDocId, setSelectedDocId] = useState<string | null>(null);
  const [docFilter, setDocFilter] = useState<string>("ALL");

  // Attachment state
  const [attachedFile, setAttachedFile] = useState<File | null>(null);
  const [attachedFilePreview, setAttachedFilePreview] = useState<string | null>(null);
  const [isUploadingFile, setIsUploadingFile] = useState(false);
  const [isCopyingImage, setIsCopyingImage] = useState(false);
  const [uploadedDoc, setUploadedDoc] = useState<DocumentRecord | null>(null);
  const [imageCopiedNotice, setImageCopiedNotice] = useState(false);

  const filterGroups = useMemo(() => {
    const groups = new Map<string, number>();
    groups.set("ALL", customerDocs.length);
    for (const d of customerDocs) {
      let key = "OTHER";
      if (d.kind === "INVOICE") key = "INVOICES";
      else if (d.kind === "RECEIPT") key = "RECEIPTS";
      else if (d.kind === "CONTRACT_EMI" || d.kind === "CONTRACT_RENT_LEASE") key = "CONTRACTS";
      else if (d.kind === "DELIVERY") key = "DELIVERIES";
      else if (d.kind === "SERVICE") key = "SERVICE";
      else if (d.kind === "OUTSTANDING") key = "OUTSTANDINGS";
      else if (d.kind === "VENDOR_PO") key = "VENDOR_POS";
      else if (d.kind === "VENDOR_BILL") key = "VENDOR_BILLS";
      else if (d.kind === "VENDOR_PAYMENT") key = "VENDOR_PAYMENTS";
      else if (d.kind === "PARTNER_PAYMENT") key = "PARTNER_PAYMENTS";
      else if (d.kind === "PARTNER_COMMISSION") key = "PARTNER_COMMISSIONS";
      else if (d.kind === "STAFF_SLIP") key = "STAFF_SLIPS";
      else if (d.kind === "STAFF_PAYMENT") key = "STAFF_PAYMENTS";
      else if (d.kind === "STAFF_ADVANCE") key = "STAFF_ADVANCES";
      groups.set(key, (groups.get(key) || 0) + 1);
    }
    return groups;
  }, [customerDocs]);

  const filteredDocs = useMemo(() => {
    if (docFilter === "ALL") return customerDocs;
    return customerDocs.filter((d) => {
      if (docFilter === "INVOICES") return d.kind === "INVOICE";
      if (docFilter === "RECEIPTS") return d.kind === "RECEIPT";
      if (docFilter === "CONTRACTS") return d.kind === "CONTRACT_EMI" || d.kind === "CONTRACT_RENT_LEASE";
      if (docFilter === "DELIVERIES") return d.kind === "DELIVERY";
      if (docFilter === "SERVICE") return d.kind === "SERVICE";
      if (docFilter === "OUTSTANDINGS") return d.kind === "OUTSTANDING";
      if (docFilter === "VENDOR_POS") return d.kind === "VENDOR_PO";
      if (docFilter === "VENDOR_BILLS") return d.kind === "VENDOR_BILL";
      if (docFilter === "VENDOR_PAYMENTS") return d.kind === "VENDOR_PAYMENT";
      if (docFilter === "PARTNER_PAYMENTS") return d.kind === "PARTNER_PAYMENT";
      if (docFilter === "PARTNER_COMMISSIONS") return d.kind === "PARTNER_COMMISSION";
      if (docFilter === "STAFF_SLIPS") return d.kind === "STAFF_SLIP";
      if (docFilter === "STAFF_PAYMENTS") return d.kind === "STAFF_PAYMENT";
      if (docFilter === "STAFF_ADVANCES") return d.kind === "STAFF_ADVANCE";
      return true;
    });
  }, [customerDocs, docFilter]);

  const activeSelectedDoc = useMemo(
    () => customerDocs.find((d) => d.id === selectedDocId) || null,
    [customerDocs, selectedDocId]
  );

  // Fetch unified party documents whenever a party is selected (works for snapshots & all roles)
  const fetchPartyDocuments = useCallback(async () => {
    const partyIdToUse =
      partyCategory === "CUSTOMER" || partyCategory === "DIRECT"
        ? (selectedParty?.customerId ?? selectedParty?.id ?? null)
        : (selectedParty?.id ?? null);
    const hasSearchContext = Boolean(partyIdToUse || phone.trim() || recipientName.trim());
    if (partyCategory === "DIRECT" && !hasSearchContext) {
      setCustomerDocs([]);
      setPartyRawPayload(null);
      return;
    }
    if (!selectedParty && !hasSearchContext) {
      setCustomerDocs([]);
      setPartyRawPayload(null);
      return;
    }

    setIsLoadingDocs(true);
    try {
      const origin = typeof window !== "undefined" ? window.location.origin : "";
      const roleToFetch = partyCategory === "DIRECT" ? "CUSTOMER" : partyCategory;
      const res = await listWhatsAppPartyDocuments({
        role: roleToFetch,
        party_id: partyIdToUse,
        phone: (selectedParty?.phone || phone || "").trim() || undefined,
        name: (selectedParty?.name || recipientName || "").trim() || undefined,
        origin: origin || undefined,
      });
      setPartyRawPayload(res);
      if (res.role === "CUSTOMER" && typeof res.is_registered === "boolean") {
        setIsRegisteredCustomer(res.is_registered);
      }

      const items: CustomerDocItem[] = [];

      if (res.role === "CUSTOMER") {
        for (const inv of res.bills_invoices || []) {
          const url = inv.is_registered ? resolveOriginUrl(inv.doc_url) : "";
          items.push({
            id: `inv-${inv.id}-${inv.document_no}`,
            kind: "INVOICE",
            categoryLabel: "Bill / Invoice",
            documentNo: inv.document_no,
            date: inv.date,
            amount: inv.amount,
            balance: Number(inv.balance || 0) > 0 ? inv.balance : undefined,
            status: inv.status,
            title: inv.items_summary ? `${inv.document_no} · ${inv.items_summary}` : `Bill ${inv.document_no}`,
            docUrl: url,
            previewUrl: inv.direct_sale_id ? `/admin/billing/direct-sale/${inv.direct_sale_id}/print` : "",
            recommendedTemplate: "BILL_INVOICE",
            amountToApply: inv.amount,
            refToApply: inv.document_no,
            isRegistered: inv.is_registered,
            pdfApiPath: inv.pdf_api_path || "",
            pdfFilename: inv.pdf_filename || "",
            extraFields: {
              itemsSummary: inv.items_summary || "",
              paidAmount: inv.paid_amount || "",
              balance: inv.balance || "",
              status: inv.status || "",
            },
          });
        }
        for (const r of res.receipts || []) {
          const url = r.is_registered ? resolveOriginUrl(r.doc_url) : "";
          items.push({
            id: `rct-${r.id}-${r.receipt_no}`,
            kind: "RECEIPT",
            categoryLabel: "Payment Receipt",
            documentNo: r.receipt_no,
            date: r.date,
            amount: r.amount,
            status: "CONFIRMED",
            title: `${r.payment_mode} · ${r.ref}`,
            docUrl: url,
            previewUrl: "",
            recommendedTemplate: "PAYMENT_RECEIPT",
            amountToApply: r.amount,
            refToApply: r.ref || r.receipt_no,
            receiptToApply: r.receipt_no,
            isRegistered: r.is_registered,
            pdfApiPath: r.pdf_api_path || "",
            pdfFilename: r.pdf_filename || "",
            extraFields: { paymentMode: r.payment_mode },
          });
        }
        for (const s of res.contracts || []) {
          const isRentLease = s.plan_type === "RENT" || s.plan_type === "LEASE";
          const url = s.is_registered ? resolveOriginUrl(s.doc_url) : "";
          const printRoute = isRentLease
            ? `/admin/rent-lease/contracts/${s.id}/contract/print`
            : `/admin/subscriptions/${s.id}/contract/print`;
          items.push({
            id: `sub-${s.id}`,
            kind: isRentLease ? "CONTRACT_RENT_LEASE" : "CONTRACT_EMI",
            categoryLabel: isRentLease ? `${s.plan_type} Contract` : "SFEMI Plan",
            documentNo: s.ref,
            date: s.start_date,
            amount: s.monthly_amount || s.total_amount,
            status: s.status,
            title: `${s.product} (${s.plan_type})${s.sfemi_id ? ` · SFEMI ID ${s.sfemi_id}` : ""}`,
            docUrl: url,
            previewUrl: printRoute,
            recommendedTemplate: s.status === "ACTIVE" ? "CONTRACT_ACTIVATED" : "CONTRACT_CREATED",
            amountToApply: s.monthly_amount || s.total_amount,
            refToApply: s.ref,
            isRegistered: s.is_registered,
            pdfApiPath: s.pdf_api_path || "",
            pdfFilename: s.pdf_filename || "",
            extraFields: {
              product: s.product,
              tenure: s.tenure,
              sfemiId: s.sfemi_id,
              status: s.status,
              planLabel: isRentLease ? s.plan_type.toLowerCase() : "Advance EMI (SFEMI)",
            },
          });
        }
        for (const d of res.deliveries || []) {
          const url = d.is_registered ? resolveOriginUrl(d.doc_url) : "";
          let tmpl = "DELIVERY_SCHEDULED";
          if (d.status === "OUT_FOR_DELIVERY") tmpl = "OUT_FOR_DELIVERY";
          else if (d.status === "DELIVERED") tmpl = "DELIVERED";
          else if (d.status === "RETURNED") tmpl = "HANDOVER_RETURNED";
          items.push({
            id: `dlv-${d.id}`,
            kind: "DELIVERY",
            categoryLabel: "Delivery",
            documentNo: d.delivery_reference,
            date: d.scheduled_date,
            amount: "0",
            status: d.status,
            title: `${d.product} · Delivery Status`,
            docUrl: url,
            previewUrl: `/admin/deliveries/${d.id}`,
            recommendedTemplate: tmpl,
            amountToApply: "0",
            refToApply: d.delivery_reference,
            isRegistered: d.is_registered,
            pdfApiPath: d.pdf_api_path || "",
            pdfFilename: d.pdf_filename || "",
            extraFields: { product: d.product, status: d.status, deliveryDate: d.scheduled_date },
          });
        }
        for (const sr of res.service_warranty || []) {
          const url = sr.is_registered ? resolveOriginUrl(sr.doc_url) : "";
          items.push({
            id: `srv-${sr.id}`,
            kind: "SERVICE",
            categoryLabel: sr.service_mode === "IN_WARRANTY_FREE" ? "Warranty Service" : "Service Request",
            documentNo: sr.request_no,
            date: "",
            amount: sr.total_charge || "0",
            status: sr.status,
            title: `${sr.product} · ${sr.issue_title}`,
            docUrl: url,
            previewUrl: `/admin/service-warranty/${sr.id}`,
            recommendedTemplate: sr.service_mode === "IN_WARRANTY_FREE" ? "WARRANTY_CLAIM" : "SERVICE_UPDATE",
            amountToApply: sr.total_charge || "0",
            refToApply: sr.request_no,
            isRegistered: sr.is_registered,
            extraFields: {
              product: sr.product,
              status: sr.status,
              reason: sr.issue_title,
            },
          });
        }
        for (const o of res.outstandings || []) {
          const url = o.is_registered ? resolveOriginUrl(o.doc_url) : "";
          items.push({
            id: `out-${o.id}-${o.ref}`,
            kind: "OUTSTANDING",
            categoryLabel: "Outstanding Due",
            documentNo: o.ref,
            date: o.due_date,
            amount: o.balance,
            balance: o.balance,
            status: "DUE",
            title: `${o.customer_name} · Pending Balance`,
            docUrl: url,
            previewUrl: "",
            recommendedTemplate: "OUTSTANDING_REMINDER",
            amountToApply: o.balance,
            refToApply: o.ref,
            isRegistered: o.is_registered,
            pdfApiPath: o.pdf_api_path || "",
            pdfFilename: o.pdf_filename || "",
          });
        }
      } else if (res.role === "VENDOR") {
        for (const po of res.vendor_pos || []) {
          items.push({
            id: `vpo-${po.id}`,
            kind: "VENDOR_PO",
            categoryLabel: "Purchase Order",
            documentNo: po.po_no,
            date: po.date,
            amount: po.amount,
            status: po.status,
            title: `Expected Delivery: ${po.expected_date}`,
            docUrl: resolveOriginUrl(po.doc_url),
            previewUrl: "",
            recommendedTemplate: "VENDOR_PO",
            amountToApply: po.amount,
            refToApply: po.po_no,
            extraFields: { deliveryDate: po.expected_date },
          });
        }
        for (const vb of res.vendor_bills || []) {
          items.push({
            id: `vb-${vb.id}-${vb.bill_no}`,
            kind: "VENDOR_BILL",
            categoryLabel: "Purchase Bill",
            documentNo: vb.bill_no,
            date: vb.date,
            amount: vb.amount,
            status: vb.status,
            title: vb.po_ref ? `Against PO ${vb.po_ref}` : "Purchase Bill",
            docUrl: resolveOriginUrl(vb.doc_url),
            previewUrl: `/admin/purchases/${vb.id}/bill/print`,
            recommendedTemplate: "VENDOR_PURCHASE_BILL",
            amountToApply: vb.amount,
            refToApply: vb.bill_no,
            extraFields: { poRef: vb.po_ref },
          });
        }
        for (const vp of res.vendor_payments || []) {
          items.push({
            id: `vp-${vp.id}`,
            kind: "VENDOR_PAYMENT",
            categoryLabel: "Payment Advice",
            documentNo: vp.payment_no,
            date: vp.date,
            amount: vp.amount,
            status: vp.status,
            title: `${vp.payment_mode} · Ref ${vp.receipt}`,
            docUrl: resolveOriginUrl(vp.doc_url),
            previewUrl: `/admin/vendors/payments/${vp.id}/voucher/print`,
            recommendedTemplate: "VENDOR_PAYMENT",
            amountToApply: vp.amount,
            refToApply: vp.payment_no,
            receiptToApply: vp.receipt,
            extraFields: { paymentMode: vp.payment_mode },
          });
        }
      } else if (res.role === "PARTNER") {
        for (const cp of res.partner_customer_payments || []) {
          items.push({
            id: `pcp-${cp.id}`,
            kind: "PARTNER_PAYMENT",
            categoryLabel: "Customer Payment",
            documentNo: cp.receipt,
            date: cp.date,
            amount: cp.paid_amount,
            status: "PAID",
            title: `${cp.customer_name} · Contract ${cp.ref}`,
            docUrl: resolveOriginUrl(cp.doc_url),
            previewUrl: "",
            recommendedTemplate: "PARTNER_CUSTOMER_PAYMENT",
            amountToApply: cp.commission_amount,
            refToApply: cp.ref,
            receiptToApply: cp.receipt,
            extraFields: {
              customerName: cp.customer_name,
              paidAmount: cp.paid_amount,
            },
          });
        }
        for (const cm of res.partner_commissions || []) {
          items.push({
            id: `pcm-${cm.id}`,
            kind: "PARTNER_COMMISSION",
            categoryLabel: "Commission",
            documentNo: cm.ref || `COM-${cm.id}`,
            date: cm.date,
            amount: cm.amount,
            status: cm.status,
            title: cm.customer_name ? `From ${cm.customer_name}` : "Commission Earning",
            docUrl: resolveOriginUrl(cm.doc_url),
            previewUrl: "",
            recommendedTemplate: "PARTNER_COMMISSION",
            amountToApply: cm.amount,
            refToApply: cm.ref,
          });
        }
      } else if (res.role === "STAFF") {
        for (const sh of res.staff_payslips || []) {
          items.push({
            id: `sslip-${sh.id}`,
            kind: "STAFF_SLIP",
            categoryLabel: "Salary Slip",
            documentNo: sh.period,
            date: "",
            amount: sh.net_amount,
            balance: sh.balance,
            status: sh.status,
            title: `Monthly Salary Sheet (${sh.period})`,
            docUrl: resolveOriginUrl(sh.doc_url),
            previewUrl: `/admin/accounting/salary/${sh.id}`,
            recommendedTemplate: "STAFF_SALARY",
            amountToApply: sh.net_amount,
            refToApply: sh.period,
            pdfApiPath: sh.pdf_api_path || "",
            pdfFilename: sh.pdf_filename || "",
            extraFields: { period: sh.period, balance: sh.balance },
          });
        }
        for (const sp of res.staff_salary_payments || []) {
          items.push({
            id: `spay-${sp.id}`,
            kind: "STAFF_PAYMENT",
            categoryLabel: "Salary Receipt",
            documentNo: sp.receipt,
            date: sp.date,
            amount: sp.amount,
            balance: sp.balance,
            status: "PAID",
            title: `Salary Paid (${sp.period}) · ${sp.payment_mode}`,
            docUrl: resolveOriginUrl(sp.doc_url),
            previewUrl: `/admin/hr/salary-payments`,
            recommendedTemplate: "STAFF_SALARY_PAYMENT",
            amountToApply: sp.amount,
            refToApply: sp.period,
            receiptToApply: sp.receipt,
            pdfApiPath: sp.pdf_api_path || "",
            pdfFilename: sp.pdf_filename || "",
            extraFields: {
              period: sp.period,
              paymentMode: sp.payment_mode,
              balance: sp.balance,
            },
          });
        }
        for (const adv of res.staff_advances || []) {
          items.push({
            id: `sadv-${adv.id}`,
            kind: "STAFF_ADVANCE",
            categoryLabel: "Staff Advance",
            documentNo: `ADV-${adv.id}`,
            date: adv.date,
            amount: adv.amount,
            balance: adv.balance,
            status: adv.status,
            title: `Recovered ₹${adv.recovered_amount} · Bal ₹${adv.balance}`,
            docUrl: resolveOriginUrl(res.credentials?.doc_url),
            previewUrl: "",
            recommendedTemplate: "STAFF_ADVANCE",
            amountToApply: adv.amount,
            refToApply: `ADV-${adv.id}`,
            extraFields: { recoveredAmount: adv.recovered_amount, balance: adv.balance },
          });
        }
      }

      setCustomerDocs(items);
    } catch (err) {
      console.warn("Failed to fetch party documents:", err);
    } finally {
      setIsLoadingDocs(false);
    }
  }, [partyCategory, selectedParty, phone, recipientName]);

  useEffect(() => {
    void fetchPartyDocuments();
  }, [fetchPartyDocuments]);

  // Helper to apply extra template fields without clearing untouched state
  const applyExtraFields = (extra?: Partial<WhatsAppDirectInitialData>) => {
    if (!extra) return;
    if (extra.product !== undefined) setProductName(extra.product);
    if (extra.tenure !== undefined) setTenure(String(extra.tenure));
    if (extra.sfemiId !== undefined) setSfemiId(extra.sfemiId);
    if (extra.status !== undefined) setStatusLabel(extra.status);
    if (extra.reason !== undefined) setReasonText(extra.reason);
    if (extra.deliveryDate !== undefined) setDeliveryDate(extra.deliveryDate);
    if (extra.paymentMode !== undefined) setPaymentMode(extra.paymentMode);
    if (extra.poRef !== undefined) setPoRef(extra.poRef);
    if (extra.customerName !== undefined) setReferredCustomerName(extra.customerName);
    if (extra.paidAmount !== undefined) setPaidAmount(String(extra.paidAmount));
    if (extra.period !== undefined) setPeriod(extra.period);
    if (extra.balance !== undefined) setBalance(String(extra.balance));
    if (extra.recoveredAmount !== undefined) setRecoveredAmount(String(extra.recoveredAmount));
    if (extra.planLabel !== undefined) setPlanLabel(extra.planLabel);
    if (extra.username !== undefined) setUsername(extra.username);
    if (extra.portalUrl !== undefined) setPortalUrl(extra.portalUrl);
    if (extra.itemsSummary !== undefined) setItemsSummary(extra.itemsSummary);
  };

  const handleSelectCustomerDoc = (doc: CustomerDocItem) => {
    setSelectedDocId(doc.id);
    setEventType(doc.recommendedTemplate);
    setAmount(doc.amountToApply);
    setRefNo(doc.refToApply);
    if (doc.receiptToApply) setReceiptNo(doc.receiptToApply);
    if (doc.isRegistered !== undefined) setIsRegisteredCustomer(doc.isRegistered);
    setDocUrl(doc.isRegistered === false ? "" : doc.docUrl);
    setPdfApiPath(doc.pdfApiPath || "");
    setPdfFilename(doc.pdfFilename || "");
    if (doc.date) setDateStr(doc.date);
    setItemsSummary(doc.extraFields?.itemsSummary || "");
    applyExtraFields(doc.extraFields);
    setIsBodyManuallyEdited(false);
    setStatusMessage({
      type: "success",
      text: `Loaded ${doc.categoryLabel} (${doc.documentNo})${doc.isRegistered === false ? " · Walk-in message template ready" : ""}.`,
    });
  };

  const handleFileSelected = (file: File) => {
    setAttachedFile(file);
    setUploadedDoc(null);
    setImageCopiedNotice(false);
    if (file.type.startsWith("image/")) {
      setAttachedFilePreview(URL.createObjectURL(file));
    } else {
      setAttachedFilePreview(null);
    }
  };

  const handleRemoveAttachment = () => {
    if (attachedFilePreview) URL.revokeObjectURL(attachedFilePreview);
    setAttachedFile(null);
    setAttachedFilePreview(null);
    setUploadedDoc(null);
    setImageCopiedNotice(false);
    setPdfApiPath("");
    setPdfFilename("");
    setItemsSummary("");
    setIsRegisteredCustomer(null);
  };

  const handleUploadAttachment = async () => {
    if (!attachedFile) return;
    setIsUploadingFile(true);
    try {
      const formData = new FormData();
      formData.append("file", attachedFile);
      formData.append("title", attachedFile.name);
      let cat: DocumentCategory = "other";
      if (eventType === "BILL_INVOICE" || eventType === "VENDOR_PURCHASE_BILL") cat = "invoice";
      else if (eventType === "PAYMENT_RECEIPT" || eventType === "STAFF_SALARY_PAYMENT") cat = "receipt";
      else if (
        eventType === "DUE_REMINDER" ||
        eventType === "OUTSTANDING_REMINDER" ||
        eventType === "CONTRACT_CREATED" ||
        eventType === "CONTRACT_ACTIVATED"
      )
        cat = "contract";
      formData.append("category", cat);
      if (partyCategory === "CUSTOMER" && selectedParty?.customerId) {
        formData.append("customer", String(selectedParty.customerId));
      }
      const created = await uploadDocument(formData);
      setUploadedDoc(created);
      setStatusMessage({
        type: "success",
        text: `Archived "${attachedFile.name}" in Admin Document Vault. Use "Save PDF + WhatsApp Web" to send the PDF directly to the customer's chat.`,
      });
    } catch (err) {
      setStatusMessage({
        type: "error",
        text: err instanceof Error ? err.message : "Failed to upload file attachment.",
      });
    } finally {
      setIsUploadingFile(false);
    }
  };

  const handleCopyImageToClipboard = async () => {
    if (!attachedFile || !attachedFile.type.startsWith("image/")) return;
    setIsCopyingImage(true);
    try {
      let pngBlob: Blob = attachedFile;
      if (attachedFile.type !== "image/png") {
        const img = new Image();
        const objectUrl = URL.createObjectURL(attachedFile);
        await new Promise((resolve, reject) => {
          img.onload = resolve;
          img.onerror = reject;
          img.src = objectUrl;
        });
        const canvas = document.createElement("canvas");
        canvas.width = img.naturalWidth || img.width;
        canvas.height = img.naturalHeight || img.height;
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.drawImage(img, 0, 0);
          pngBlob = await new Promise<Blob>((resolve, reject) => {
            canvas.toBlob((blob) => {
              if (blob) resolve(blob);
              else reject(new Error("Canvas conversion failed"));
            }, "image/png");
          });
        }
        URL.revokeObjectURL(objectUrl);
      }
      await navigator.clipboard.write([new ClipboardItem({ "image/png": pngBlob })]);
      setImageCopiedNotice(true);
      setStatusMessage({
        type: "success",
        text: "Image copied! Press Ctrl+V inside WhatsApp Web chat to paste it.",
      });
    } catch {
      setStatusMessage({
        type: "error",
        text: "Clipboard image copy failed. Drag & drop the file into WhatsApp Web directly.",
      });
    } finally {
      setIsCopyingImage(false);
    }
  };

  const handleDownloadLocalAttachment = () => {
    if (!attachedFile) return;
    const url = URL.createObjectURL(attachedFile);
    const a = document.createElement("a");
    a.href = url;
    a.download = attachedFile.name;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => {
      URL.revokeObjectURL(url);
    }, 15000);
  };

  const availableTemplates = useMemo(() => {
    if (partyCategory === "DIRECT") return TEMPLATE_OPTIONS;
    return TEMPLATE_OPTIONS.filter((opt) => opt.category === "ALL" || opt.category === partyCategory);
  }, [partyCategory]);

  const handleSelectPartyCategory = (cat: PartyCategory) => {
    setPartyCategory(cat);
    setSelectedParty(null);
    setSearchQuery("");
    setSearchResults([]);
    setIsBodyManuallyEdited(false);
    setCustomerDocs([]);
    setPartyRawPayload(null);
    setSelectedDocId(null);
    setDocFilter("ALL");
    setAttachedFile(null);
    setAttachedFilePreview(null);
    setUploadedDoc(null);
    setImageCopiedNotice(false);
    setPdfApiPath("");
    setPdfFilename("");
    setItemsSummary("");
    setIsRegisteredCustomer(null);

    if (cat === "CUSTOMER") {
      setEventType("BILL_INVOICE");
      setSourceModel("Customer");
    } else if (cat === "VENDOR") {
      setEventType("VENDOR_PO");
      setSourceModel("Vendor");
    } else if (cat === "PARTNER") {
      setEventType("PARTNER_CUSTOMER_LIST");
      setSourceModel("Partner");
    } else if (cat === "STAFF") {
      setEventType("STAFF_SALARY_PAYMENT");
      setSourceModel("Staff");
    } else {
      setEventType("CUSTOM");
      setSourceModel("WhatsAppDirect");
    }
  };

  const applyInitialData = useCallback((data?: WhatsAppDirectInitialData) => {
    if (!data) return;
    if (data.partyType) {
      setPartyCategory(data.partyType);
    } else if (data.customerId) {
      setPartyCategory("CUSTOMER");
    } else if (data.phone) {
      setPartyCategory("DIRECT");
    }

    const regFlag = data.isRegistered !== undefined ? data.isRegistered : (data.customerId ? true : null);
    setIsRegisteredCustomer(regFlag);
    if (data.phone !== undefined) setPhone(data.phone || "");
    if (data.name !== undefined) setRecipientName(data.name || "");
    if (data.eventType) setEventType(data.eventType);
    if (data.amount !== undefined) setAmount(String(data.amount));
    if (data.ref !== undefined) setRefNo(data.ref);
    if (data.receipt !== undefined) setReceiptNo(data.receipt);
    if (data.docUrl !== undefined) {
      setDocUrl(regFlag === false ? "" : resolveOriginUrl(data.docUrl));
    } else if (regFlag === false) {
      setDocUrl("");
    }
    setPdfApiPath(data.pdfApiPath || "");
    setPdfFilename(data.pdfFilename || "");
    setItemsSummary(data.itemsSummary || "");
    if (data.product !== undefined) setProductName(data.product);
    if (data.date !== undefined) setDateStr(data.date);
    if (data.offerText !== undefined) setOfferText(data.offerText);
    if (data.text !== undefined) setCustomText(data.text);
    if (data.deliveryDate !== undefined) setDeliveryDate(data.deliveryDate);
    if (data.paymentMode !== undefined) setPaymentMode(data.paymentMode);
    if (data.balance !== undefined) setBalance(String(data.balance));
    if (data.recoveredAmount !== undefined) setRecoveredAmount(String(data.recoveredAmount));
    if (data.presentDays !== undefined) setPresentDays(String(data.presentDays));
    if (data.absentDays !== undefined) setAbsentDays(String(data.absentDays));
    if (data.overtimeHours !== undefined) setOvertimeHours(String(data.overtimeHours));
    if (data.customerName !== undefined) setReferredCustomerName(data.customerName);
    if (data.period !== undefined) setPeriod(data.period);
    if (data.username !== undefined) setUsername(data.username);
    if (data.passwordHint !== undefined) setPasswordHint(data.passwordHint);
    if (data.portalUrl !== undefined) setPortalUrl(resolveOriginUrl(data.portalUrl));
    if (data.tenure !== undefined) setTenure(String(data.tenure));
    if (data.sfemiId !== undefined) setSfemiId(data.sfemiId);
    if (data.status !== undefined) setStatusLabel(data.status);
    if (data.reason !== undefined) setReasonText(data.reason);
    if (data.poRef !== undefined) setPoRef(data.poRef);
    if (data.customerCount !== undefined) setCustomerCount(String(data.customerCount));
    if (data.activeContracts !== undefined) setActiveContracts(String(data.activeContracts));
    if (data.customerSummary !== undefined) setCustomerSummary(data.customerSummary);
    if (data.paidAmount !== undefined) setPaidAmount(String(data.paidAmount));
    if (data.month !== undefined) setBenefitMonth(String(data.month));
    if (data.planLabel !== undefined) setPlanLabel(data.planLabel);
    if (data.sourceModel) setSourceModel(data.sourceModel);
    if (data.sourceId) setSourceId(data.sourceId);

    const pid = data.partyId ?? data.customerId ?? null;
    if (pid || data.name || data.phone) {
      const resolvedRole: PartyCategory =
        data.partyType || (data.customerId ? "CUSTOMER" : "DIRECT");
      if (resolvedRole !== "DIRECT") {
        setSelectedParty({
          id: pid,
          customerId: data.customerId ?? (resolvedRole === "CUSTOMER" ? pid : null),
          name: data.name || "Recipient",
          phone: data.phone || "",
          role: resolvedRole,
        });
      }
    }

    if (!data.date) {
      setDateStr(new Date().toISOString().split("T")[0]);
    }
    setIsBodyManuallyEdited(false);
  }, []);

  useEffect(() => {
    if (initialData) applyInitialData(initialData);
  }, [initialData, applyInitialData]);

  useEffect(() => {
    function onOpenCustomEvent(event: Event) {
      const customEvent = event as CustomEvent<WhatsAppDirectInitialData>;
      if (customEvent.detail) applyInitialData(customEvent.detail);
      setInternalOpen(true);
      setStatusMessage(null);
    }
    window.addEventListener(WHATSAPP_DIRECT_EVENT_NAME, onOpenCustomEvent);
    return () => window.removeEventListener(WHATSAPP_DIRECT_EVENT_NAME, onOpenCustomEvent);
  }, [applyInitialData]);

  // Unified Party Search across DB Customers, DirectSale Snapshots, Legacy Balances, Vendors, Partners, Staff
  useEffect(() => {
    if (partyCategory === "DIRECT") {
      setSearchResults([]);
      return;
    }
    if (!searchQuery.trim() && !searchFocused) {
      return;
    }

    const timer = setTimeout(async () => {
      setIsSearching(true);
      try {
        const res = await searchWhatsAppParties({
          role: partyCategory,
          q: searchQuery.trim(),
        });
        setSearchResults(
          (res.results || []).map((item: WhatsAppPartySearchItem) => ({
            id: item.id,
            customerId: item.customer_id,
            name: item.name,
            phone: item.phone || "",
            code: item.code,
            username: item.username,
            sourceKind: item.source_kind,
            sourceLabel: item.source_label,
            isRegistered: item.is_registered,
            role: item.party_role as PartyCategory,
            subtitle: item.subtitle || item.source_label,
          }))
        );
      } catch (err) {
        console.warn("Party search error:", err);
        setSearchResults([]);
      } finally {
        setIsSearching(false);
      }
    }, 220);

    return () => clearTimeout(timer);
  }, [searchQuery, searchFocused, partyCategory]);

  const handleSelectParty = (party: UnifiedPartyItem) => {
    setSelectedParty(party);
    setRecipientName(party.name);
    setPhone(party.phone || "");
    setIsRegisteredCustomer(party.isRegistered ?? null);
    if (party.isRegistered === false) setDocUrl("");
    if (party.username) setUsername(party.username);
    if (party.code) setRefNo((prev) => prev || party.code || "");
    setSearchResults([]);
    setSearchQuery("");
    setSearchFocused(false);
    setSourceId(party.id ? String(party.id) : party.code || "");
    setSourceModel(party.sourceKind || party.role);
    setIsBodyManuallyEdited(false);
  };

  useEffect(() => {
    if (eventType === "BROCHURE_CATALOG" && !docUrl && typeof window !== "undefined") {
      setDocUrl(`${window.location.origin}/products`);
    }
  }, [eventType, docUrl]);

  const generatedBody = useMemo(() => {
    const name =
      recipientName.trim() ||
      (partyCategory === "VENDOR"
        ? "Supplier"
        : partyCategory === "PARTNER"
          ? "Partner"
          : partyCategory === "STAFF"
            ? "Staff"
            : "Customer");
    const company = "Subidha Furniture";
    const ref = refNo.trim() || "REF-001";
    const amt = amount.trim() || "0";
    const date = dateStr.trim() || new Date().toISOString().split("T")[0];
    const doc = docUrl.trim();
    const docLinkText = doc ? `\n\n📄 View Document: ${doc}` : "";
    const defaultLoginUrl =
      portalUrl.trim() ||
      (typeof window !== "undefined" ? `${window.location.origin}/login` : "https://subidha.com/login");

    switch (eventType) {
      case "REVIEW_REQUEST": {
        const origin =
          typeof window !== "undefined" && window.location?.origin
            ? window.location.origin
            : "https://subidhafurnitureasansol.com";
        const webappReviewUrl = `${origin}/reviews`;
        const subject = [ref && ref !== "Review Request" ? ref : "", productName.trim() ? `(${productName.trim()})` : ""]
          .filter(Boolean)
          .join(" ") || "your furniture order";
        return `Namaste ${name},\n\nThank you for choosing ${company} for ${subject}!\nWe hope you are loving our products and service.\n\nCould you please take 30 seconds to share your valuable review?\n• Review on our Webapp: ${webappReviewUrl}\n\nYour feedback helps us serve you better.\nThank you!\n${company}`;
      }

      case "CUSTOMER_WELCOME": {
        const uid = username.trim() || phone.trim() || ref;
        const pHint = passwordHint.trim() || "Login with your registered password / OTP";
        return `Welcome to ${company}, ${name}!\nYour customer profile is created (${ref}).\n\nPortal Login: ${defaultLoginUrl}\nUser ID: ${uid}\nPassword / Access: ${pHint}\n\nCheck contracts, EMIs, receipts & deliveries anytime! — ${company}`;
      }

      case "CONTRACT_CREATED": {
        const pLabel = planLabel.trim() || "SFEMI / Furniture";
        const prod = productName.trim() || "Furniture Contract";
        const ten = tenure.trim() || "12";
        const sId = sfemiId.trim() || "Assigned on activation";
        const st = statusLabel.trim() || "CREATED";
        return `Dear ${name},\nYour ${pLabel} contract (${ref}) for ${prod} has been created on ${date}.\nTenure: ${ten} months | Monthly: ₹${amt}\nSFEMI ID: ${sId} | Status: ${st}${docLinkText}\n\nThank you for choosing ${company}!`;
      }

      case "CONTRACT_ACTIVATED": {
        const pLabel = planLabel.trim() || "SFEMI / Furniture";
        const prod = productName.trim() || "Furniture Contract";
        const sId = sfemiId.trim() ? ` | SFEMI ID: ${sfemiId.trim()}` : "";
        return `Dear ${name},\nYour ${pLabel} contract (${ref}) for ${prod} is now ACTIVE!\nMonthly Installment: ₹${amt}${sId}${docLinkText}\n\nThank you for choosing ${company}!`;
      }

      case "BILL_INVOICE": {
        const itemsLine = itemsSummary.trim()
          ? `\nItems: ${itemsSummary.trim()}`
          : productName.trim()
            ? `\nItem: ${productName.trim()}`
            : "";
        const paidNum = Number(paidAmount || 0);
        const balNum = Number(balance || 0);
        const paymentLine =
          paidAmount.trim() || balance.trim() || statusLabel.trim()
            ? `\nPaid: ₹${paidAmount.trim() || "0.00"}${
                balNum > 0
                  ? ` | Balance Due: ₹${balance.trim()}`
                  : statusLabel.trim()
                    ? ` | Status: ${statusLabel.trim()}`
                    : paidNum > 0
                      ? " | PAID IN FULL"
                      : ""
              }`
            : "";
        const invoiceLinkLine = doc ? `\n📄 View & Download Invoice: ${doc}` : "";
        return `Dear ${name},\nThank you for your purchase at ${company}!\n🧾 Bill / Invoice: ${ref}\n📅 Date: ${date}${itemsLine}\n💰 Total Amount: ₹${amt}${paymentLine}${invoiceLinkLine}\n\nThank you for shopping with us! — ${company}`;
      }

      case "PAYMENT_RECEIPT": {
        const rcpt = receiptNo.trim() || ref;
        const mode = paymentMode.trim() ? ` via ${paymentMode.trim()}` : "";
        const rcptLinkLine = doc ? `\n📄 View Receipt: ${doc}` : "";
        return `Dear ${name},\nWe have received your payment of ₹${amt}${mode} on ${date} for ${ref}.\n🧾 Receipt No: ${rcpt}.${rcptLinkLine}\n\nThank you for paying on time. — ${company}`;
      }

      case "OUTSTANDING_REMINDER":
        return `Dear ${name},\nThis is a gentle reminder from ${company}.\nYou have an outstanding balance of ₹${amt} on your account (${ref}).\nPlease clear the payment at your earliest convenience. Reply to this chat for UPI payment or assistance.${docLinkText}\n\nThank you! — ${company}`;

      case "DUE_REMINDER":
        return `Dear ${name},\nYour instalment of ₹${amt} for ${ref} is due on ${date}.\nPlease pay on time to keep your plan in good standing.${docLinkText}\n\n— ${company}`;

      case "DELIVERY_SCHEDULED": {
        const prod = productName.trim() || "your furniture order";
        const dDate = deliveryDate.trim() || date;
        return `Dear ${name},\nDelivery of your ${prod} (${ref}) is scheduled for ${dDate}.\nOur delivery team will call before arriving.${docLinkText}\n\nThank you! — ${company}`;
      }

      case "OUT_FOR_DELIVERY": {
        const prod = productName.trim() || "your furniture order";
        return `Dear ${name},\nYour ${prod} (${ref}) is OUT FOR DELIVERY today! Please keep your phone reachable.${docLinkText}\n\nThank you! — ${company}`;
      }

      case "DELIVERED": {
        const prod = productName.trim() || "your furniture order";
        return `Dear ${name},\nYour ${prod} (${ref}) has been delivered successfully.\nThank you for choosing ${company}! Reply here anytime for service or support.${docLinkText}`;
      }

      case "HANDOVER_RETURNED": {
        const prod = productName.trim() || "rented furniture";
        return `Dear ${name},\nWe have received back the ${prod} against contract ${ref}.\nSecurity deposit settlement will follow after return inspection.${docLinkText}\n\nThank you! — ${company}`;
      }

      case "WARRANTY_CLAIM": {
        const prod = productName.trim() || "your product";
        const st = statusLabel.trim() || "UNDER REVIEW";
        const rsn = reasonText.trim() || "Warranty service update";
        return `Dear ${name},\nWarranty & repair update for ${prod} (Case #${ref}):\nStatus: ${st}\nDetails: ${rsn}\nEstimate / Charge: ₹${amt}${docLinkText}\n\n— ${company}`;
      }

      case "SERVICE_UPDATE": {
        const prod = productName.trim() || "your furniture";
        const st = statusLabel.trim() || "IN SERVICE";
        const rsn = reasonText.trim() || "Technician / service progress update";
        return `Dear ${name},\nService Desk update for #${ref} (${prod}):\nStatus: ${st} | Service Charge: ₹${amt}\nNotes: ${rsn}${docLinkText}\n\nThank you! — ${company}`;
      }

      case "DRAW_WINNER": {
        const mNo = benefitMonth.trim() || period.trim() || "this cycle";
        return `Congratulations ${name}! Your SFEMI subscription (${ref}) has been selected for the SFEMI Monthly Promotional Benefit for month ${mNo}.\nRemaining future EMIs are waived as per SFEMI program policy. Our showroom team will contact you.${docLinkText}\n\n— ${company}`;
      }

      case "KYC_VERIFIED":
        return `Dear ${name},\nYour KYC documents and identity verification are APPROVED! Your ${company} account is ready.${docLinkText}`;

      case "KYC_REJECTED":
        return `Dear ${name},\nWe could not complete your KYC verification (${reasonText.trim() || "please re-upload clear photo / ID proof"}). Please share clear copies or reply to this chat. — ${company}`;

      case "BROCHURE_CATALOG": {
        const catUrl = doc || (typeof window !== "undefined" ? `${window.location.origin}/products` : "");
        return `Hello ${name},\nGreetings from ${company}!\n\nExplore our latest furniture collections, pricing & easy EMI / Rent / Lease plans:\n👉 ${catUrl}\n\nReply to this chat for assistance! — ${company}`;
      }

      case "OFFER_PROMOTION": {
        const offer = offerText.trim() || "Special seasonal discount on our best-selling furniture collections!";
        const link = doc ? `\nExplore offers: ${doc}` : "";
        return `🎉 Exciting Offers at ${company}!\n\n${offer}${link}\n\nVisit our showroom or reply to book your offer today! — ${company}`;
      }

      case "CRM_FOLLOW_UP": {
        const product = productName.trim() || "your furniture inquiry";
        return `Hello ${name},\nFollowing up from ${company} regarding ${product}.\nWe can assist you with best prices, SFEMI / Rent / Lease plans & doorstep delivery. Let us know how we can help! — ${company}`;
      }

      // --- Vendor Templates ---
      case "VENDOR_PO": {
        const dDate = deliveryDate.trim() || date;
        const items = productName.trim() ? `\nItems: ${productName.trim()}` : "";
        return `Dear ${name},\nPlease find Purchase Order #${ref} from ${company}.\nOrder Date: ${date}\nTotal Amount: ₹${amt}\nExpected Delivery: ${dDate}${items}${docLinkText}\n\nPlease confirm dispatch schedule. Thank you! — ${company}`;
      }

      case "VENDOR_PURCHASE_BILL": {
        const poLine = poRef.trim() ? ` | PO Ref: ${poRef.trim()}` : "";
        return `Dear ${name},\nPurchase Bill #${ref} dated ${date} has been recorded by ${company}.\nBill Total: ₹${amt}${poLine}${docLinkText}\n\nFor reconciliation queries, reply directly. Thank you! — ${company}`;
      }

      case "VENDOR_LEDGER": {
        const note = refNo.trim() ? `\nRef: ${refNo.trim()}` : "";
        return `Dear ${name},\nYour supplier ledger & payable statement from ${company} as of ${date}:\nTotal Outstanding Payable: ₹${amt}${note}${docLinkText}\n\nThank you! — ${company}`;
      }

      case "VENDOR_PAYMENT": {
        const mode = paymentMode.trim() || "NEFT / UPI";
        const utr = receiptNo.trim() ? `\nUTR / Ref: ${receiptNo.trim()}` : "";
        return `Dear ${name},\nPayment of ₹${amt} processed against Voucher #${ref} via ${mode} on ${date}.${utr}${docLinkText}\n\nThank you for your business! — ${company}`;
      }

      // --- Partner Templates ---
      case "PARTNER_CUSTOMER_LIST": {
        const cnt = customerCount.trim() || "0";
        const act = activeContracts.trim() || "0";
        const summary = customerSummary.trim() || "View full customer list in your Partner Portal.";
        return `Dear Partner ${name},\nAttached Customer List Summary with ${company} (as of ${date}):\nTotal Attached Customers: ${cnt} | Active Contracts: ${act}\n\n${summary}${docLinkText}\n\nThank you for your partnership! — ${company}`;
      }

      case "PARTNER_CUSTOMER_PAYMENT": {
        const cust = referredCustomerName.trim() || "Customer";
        const pAmt = paidAmount.trim() || amt;
        const rcpt = receiptNo.trim() || "Confirmed";
        return `Dear Partner ${name},\nLinked customer payment receipt notification from ${company}:\nCustomer: ${cust}\nContract / Ref: #${ref}\nPaid Amount: ₹${pAmt} on ${date} (Receipt: ${rcpt})\nYour Commission: ₹${amt}${docLinkText}\n\nKeep up the great work! — ${company}`;
      }

      case "PARTNER_COMMISSION": {
        const pMonth = period.trim() || date;
        const voucher = refNo.trim() ? `\nRef: #${refNo.trim()}` : "";
        return `Dear Partner ${name},\nYour commission payout statement for ${pMonth} from ${company} is ready.\nNet Commission Payable: ₹${amt}${voucher}${docLinkText}\n\nThank you for your partnership! — ${company}`;
      }

      case "PARTNER_LEDGER":
        return `Dear Partner ${name},\nPartner ledger summary from ${company} as of ${date}:\nCurrent Balance: ₹${amt}${docLinkText}\n\nReply for any reconciliation queries. Thank you! — ${company}`;

      case "PARTNER_REFERRAL": {
        const cust = referredCustomerName.trim() || "New Customer";
        const plan = productName.trim() || "SFEMI Advance EMI";
        const sId = receiptNo.trim() ? `\nSFEMI ID: ${receiptNo.trim()}` : "";
        return `Dear Partner ${name},\nNew customer enrollment recorded under your code at ${company}:\nCustomer: ${cust}\nPlan: ${plan}\nContract: #${ref}${sId}\nMonthly Installment: ₹${amt}${docLinkText}\n\nThank you! — ${company}`;
      }

      // --- Staff Templates ---
      case "STAFF_SALARY": {
        const sMonth = period.trim() || date;
        const outBal = balance.trim() ? `\nPending Balance: ₹${balance.trim()}` : "";
        return `Dear ${name},\nYour salary slip for ${sMonth} from ${company} is ready.\nNet Salary: ₹${amt}${outBal}${docLinkText}\n\nThank you! — ${company}`;
      }

      case "STAFF_SALARY_PAYMENT": {
        const sMonth = period.trim() || date;
        const mode = paymentMode.trim() || "Bank / Cash";
        const rcpt = receiptNo.trim() || ref;
        const outBal = balance.trim() ? `\nBalance Pending: ₹${balance.trim()}` : "";
        return `Dear ${name},\nYour salary payment of ₹${amt} for ${sMonth} has been paid on ${date}.\nMode: ${mode} | Ref: ${rcpt}${outBal}${docLinkText}\n\nThank you for your service! — ${company}`;
      }

      case "STAFF_ATTENDANCE": {
        const sMonth = period.trim() || date;
        const pDays = presentDays.trim() || "0";
        const aDays = absentDays.trim() || "0";
        const ot = overtimeHours.trim() ? ` | Overtime: ${overtimeHours.trim()} hrs` : "";
        return `Dear ${name},\nAttendance report for ${sMonth} (${company}):\nPresent: ${pDays} days | Absent: ${aDays} days${ot}${docLinkText}\n\nThank you! — ${company}`;
      }

      case "STAFF_ADVANCE": {
        const rec = recoveredAmount.trim() ? `\nRecovered: ₹${recoveredAmount.trim()}` : "";
        const rem = balance.trim() ? `\nRemaining Balance: ₹${balance.trim()}` : "";
        return `Dear ${name},\nStaff advance update from ${company} (${date}):\nSanctioned Advance: ₹${amt}${rec}${rem}${docLinkText}\n\nThank you! — ${company}`;
      }

      case "STAFF_JOINING_WELCOME": {
        const uid = username.trim() || phone.trim() || ref;
        const pHint = passwordHint.trim() || "Use your staff login password / PIN";
        return `Welcome to ${company}, ${name}!\nEmployee Code: ${ref}\nPortal Login: ${defaultLoginUrl}\nLogin ID: ${uid}\nAccess Note: ${pHint}\nAgreed Base / Rate: ₹${amt}${docLinkText}\n\nGlad to have you on the team! — ${company}`;
      }

      case "CUSTOM":
      default:
        return customText;
    }
  }, [
    eventType,
    recipientName,
    partyCategory,
    refNo,
    amount,
    dateStr,
    docUrl,
    receiptNo,
    offerText,
    productName,
    customText,
    deliveryDate,
    paymentMode,
    balance,
    recoveredAmount,
    presentDays,
    absentDays,
    overtimeHours,
    referredCustomerName,
    period,
    username,
    passwordHint,
    portalUrl,
    phone,
    tenure,
    sfemiId,
    statusLabel,
    reasonText,
    poRef,
    customerCount,
    activeContracts,
    customerSummary,
    paidAmount,
    benefitMonth,
    planLabel,
    itemsSummary,
  ]);

  const [editableBody, setEditableBody] = useState("");
  const [isBodyManuallyEdited, setIsBodyManuallyEdited] = useState(false);

  useEffect(() => {
    if (!isBodyManuallyEdited) setEditableBody(generatedBody);
  }, [generatedBody, isBodyManuallyEdited]);

  const handleBodyChange = (newText: string) => {
    setEditableBody(newText);
    setIsBodyManuallyEdited(true);
  };

  const handleResetToTemplate = () => {
    setIsBodyManuallyEdited(false);
    setEditableBody(generatedBody);
  };

  const normalizedPhone = useMemo(() => normalizePhone(phone), [phone]);
  const isValidPhone = useMemo(
    () => normalizedPhone.length >= 10 && normalizedPhone.length <= 15,
    [normalizedPhone]
  );

  const webUrl = useMemo(
    () =>
      buildClientDirectWhatsAppUrl({
        phone: normalizedPhone,
        text: editableBody,
        target: "web",
      }),
    [normalizedPhone, editableBody]
  );

  const appUrl = useMemo(
    () =>
      buildClientDirectWhatsAppUrl({
        phone: normalizedPhone,
        text: editableBody,
        target: "app",
      }),
    [normalizedPhone, editableBody]
  );

  const logMessageToOutbox = useCallback(async () => {
    const payload: DirectWhatsAppComposePayload = {
      phone: normalizedPhone,
      customer: partyCategory === "CUSTOMER" && selectedParty?.customerId ? selectedParty.customerId : null,
      name: recipientName.trim(),
      event_type: eventType,
      text: editableBody.trim(),
      amount: amount || undefined,
      ref: refNo || undefined,
      receipt: receiptNo || undefined,
      date: dateStr || undefined,
      product: productName || undefined,
      doc_url: docUrl || undefined,
      offer_text: offerText || undefined,
      delivery_date: deliveryDate || undefined,
      payment_mode: paymentMode || undefined,
      balance: balance || undefined,
      recovered_amount: recoveredAmount || undefined,
      present_days: presentDays || undefined,
      absent_days: absentDays || undefined,
      overtime_hours: overtimeHours || undefined,
      customer_name: referredCustomerName || undefined,
      period: period || undefined,
      username: username || undefined,
      password_hint: passwordHint || undefined,
      portal_url: portalUrl || undefined,
      tenure: tenure || undefined,
      sfemi_id: sfemiId || undefined,
      status: statusLabel || undefined,
      reason: reasonText || undefined,
      po_ref: poRef || undefined,
      customer_count: customerCount || undefined,
      active_contracts: activeContracts || undefined,
      customer_summary: customerSummary || undefined,
      paid_amount: paidAmount || undefined,
      month: benefitMonth || undefined,
      plan_label: planLabel || undefined,
      items_summary: itemsSummary || undefined,
      source_model: sourceModel,
      source_id: sourceId,
    };

    try {
      return await composeWhatsAppDirect(payload);
    } catch (err) {
      console.warn("Could not log WhatsApp message into outbox:", err);
      return null;
    }
  }, [
    normalizedPhone,
    partyCategory,
    selectedParty,
    recipientName,
    eventType,
    editableBody,
    amount,
    refNo,
    receiptNo,
    dateStr,
    productName,
    docUrl,
    offerText,
    deliveryDate,
    paymentMode,
    balance,
    recoveredAmount,
    presentDays,
    absentDays,
    overtimeHours,
    referredCustomerName,
    period,
    username,
    passwordHint,
    portalUrl,
    tenure,
    sfemiId,
    statusLabel,
    reasonText,
    poRef,
    customerCount,
    activeContracts,
    customerSummary,
    paidAmount,
    benefitMonth,
    planLabel,
    itemsSummary,
    sourceModel,
    sourceId,
  ]);

  const handleSavePdfAndOpenWhatsAppWeb = async () => {
    if (!isValidPhone) {
      setStatusMessage({ type: "error", text: "Please enter a valid 10-digit mobile number." });
      return;
    }
    if (!editableBody.trim()) {
      setStatusMessage({ type: "error", text: "Please enter message text before sending." });
      return;
    }

    const safeDownloadName = (pdfFilename || `${refNo || "document"}.pdf`).replace(/\//g, "-");
    if (attachedFile) {
      handleDownloadLocalAttachment();
      openWhatsAppUrl(webUrl);
    } else if (pdfApiPath) {
      openWhatsAppUrl(webUrl);
      setIsPreparingPdf(true);
      try {
        await downloadAuthenticatedFile(pdfApiPath, safeDownloadName);
      } catch (err) {
        console.warn("Could not auto-download PDF before opening WhatsApp Web:", err);
      } finally {
        setIsPreparingPdf(false);
      }
    } else {
      openWhatsAppUrl(webUrl);
    }

    startLoggingTransition(async () => {
      await logMessageToOutbox();
      setStatusMessage({
        type: "success",
        text: `Saved ${attachedFile?.name || safeDownloadName} to Downloads & opened WhatsApp Web! Drag it from Downloads (↓) or click + → Document in that chat.`,
      });
    });
  };

  const handleAttachServerPdf = async () => {
    if (!pdfApiPath) return;
    setIsPreparingPdf(true);
    try {
      const file = await fetchAuthenticatedFile(pdfApiPath, pdfFilename || `${refNo || "document"}.pdf`);
      handleFileSelected(file);
      setStatusMessage({
        type: "success",
        text: `Loaded ${file.name}. Use "Save PDF & Open WhatsApp Web" or Share PDF directly.`,
      });
    } catch (err) {
      setStatusMessage({
        type: "error",
        text: err instanceof Error ? err.message : "Could not load server PDF.",
      });
    } finally {
      setIsPreparingPdf(false);
    }
  };

  const handleNativeSharePdf = async () => {
    if (typeof navigator === "undefined" || typeof navigator.share !== "function") {
      setStatusMessage({ type: "error", text: "Direct system share is not available in this browser." });
      return;
    }
    setIsPreparingPdf(true);
    try {
      let fileToShare = attachedFile;
      if (!fileToShare && pdfApiPath) {
        fileToShare = await fetchAuthenticatedFile(pdfApiPath, pdfFilename || `${refNo || "document"}.pdf`);
        handleFileSelected(fileToShare);
      }
      if (fileToShare && (!navigator.canShare || navigator.canShare({ files: [fileToShare] }))) {
        await navigator.share({
          title: refNo || "Subidha Document",
          text: editableBody,
          files: [fileToShare],
        });
        await logMessageToOutbox();
        setStatusMessage({ type: "success", text: "Shared PDF & message cleanly!" });
      } else {
        setStatusMessage({
          type: "error",
          text: "Browser does not support direct PDF file sharing. Use Save PDF & Open WhatsApp Web.",
        });
      }
    } catch (err) {
      if ((err as Error)?.name !== "AbortError") {
        setStatusMessage({
          type: "error",
          text: err instanceof Error ? err.message : "Native share cancelled or unavailable.",
        });
      }
    } finally {
      setIsPreparingPdf(false);
    }
  };

  const handleOpenWhatsAppWebClick = () => {
    if (!isValidPhone || !editableBody.trim()) return;
    startLoggingTransition(async () => {
      await logMessageToOutbox();
      setStatusMessage({
        type: "success",
        text: `Opened WhatsApp Web for +${normalizedPhone} and logged into Outbox!`,
      });
    });
  };

  const handleOpenWhatsAppAppClick = () => {
    if (!isValidPhone || !editableBody.trim()) return;
    startLoggingTransition(async () => {
      await logMessageToOutbox();
      setStatusMessage({
        type: "success",
        text: `Opened WhatsApp App for +${normalizedPhone} and logged into Outbox!`,
      });
    });
  };

  const handleCopyMessage = async () => {
    if (!editableBody.trim()) return;
    try {
      await navigator.clipboard.writeText(editableBody);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setStatusMessage({ type: "error", text: "Clipboard copy failed. Please copy text manually." });
    }
  };

  if (!isOpen) return null;

  const filterLabelMap: Record<string, string> = {
    ALL: "All",
    INVOICES: "Bills / Invoices",
    RECEIPTS: "Receipts",
    CONTRACTS: "Contracts",
    DELIVERIES: "Deliveries",
    SERVICE: "Warranty / Service",
    OUTSTANDINGS: "Outstandings",
    VENDOR_POS: "POs",
    VENDOR_BILLS: "Purchase Bills",
    VENDOR_PAYMENTS: "Payments",
    PARTNER_PAYMENTS: "Customer Payments",
    PARTNER_COMMISSIONS: "Commissions",
    STAFF_SLIPS: "Salary Slips",
    STAFF_PAYMENTS: "Salary Receipts",
    STAFF_ADVANCES: "Advances",
  };

  return (
    <ModalShell
      open={isOpen}
      onClose={handleClose}
      title="Universal Party WhatsApp Communicator"
      panelClassName="w-full max-w-5xl xl:max-w-6xl max-h-[92dvh] flex flex-col p-0 overflow-hidden bg-background border border-border shadow-2xl rounded-2xl"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-border bg-[linear-gradient(180deg,color-mix(in_oklab,var(--surface-muted)_95%,#25D366_5%),var(--surface-card))] px-3.5 sm:px-5 py-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-[#25D366]/15 text-[#25D366]">
            <MessageCircle className="size-5" />
          </div>
          <div className="min-w-0">
            <h2 className="text-sm sm:text-base font-semibold text-foreground flex flex-wrap items-center gap-2">
              WhatsApp Web Direct · Universal Party Hub
              <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                100% Free · WhatsApp Web Ready
              </span>
            </h2>
            <p className="text-xs text-muted-foreground">
              Registered &amp; walk-in snapshot customers, vendors, partners, and staff — bills, contracts, credentials &amp; slips.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={handleClose}
          className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground transition"
          aria-label="Close modal"
        >
          <X className="size-5" />
        </button>
      </div>

      {/* Two-Column Workbench */}
      <div className="grid grid-cols-1 md:grid-cols-12 flex-1 overflow-y-auto divide-y md:divide-y-0 md:divide-x divide-border">
        {/* Left Column */}
        <div className="md:col-span-7 p-4 sm:p-5 space-y-4 md:overflow-y-auto md:max-h-[82dvh]">
          {/* Party Tabs */}
          <div>
            <label className="block text-xs font-semibold text-foreground uppercase tracking-wider mb-1.5">
              Select Recipient Party Category
            </label>
            <div className="grid grid-cols-5 gap-1 rounded-lg border border-border bg-muted/40 p-1">
              {(
                [
                  ["CUSTOMER", "Customer", Users, "text-blue-500"],
                  ["VENDOR", "Vendor", Building2, "text-amber-500"],
                  ["PARTNER", "Partner", Handshake, "text-purple-500"],
                  ["STAFF", "Staff", Briefcase, "text-emerald-500"],
                  ["DIRECT", "Direct", Phone, "text-rose-500"],
                ] as const
              ).map(([cat, lbl, Icon, clr]) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => handleSelectPartyCategory(cat)}
                  className={cn(
                    "flex items-center justify-center gap-1.5 rounded-md py-1.5 px-2 text-xs font-medium transition",
                    partyCategory === cat
                      ? "bg-background text-foreground shadow-sm font-semibold"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  <Icon className={cn("size-3.5", clr)} />
                  <span className="hidden sm:inline">{lbl}</span>
                </button>
              ))}
            </div>
          </div>

          {/* Search or Direct Phone */}
          {partyCategory === "DIRECT" ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-xl border border-border bg-muted/20 p-3">
              <div>
                <label className="block text-xs font-medium text-foreground mb-1">
                  Mobile Number <span className="text-destructive">*</span>
                </label>
                <div className="relative">
                  <span className="absolute left-2.5 top-2 text-xs text-muted-foreground font-mono">+91</span>
                  <input
                    type="tel"
                    placeholder="e.g. 9876543210"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    className="w-full pl-10 pr-3 py-1.5 text-sm rounded-lg border border-border bg-background focus:ring-1 focus:ring-primary focus:outline-none font-mono"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-foreground mb-1">Recipient Name</label>
                <input
                  type="text"
                  placeholder="e.g. Rahul Sharma"
                  value={recipientName}
                  onChange={(e) => setRecipientName(e.target.value)}
                  className="w-full px-3 py-1.5 text-sm rounded-lg border border-border bg-background focus:ring-1 focus:ring-primary focus:outline-none"
                />
              </div>
            </div>
          ) : (
            <div className="space-y-2">
              <label className="block text-xs font-medium text-foreground">
                {partyCategory === "CUSTOMER"
                  ? "Search Customers (DB Profile, Walk-in Snapshot Bills, or Legacy Receivables)"
                  : partyCategory === "VENDOR"
                    ? "Search Vendors / Suppliers (Name, Code, Phone)"
                    : partyCategory === "PARTNER"
                      ? "Search Partners (Name, Username, Phone)"
                      : "Search Staff / Employees (Name, Code, Phone)"}
              </label>

              <div className="relative">
                <Search className="size-3.5 absolute left-3 top-2.5 text-muted-foreground" />
                <input
                  type="text"
                  placeholder={`Type name, phone, bill no, or code...`}
                  value={searchQuery}
                  onFocus={() => setSearchFocused(true)}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    setSearchFocused(true);
                  }}
                  className="w-full pl-9 pr-20 py-1.5 text-sm rounded-lg border border-border bg-background focus:ring-1 focus:ring-primary focus:outline-none"
                />
                {isSearching && (
                  <div className="absolute right-3 top-2 text-xs text-muted-foreground">Searching…</div>
                )}
              </div>

              {searchResults.length > 0 && (
                <div className="rounded-lg border border-border bg-background shadow-lg max-h-52 overflow-y-auto divide-y divide-border">
                  {searchResults.map((item, idx) => (
                    <button
                      key={`${item.role}-${item.id ?? "snap"}-${idx}`}
                      type="button"
                      onClick={() => handleSelectParty(item)}
                      className="w-full text-left px-3 py-2 text-xs hover:bg-muted/60 flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-semibold text-foreground">{item.name}</span>
                          {item.sourceLabel ? (
                            <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                              {item.sourceLabel}
                            </span>
                          ) : null}
                        </div>
                        {item.subtitle ? (
                          <div className="text-[11px] text-muted-foreground truncate">{item.subtitle}</div>
                        ) : null}
                      </div>
                      <div className="text-right shrink-0">
                        <span className="font-mono text-xs text-foreground/80">
                          {item.phone || "No phone"}
                        </span>
                        {item.code ? (
                          <div className="text-[10px] text-muted-foreground font-mono">{item.code}</div>
                        ) : null}
                      </div>
                    </button>
                  ))}
                </div>
              )}

              {selectedParty || phone.trim() ? (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/5 px-3 py-2 text-xs">
                  <div>
                    <span className="font-semibold text-emerald-800 dark:text-emerald-300">
                      {recipientName || selectedParty?.name || "Recipient"}
                    </span>
                    {selectedParty?.code ? (
                      <span className="ml-1.5 font-mono text-[10px] text-muted-foreground">
                        [{selectedParty.code}]
                      </span>
                    ) : null}
                    <span className="ml-2 font-mono text-muted-foreground">
                      {phone ? phone : "No phone"}
                    </span>
                    {isRegisteredCustomer !== null && partyCategory === "CUSTOMER" && (
                      <span
                        className={cn(
                          "ml-2 inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold",
                          isRegisteredCustomer
                            ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                            : "bg-amber-500/15 text-amber-800 dark:text-amber-300"
                        )}
                      >
                        {isRegisteredCustomer ? "Registered Webapp · Portal Link + Msg" : "Walk-in · Message Only (No Link)"}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="tel"
                      placeholder="Edit phone"
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      className="w-28 px-2 py-0.5 text-xs rounded border border-border bg-background font-mono"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedParty(null);
                        setRecipientName("");
                        setPhone("");
                        setCustomerDocs([]);
                        setPartyRawPayload(null);
                      }}
                      className="text-xs text-destructive hover:underline font-medium"
                    >
                      Clear
                    </button>
                  </div>
                </div>
              ) : null}
            </div>
          )}

          {/* Auto-Loaded Party Quick Actions & Documents */}
          {partyCategory !== "DIRECT" && (selectedParty || phone.trim()) && (
            <div className="rounded-xl border border-border bg-card p-3.5 space-y-3 shadow-xs">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <div className="flex size-7 items-center justify-center rounded-lg bg-emerald-500/10 text-emerald-600">
                    <FolderOpen className="size-4" />
                  </div>
                  <div>
                    <span className="text-xs font-semibold text-foreground">
                      {partyCategory === "CUSTOMER"
                        ? "Customer Bills, Contracts, Deliveries, Service & Dues"
                        : partyCategory === "VENDOR"
                          ? "Vendor POs, Purchase Bills, Payments & Ledger"
                          : partyCategory === "PARTNER"
                            ? "Partner Customers, Linked Payments & Commissions"
                            : "Staff Salary Slips, Receipts, Attendance & Advances"}
                    </span>
                    <span className="ml-2 text-[10px] rounded-full bg-muted px-2 py-0.5 font-medium text-muted-foreground font-mono">
                      {customerDocs.length} Docs
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void fetchPartyDocuments()}
                  disabled={isLoadingDocs}
                  className="flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground transition"
                >
                  <RefreshCw className={cn("size-3", isLoadingDocs && "animate-spin")} />
                  <span>{isLoadingDocs ? "Loading…" : "Refresh"}</span>
                </button>
              </div>

              {/* Role-specific Quick-Fill Shortcut Strips */}
              {partyRawPayload?.role === "CUSTOMER" && partyRawPayload.credentials && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-blue-500/20 bg-blue-500/5 px-2.5 py-2 text-xs">
                  <span className="text-blue-900 dark:text-blue-300">
                    User ID: <strong className="font-mono">{partyRawPayload.credentials.username}</strong>
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setEventType("CUSTOMER_WELCOME");
                      setUsername(partyRawPayload.credentials?.username || "");
                      setRefNo(partyRawPayload.credentials?.code || "");
                      setPortalUrl(resolveOriginUrl(partyRawPayload.credentials?.portal_url));
                      setIsBodyManuallyEdited(false);
                    }}
                    className="rounded-md bg-blue-600 text-white px-2.5 py-1 text-[11px] font-semibold hover:bg-blue-700"
                  >
                    Fill Login Welcome
                  </button>
                </div>
              )}

              {partyRawPayload?.role === "VENDOR" && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/25 bg-amber-500/5 px-2.5 py-2 text-xs">
                  <span>
                    Payable Balance: <strong className="font-mono">₹{partyRawPayload.outstanding || "0.00"}</strong>
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setEventType("VENDOR_LEDGER");
                      setAmount(partyRawPayload.outstanding || "0.00");
                      setDocUrl(resolveOriginUrl(partyRawPayload.ledger_url));
                      setIsBodyManuallyEdited(false);
                    }}
                    className="rounded-md bg-amber-600 text-white px-2.5 py-1 text-[11px] font-semibold hover:bg-amber-700"
                  >
                    Fill Vendor Ledger
                  </button>
                </div>
              )}

              {partyRawPayload?.role === "PARTNER" && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-purple-500/25 bg-purple-500/5 px-2.5 py-2 text-xs">
                  <span>
                    Attached: <strong>{partyRawPayload.customer_count || 0}</strong> customers ·{" "}
                    <strong>{partyRawPayload.active_contracts || 0}</strong> active contracts · Pending Comm:{" "}
                    <strong className="font-mono">₹{partyRawPayload.pending_commission || "0.00"}</strong>
                  </span>
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setEventType("PARTNER_CUSTOMER_LIST");
                        setCustomerCount(String(partyRawPayload.customer_count || 0));
                        setActiveContracts(String(partyRawPayload.active_contracts || 0));
                        setCustomerSummary(partyRawPayload.customer_summary || "");
                        setDocUrl(resolveOriginUrl(partyRawPayload.customers_url));
                        setIsBodyManuallyEdited(false);
                      }}
                      className="rounded-md bg-purple-600 text-white px-2.5 py-1 text-[11px] font-semibold hover:bg-purple-700"
                    >
                      Fill Customer List
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEventType("PARTNER_LEDGER");
                        setAmount(partyRawPayload.pending_commission || "0.00");
                        setDocUrl(resolveOriginUrl(partyRawPayload.ledger_url));
                        setIsBodyManuallyEdited(false);
                      }}
                      className="rounded-md border border-purple-500/40 bg-background px-2 py-1 text-[11px] font-semibold hover:bg-muted"
                    >
                      Ledger
                    </button>
                  </div>
                </div>
              )}

              {partyRawPayload?.role === "STAFF" && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-500/25 bg-emerald-500/5 px-2.5 py-2 text-xs">
                  <span>
                    Code: <strong className="font-mono">{partyRawPayload.credentials?.code}</strong>
                    {partyRawPayload.attendance_summary ? (
                      <>
                        {" "}
                        · {partyRawPayload.attendance_summary.period}:{" "}
                        <strong>{partyRawPayload.attendance_summary.present_days}P</strong> /{" "}
                        <strong>{partyRawPayload.attendance_summary.absent_days}A</strong>
                      </>
                    ) : null}
                  </span>
                  <div className="flex gap-1.5">
                    {partyRawPayload.attendance_summary && (
                      <button
                        type="button"
                        onClick={() => {
                          setEventType("STAFF_ATTENDANCE");
                          setPeriod(partyRawPayload.attendance_summary?.period || "");
                          setPresentDays(partyRawPayload.attendance_summary?.present_days || "0");
                          setAbsentDays(partyRawPayload.attendance_summary?.absent_days || "0");
                          setOvertimeHours(partyRawPayload.attendance_summary?.overtime_hours || "0");
                          setIsBodyManuallyEdited(false);
                        }}
                        className="rounded-md bg-emerald-600 text-white px-2 py-1 text-[11px] font-semibold hover:bg-emerald-700"
                      >
                        Fill Attendance
                      </button>
                    )}
                    {partyRawPayload.credentials && (
                      <button
                        type="button"
                        onClick={() => {
                          setEventType("STAFF_JOINING_WELCOME");
                          setRefNo(partyRawPayload.credentials?.code || "");
                          setUsername(partyRawPayload.credentials?.username || "");
                          setAmount(partyRawPayload.credentials?.base_rate || "0");
                          setPortalUrl(resolveOriginUrl(partyRawPayload.credentials?.portal_url));
                          setDocUrl(resolveOriginUrl(partyRawPayload.credentials?.doc_url));
                          setIsBodyManuallyEdited(false);
                        }}
                        className="rounded-md border border-emerald-500/40 bg-background px-2 py-1 text-[11px] font-semibold hover:bg-muted"
                      >
                        Welcome &amp; Agreement
                      </button>
                    )}
                  </div>
                </div>
              )}

              {/* Filter Tabs */}
              {customerDocs.length > 0 && (
                <div className="flex flex-wrap items-center gap-1 border-b border-border pb-2 text-[11px]">
                  {Array.from(filterGroups.entries()).map(([key, count]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setDocFilter(key)}
                      className={cn(
                        "rounded-md px-2 py-1 font-medium transition",
                        docFilter === key
                          ? "bg-primary text-primary-foreground font-semibold"
                          : "text-muted-foreground hover:bg-muted"
                      )}
                    >
                      {filterLabelMap[key] || key} ({count})
                    </button>
                  ))}
                </div>
              )}

              {isLoadingDocs ? (
                <div className="py-4 text-center text-xs text-muted-foreground flex items-center justify-center gap-2">
                  <RefreshCw className="size-3.5 animate-spin text-primary" />
                  <span>Loading bills, receipts, contracts &amp; records…</span>
                </div>
              ) : filteredDocs.length === 0 ? (
                <div className="py-3 text-center text-xs text-muted-foreground bg-muted/20 rounded-lg border border-dashed border-border p-2.5">
                  No matching documents found yet. Fill details below or attach a PDF / image.
                </div>
              ) : (
                <div className="space-y-1.5 max-h-44 overflow-y-auto pr-1">
                  {filteredDocs.map((doc) => {
                    const isSelected = selectedDocId === doc.id;
                    return (
                      <div
                        key={doc.id}
                        onClick={() => handleSelectCustomerDoc(doc)}
                        className={cn(
                          "group flex items-center justify-between p-2 rounded-lg border text-xs cursor-pointer transition",
                          isSelected
                            ? "border-emerald-500 bg-emerald-500/10 shadow-sm"
                            : "border-border bg-background hover:border-primary/50 hover:bg-muted/40"
                        )}
                      >
                        <div className="min-w-0 pr-2">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-semibold text-foreground">{doc.documentNo}</span>
                            <span className="text-[10px] rounded px-1.5 py-0.5 bg-muted text-muted-foreground uppercase font-mono">
                              {doc.categoryLabel}
                            </span>
                            {doc.status ? (
                              <span className="text-[9px] rounded px-1.5 py-0.5 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 font-semibold uppercase">
                                {doc.status}
                              </span>
                            ) : null}
                          </div>
                          <p className="text-[11px] text-muted-foreground truncate max-w-[290px]">
                            {doc.title} {doc.date ? `· ${doc.date}` : ""}
                          </p>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <div className="text-right">
                            <div className="font-semibold font-mono text-foreground text-xs">₹{doc.amount}</div>
                            {doc.balance && Number(doc.balance) > 0 ? (
                              <div className="text-[10px] text-amber-600 font-mono">Due: ₹{doc.balance}</div>
                            ) : null}
                          </div>
                          <button
                            type="button"
                            className={cn(
                              "rounded px-2 py-1 text-[11px] font-semibold transition",
                              isSelected
                                ? "bg-emerald-600 text-white"
                                : "bg-muted text-muted-foreground group-hover:bg-primary group-hover:text-primary-foreground"
                            )}
                          >
                            {isSelected ? "Applied" : "Use"}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Template Selection */}
          <div>
            <label className="block text-xs font-semibold text-foreground uppercase tracking-wider mb-1.5">
              Select Message Template
            </label>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
              {availableTemplates.map((opt) => {
                const Icon = opt.icon;
                const isSelected = eventType === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => {
                      setEventType(opt.value);
                      setIsBodyManuallyEdited(false);
                    }}
                    className={cn(
                      "flex flex-col items-center justify-center gap-1 p-2 rounded-lg border text-center transition",
                      isSelected
                        ? "border-[#25D366] bg-[#25D366]/10 text-foreground font-semibold shadow-sm"
                        : "border-border bg-background/50 hover:bg-muted text-muted-foreground hover:text-foreground"
                    )}
                    title={opt.description}
                  >
                    <Icon className={cn("size-4", isSelected ? "text-[#25D366]" : "text-muted-foreground")} />
                    <span className="text-[11px] leading-tight line-clamp-1">{opt.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Dynamic Contextual Input Fields */}
          <div className="rounded-xl border border-border bg-muted/20 p-3.5 space-y-3">
            <div className="text-xs font-semibold text-foreground flex items-center justify-between">
              <span>Template Details</span>
              <span className="text-[11px] font-normal text-muted-foreground">Auto-updates message body</span>
            </div>

            {eventType === "CUSTOM" ? (
              <textarea
                rows={4}
                placeholder="Type any custom message..."
                value={customText}
                onChange={(e) => setCustomText(e.target.value)}
                className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-border bg-background focus:ring-1 focus:ring-primary focus:outline-none resize-none"
              />
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-medium text-foreground mb-1">Reference / ID / Bill No</label>
                  <input
                    type="text"
                    value={refNo}
                    onChange={(e) => setRefNo(e.target.value)}
                    placeholder="e.g. INV-001 / SUB-12"
                    className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-border bg-background"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-foreground mb-1">Amount (₹)</label>
                  <input
                    type="text"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    placeholder="e.g. 2500.00"
                    className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-border bg-background"
                  />
                </div>

                {(eventType === "CUSTOMER_WELCOME" || eventType === "STAFF_JOINING_WELCOME") && (
                  <>
                    <div>
                      <label className="block text-[11px] font-medium text-foreground mb-1">User ID / Username</label>
                      <input
                        type="text"
                        value={username}
                        onChange={(e) => setUsername(e.target.value)}
                        placeholder="Login ID"
                        className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-border bg-background"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-foreground mb-1">Password / Access Note</label>
                      <input
                        type="text"
                        value={passwordHint}
                        onChange={(e) => setPasswordHint(e.target.value)}
                        placeholder="Password or OTP hint"
                        className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-border bg-background"
                      />
                    </div>
                  </>
                )}

                {(eventType === "CONTRACT_CREATED" || eventType === "CONTRACT_ACTIVATED") && (
                  <>
                    <div>
                      <label className="block text-[11px] font-medium text-foreground mb-1">Product / Plan</label>
                      <input
                        type="text"
                        value={productName}
                        onChange={(e) => setProductName(e.target.value)}
                        placeholder="e.g. Teak Wood Bed"
                        className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-border bg-background"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-foreground mb-1">SFEMI ID / Tenure</label>
                      <div className="grid grid-cols-2 gap-1.5">
                        <input
                          type="text"
                          value={sfemiId}
                          onChange={(e) => setSfemiId(e.target.value)}
                          placeholder="SFEMI ID"
                          className="w-full px-2 py-1.5 text-xs rounded-lg border border-border bg-background"
                        />
                        <input
                          type="text"
                          value={tenure}
                          onChange={(e) => setTenure(e.target.value)}
                          placeholder="Months"
                          className="w-full px-2 py-1.5 text-xs rounded-lg border border-border bg-background"
                        />
                      </div>
                    </div>
                  </>
                )}

                {(eventType === "PAYMENT_RECEIPT" ||
                  eventType === "VENDOR_PAYMENT" ||
                  eventType === "PARTNER_CUSTOMER_PAYMENT" ||
                  eventType === "STAFF_SALARY_PAYMENT") && (
                  <>
                    <div>
                      <label className="block text-[11px] font-medium text-foreground mb-1">Receipt / UTR Ref</label>
                      <input
                        type="text"
                        value={receiptNo}
                        onChange={(e) => setReceiptNo(e.target.value)}
                        placeholder="Receipt or UTR No"
                        className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-border bg-background"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-foreground mb-1">Payment Mode / Date</label>
                      <input
                        type="text"
                        value={paymentMode}
                        onChange={(e) => setPaymentMode(e.target.value)}
                        placeholder="UPI / Bank / Cash"
                        className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-border bg-background"
                      />
                    </div>
                  </>
                )}

                {(eventType === "PARTNER_CUSTOMER_PAYMENT" || eventType === "PARTNER_REFERRAL") && (
                  <>
                    <div>
                      <label className="block text-[11px] font-medium text-foreground mb-1">Linked Customer Name</label>
                      <input
                        type="text"
                        value={referredCustomerName}
                        onChange={(e) => setReferredCustomerName(e.target.value)}
                        placeholder="Customer Name"
                        className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-border bg-background"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-foreground mb-1">Customer Paid Amount (₹)</label>
                      <input
                        type="text"
                        value={paidAmount}
                        onChange={(e) => setPaidAmount(e.target.value)}
                        placeholder="Paid Amount"
                        className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-border bg-background"
                      />
                    </div>
                  </>
                )}

                {eventType === "PARTNER_CUSTOMER_LIST" && (
                  <div className="sm:col-span-2 space-y-2">
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        type="text"
                        value={customerCount}
                        onChange={(e) => setCustomerCount(e.target.value)}
                        placeholder="Customer Count"
                        className="px-2.5 py-1.5 text-xs rounded-lg border border-border bg-background"
                      />
                      <input
                        type="text"
                        value={activeContracts}
                        onChange={(e) => setActiveContracts(e.target.value)}
                        placeholder="Active Contracts"
                        className="px-2.5 py-1.5 text-xs rounded-lg border border-border bg-background"
                      />
                    </div>
                    <textarea
                      rows={3}
                      value={customerSummary}
                      onChange={(e) => setCustomerSummary(e.target.value)}
                      placeholder="Customer list summary..."
                      className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-border bg-background resize-none"
                    />
                  </div>
                )}

                {(eventType === "WARRANTY_CLAIM" ||
                  eventType === "SERVICE_UPDATE" ||
                  eventType === "DELIVERY_SCHEDULED" ||
                  eventType === "OUT_FOR_DELIVERY" ||
                  eventType === "DELIVERED" ||
                  eventType === "HANDOVER_RETURNED" ||
                  eventType === "VENDOR_PO" ||
                  eventType === "VENDOR_PURCHASE_BILL" ||
                  eventType === "CRM_FOLLOW_UP") && (
                  <>
                    <div>
                      <label className="block text-[11px] font-medium text-foreground mb-1">Product / Item</label>
                      <input
                        type="text"
                        value={productName}
                        onChange={(e) => setProductName(e.target.value)}
                        placeholder="Product / Furniture Item"
                        className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-border bg-background"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-foreground mb-1">
                        {eventType === "VENDOR_PURCHASE_BILL"
                          ? "PO Reference"
                          : eventType === "DELIVERY_SCHEDULED" || eventType === "VENDOR_PO"
                            ? "Scheduled / Expected Date"
                            : "Status / Notes"}
                      </label>
                      <input
                        type="text"
                        value={
                          eventType === "VENDOR_PURCHASE_BILL"
                            ? poRef
                            : eventType === "DELIVERY_SCHEDULED" || eventType === "VENDOR_PO"
                              ? deliveryDate
                              : statusLabel
                        }
                        onChange={(e) => {
                          if (eventType === "VENDOR_PURCHASE_BILL") setPoRef(e.target.value);
                          else if (eventType === "DELIVERY_SCHEDULED" || eventType === "VENDOR_PO")
                            setDeliveryDate(e.target.value);
                          else setStatusLabel(e.target.value);
                        }}
                        className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-border bg-background"
                      />
                    </div>
                  </>
                )}

                {(eventType === "STAFF_SALARY" ||
                  eventType === "STAFF_SALARY_PAYMENT" ||
                  eventType === "STAFF_ATTENDANCE" ||
                  eventType === "STAFF_ADVANCE") && (
                  <>
                    <div>
                      <label className="block text-[11px] font-medium text-foreground mb-1">Salary Period / Month</label>
                      <input
                        type="text"
                        value={period}
                        onChange={(e) => setPeriod(e.target.value)}
                        placeholder="e.g. 2026-12"
                        className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-border bg-background"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-foreground mb-1">Balance / Overtime</label>
                      <input
                        type="text"
                        value={balance}
                        onChange={(e) => setBalance(e.target.value)}
                        placeholder="e.g. 0.00"
                        className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-border bg-background"
                      />
                    </div>
                  </>
                )}

                {eventType === "OFFER_PROMOTION" && (
                  <div className="sm:col-span-2">
                    <label className="block text-[11px] font-medium text-foreground mb-1">Offer Details</label>
                    <input
                      type="text"
                      value={offerText}
                      onChange={(e) => setOfferText(e.target.value)}
                      placeholder="Festive discount details..."
                      className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-border bg-background"
                    />
                  </div>
                )}

                <div className="sm:col-span-2">
                  <div className="flex items-center justify-between mb-1">
                    <label className="block text-[11px] font-medium text-foreground">
                      Document / Portal Link {isRegisteredCustomer === false ? "(Disabled for walk-in customer)" : ""}
                    </label>
                    {docUrl ? (
                      <button
                        type="button"
                        onClick={() => setDocUrl("")}
                        className="text-[10px] text-muted-foreground hover:text-destructive underline"
                      >
                        Remove Link
                      </button>
                    ) : null}
                  </div>
                  <input
                    type="text"
                    value={docUrl}
                    onChange={(e) => setDocUrl(e.target.value)}
                    placeholder={
                      isRegisteredCustomer === false
                        ? "Walk-in customer — receives message only (no portal link)"
                        : "https://.../customer/direct-sales/... (only for registered customers)"
                    }
                    className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-border bg-background font-mono"
                  />
                </div>
              </div>
            )}
          </div>

          {/* Attachment Hub */}
          <div className="rounded-xl border border-border bg-card p-3.5 space-y-3 shadow-xs">
            <div className="text-xs font-semibold text-foreground flex items-center justify-between">
              <div className="flex items-center gap-1.5">
                <Paperclip className="size-3.5 text-primary" />
                <span>Attach PDF, Bill Scan or Image</span>
              </div>
              <span className="text-[11px] font-normal text-muted-foreground">Fast WhatsApp Web attach</span>
            </div>

            {pdfApiPath && !attachedFile && (
              <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-foreground truncate">
                    Ready Branded PDF: {pdfFilename || `${refNo || "document"}.pdf`}
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    Save or attach this PDF to send directly on WhatsApp Web
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    disabled={isPreparingPdf}
                    onClick={() => void handleAttachServerPdf()}
                    className="inline-flex items-center gap-1 rounded-lg border border-border bg-background hover:bg-muted px-2.5 py-1.5 text-xs font-semibold"
                  >
                    <Paperclip className="size-3" />
                    <span>{isPreparingPdf ? "Loading…" : "Attach File"}</span>
                  </button>
                  <button
                    type="button"
                    disabled={isPreparingPdf}
                    onClick={() => void downloadAuthenticatedFile(pdfApiPath, pdfFilename || `${refNo || "document"}.pdf`)}
                    className="inline-flex items-center gap-1 rounded-lg bg-amber-900 hover:bg-amber-950 text-white px-2.5 py-1.5 text-xs font-semibold"
                  >
                    <FileDown className="size-3" />
                    <span>Download PDF</span>
                  </button>
                </div>
              </div>
            )}

            {!attachedFile ? (
              <label className="flex flex-col items-center justify-center border-2 border-dashed border-border hover:border-primary/60 rounded-xl p-4 cursor-pointer bg-background/50 hover:bg-muted/30 transition text-center group">
                <input
                  type="file"
                  accept=".pdf,.png,.jpg,.jpeg,.webp"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) handleFileSelected(file);
                  }}
                  className="hidden"
                />
                <UploadCloud className="size-6 text-muted-foreground group-hover:text-primary transition mb-1.5" />
                <span className="text-xs font-medium text-foreground">
                  Click or drop PDF, Bill, Receipt, or Photo
                </span>
                <span className="text-[10px] text-muted-foreground mt-0.5">
                  PDF, PNG, JPG, WEBP supported
                </span>
              </label>
            ) : (
              <div className="rounded-xl border border-border bg-background p-3 space-y-2.5">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2.5 min-w-0">
                    {attachedFilePreview ? (
                      /* eslint-disable-next-line @next/next/no-img-element */
                      <img
                        src={attachedFilePreview}
                        alt="Preview"
                        className="size-11 rounded-lg object-cover border border-border shrink-0"
                      />
                    ) : (
                      <div className="flex size-11 items-center justify-center rounded-lg bg-red-500/10 text-red-600 font-bold text-xs shrink-0">
                        PDF
                      </div>
                    )}
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-foreground truncate max-w-[220px]">
                        {attachedFile.name}
                      </div>
                      <div className="text-[11px] text-muted-foreground font-mono">
                        {(attachedFile.size / 1024).toFixed(1)} KB
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={handleRemoveAttachment}
                    className="p-1 rounded-md text-muted-foreground hover:bg-destructive/10 hover:text-destructive transition"
                  >
                    <Trash2 className="size-4" />
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-1.5 pt-1 border-t border-border">
                  {attachedFile.type.startsWith("image/") ? (
                    <button
                      type="button"
                      onClick={handleCopyImageToClipboard}
                      disabled={isCopyingImage}
                      className="flex items-center justify-center gap-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 hover:bg-emerald-500/20 py-1.5 px-2 text-xs font-semibold text-emerald-800 dark:text-emerald-300"
                    >
                      <Copy className="size-3" />
                      <span>{imageCopiedNotice ? "Copied! Ctrl+V" : "Copy Image"}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={handleDownloadLocalAttachment}
                      className="flex items-center justify-center gap-1.5 rounded-lg border border-border bg-background hover:bg-muted py-1.5 px-2 text-xs font-medium"
                    >
                      <ExternalLink className="size-3" />
                      <span>Save File</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={handleUploadAttachment}
                    disabled={isUploadingFile || Boolean(uploadedDoc)}
                    className="sm:col-span-2 flex items-center justify-center gap-1.5 rounded-lg bg-primary hover:bg-primary/90 text-primary-foreground py-1.5 px-2 text-xs font-semibold disabled:opacity-50"
                    title="Archive this file into the internal Admin Document Vault"
                  >
                    <UploadCloud className="size-3.5" />
                    <span>
                      {isUploadingFile
                        ? "Saving…"
                        : uploadedDoc
                          ? "✓ Saved to Vault"
                          : "Save to Admin Vault"}
                    </span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Right Column: Preview & Send Actions */}
        <div className="md:col-span-5 p-4 sm:p-5 bg-muted/10 flex flex-col justify-between space-y-4">
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5">
                <span className="size-2 rounded-full bg-[#25D366] animate-pulse" />
                <span className="text-xs font-semibold text-foreground">Live Message Preview</span>
              </div>
              {isBodyManuallyEdited ? (
                <button
                  type="button"
                  onClick={handleResetToTemplate}
                  className="text-[11px] text-primary hover:underline"
                >
                  Reset to template
                </button>
              ) : (
                <span className="text-[11px] text-muted-foreground">Editable below</span>
              )}
            </div>

            <div className="rounded-xl border border-emerald-900/10 bg-[linear-gradient(180deg,#E5DDD5_0%,#ECE5DD_100%)] dark:bg-[linear-gradient(180deg,#0B141A_0%,#111B21_100%)] p-3 shadow-inner">
              <div className="flex items-center gap-2 border-b border-black/5 dark:border-white/5 pb-2 mb-2 text-xs">
                <div className="size-6 rounded-full bg-emerald-600 text-white flex items-center justify-center text-[10px] font-bold">
                  SF
                </div>
                <div className="leading-none">
                  <div className="font-semibold text-xs text-foreground">
                    {recipientName || "Recipient"}
                  </div>
                  <div className="text-[10px] text-muted-foreground font-mono">
                    {normalizedPhone ? `+${normalizedPhone}` : "No number specified"}
                  </div>
                </div>
              </div>

              <div className="rounded-lg bg-white dark:bg-[#202C33] p-2.5 shadow-sm border border-black/5">
                <textarea
                  rows={9}
                  value={editableBody}
                  onChange={(e) => handleBodyChange(e.target.value)}
                  className="w-full text-xs text-foreground bg-transparent focus:outline-none resize-none leading-relaxed"
                  placeholder="Message preview will appear here..."
                />
                <div className="flex items-center justify-between pt-1 border-t border-black/5 dark:border-white/5 text-[10px] text-muted-foreground">
                  <span>{editableBody.length} characters</span>
                  <span>WhatsApp Web · Ready</span>
                </div>
              </div>
            </div>

            {activeSelectedDoc && (
              <div className="rounded-xl border border-border bg-card p-2.5 text-xs space-y-1 shadow-xs">
                <div className="flex items-center justify-between text-[11px] font-semibold text-muted-foreground">
                  <span>Selected Record</span>
                  <CheckCircle2 className="size-3.5 text-emerald-600" />
                </div>
                <div className="flex items-center justify-between font-medium">
                  <span className="truncate">
                    {activeSelectedDoc.documentNo} ({activeSelectedDoc.categoryLabel})
                  </span>
                  <span className="font-mono text-emerald-700 dark:text-emerald-300">
                    ₹{activeSelectedDoc.amount}
                  </span>
                </div>
              </div>
            )}

            {statusMessage && (
              <div
                className={cn(
                  "rounded-lg p-2.5 text-xs flex items-center gap-2",
                  statusMessage.type === "success"
                    ? "bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 border border-emerald-500/30"
                    : "bg-destructive/15 text-destructive border border-destructive/30"
                )}
              >
                {statusMessage.type === "success" ? (
                  <Check className="size-4 shrink-0" />
                ) : (
                  <AlertCircle className="size-4 shrink-0" />
                )}
                <span>{statusMessage.text}</span>
              </div>
            )}
          </div>

          <div className="space-y-2 pt-2 border-t border-border">
            {isValidPhone && editableBody.trim() ? (
              <a
                href={webUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={handleOpenWhatsAppWebClick}
                className="w-full flex items-center justify-center gap-2 rounded-xl bg-[#25D366] hover:bg-[#22c35e] text-slate-950 font-bold py-2.5 px-4 shadow-lg shadow-[#25D366]/20 transition cursor-pointer no-underline"
              >
                <ExternalLink className="size-4" />
                <span>Open in WhatsApp Web</span>
                <span className="text-[10px] bg-slate-950/15 text-slate-950 rounded px-1.5 py-0.5 ml-1">
                  Direct Chat
                </span>
              </a>
            ) : (
              <button
                type="button"
                disabled
                className="w-full flex items-center justify-center gap-2 rounded-xl bg-[#25D366] text-slate-950 font-bold py-2.5 px-4 opacity-50 pointer-events-none"
              >
                <ExternalLink className="size-4" />
                <span>Open in WhatsApp Web</span>
                <span className="text-[10px] bg-slate-950/15 text-slate-950 rounded px-1.5 py-0.5 ml-1">
                  Enter Valid Phone
                </span>
              </button>
            )}

            {(pdfApiPath || attachedFile) && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => void handleSavePdfAndOpenWhatsAppWeb()}
                  disabled={!isValidPhone || !editableBody.trim() || isPreparingPdf}
                  className="flex items-center justify-center gap-1.5 rounded-lg border border-amber-700/40 bg-amber-900 text-white hover:bg-amber-950 py-2 px-3 text-xs font-semibold transition disabled:opacity-50 cursor-pointer"
                >
                  <FileDown className="size-3.5" />
                  <span>{isPreparingPdf ? "Preparing PDF…" : "Save PDF + WhatsApp Web"}</span>
                </button>
                {canNativeFileShare ? (
                  <button
                    type="button"
                    onClick={() => void handleNativeSharePdf()}
                    disabled={!editableBody.trim() || isPreparingPdf}
                    className="flex items-center justify-center gap-1.5 rounded-lg border border-border bg-background hover:bg-muted py-2 px-3 text-xs font-semibold transition disabled:opacity-50 cursor-pointer"
                    title="Send PDF directly via OS / Mobile Share sheet"
                  >
                    <Share2 className="size-3.5 text-primary" />
                    <span>Share PDF Direct</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      if (attachedFile) {
                        handleDownloadLocalAttachment();
                      } else if (pdfApiPath) {
                        void downloadAuthenticatedFile(
                          pdfApiPath,
                          (pdfFilename || `${refNo || "document"}.pdf`).replace(/\//g, "-")
                        );
                      }
                    }}
                    disabled={isPreparingPdf}
                    className="flex items-center justify-center gap-1.5 rounded-lg border border-border bg-background hover:bg-muted py-2 px-3 text-xs font-semibold transition disabled:opacity-50 cursor-pointer"
                    title="Download PDF to attach in WhatsApp Web (Chrome on Linux does not support OS Share Sheet)"
                  >
                    <FileDown className="size-3.5 text-primary" />
                    <span>Download PDF File</span>
                  </button>
                )}
              </div>
            )}

            <div className="grid grid-cols-2 gap-2">
              {isValidPhone && editableBody.trim() ? (
                <a
                  href={appUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={handleOpenWhatsAppAppClick}
                  title={
                    isLinuxDesktop
                      ? "Linux Ubuntu uses WhatsApp Web in Chrome (wa.me opens WhatsApp Web redirect)"
                      : "Open in installed WhatsApp App"
                  }
                  className="flex items-center justify-center gap-1.5 rounded-lg border border-border bg-background hover:bg-muted py-2 text-xs font-semibold transition text-foreground no-underline"
                >
                  <MessageCircle className="size-3.5 text-[#25D366]" />
                  <span>{isLinuxDesktop ? "wa.me Redirect (Web)" : "WhatsApp App"}</span>
                </a>
              ) : (
                <button
                  type="button"
                  disabled
                  className="flex items-center justify-center gap-1.5 rounded-lg border border-border bg-background py-2 text-xs font-semibold opacity-50 pointer-events-none"
                >
                  <MessageCircle className="size-3.5 text-[#25D366]" />
                  <span>WhatsApp App</span>
                </button>
              )}

              <button
                type="button"
                onClick={handleCopyMessage}
                disabled={!editableBody.trim()}
                className="flex items-center justify-center gap-1.5 rounded-lg border border-border bg-background hover:bg-muted py-2 text-xs font-semibold transition disabled:opacity-50"
              >
                {copied ? (
                  <>
                    <Check className="size-3.5 text-emerald-600" />
                    <span>Copied!</span>
                  </>
                ) : (
                  <>
                    <Copy className="size-3.5 text-muted-foreground" />
                    <span>Copy Text</span>
                  </>
                )}
              </button>
            </div>

            {(Number(balance || amount || 0) > 0 || partyCategory === "CUSTOMER") ? (
              <button
                type="button"
                onClick={() => {
                  const qrAmt = Number(balance || amount || 0) || 0;
                  handleClose();
                  openDynamicUpiQrModal({
                    title: "Customer Payment QR",
                    subtitle: refNo ? `Ref ${refNo} · ${recipientName || "Customer"}` : recipientName || undefined,
                    referenceNo: refNo || "",
                    customerName: recipientName || "",
                    customerPhone: phone || "",
                    customerId: selectedParty?.id ?? null,
                    defaultAmount: qrAmt > 0 ? qrAmt : undefined,
                    sourceType: "CUSTOM",
                  });
                }}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-indigo-500/40 bg-indigo-500/10 hover:bg-indigo-500/20 py-2 text-xs font-semibold text-indigo-800 dark:text-indigo-300 transition cursor-pointer"
              >
                <QrCode className="size-3.5 text-indigo-600 dark:text-indigo-400" />
                <span>Send UPI Payment QR{Number(balance || amount || 0) > 0 ? ` (₹${Number(balance || amount).toLocaleString("en-IN")})` : ""}</span>
              </button>
            ) : null}

            <p className="text-[11px] text-center text-muted-foreground pt-1">
              Zero paid API charges · Logs to Outbox automatically.
            </p>
          </div>
        </div>
      </div>
    </ModalShell>
  );
}

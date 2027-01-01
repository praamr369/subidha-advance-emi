// frontend/src/components/whatsapp/WhatsAppDirectSenderModal.tsx
"use client";

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, useTransition } from "react";
import Link from "next/link";
import {
  AlertCircle,
  Award,
  Bell,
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
  Mail,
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

import { openDynamicUpiQrModal } from "@/components/payments/dynamic-upi-qr-events";
import ModalShell from "@/components/ui/ModalShell";
import { downloadAuthenticatedFile, fetchAuthenticatedFile } from "@/lib/export/auth-download";
import { cn } from "@/lib/utils";
import {
  buildClientDirectWhatsAppUrl,
  composeWhatsAppDirect,
  getHybridEmailLogs,
  getHybridEmailStatus,
  listWhatsAppPartyDocuments,
  normalizePhone,
  openWhatsAppUrl,
  searchWhatsAppParties,
  sendHybridEmail,
  type DirectWhatsAppComposePayload,
  type EmailDeliveryLogEntry,
  type HybridEmailStatus,
  type SendHybridEmailPayload,
  type SendHybridEmailResponse,
  type WhatsAppPartyDocumentsResponse,
  type WhatsAppPartySearchItem,
} from "@/services/whatsapp";
import {
  uploadDocument,
  type DocumentCategory,
  type DocumentRecord,
} from "@/services/documents";

import {
  WHATSAPP_DIRECT_EVENT_NAME,
  openWhatsAppDirectModal,
  type CommunicationChannel,
  type PartyCategory,
  type WhatsAppDirectInitialData,
} from "./whatsapp-direct-events";

export {
  WHATSAPP_DIRECT_EVENT_NAME,
  openWhatsAppDirectModal,
  type CommunicationChannel,
  type PartyCategory,
  type WhatsAppDirectInitialData,
};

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
  subscriptionId?: number | null;
  extraFields?: Partial<WhatsAppDirectInitialData>;
};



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
    description: "Upcoming monthly SFEMI or rent instalment reminder with due date.",
    category: "CUSTOMER",
  },
  {
    value: "RENT_RECURRING_REMINDER",
    label: "Rent Monthly Date",
    icon: Calendar,
    description: "Recurring monthly rent billing date & due reminder for rental customers.",
    category: "CUSTOMER",
  },
  {
    value: "SFEMI_BATCH_ENTRY",
    label: "SFEMI Batch Entry",
    icon: CheckSquare,
    description: "Confirm batch enrollment with SFEMI ID, batch code & monthly due date.",
    category: "CUSTOMER",
  },
  {
    value: "SFEMI_GROUP_PROMOTION",
    label: "SFEMI Group Benefit",
    icon: Award,
    description: "Group announcement showing selected SFEMI ID with remaining future EMIs waived.",
    category: "CUSTOMER",
  },
  {
    value: "SFEMI_GROUP_DUE",
    label: "SFEMI Group Due",
    icon: Users,
    description: "Group broadcast reminding batch members of the monthly SFEMI due date.",
    category: "CUSTOMER",
  },
  {
    value: "OVERDUE_NOTICE",
    label: "Overdue Notice",
    icon: AlertCircle,
    description: "Strict overdue payment notice with late fee/penalty & due date.",
    category: "CUSTOMER",
  },
  {
    value: "CONTRACT_SIGN_LINK",
    label: "Contract E-Sign Link",
    icon: FileCheck,
    description: "Send mobile digital signature link for contract terms.",
    category: "CUSTOMER",
  },
  {
    value: "DEPOSIT_SETTLEMENT",
    label: "Closing Contract",
    icon: Coins,
    description: "Send returned/closed contract PDF with security deposit deductions, reasons, refund UTR & balance due (WhatsApp + Gmail).",
    category: "CUSTOMER",
  },
  {
    value: "QUOTATION_SHARE",
    label: "Quotation / Estimate",
    icon: FileSpreadsheet,
    description: "Share brochure price estimate / quotation link.",
    category: "CUSTOMER",
  },
  {
    value: "LEASE_RENEWAL_REMINDER",
    label: "Lease Renewal",
    icon: RefreshCw,
    description: "Alert customer when lease/rent tenure is ending soon.",
    category: "CUSTOMER",
  },
  {
    value: "CONTRACT_AMENDMENT",
    label: "Contract Update",
    icon: FileText,
    description: "Confirm product swap/upgrade or monthly amount amendment.",
    category: "CUSTOMER",
  },
  {
    value: "REFUND_CREDIT_NOTE",
    label: "Refund / Credit Note",
    icon: Receipt,
    description: "Send direct sale return, credit note, or overpayment refund UTR.",
    category: "CUSTOMER",
  },
  {
    value: "SUPPORT_TICKET_UPDATE",
    label: "Support Ticket",
    icon: Wrench,
    description: "Send complaint ticket status or resolution confirmation.",
    category: "CUSTOMER",
  },
  {
    value: "SFEMI_BATCH_COMPLETED",
    label: "SFEMI Completed",
    icon: CheckCircle2,
    description: "Confirm SFEMI contract tenure completion & NOC / settlement.",
    category: "CUSTOMER",
  },
  {
    value: "PICKUP_SCHEDULED",
    label: "Return Pickup",
    icon: Truck,
    description: "Confirm scheduled rental/lease return pickup date & driver.",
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
  {
    value: "PARTNER_COMMISSION_PAID",
    label: "Commission Paid (UTR)",
    icon: CheckCircle2,
    description: "Confirm paid commission voucher, UTR & remaining balance.",
    category: "PARTNER",
  },
  {
    value: "PARTNER_CUSTOMER_OVERDUE",
    label: "Customer Overdue",
    icon: AlertCircle,
    description: "Alert partner to follow up with an overdue attached customer.",
    category: "PARTNER",
  },
  {
    value: "PARTNER_MONTHLY_SUMMARY",
    label: "Monthly Summary",
    icon: Award,
    description: "Monthly enrollments, active contracts & commission summary.",
    category: "PARTNER",
  },
  {
    value: "PARTNER_BENEFIT_ALERT",
    label: "SFEMI Benefit Alert",
    icon: Gift,
    description: "Notify partner when an attached SFEMI ID receives monthly waiver benefit.",
    category: "PARTNER",
  },
  {
    value: "PARTNER_WELCOME",
    label: "Partner Welcome",
    icon: KeyRound,
    description: "Share partner code, commission %, login ID & portal access.",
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
  {
    value: "STAFF_JOB_ASSIGNED",
    label: "Job Assigned",
    icon: Wrench,
    description: "Assign fitting/polish/maintenance job with piece rate & target date.",
    category: "STAFF",
  },
  {
    value: "STAFF_WORKSHEET_PAYOUT",
    label: "Work Sheet Payout",
    icon: Coins,
    description: "Send per-piece gross work, advance cut & net Cash/UPI payout receipt.",
    category: "STAFF",
  },
  {
    value: "STAFF_ADVANCE_GIVEN",
    label: "Advance Disbursed",
    icon: CreditCard,
    description: "Confirm newly given Cash/UPI staff advance & total pending balance.",
    category: "STAFF",
  },
  {
    value: "STAFF_DELIVERY_TASK",
    label: "Delivery Duty Slip",
    icon: Truck,
    description: "Send driver/helper task with items, collect amount & GPS map link.",
    category: "STAFF",
  },
  {
    value: "STAFF_LEAVE_DECISION",
    label: "Leave Decision",
    icon: Calendar,
    description: "Notify staff of leave approval or rejection.",
    category: "STAFF",
  },
  {
    value: "STAFF_EXPENSE_UPDATE",
    label: "Expense Claim",
    icon: Receipt,
    description: "Update staff on fuel/hardware/expense reimbursement status.",
    category: "STAFF",
  },
  {
    value: "STAFF_MATERIAL_SLIP",
    label: "Material Issue Slip",
    icon: PackageCheck,
    description: "Confirm polish, thinner, nails, fevicol or wood issued/returned.",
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
  email?: string;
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
  const [recipientEmail, setRecipientEmail] = useState("");
  const [recipientName, setRecipientName] = useState("");
  const [selectedParty, setSelectedParty] = useState<UnifiedPartyItem | null>(null);
  const [subscriptionId, setSubscriptionId] = useState<number | null>(null);
  const [channel, setChannel] = useState<CommunicationChannel>("hybrid");
  const [emailSubject, setEmailSubject] = useState("");
  const [isSubjectManuallyEdited, setIsSubjectManuallyEdited] = useState(false);
  const [attachPdfToEmail, setAttachPdfToEmail] = useState(true);
  const [includeScheduleInEmail, setIncludeScheduleInEmail] = useState(true);
  const [isSendingEmail, setIsSendingEmail] = useState(false);
  const [emailStatus, setEmailStatus] = useState<HybridEmailStatus | null>(null);
  const [isLoadingEmailStatus, setIsLoadingEmailStatus] = useState(false);
  const [emailDeliveryState, setEmailDeliveryState] = useState<{
    phase: "IDLE" | "SENDING" | "SENT" | "FAILED";
    recipient: string;
    fromEmail?: string;
    deliveryId?: string;
    messageId?: string;
    durationMs?: number;
    attachedFiles?: string[];
    scheduleRows?: number;
    error?: string;
    webhookEvents?: SendHybridEmailResponse["webhook_events"];
  }>({ phase: "IDLE", recipient: "" });
  const [recentEmailLogs, setRecentEmailLogs] = useState<EmailDeliveryLogEntry[]>([]);
  const [showEmailLogs, setShowEmailLogs] = useState(false);

  const [searchQuery, setSearchQuery] = useState("");
  const [searchFocused, setSearchFocused] = useState(false);
  const [searchResults, setSearchResults] = useState<UnifiedPartyItem[]>([]);
  const [isSearching, setIsSearching] = useState(false);

  const [eventType, setEventType] = useState("BILL_INVOICE");
  const [msgLang, setMsgLang] = useState<"en" | "hi" | "bn">("en");
  const [alsoSendPush, setAlsoSendPush] = useState(true);

  // Template fields
  const [amount, setAmount] = useState("");
  const [refNo, setRefNo] = useState("");
  const [receiptNo, setReceiptNo] = useState("");
  const [docUrl, setDocUrl] = useState("");
  const [productName, setProductName] = useState("");
  const [dateStr, setDateStr] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [batchCode, setBatchCode] = useState("");
  const [billingDay, setBillingDay] = useState("");
  const [penaltyAmount, setPenaltyAmount] = useState("");
  const [deductionAmount, setDeductionAmount] = useState("");
  const [netAmount, setNetAmount] = useState("");
  const [gpsLink, setGpsLink] = useState("");
  const [driverInfo, setDriverInfo] = useState("");
  const [materialSummary, setMaterialSummary] = useState("");
  const [pieceCount, setPieceCount] = useState("");
  const [ratePerUnit, setRatePerUnit] = useState("");
  const [partnerCode, setPartnerCode] = useState("");
  const [commissionRate, setCommissionRate] = useState("");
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
      if (res.email) {
        setRecipientEmail((prev) => prev.trim() || res.email || "");
      }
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
            subscriptionId: s.id,
            extraFields: {
              product: s.product,
              tenure: s.tenure,
              sfemiId: s.sfemi_id,
              batchCode: s.batch_code || "",
              billingDay: s.billing_day || "",
              dueDate: s.next_due_date || "",
              status: s.status,
              planLabel: isRentLease ? s.plan_type.toLowerCase() : "Advance EMI (SFEMI)",
            },
          });
        }
        for (const em of res.emis_due || []) {
          const url = em.is_registered ? resolveOriginUrl(em.doc_url) : "";
          items.push({
            id: `emi-${em.id}`,
            kind: "OUTSTANDING",
            categoryLabel: em.status === "OVERDUE" ? "Overdue Instalment" : "Instalment Due",
            documentNo: `${em.ref} · M${em.month_no}`,
            date: em.due_date,
            amount: em.amount,
            balance: em.amount,
            status: em.status,
            title: `Month ${em.month_no} · Due ${em.due_date}`,
            docUrl: url,
            previewUrl: "",
            recommendedTemplate: "DUE_REMINDER",
            amountToApply: em.amount,
            refToApply: em.ref,
            isRegistered: em.is_registered,
            extraFields: {
              dueDate: em.due_date,
              status: em.status,
              period: `Month ${em.month_no}`,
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
            extraFields: { dueDate: o.due_date || "", balance: o.balance },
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
    if (extra.deductionAmount !== undefined) setDeductionAmount(String(extra.deductionAmount));
    if (extra.netAmount !== undefined) setNetAmount(String(extra.netAmount));
    if (extra.recoveredAmount !== undefined) setRecoveredAmount(String(extra.recoveredAmount));
    if (extra.planLabel !== undefined) setPlanLabel(extra.planLabel);
    if (extra.username !== undefined) setUsername(extra.username);
    if (extra.portalUrl !== undefined) setPortalUrl(extra.portalUrl);
    if (extra.itemsSummary !== undefined) setItemsSummary(extra.itemsSummary);
    if (extra.dueDate !== undefined) setDueDate(extra.dueDate);
    if (extra.batchCode !== undefined) setBatchCode(extra.batchCode);
    if (extra.billingDay !== undefined) setBillingDay(extra.billingDay);
    if (extra.language !== undefined) setMsgLang(extra.language);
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
    setSubscriptionId(doc.subscriptionId ?? null);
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
    setSubscriptionId(null);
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
    if (data.email !== undefined) setRecipientEmail(data.email || "");
    if (data.name !== undefined) setRecipientName(data.name || "");
    if (data.subscriptionId !== undefined) setSubscriptionId(data.subscriptionId ?? null);
    if (data.initialChannel) setChannel(data.initialChannel);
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
    if (data.deductionAmount !== undefined) setDeductionAmount(String(data.deductionAmount));
    if (data.netAmount !== undefined) setNetAmount(String(data.netAmount));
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
    if (data.dueDate !== undefined) setDueDate(data.dueDate);
    if (data.batchCode !== undefined) setBatchCode(data.batchCode);
    if (data.billingDay !== undefined) setBillingDay(data.billingDay);
    if (data.language !== undefined) setMsgLang(data.language);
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
          email: data.email || "",
          role: resolvedRole,
        });
      }
    }

    if (!data.date) {
      setDateStr(new Date().toISOString().split("T")[0]);
    }
    setIsBodyManuallyEdited(false);
    setIsSubjectManuallyEdited(false);
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    setIsLoadingEmailStatus(true);
    void getHybridEmailStatus()
      .then((res) => {
        if (active) setEmailStatus(res);
      })
      .catch(() => {
        if (active) setEmailStatus(null);
      })
      .finally(() => {
        if (active) setIsLoadingEmailStatus(false);
      });
    void getHybridEmailLogs()
      .then((res) => {
        if (active) setRecentEmailLogs(res.results || []);
      })
      .catch(() => {
        if (active) setRecentEmailLogs([]);
      });
    return () => {
      active = false;
    };
  }, [isOpen]);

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
            email: item.email || "",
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
    setRecipientEmail(party.email || "");
    setSubscriptionId(null);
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
    const due = dueDate.trim() || date;
    const explicitDue = dueDate.trim();
    const bCode = batchCode.trim();
    const bDay = billingDay.trim();
    const doc = docUrl.trim();
    const docLinkText = doc ? `\n\n📄 View Document: ${doc}` : "";
    const lang = msgLang;
    const dueLine = explicitDue
      ? lang === "hi"
        ? `\nअंतिम तिथि (Due Date): ${explicitDue}`
        : lang === "bn"
          ? `\nশেষ তারিখ (Due Date): ${explicitDue}`
          : `\nDue Date: ${explicitDue}`
      : "";
    const batchLine = bCode
      ? lang === "hi"
        ? `\nबैच: ${bCode}`
        : lang === "bn"
          ? `\nব্যাচ: ${bCode}`
          : `\nBatch: ${bCode}`
      : "";
    const batchDisplay = bCode || "SFEMI Batch";
    const defaultLoginUrl =
      portalUrl.trim() ||
      (typeof window !== "undefined" ? `${window.location.origin}/login` : "https://subidha.com/login");

    switch (eventType) {
      case "RENT_RECURRING_REMINDER": {
        const prod = productName.trim() || "your rented furniture";
        if (lang === "hi") {
          const dayLine = bDay ? `\nमासिक बिलिंग दिन: हर महीने की ${bDay} तारीख` : "";
          return `नमस्ते ${name} जी,\n${company} की ओर से मासिक किराया (Rent) रिमाइंडर:\nकॉन्ट्रैक्ट: ${ref}\nसामान: ${prod}\nमासिक किराया: ₹${amt}${dayLine}\nअंतिम तिथि (Due Date): ${due}${docLinkText}\n\nकृपया समय पर भुगतान करें ताकि सेवा सुचारू रहे। UPI लिंक के लिए यहाँ रिप्लाई करें। — ${company}`;
        }
        if (lang === "bn") {
          const dayLine = bDay ? `\nমাসিক বিলিং দিন: প্রতি মাসের ${bDay} তারিখ` : "";
          return `নমস্কার ${name},\n${company} থেকে মাসিক ভাড়া (Rent) রিমাইন্ডার:\nচুক্তি: ${ref}\nপণ্য: ${prod}\nমাসিক ভাড়া: ₹${amt}${dayLine}\nশেষ তারিখ (Due Date): ${due}${docLinkText}\n\nনিরবচ্ছিন্ন পরিষেবার জন্য শেষ তারিখের মধ্যে পেমেন্ট করুন। UPI লিঙ্কের জন্য রিপ্লাই করুন। — ${company}`;
        }
        const dayLine = bDay ? `\nRecurring Billing Day: Every month on day ${bDay}` : "";
        return `Dear ${name},\nMonthly Rent Reminder from ${company}:\nContract: ${ref}\nItem: ${prod}\nMonthly Rent: ₹${amt}${dayLine}\nDue Date: ${due}${docLinkText}\n\nPlease pay on or before the due date to continue uninterrupted service. Reply here for UPI link. — ${company}`;
      }

      case "SFEMI_BATCH_ENTRY": {
        const prod = productName.trim() || "SFEMI Furniture Plan";
        const ten = tenure.trim() || "12";
        const sId = sfemiId.trim();
        const sIdLine = sId ? `\nSFEMI ID: ${sId}` : "";
        if (lang === "hi") {
          return `${company} में आपका स्वागत है, ${name} जी!\nआपकी SFEMI बैच एंट्री कन्फर्म हो गई है।\nकॉन्ट्रैक्ट: ${ref}\nप्रोडक्ट: ${prod}${batchLine}${sIdLine}\nअवधि: ${ten} महीने | मासिक राशि: ₹${amt}${dueLine}${docLinkText}\n\nहमारे साथ जुड़ने के लिए धन्यवाद! — ${company}`;
        }
        if (lang === "bn") {
          return `${company}-এ স্বাগতম, ${name}!\nআপনার SFEMI ব্যাচ এন্ট্রি কনফার্ম হয়েছে।\nচুক্তি: ${ref}\nপণ্য: ${prod}${batchLine}${sIdLine}\nমেয়াদ: ${ten} মাস | মাসিক কিস্তি: ₹${amt}${dueLine}${docLinkText}\n\nআমাদের সাথে যুক্ত হওয়ার জন্য ধন্যবাদ! — ${company}`;
        }
        return `Welcome to ${company}, ${name}!\nYour SFEMI Advance EMI batch entry is confirmed.\nContract: ${ref}\nProduct: ${prod}${batchLine}${sIdLine}\nTenure: ${ten} months | Monthly: ₹${amt}${dueLine}${docLinkText}\n\nThank you for joining ${company}!`;
      }

      case "SFEMI_GROUP_PROMOTION": {
        const mNo = benefitMonth.trim() || period.trim() || "This Month";
        const sId = sfemiId.trim() || "—";
        const wName = referredCustomerName.trim() ? ` (${referredCustomerName.trim()})` : "";
        if (lang === "hi") {
          return `सभी SFEMI सदस्यों (${batchDisplay}) को नमस्ते,\n${company} की ओर से मासिक प्रमोशनल बेनिफिट अपडेट:\nमाह: ${mNo}\nचयनित SFEMI ID: ${sId}${wName}\nलाभ: SFEMI नियमों के अनुसार बाकी भविष्य की किस्तें माफ (Waived)।\n\nहार्दिक बधाई! अगले महीने की जानकारी इसी ग्रुप में दी जाएगी। — ${company}`;
        }
        if (lang === "bn") {
          return `সম্মানিত SFEMI সদস্যবৃন্দ (${batchDisplay}),\n${company} থেকে মাসিক প্রোমোশনাল বেনিফিট আপডেট:\nমাস: ${mNo}\nনির্বাচিত SFEMI ID: ${sId}${wName}\nসুবিধা: SFEMI নিয়ম অনুযায়ী বাকি ভবিষ্যতের কিস্তি মকুব (Waived)।\n\nআন্তরিক অভিনন্দন! পরবর্তী মাসের আপডেট এই গ্রুপেই জানানো হবে। — ${company}`;
        }
        return `Dear SFEMI Members (${batchDisplay}),\nMonthly Promotional Benefit Update from ${company}:\nMonth: ${mNo}\nSelected SFEMI ID: ${sId}${wName}\nBenefit: Remaining future EMIs waived as per SFEMI program rules.\n\nHearty congratulations! Next cycle updates will be shared in this group. — ${company}`;
      }

      case "SFEMI_GROUP_DUE": {
        const mNo = benefitMonth.trim() || period.trim() || "This Month";
        const amtLine =
          amount.trim() && Number(amount.trim()) > 0
            ? lang === "hi"
              ? `\nमासिक राशि: ₹${amt}`
              : lang === "bn"
                ? `\nমাসিক কিস্তি: ₹${amt}`
                : `\nMonthly Amount: ₹${amt}`
            : "";
        if (lang === "hi") {
          return `सभी SFEMI सदस्यों (${batchDisplay}) को नमस्ते,\n${company} की ओर से मासिक किस्त अंतिम तिथि रिमाइंडर:\nमाह: ${mNo}\nअंतिम तिथि (Due Date): ${due}${amtLine}\n\nकृपया समय पर भुगतान कर अपना SFEMI ID सक्रिय रखें। UPI के लिए शोरूम से संपर्क करें। — ${company}`;
        }
        if (lang === "bn") {
          return `সম্মানিত SFEMI সদস্যবৃন্দ (${batchDisplay}),\n${company} থেকে মাসিক কিস্তির শেষ তারিখ রিমাইন্ডার:\nমাস: ${mNo}\nশেষ তারিখ (Due Date): ${due}${amtLine}\n\nসময়মতো পেমেন্ট করে আপনার SFEMI ID সক্রিয় রাখুন। UPI-এর জন্য শোরুমে যোগাযোগ করুন। — ${company}`;
        }
        return `Dear SFEMI Members (${batchDisplay}),\nMonthly EMI Due Date Reminder from ${company}:\nMonth: ${mNo}\nDue Date: ${due}${amtLine}\n\nPlease pay on or before the due date to keep your SFEMI ID active for monthly updates. Contact showroom for UPI payment. — ${company}`;
      }
      case "REVIEW_REQUEST": {
        const origin =
          typeof window !== "undefined" && window.location?.origin
            ? window.location.origin
            : "https://subidhafurnitureasansol.com";
        const webappReviewUrl = `${origin}/reviews`;
        const subject = [ref && ref !== "Review Request" ? ref : "", productName.trim() ? `(${productName.trim()})` : ""]
          .filter(Boolean)
          .join(" ") || (lang === "hi" ? "आपके फर्नीचर ऑर्डर" : lang === "bn" ? "আপনার ফার্নিচার অর্ডার" : "your furniture order");
        if (lang === "hi") {
          return `नमस्ते ${name} जी,\n\n${subject} के लिए ${company} चुनने के लिए धन्यवाद!\nआशा है आपको हमारे प्रोडक्ट्स और सर्विस पसंद आए होंगे।\n\nकृपया 30 सेकंड निकालकर अपना कीमती रिव्यू दें:\n• वेबऐप पर रिव्यू करें: ${webappReviewUrl}\n\nआपकी राय हमें और बेहतर सेवा देने में मदद करती है।\nधन्यवाद! — ${company}`;
        }
        if (lang === "bn") {
          return `নমস্কার ${name},\n\n${subject}-এর জন্য ${company} বেছে নেওয়ার জন্য ধন্যবাদ!\nআশা করি আমাদের পণ্য ও পরিষেবা আপনার ভালো লেগেছে।\n\nঅনুগ্রহ করে ৩০ সেকেন্ড সময় নিয়ে আপনার মূল্যবান রিভিউ দিন:\n• ওয়েবঅ্যাপে রিভিউ দিন: ${webappReviewUrl}\n\nআপনার মতামত আমাদের আরও ভালো পরিষেবা দিতে সাহায্য করে।\nধন্যবাদ! — ${company}`;
        }
        return `Namaste ${name},\n\nThank you for choosing ${company} for ${subject}!\nWe hope you are loving our products and service.\n\nCould you please take 30 seconds to share your valuable review?\n• Review on our Webapp: ${webappReviewUrl}\n\nYour feedback helps us serve you better.\nThank you!\n${company}`;
      }

      case "CUSTOMER_WELCOME": {
        const uid = username.trim() || phone.trim() || ref;
        const pHint = passwordHint.trim() || (lang === "hi" ? "अपने रजिस्टर्ड पासवर्ड / OTP से लॉगिन करें" : lang === "bn" ? "আপনার রেজিস্টার্ড পাসওয়ার্ড / OTP দিয়ে লগইন করুন" : "Login with your registered password / OTP");
        if (lang === "hi") {
          return `${company} में आपका स्वागत है, ${name} जी!\nआपकी ग्राहक प्रोफाइल बन गई है (${ref})।\n\nपोर्टल लॉगिन: ${defaultLoginUrl}\nयूजर आईडी: ${uid}\nपासवर्ड / एक्सेस: ${pHint}\n\nकभी भी कॉन्ट्रैक्ट, EMI, रसीद और डिलीवरी स्टेटस देखें! — ${company}`;
        }
        if (lang === "bn") {
          return `${company}-এ স্বাগতম, ${name}!\nআপনার গ্রাহক প্রোফাইল তৈরি হয়েছে (${ref})।\n\nপোর্টাল লগইন: ${defaultLoginUrl}\nইউজার আইডি: ${uid}\nপাসওয়ার্ড / অ্যাক্সেস: ${pHint}\n\nযেকোনো সময় চুক্তি, EMI, রশিদ ও ডেলিভারি স্ট্যাটাস দেখুন! — ${company}`;
        }
        return `Welcome to ${company}, ${name}!\nYour customer profile is created (${ref}).\n\nPortal Login: ${defaultLoginUrl}\nUser ID: ${uid}\nPassword / Access: ${pHint}\n\nCheck contracts, EMIs, receipts & deliveries anytime! — ${company}`;
      }

      case "CONTRACT_CREATED": {
        const pLabel = planLabel.trim() || "SFEMI / Furniture";
        const prod = productName.trim() || "Furniture Contract";
        const ten = tenure.trim() || "12";
        const sId = sfemiId.trim() || "Assigned on activation";
        const st = statusLabel.trim() || "CREATED";
        if (lang === "hi") {
          return `नमस्ते ${name} जी,\nआपका ${pLabel} कॉन्ट्रैक्ट (${ref}) ${prod} के लिए ${date} को बन गया है।${batchLine}\nअवधि: ${ten} महीने | मासिक: ₹${amt}\nSFEMI ID: ${sId} | स्थिति: ${st}${dueLine}${docLinkText}\n\nधन्यवाद! — ${company}`;
        }
        if (lang === "bn") {
          return `নমস্কার ${name},\nআপনার ${pLabel} চুক্তি (${ref}) ${prod}-এর জন্য ${date} তারিখে তৈরি হয়েছে।${batchLine}\nমেয়াদ: ${ten} মাস | মাসিক: ₹${amt}\nSFEMI ID: ${sId} | অবস্থা: ${st}${dueLine}${docLinkText}\n\nধন্যবাদ! — ${company}`;
        }
        return `Dear ${name},\nYour ${pLabel} contract (${ref}) for ${prod} has been created on ${date}.${batchLine}\nTenure: ${ten} months | Monthly: ₹${amt}\nSFEMI ID: ${sId} | Status: ${st}${dueLine}${docLinkText}\n\nThank you for choosing ${company}!`;
      }

      case "CONTRACT_ACTIVATED": {
        const pLabel = planLabel.trim() || "SFEMI / Furniture";
        const prod = productName.trim() || "Furniture Contract";
        const sId = sfemiId.trim() ? ` | SFEMI ID: ${sfemiId.trim()}` : "";
        if (lang === "hi") {
          return `नमस्ते ${name} जी,\nआपका ${pLabel} कॉन्ट्रैक्ट (${ref}) ${prod} अब सक्रिय (ACTIVE) है।${batchLine}\nमासिक किस्त: ₹${amt}${sId}${dueLine}${docLinkText}\n\nधन्यवाद! — ${company}`;
        }
        if (lang === "bn") {
          return `নমস্কার ${name},\nআপনার ${pLabel} চুক্তি (${ref}) ${prod} এখন সক্রিয় (ACTIVE)।${batchLine}\nমাসিক কিস্তি: ₹${amt}${sId}${dueLine}${docLinkText}\n\nধন্যবাদ! — ${company}`;
        }
        return `Dear ${name},\nYour ${pLabel} contract (${ref}) for ${prod} is now ACTIVE!${batchLine}\nMonthly Installment: ₹${amt}${sId}${dueLine}${docLinkText}\n\nThank you for choosing ${company}!`;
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
        if (lang === "hi") {
          const hiItems = itemsSummary.trim() ? `\nसामान: ${itemsSummary.trim()}` : productName.trim() ? `\nसामान: ${productName.trim()}` : "";
          const hiPay =
            paidAmount.trim() || balance.trim() || statusLabel.trim()
              ? `\nभुगतान: ₹${paidAmount.trim() || "0.00"}${
                  balNum > 0
                    ? ` | बकाया: ₹${balance.trim()}`
                    : statusLabel.trim()
                      ? ` | स्थिति: ${statusLabel.trim()}`
                      : paidNum > 0
                        ? " | पूरा भुगतान"
                        : ""
                }`
              : "";
          return `नमस्ते ${name} जी,\n${company} से खरीदारी के लिए धन्यवाद!\n🧾 बिल / इनवॉइस: ${ref}\n📅 दिनांक: ${date}${hiItems}\n💰 कुल राशि: ₹${amt}${hiPay}${invoiceLinkLine}\n\nधन्यवाद! — ${company}`;
        }
        if (lang === "bn") {
          const bnItems = itemsSummary.trim() ? `\nপণ্য: ${itemsSummary.trim()}` : productName.trim() ? `\nপণ্য: ${productName.trim()}` : "";
          const bnPay =
            paidAmount.trim() || balance.trim() || statusLabel.trim()
              ? `\nপ্রদত্ত: ₹${paidAmount.trim() || "0.00"}${
                  balNum > 0
                    ? ` | বকেয়া: ₹${balance.trim()}`
                    : statusLabel.trim()
                      ? ` | অবস্থা: ${statusLabel.trim()}`
                      : paidNum > 0
                        ? " | সম্পূর্ণ পরিশোধিত"
                        : ""
                }`
              : "";
          return `নমস্কার ${name},\n${company} থেকে কেনাকাটার জন্য ধন্যবাদ!\n🧾 বিল / ইনভয়েস: ${ref}\n📅 তারিখ: ${date}${bnItems}\n💰 মোট টাকা: ₹${amt}${bnPay}${invoiceLinkLine}\n\nধন্যবাদ! — ${company}`;
        }
        return `Dear ${name},\nThank you for your purchase at ${company}!\n🧾 Bill / Invoice: ${ref}\n📅 Date: ${date}${itemsLine}\n💰 Total Amount: ₹${amt}${paymentLine}${invoiceLinkLine}\n\nThank you for shopping with us! — ${company}`;
      }

      case "PAYMENT_RECEIPT": {
        const rcpt = receiptNo.trim() || ref;
        const mode = paymentMode.trim() ? ` (${paymentMode.trim()})` : "";
        const rcptLinkLine = doc ? `\n📄 View Receipt: ${doc}` : "";
        if (lang === "hi") {
          return `नमस्ते ${name} जी,\n${company} में आपका ₹${amt}${mode} का भुगतान (${date}) ${ref} के लिए प्राप्त हो गया है।\n🧾 रसीद नं.: ${rcpt}${rcptLinkLine}\n\nसमय पर भुगतान के लिए धन्यवाद! — ${company}`;
        }
        if (lang === "bn") {
          return `নমস্কার ${name},\n${company}-এ আপনার ₹${amt}${mode} টাকা পেমেন্ট (${date}) ${ref}-এর জন্য পাওয়া গেছে।\n🧾 রশিদ নং: ${rcpt}${rcptLinkLine}\n\nসময়মতো পেমেন্টের জন্য ধন্যবাদ! — ${company}`;
        }
        return `Dear ${name},\nWe have received your payment of ₹${amt}${mode} on ${date} for ${ref}.\n🧾 Receipt No: ${rcpt}.${rcptLinkLine}\n\nThank you for paying on time. — ${company}`;
      }

      case "OUTSTANDING_REMINDER": {
        if (lang === "hi") {
          return `नमस्ते ${name} जी,\n${company} की ओर से विनम्र निवेदन:\nखाता / बिल: ${ref}\nकुल बकाया राशि: ₹${amt}${dueLine}\nकृपया जल्द से जल्द भुगतान करें। UPI पेमेंट या सहायता के लिए इस चैट पर रिप्लाई करें।${docLinkText}\n\nधन्यवाद! — ${company}`;
        }
        if (lang === "bn") {
          return `নমস্কার ${name},\n${company} থেকে বিনীত অনুরোধ:\nঅ্যাকাউন্ট / বিল: ${ref}\nমোট বকেয়া: ₹${amt}${dueLine}\nঅনুগ্রহ করে দ্রুত পেমেন্ট পরিশোধ করুন। UPI পেমেন্ট বা সাহায্যের জন্য রিপ্লাই করুন।${docLinkText}\n\nধন্যবাদ! — ${company}`;
        }
        return `Dear ${name},\nThis is a gentle reminder from ${company}.\nAccount / Ref: ${ref}\nOutstanding Balance: ₹${amt}${dueLine}\nPlease clear the payment at your earliest convenience. Reply to this chat for UPI payment or assistance.${docLinkText}\n\nThank you! — ${company}`;
      }

      case "DUE_REMINDER": {
        if (lang === "hi") {
          return `नमस्ते ${name} जी,\nयाद दिलाना: आपकी किस्त (${ref}) बकाया है।${batchLine}\nदेय राशि: ₹${amt}\nअंतिम तिथि (Due Date): ${due}\nकृपया समय पर भुगतान करें। UPI पेमेंट के लिए यहाँ रिप्लाई करें।${docLinkText}\n\n— ${company}`;
        }
        if (lang === "bn") {
          return `নমস্কার ${name},\nমনে করিয়ে দেওয়া: আপনার কিস্তি (${ref}) বাকি আছে।${batchLine}\nদেয় টাকা: ₹${amt}\nশেষ তারিখ (Due Date): ${due}\nদয়া করে সময়মতো পেমেন্ট করুন। UPI পেমেন্টের জন্য এখানে রিপ্লাই করুন।${docLinkText}\n\n— ${company}`;
        }
        return `Dear ${name},\nReminder: Your instalment for ${ref} is due.${batchLine}\nAmount Due: ₹${amt}\nDue Date: ${due}\nPlease pay on time to keep your plan active. Reply here for UPI payment help.${docLinkText}\n\n— ${company}`;
      }

      case "DELIVERY_SCHEDULED": {
        const prod = productName.trim() || "your furniture order";
        const dDate = deliveryDate.trim() || date;
        if (lang === "hi") {
          return `नमस्ते ${name} जी,\nआपके ${prod} (${ref}) की डिलीवरी ${dDate} को तय की गई है। आने से पहले हमारी टीम कॉल करेगी।${docLinkText}\n\nधन्यवाद! — ${company}`;
        }
        if (lang === "bn") {
          return `নমস্কার ${name},\nআপনার ${prod} (${ref})-এর ডেলিভারি ${dDate} তারিখে নির্ধারিত হয়েছে। আসার আগে আমাদের টিম ফোন করবে।${docLinkText}\n\nধন্যবাদ! — ${company}`;
        }
        return `Dear ${name},\nDelivery of your ${prod} (${ref}) is scheduled for ${dDate}.\nOur delivery team will call before arriving.${docLinkText}\n\nThank you! — ${company}`;
      }

      case "OUT_FOR_DELIVERY": {
        const prod = productName.trim() || "your furniture order";
        if (lang === "hi") {
          return `नमस्ते ${name} जी,\nआपका ${prod} (${ref}) आज डिलीवरी के लिए निकल चुका है। कृपया अपना फोन चालू रखें।${docLinkText}\n\nधन्यवाद! — ${company}`;
        }
        if (lang === "bn") {
          return `নমস্কার ${name},\nআপনার ${prod} (${ref}) আজ ডেলিভারির জন্য বেরিয়ে গেছে। অনুগ্রহ করে ফোন চালু রাখুন।${docLinkText}\n\nধন্যবাদ! — ${company}`;
        }
        return `Dear ${name},\nYour ${prod} (${ref}) is OUT FOR DELIVERY today! Please keep your phone reachable.${docLinkText}\n\nThank you! — ${company}`;
      }

      case "DELIVERED": {
        const prod = productName.trim() || "your furniture order";
        if (lang === "hi") {
          return `नमस्ते ${name} जी,\nआपका ${prod} (${ref}) सफलतापूर्वक डिलीवर हो गया है। किसी भी सहायता के लिए इस चैट पर रिप्लाई करें।${docLinkText}\n\nधन्यवाद! — ${company}`;
        }
        if (lang === "bn") {
          return `নমস্কার ${name},\nআপনার ${prod} (${ref}) সফলভাবে ডেলিভারি হয়েছে। যেকোনো সাহায্যের জন্য এখানে রিপ্লাই করুন।${docLinkText}\n\nধন্যবাদ! — ${company}`;
        }
        return `Dear ${name},\nYour ${prod} (${ref}) has been delivered successfully.\nThank you for choosing ${company}! Reply here anytime for service or support.${docLinkText}`;
      }

      case "HANDOVER_RETURNED": {
        const prod = productName.trim() || "rented furniture";
        if (lang === "hi") {
          return `नमस्ते ${name} जी,\nआपके रेंट कॉन्ट्रैक्ट ${ref} का सामान (${prod}) वापस प्राप्त हो गया है। जांच के बाद सिक्योरिटी डिपॉजिट सेटल किया जाएगा।${docLinkText}\n\nधन्यवाद! — ${company}`;
        }
        if (lang === "bn") {
          return `নমস্কার ${name},\nআপনার রেন্ট চুক্তি ${ref}-এর পণ্য (${prod}) ফেরত পাওয়া গেছে। যাচাইয়ের পর সিকিউরিটি ডিপোজিট নিষ্পত্তি হবে।${docLinkText}\n\nধন্যবাদ! — ${company}`;
        }
        return `Dear ${name},\nWe have received back the ${prod} against contract ${ref}.\nSecurity deposit settlement will follow after return inspection.${docLinkText}\n\nThank you! — ${company}`;
      }

      case "WARRANTY_CLAIM": {
        const prod = productName.trim() || (lang === "hi" ? "आपका प्रोडक्ट" : lang === "bn" ? "আপনার পণ্য" : "your product");
        const st = statusLabel.trim() || "UNDER REVIEW";
        const rsn = reasonText.trim() || (lang === "hi" ? "वारंटी सर्विस अपडेट" : lang === "bn" ? "ওয়ারেন্টি সার্ভিস আপডেট" : "Warranty service update");
        if (lang === "hi") {
          return `नमस्ते ${name} जी,\n${prod} (केस #${ref}) का वारंटी/रिपेयर अपडेट:\nस्थिति: ${st}\nविवरण: ${rsn}\nअनुमान / शुल्क: ₹${amt}${docLinkText}\n\n— ${company}`;
        }
        if (lang === "bn") {
          return `নমস্কার ${name},\n${prod} (কেস #${ref}) ওয়ারেন্টি/রিপেয়ার আপডেট:\nঅবস্থা: ${st}\nবিবরণ: ${rsn}\nআনুমানিক খরচ: ₹${amt}${docLinkText}\n\n— ${company}`;
        }
        return `Dear ${name},\nWarranty & repair update for ${prod} (Case #${ref}):\nStatus: ${st}\nDetails: ${rsn}\nEstimate / Charge: ₹${amt}${docLinkText}\n\n— ${company}`;
      }

      case "SERVICE_UPDATE": {
        const prod = productName.trim() || (lang === "hi" ? "आपका फर्नीचर" : lang === "bn" ? "আপনার ফার্নিচার" : "your furniture");
        const st = statusLabel.trim() || "IN SERVICE";
        const rsn = reasonText.trim() || (lang === "hi" ? "सर्विस प्रगति अपडेट" : lang === "bn" ? "সার্ভিস অগ্রগতির আপডেট" : "Technician / service progress update");
        if (lang === "hi") {
          return `नमस्ते ${name} जी,\nसर्विस अपडेट #${ref} (${prod}):\nस्थिति: ${st} | सर्विस शुल्क: ₹${amt}\nनोट: ${rsn}${docLinkText}\n\nधन्यवाद! — ${company}`;
        }
        if (lang === "bn") {
          return `নমস্কার ${name},\nসার্ভিস আপডেট #${ref} (${prod}):\nঅবস্থা: ${st} | সার্ভিস খরচ: ₹${amt}\nনোট: ${rsn}${docLinkText}\n\nধন্যবাদ! — ${company}`;
        }
        return `Dear ${name},\nService Desk update for #${ref} (${prod}):\nStatus: ${st} | Service Charge: ₹${amt}\nNotes: ${rsn}${docLinkText}\n\nThank you! — ${company}`;
      }

      case "DRAW_WINNER": {
        const mNo = benefitMonth.trim() || period.trim() || "this cycle";
        const sIdLine = sfemiId.trim() ? `\nSFEMI ID: ${sfemiId.trim()}` : "";
        if (lang === "hi") {
          return `बधाई हो ${name} जी!\nआपका SFEMI कॉन्ट्रैक्ट (${ref}) मासिक प्रमोशनल बेनिफिट के लिए चुना गया है।${batchLine}${sIdLine}\nमाह: ${mNo}\nलाभ: SFEMI योजना नियमों के अनुसार बाकी भविष्य की किस्तें माफ (Waived) की गई हैं। हमारी टीम जल्द संपर्क करेगी।${docLinkText}\n\n— ${company}`;
        }
        if (lang === "bn") {
          return `অভিনন্দন ${name}!\nআপনার SFEMI চুক্তি (${ref}) মাসিক প্রোমোশনাল বেনিফিটের জন্য নির্বাচিত হয়েছে।${batchLine}${sIdLine}\nমাস: ${mNo}\nসুবিধা: SFEMI নিয়ম অনুযায়ী বাকি ভবিষ্যতের কিস্তি মকুব (Waived) করা হয়েছে। আমাদের টিম শীঘ্রই যোগাযোগ করবে।${docLinkText}\n\n— ${company}`;
        }
        return `Congratulations ${name}! Your SFEMI subscription (${ref}) has been selected for the SFEMI Monthly Promotional Benefit for month ${mNo}.${batchLine}${sIdLine}\nRemaining future EMIs are waived as per SFEMI program policy. Our showroom team will contact you.${docLinkText}\n\n— ${company}`;
      }

      case "KYC_VERIFIED":
        if (lang === "hi") {
          return `नमस्ते ${name} जी,\nआपका KYC सत्यापन पूरा (APPROVED) हो गया है! आपका ${company} खाता तैयार है।${docLinkText}`;
        }
        if (lang === "bn") {
          return `নমস্কার ${name},\nআপনার KYC যাচাই সম্পন্ন (APPROVED) হয়েছে! আপনার ${company} অ্যাকাউন্ট প্রস্তুত।${docLinkText}`;
        }
        return `Dear ${name},\nYour KYC documents and identity verification are APPROVED! Your ${company} account is ready.${docLinkText}`;

      case "KYC_REJECTED": {
        const kRsn = reasonText.trim() || (lang === "hi" ? "कृपया साफ फोटो / आईडी प्रूफ दोबारा भेजें" : lang === "bn" ? "অনুগ্রহ করে পরিষ্কার ছবি / আইডি প্রুফ পুনরায় পাঠান" : "please re-upload clear photo / ID proof");
        if (lang === "hi") {
          return `नमस्ते ${name} जी,\nआपका KYC सत्यापन पूरा नहीं हो सका (${kRsn})। कृपया साफ दस्तावेज़ दोबारा भेजें या यहाँ रिप्लाई करें। — ${company}`;
        }
        if (lang === "bn") {
          return `নমস্কার ${name},\nআপনার KYC যাচাই সম্পন্ন হয়নি (${kRsn})। অনুগ্রহ করে পরিষ্কার কপি পুনরায় পাঠান বা এখানে রিপ্লাই করুন। — ${company}`;
        }
        return `Dear ${name},\nWe could not complete your KYC verification (${kRsn}). Please share clear copies or reply to this chat. — ${company}`;
      }

      case "BROCHURE_CATALOG": {
        const catUrl = doc || (typeof window !== "undefined" ? `${window.location.origin}/products` : "");
        if (lang === "hi") {
          return `नमस्ते ${name} जी,\n${company} की ओर से शुभकामनाएं!\n\nहमारे नवीनतम फर्नीचर, कीमतें और आसान SFEMI / रेंट / लीज प्लान देखें:\n👉 ${catUrl}\n\nसहायता के लिए यहाँ रिप्लाई करें! — ${company}`;
        }
        if (lang === "bn") {
          return `নমস্কার ${name},\n${company} থেকে শুভেচ্ছা!\n\nআমাদের নতুন ফার্নিচার কালেকশন, দাম ও সহজ SFEMI / রেন্ট / লিজ প্ল্যান দেখুন:\n👉 ${catUrl}\n\nসাহায্যের জন্য এখানে রিপ্লাই করুন! — ${company}`;
        }
        return `Hello ${name},\nGreetings from ${company}!\n\nExplore our latest furniture collections, pricing & easy EMI / Rent / Lease plans:\n👉 ${catUrl}\n\nReply to this chat for assistance! — ${company}`;
      }

      case "OFFER_PROMOTION": {
        const offer = offerText.trim() || (lang === "hi" ? "हमारे बेस्ट-सेलिंग फर्नीचर पर खास मौसमी छूट!" : lang === "bn" ? "আমাদের সেরা ফার্নিচারে বিশেষ মৌসুমি ছাড়!" : "Special seasonal discount on our best-selling furniture collections!");
        const link = doc ? `\n${lang === "hi" ? "ऑफर देखें" : lang === "bn" ? "অফার দেখুন" : "Explore offers"}: ${doc}` : "";
        if (lang === "hi") {
          return `🎉 ${company} में शानदार ऑफर!\n\n${offer}${link}\n\nआज ही शोरूम आएं या अपना ऑफर बुक करने के लिए रिप्लाई करें! — ${company}`;
        }
        if (lang === "bn") {
          return `🎉 ${company}-এ দারুণ অফার!\n\n${offer}${link}\n\nআজই শোরুমে আসুন বা অফার বুক করতে রিপ্লাই করুন! — ${company}`;
        }
        return `🎉 Exciting Offers at ${company}!\n\n${offer}${link}\n\nVisit our showroom or reply to book your offer today! — ${company}`;
      }

      case "CRM_FOLLOW_UP": {
        const product = productName.trim() || (lang === "hi" ? "आपकी फर्नीचर पूछताछ" : lang === "bn" ? "আপনার ফার্নিচার অনুসন্ধান" : "your furniture inquiry");
        if (lang === "hi") {
          return `नमस्ते ${name} जी,\n${product} के संबंध में ${company} से फॉलो-अप।\nबेस्ट प्राइस, SFEMI / रेंट / लीज प्लान और होम डिलीवरी के लिए हम आपकी मदद कर सकते हैं। बताइए कैसे सहायता करें! — ${company}`;
        }
        if (lang === "bn") {
          return `নমস্কার ${name},\n${product} সম্পর্কে ${company} থেকে ফলো-আপ।\nসেরা দাম, SFEMI / রেন্ট / লিজ প্ল্যান ও হোম ডেলিভারির জন্য আমরা সাহায্য করতে পারি। কীভাবে সাহায্য করব জানান! — ${company}`;
        }
        return `Hello ${name},\nFollowing up from ${company} regarding ${product}.\nWe can assist you with best prices, SFEMI / Rent / Lease plans & doorstep delivery. Let us know how we can help! — ${company}`;
      }

      // --- Vendor Templates ---
      case "VENDOR_PO": {
        const dDate = deliveryDate.trim() || date;
        const items = productName.trim() ? `\n${lang === "hi" ? "सामान" : lang === "bn" ? "পণ্য" : "Items"}: ${productName.trim()}` : "";
        if (lang === "hi") {
          return `नमस्ते ${name} जी,\n${company} की ओर से परचेज ऑर्डर #${ref} भेजा गया है।\nऑर्डर दिनांक: ${date}\nकुल राशि: ₹${amt}\nअपेक्षित डिलीवरी: ${dDate}${items}${docLinkText}\n\nकृपया डिस्पैच शेड्यूल की पुष्टि करें। धन्यवाद! — ${company}`;
        }
        if (lang === "bn") {
          return `নমস্কার ${name},\n${company} থেকে পারচেজ অর্ডার #${ref} পাঠানো হলো।\nঅর্ডার তারিখ: ${date}\nমোট টাকা: ₹${amt}\nসম্ভাব্য ডেলিভারি: ${dDate}${items}${docLinkText}\n\nঅনুগ্রহ করে ডিসপ্যাচ সময়সূচী নিশ্চিত করুন। ধন্যবাদ! — ${company}`;
        }
        return `Dear ${name},\nPlease find Purchase Order #${ref} from ${company}.\nOrder Date: ${date}\nTotal Amount: ₹${amt}\nExpected Delivery: ${dDate}${items}${docLinkText}\n\nPlease confirm dispatch schedule. Thank you! — ${company}`;
      }

      case "VENDOR_PURCHASE_BILL": {
        const poLine = poRef.trim() ? ` | PO Ref: ${poRef.trim()}` : "";
        if (lang === "hi") {
          return `नमस्ते ${name} जी,\n${company} द्वारा दिनांक ${date} का परचेज बिल #${ref} दर्ज किया गया है।\nबिल कुल: ₹${amt}${poLine}${docLinkText}\n\nकिसी भी पूछताछ के लिए यहाँ रिप्लाई करें। धन्यवाद! — ${company}`;
        }
        if (lang === "bn") {
          return `নমস্কার ${name},\n${company} কর্তৃক ${date} তারিখের পারচেজ বিল #${ref} নথিভুক্ত হয়েছে।\nমোট বিল: ₹${amt}${poLine}${docLinkText}\n\nযেকোনো প্রশ্নের জন্য রিপ্লাই করুন। ধন্যবাদ! — ${company}`;
        }
        return `Dear ${name},\nPurchase Bill #${ref} dated ${date} has been recorded by ${company}.\nBill Total: ₹${amt}${poLine}${docLinkText}\n\nFor reconciliation queries, reply directly. Thank you! — ${company}`;
      }

      case "VENDOR_LEDGER": {
        const note = refNo.trim() ? `\nRef: ${refNo.trim()}` : "";
        if (lang === "hi") {
          return `नमस्ते ${name} जी,\n${date} तक ${company} से आपका सप्लायर लेजर व बकाया विवरण:\nकुल देय बकाया: ₹${amt}${note}${docLinkText}\n\nधन्यवाद! — ${company}`;
        }
        if (lang === "bn") {
          return `নমস্কার ${name},\n${date} পর্যন্ত ${company} থেকে আপনার সাপ্লায়ার লেজার ও বকেয়া বিবরণ:\nমোট প্রদেয় বকেয়া: ₹${amt}${note}${docLinkText}\n\nধন্যবাদ! — ${company}`;
        }
        return `Dear ${name},\nYour supplier ledger & payable statement from ${company} as of ${date}:\nTotal Outstanding Payable: ₹${amt}${note}${docLinkText}\n\nThank you! — ${company}`;
      }

      case "VENDOR_PAYMENT": {
        const mode = paymentMode.trim() || "NEFT / UPI";
        const utr = receiptNo.trim() ? `\nUTR / Ref: ${receiptNo.trim()}` : "";
        if (lang === "hi") {
          return `नमस्ते ${name} जी,\n${date} को वाउचर #${ref} के विरुद्ध ${mode} द्वारा ₹${amt} का भुगतान किया गया है।${utr}${docLinkText}\n\nधन्यवाद! — ${company}`;
        }
        if (lang === "bn") {
          return `নমস্কার ${name},\n${date} তারিখে ভাউচার #${ref}-এর বিপরীতে ${mode} মাধ্যমে ₹${amt} পেমেন্ট করা হয়েছে।${utr}${docLinkText}\n\nধন্যবাদ! — ${company}`;
        }
        return `Dear ${name},\nPayment of ₹${amt} processed against Voucher #${ref} via ${mode} on ${date}.${utr}${docLinkText}\n\nThank you for your business! — ${company}`;
      }

      // --- Partner Templates ---
      case "PARTNER_CUSTOMER_LIST": {
        const cnt = customerCount.trim() || "0";
        const act = activeContracts.trim() || "0";
        const summary = customerSummary.trim() || (lang === "hi" ? "पूरी सूची पार्टनर पोर्टल में देखें।" : lang === "bn" ? "সম্পূর্ণ তালিকা পার্টনার পোর্টালে দেখুন।" : "View full customer list in your Partner Portal.");
        if (lang === "hi") {
          return `नमस्ते पार्टनर ${name} जी,\n${company} से आपके जुड़े ग्राहकों का सारांश (${date}):\nकुल ग्राहक: ${cnt} | सक्रिय कॉन्ट्रैक्ट: ${act}\n\n${summary}${docLinkText}\n\nधन्यवाद! — ${company}`;
        }
        if (lang === "bn") {
          return `নমস্কার পার্টনার ${name},\n${company}-এ আপনার যুক্ত গ্রাহকদের সারাংশ (${date}):\nমোট গ্রাহক: ${cnt} | সক্রিয় চুক্তি: ${act}\n\n${summary}${docLinkText}\n\nধন্যবাদ! — ${company}`;
        }
        return `Dear Partner ${name},\nAttached Customer List Summary with ${company} (as of ${date}):\nTotal Attached Customers: ${cnt} | Active Contracts: ${act}\n\n${summary}${docLinkText}\n\nThank you for your partnership! — ${company}`;
      }

      case "PARTNER_CUSTOMER_PAYMENT": {
        const cust = referredCustomerName.trim() || "Customer";
        const pAmt = paidAmount.trim() || amt;
        const rcpt = receiptNo.trim() || "Confirmed";
        if (lang === "hi") {
          return `नमस्ते पार्टनर ${name} जी,\n${company} से जुड़े ग्राहक के भुगतान की सूचना:\nग्राहक: ${cust}\nकॉन्ट्रैक्ट / संदर्भ: #${ref}\nप्राप्त राशि: ₹${pAmt} (${date}, रसीद: ${rcpt})\nआपका कमीशन: ₹${amt}${docLinkText}\n\nधन्यवाद! — ${company}`;
        }
        if (lang === "bn") {
          return `নমস্কার পার্টনার ${name},\n${company} থেকে যুক্ত গ্রাহকের পেমেন্ট প্রাপ্তির তথ্য:\nগ্রাহক: ${cust}\nচুক্তি / রেফারেন্স: #${ref}\nপ্রাপ্ত টাকা: ₹${pAmt} (${date}, রশিদ: ${rcpt})\nআপনার কমিশন: ₹${amt}${docLinkText}\n\nধন্যবাদ! — ${company}`;
        }
        return `Dear Partner ${name},\nLinked customer payment receipt notification from ${company}:\nCustomer: ${cust}\nContract / Ref: #${ref}\nPaid Amount: ₹${pAmt} on ${date} (Receipt: ${rcpt})\nYour Commission: ₹${amt}${docLinkText}\n\nKeep up the great work! — ${company}`;
      }

      case "PARTNER_COMMISSION": {
        const pMonth = period.trim() || date;
        const voucher = refNo.trim() ? `\nRef: #${refNo.trim()}` : "";
        if (lang === "hi") {
          return `नमस्ते पार्टनर ${name} जी,\n${company} से ${pMonth} का आपका कमीशन पेआउट विवरण तैयार है।\nदेय कमीशन राशि: ₹${amt}${voucher}${docLinkText}\n\nधन्यवाद! — ${company}`;
        }
        if (lang === "bn") {
          return `নমস্কার পার্টনার ${name},\n${company} থেকে ${pMonth}-এর আপনার কমিশন পেআউট বিবরণ প্রস্তুত।\nপ্রদেয় কমিশন: ₹${amt}${voucher}${docLinkText}\n\nধন্যবাদ! — ${company}`;
        }
        return `Dear Partner ${name},\nYour commission payout statement for ${pMonth} from ${company} is ready.\nNet Commission Payable: ₹${amt}${voucher}${docLinkText}\n\nThank you for your partnership! — ${company}`;
      }

      case "PARTNER_LEDGER":
        if (lang === "hi") {
          return `नमस्ते पार्टनर ${name} जी,\n${date} तक ${company} से आपका पार्टनर लेजर सारांश:\nवर्तमान बैलेंस: ₹${amt}${docLinkText}\n\nधन्यवाद! — ${company}`;
        }
        if (lang === "bn") {
          return `নমস্কার পার্টনার ${name},\n${date} পর্যন্ত ${company} থেকে আপনার পার্টনার লেজার সারাংশ:\nবর্তমান ব্যালেন্স: ₹${amt}${docLinkText}\n\nধন্যবাদ! — ${company}`;
        }
        return `Dear Partner ${name},\nPartner ledger summary from ${company} as of ${date}:\nCurrent Balance: ₹${amt}${docLinkText}\n\nReply for any reconciliation queries. Thank you! — ${company}`;

      case "PARTNER_REFERRAL": {
        const cust = referredCustomerName.trim() || "New Customer";
        const plan = productName.trim() || "SFEMI Advance EMI";
        const sId = receiptNo.trim() ? `\nSFEMI ID: ${receiptNo.trim()}` : "";
        if (lang === "hi") {
          return `नमस्ते पार्टनर ${name} जी,\n${company} में आपके कोड से नया ग्राहक जुड़ गया है:\nग्राहक: ${cust}\nप्लान: ${plan}\nकॉन्ट्रैक्ट: #${ref}${sId}\nमासिक किस्त: ₹${amt}${docLinkText}\n\nधन्यवाद! — ${company}`;
        }
        if (lang === "bn") {
          return `নমস্কার পার্টনার ${name},\n${company}-এ আপনার কোডে নতুন গ্রাহক যুক্ত হয়েছে:\nগ্রাহক: ${cust}\nপ্ল্যান: ${plan}\nচুক্তি: #${ref}${sId}\nমাসিক কিস্তি: ₹${amt}${docLinkText}\n\nধন্যবাদ! — ${company}`;
        }
        return `Dear Partner ${name},\nNew customer enrollment recorded under your code at ${company}:\nCustomer: ${cust}\nPlan: ${plan}\nContract: #${ref}${sId}\nMonthly Installment: ₹${amt}${docLinkText}\n\nThank you! — ${company}`;
      }

      // --- Staff Templates ---
      case "STAFF_SALARY": {
        const sMonth = period.trim() || date;
        const outBal = balance.trim() ? `\n${lang === "hi" ? "बकाया बैलेंस" : lang === "bn" ? "বকেয়া ব্যালেন্স" : "Pending Balance"}: ₹${balance.trim()}` : "";
        if (lang === "hi") {
          return `नमस्ते ${name} जी,\n${company} से ${sMonth} की आपकी सैलरी स्लिप तैयार है।\nकुल वेतन (Net Salary): ₹${amt}${outBal}${docLinkText}\n\nधन्यवाद! — ${company}`;
        }
        if (lang === "bn") {
          return `নমস্কার ${name},\n${company} থেকে ${sMonth}-এর আপনার বেতন স্লিপ প্রস্তুত।\nমোট বেতন (Net Salary): ₹${amt}${outBal}${docLinkText}\n\nধন্যবাদ! — ${company}`;
        }
        return `Dear ${name},\nYour salary slip for ${sMonth} from ${company} is ready.\nNet Salary: ₹${amt}${outBal}${docLinkText}\n\nThank you! — ${company}`;
      }

      case "STAFF_SALARY_PAYMENT": {
        const sMonth = period.trim() || date;
        const mode = paymentMode.trim() || "Bank / Cash";
        const rcpt = receiptNo.trim() || ref;
        const outBal = balance.trim() ? `\n${lang === "hi" ? "शेष बकाया" : lang === "bn" ? "বাকি ব্যালেন্স" : "Balance Pending"}: ₹${balance.trim()}` : "";
        if (lang === "hi") {
          return `नमस्ते ${name} जी,\n${date} को ${sMonth} के लिए ₹${amt} का वेतन भुगतान हो गया है।\nमाध्यम: ${mode} | संदर्भ: ${rcpt}${outBal}${docLinkText}\n\nआपकी सेवा के लिए धन्यवाद! — ${company}`;
        }
        if (lang === "bn") {
          return `নমস্কার ${name},\n${date} তারিখে ${sMonth}-এর জন্য ₹${amt} বেতন প্রদান করা হয়েছে।\nমাধ্যম: ${mode} | রেফারেন্স: ${rcpt}${outBal}${docLinkText}\n\nআপনার সেবার জন্য ধন্যবাদ! — ${company}`;
        }
        return `Dear ${name},\nYour salary payment of ₹${amt} for ${sMonth} has been paid on ${date}.\nMode: ${mode} | Ref: ${rcpt}${outBal}${docLinkText}\n\nThank you for your service! — ${company}`;
      }

      case "STAFF_ATTENDANCE": {
        const sMonth = period.trim() || date;
        const pDays = presentDays.trim() || "0";
        const aDays = absentDays.trim() || "0";
        const ot = overtimeHours.trim() ? ` | ${lang === "hi" ? "ओवरटाइम" : lang === "bn" ? "ওভারটাইম" : "Overtime"}: ${overtimeHours.trim()} hrs` : "";
        if (lang === "hi") {
          return `नमस्ते ${name} जी,\n${sMonth} की उपस्थिति रिपोर्ट (${company}):\nउपस्थित: ${pDays} दिन | अनुपस्थित: ${aDays} दिन${ot}${docLinkText}\n\nधन्यवाद! — ${company}`;
        }
        if (lang === "bn") {
          return `নমস্কার ${name},\n${sMonth}-এর উপস্থিতি রিপোর্ট (${company}):\nউপস্থিত: ${pDays} দিন | অনুপস্থিত: ${aDays} দিন${ot}${docLinkText}\n\nধন্যবাদ! — ${company}`;
        }
        return `Dear ${name},\nAttendance report for ${sMonth} (${company}):\nPresent: ${pDays} days | Absent: ${aDays} days${ot}${docLinkText}\n\nThank you! — ${company}`;
      }

      case "STAFF_ADVANCE": {
        const rec = recoveredAmount.trim() ? `\n${lang === "hi" ? "कटौती" : lang === "bn" ? "কাটা হয়েছে" : "Recovered"}: ₹${recoveredAmount.trim()}` : "";
        const rem = balance.trim() ? `\n${lang === "hi" ? "शेष बकाया" : lang === "bn" ? "বাকি ব্যালেন্স" : "Remaining Balance"}: ₹${balance.trim()}` : "";
        if (lang === "hi") {
          return `नमस्ते ${name} जी,\n${company} से स्टाफ एडवांस अपडेट (${date}):\nदिया गया एडवांस: ₹${amt}${rec}${rem}${docLinkText}\n\nधन्यवाद! — ${company}`;
        }
        if (lang === "bn") {
          return `নমস্কার ${name},\n${company} থেকে স্টাফ অ্যাডভান্স আপডেট (${date}):\nপ্রদত্ত অ্যাডভান্স: ₹${amt}${rec}${rem}${docLinkText}\n\nধন্যবাদ! — ${company}`;
        }
        return `Dear ${name},\nStaff advance update from ${company} (${date}):\nSanctioned Advance: ₹${amt}${rec}${rem}${docLinkText}\n\nThank you! — ${company}`;
      }

      case "STAFF_JOINING_WELCOME": {
        const uid = username.trim() || phone.trim() || ref;
        const pHint = passwordHint.trim() || (lang === "hi" ? "अपना स्टाफ पासवर्ड / PIN उपयोग करें" : lang === "bn" ? "আপনার স্টাফ পাসওয়ার্ড / PIN ব্যবহার করুন" : "Use your staff login password / PIN");
        if (lang === "hi") {
          return `${company} में आपका स्वागत है, ${name} जी!\nकर्मचारी कोड: ${ref}\nपोर्टल लॉगिन: ${defaultLoginUrl}\nलॉगिन आईडी: ${uid}\nएक्सेस नोट: ${pHint}\nतय बेस / रेट: ₹${amt}${docLinkText}\n\nहमारी टीम में आपका स्वागत है! — ${company}`;
        }
        if (lang === "bn") {
          return `${company}-এ স্বাগতম, ${name}!\nকর্মচারী কোড: ${ref}\nপোর্টাল লগইন: ${defaultLoginUrl}\nলগইন আইডি: ${uid}\nঅ্যাক্সেস নোট: ${pHint}\nনির্ধারিত বেস / রেট: ₹${amt}${docLinkText}\n\nআমাদের টিমে আপনাকে স্বাগতম! — ${company}`;
        }
        return `Welcome to ${company}, ${name}!\nEmployee Code: ${ref}\nPortal Login: ${defaultLoginUrl}\nLogin ID: ${uid}\nAccess Note: ${pHint}\nAgreed Base / Rate: ₹${amt}${docLinkText}\n\nGlad to have you on the team! — ${company}`;
      }

      case "OVERDUE_NOTICE": {
        const pen = penaltyAmount.trim() && Number(penaltyAmount.trim()) > 0
          ? lang === "hi" ? `\nविलंब शुल्क / पेनल्टी: ₹${penaltyAmount.trim()}` : lang === "bn" ? `\nবিলম্ব ফি / পেনাল্টি: ₹${penaltyAmount.trim()}` : `\nLate Fee / Penalty: ₹${penaltyAmount.trim()}`
          : "";
        if (lang === "hi") return `नमस्ते ${name} जी,\n${company} की ओर से आवश्यक भुगतान सूचना (OVERDUE):\nखाता / संदर्भ: ${ref}\nबकाया राशि: ₹${amt}${pen}${dueLine}\nकृपया अतिरिक्त शुल्क से बचने के लिए तुरंत भुगतान करें। UPI लिंक के लिए रिप्लाई करें।${docLinkText}\n— ${company}`;
        if (lang === "bn") return `নমস্কার ${name},\n${company} থেকে জরুরি পেমেন্ট নোটিশ (OVERDUE):\nঅ্যাকাউন্ট / রেফারেন্স: ${ref}\nবকেয়া টাকা: ₹${amt}${pen}${dueLine}\nঅতিরিক্ত চার্জ এড়াতে দ্রুত পেমেন্ট পরিশোধ করুন। UPI লিঙ্কের জন্য রিপ্লাই করুন।${docLinkText}\n— ${company}`;
        return `Dear ${name},\nURGENT PAYMENT NOTICE from ${company}:\nAccount / Ref: ${ref}\nOverdue Amount: ₹${amt}${pen}${dueLine}\nPlease clear the overdue balance immediately to avoid further charges. Reply here for UPI link.${docLinkText}\n— ${company}`;
      }

      case "CONTRACT_SIGN_LINK": {
        const pLabel = planLabel.trim() || "SFEMI / Furniture";
        const prod = productName.trim() || "Furniture Contract";
        if (lang === "hi") return `नमस्ते ${name} जी,\nआपका ${pLabel} कॉन्ट्रैक्ट (${ref}, ${prod}) डिजिटल हस्ताक्षर के लिए तैयार है।\nकृपया इस लिंक से शर्तें पढ़कर साइन करें:\n${doc || defaultLoginUrl}\n\nधन्यवाद! — ${company}`;
        if (lang === "bn") return `নমস্কার ${name},\nআপনার ${pLabel} চুক্তি (${ref}, ${prod}) ডিজিটাল স্বাক্ষরের জন্য প্রস্তুত।\nনিচের লিঙ্কে ক্লিক করে শর্ত দেখে স্বাক্ষর করুন:\n${doc || defaultLoginUrl}\n\nধন্যবাদ! — ${company}`;
        return `Dear ${name},\nYour ${pLabel} contract (${ref}) for ${prod} is ready for digital signature.\nPlease review and sign on your mobile:\n${doc || defaultLoginUrl}\n\nThank you! — ${company}`;
      }

      case "DEPOSIT_SETTLEMENT": {
        const prod = productName.trim() || "rented furniture";
        const rawP = planLabel.trim().toUpperCase();
        const closingPlan =
          rawP === "RENT"
            ? lang === "hi" ? "रेंट" : lang === "bn" ? "রেন্ট" : "Rent"
            : rawP === "LEASE"
              ? lang === "hi" ? "लीज" : lang === "bn" ? "লিজ" : "Lease"
              : planLabel.trim() || (lang === "hi" ? "रेंट / लीज" : lang === "bn" ? "রেন্ট / লিজ" : "Rent / Lease");
        const stLine = statusLabel.trim()
          ? lang === "hi"
            ? `\nस्थिति: ${statusLabel.trim()}`
            : lang === "bn"
              ? `\nঅবস্থা: ${statusLabel.trim()}`
              : `\nContract Status: ${statusLabel.trim()}`
          : "";
        const ded = deductionAmount.trim() && Number(deductionAmount.trim()) > 0
          ? lang === "hi"
            ? `\nकटौती / एडवांस समायोजन: ₹${deductionAmount.trim()}`
            : lang === "bn"
              ? `\nকাটা / অ্যাডভান্স সমন্বয়: ₹${deductionAmount.trim()}`
              : `\nDeduction / Advance Adjusted: ₹${deductionAmount.trim()}`
          : "";
        const rsnLine = reasonText.trim()
          ? lang === "hi"
            ? `\nकटौती का कारण / विवरण: ${reasonText.trim()}`
            : lang === "bn"
              ? `\nকাটার কারণ / বিবরণ: ${reasonText.trim()}`
              : `\nDeduction Reason / Details: ${reasonText.trim()}`
          : "";
        const net = netAmount.trim() || amt;
        const balDueLine = balance.trim() && Number(balance.trim()) > 0
          ? lang === "hi"
            ? `\nबकाया राशि (QR / UPI / बैंक / कैश से भुगतान करें): ₹${balance.trim()}`
            : lang === "bn"
              ? `\nবকেয়া টাকা (QR / UPI / ব্যাংক / ক্যাশে পরিশোধ করুন): ₹${balance.trim()}`
              : `\nBalance / Shortfall Due (Pay via QR / UPI / Bank / Cash): ₹${balance.trim()}`
          : "";
        const mode = paymentMode.trim() || "UPI";
        const rcpt = receiptNo.trim() || ref;
        if (lang === "hi") {
          return `नमस्ते ${name} जी,\nआपके ${closingPlan} कॉन्ट्रैक्ट ${ref} (${prod}) का क्लोजिंग और सिक्योरिटी डिपॉजिट सेटलमेंट विवरण:${stLine}\nजमा सिक्योरिटी डिपॉजिट: ₹${amt}${ded}${rsnLine}\nशुद्ध रिफंड / शेष डिपॉजिट: ₹${net}${balDueLine}\nमाध्यम / संदर्भ: ${mode} | ${rcpt} (${date})${docLinkText}\n${company} चुनने के लिए धन्यवाद!`;
        }
        if (lang === "bn") {
          return `নমস্কার ${name},\nআপনার ${closingPlan} চুক্তি ${ref} (${prod})-এর ক্লোজিং ও সিকিউরিটি ডিপোজিট নিষ্পত্তির বিবরণ:${stLine}\nজমা সিকিউরিটি ডিপোজিট: ₹${amt}${ded}${rsnLine}\nনিট রিফান্ড / বাকি ডিপোজিট: ₹${net}${balDueLine}\nমাধ্যম / রেফারেন্স: ${mode} | ${rcpt} (${date})${docLinkText}\n${company} বেছে নেওয়ার জন্য ধন্যবাদ!`;
        }
        return `Dear ${name},\nYour ${closingPlan} contract ${ref} (${prod}) closing & security deposit settlement summary:${stLine}\nSecurity Deposit Held: ₹${amt}${ded}${rsnLine}\nNet Refund / Remaining Deposit: ₹${net}${balDueLine}\nMode / Ref: ${mode} | ${rcpt} (${date})${docLinkText}\nThank you for choosing ${company}!`;
      }

      case "QUOTATION_SHARE": {
        const prod = productName.trim() || "Furniture Item(s)";
        if (lang === "hi") return `नमस्ते ${name} जी,\n${company} से कोटेशन / अनुमान #${ref}:\nसामान: ${prod}\nअनुमानित राशि: ₹${amt}${dueLine}${docLinkText}\nबुक करने के लिए रिप्लाई करें! — ${company}`;
        if (lang === "bn") return `নমস্কার ${name},\n${company} থেকে কোটেশন / এস্টিমেট #${ref}:\nপণ্য: ${prod}\nআনুমানিক মূল্য: ₹${amt}${dueLine}${docLinkText}\nবুক করতে রিপ্লাই করুন! — ${company}`;
        return `Hello ${name},\nQuotation / Estimate #${ref} from ${company}:\nItem(s): ${prod}\nEstimated Amount: ₹${amt}${dueLine}${docLinkText}\nReply here to confirm! — ${company}`;
      }

      case "LEASE_RENEWAL_REMINDER": {
        const pLabel = planLabel.trim() || "Rent / Lease";
        const prod = productName.trim() || "Furniture Contract";
        if (lang === "hi") return `नमस्ते ${name} जी,\nआपका ${pLabel} कॉन्ट्रैक्ट ${ref} (${prod}) समाप्त होने वाला है।${dueLine}\nमासिक राशि: ₹${amt}\nकृपया बताएं: रिन्यू, खरीद (Buyout) या रिटर्न पिकअप? — ${company}`;
        if (lang === "bn") return `নমস্কার ${name},\nআপনার ${pLabel} চুক্তি ${ref} (${prod}) মেয়াদ শেষ হতে চলেছে।${dueLine}\nমাসিক টাকা: ₹${amt}\nআপনি কি রিনিউ, ক্রয় (Buyout) নাকি রিটার্ন পিকআপ চান জানান। — ${company}`;
        return `Dear ${name},\nYour ${pLabel} contract ${ref} (${prod}) is nearing end of tenure.${dueLine}\nMonthly Amount: ₹${amt}\nPlease confirm if you want to renew, buy out, or schedule return pickup. — ${company}`;
      }

      case "CONTRACT_AMENDMENT": {
        const prod = productName.trim() || "Furniture Contract";
        const st = statusLabel.trim() || "UPDATED";
        const rsn = reasonText.trim() || "Terms updated";
        if (lang === "hi") return `नमस्ते ${name} जी,\nआपका कॉन्ट्रैक्ट ${ref} (${prod}) अपडेट हुआ है (${st})।\nनई मासिक राशि: ₹${amt}\nविवरण: ${rsn}${docLinkText}\nधन्यवाद! — ${company}`;
        if (lang === "bn") return `নমস্কার ${name},\nআপনার চুক্তি ${ref} (${prod}) আপডেট হয়েছে (${st})।\nনতুন মাসিক টাকা: ₹${amt}\nবিবরণ: ${rsn}${docLinkText}\nধন্যবাদ! — ${company}`;
        return `Dear ${name},\nYour contract ${ref} (${prod}) has been updated (${st}).\nUpdated Amount: ₹${amt}\nDetails: ${rsn}${docLinkText}\nThank you! — ${company}`;
      }

      case "REFUND_CREDIT_NOTE": {
        const mode = paymentMode.trim() || "UPI";
        const rcpt = receiptNo.trim() || ref;
        const rsn = reasonText.trim() || "Refund / return adjustment";
        if (lang === "hi") return `नमस्ते ${name} जी,\n${date} को क्रेडिट नोट / रिफंड #${ref} प्रोसेस हुआ:\nरिफंड राशि: ₹${amt}\nमाध्यम / संदर्भ: ${mode} | ${rcpt}\nकारण: ${rsn}\nधन्यवाद! — ${company}`;
        if (lang === "bn") return `নমস্কার ${name},\n${date} তারিখে ক্রেডিট নোট / রিফান্ড #${ref} প্রসেস হয়েছে:\nরিফান্ড টাকা: ₹${amt}\nমাধ্যম / রেফারেন্স: ${mode} | ${rcpt}\nকারণ: ${rsn}\nধন্যবাদ! — ${company}`;
        return `Dear ${name},\nCredit Note / Refund #${ref} processed on ${date}:\nRefund Amount: ₹${amt}\nMode / Ref: ${mode} | ${rcpt}\nReason: ${rsn}\nThank you! — ${company}`;
      }

      case "SUPPORT_TICKET_UPDATE": {
        const st = statusLabel.trim() || "IN PROGRESS";
        const rsn = reasonText.trim() || "Our team is working on your request.";
        if (lang === "hi") return `नमस्ते ${name} जी,\nसपोर्ट टिकट #${ref} अपडेट:\nस्थिति: ${st}\nविवरण: ${rsn}\nअधिक सहायता के लिए रिप्लाई करें। — ${company}`;
        if (lang === "bn") return `নমস্কার ${name},\nসাপোর্ট টিকিট #${ref} আপডেট:\nঅবস্থা: ${st}\nবিবরণ: ${rsn}\nআরও সাহায্যের জন্য রিপ্লাই করুন। — ${company}`;
        return `Dear ${name},\nSupport Ticket #${ref} update:\nStatus: ${st}\nDetails: ${rsn}\nReply here for any further help. — ${company}`;
      }

      case "SFEMI_BATCH_COMPLETED": {
        const prod = productName.trim() || "SFEMI Furniture Plan";
        const sIdLine = sfemiId.trim() ? `\nSFEMI ID: ${sfemiId.trim()}` : "";
        const st = statusLabel.trim() || "COMPLETED";
        const bal = balance.trim() || "0.00";
        if (lang === "hi") return `बधाई हो ${name} जी!\nआपका SFEMI कॉन्ट्रैक्ट (${ref}, ${prod}) पूरा हो गया है।${batchLine}${sIdLine}\nस्थिति: ${st} | शेष बैलेंस: ₹${bal}\nधन्यवाद! — ${company}`;
        if (lang === "bn") return `অভিনন্দন ${name}!\nআপনার SFEMI চুক্তি (${ref}, ${prod}) সম্পন্ন হয়েছে।${batchLine}${sIdLine}\nঅবস্থা: ${st} | বাকি ব্যালেন্স: ₹${bal}\nধন্যবাদ! — ${company}`;
        return `Congratulations ${name}!\nYour SFEMI Advance EMI contract (${ref}, ${prod}) is completed.${batchLine}${sIdLine}\nStatus: ${st} | Balance: ₹${bal}\nThank you! — ${company}`;
      }

      case "PICKUP_SCHEDULED": {
        const prod = productName.trim() || "rented furniture";
        const pDate = deliveryDate.trim() || due;
        const drv = driverInfo.trim() ? (lang === "hi" ? `\nड्राइवर / समय: ${driverInfo.trim()}` : lang === "bn" ? `\nড্রাইভার / সময়: ${driverInfo.trim()}` : `\nDriver / Time: ${driverInfo.trim()}`) : "";
        if (lang === "hi") return `नमस्ते ${name} जी,\nआपके ${prod} (${ref}) का रिटर्न पिकअप ${pDate} को तय है।${drv}\nकृपया सामान तैयार रखें। — ${company}`;
        if (lang === "bn") return `নমস্কার ${name},\nআপনার ${prod} (${ref})-এর রিটার্ন পিকআপ ${pDate} তারিখে নির্ধারিত।${drv}\nপণ্য প্রস্তুত রাখুন। — ${company}`;
        return `Dear ${name},\nReturn pickup for ${prod} (${ref}) is scheduled on ${pDate}.${drv}\nPlease keep the item ready. — ${company}`;
      }

      case "STAFF_JOB_ASSIGNED": {
        const prod = productName.trim() || "Fitting / Polish Work";
        const rateLine = (pieceCount.trim() || ratePerUnit.trim())
          ? lang === "hi" ? `\nपीस: ${pieceCount.trim() || "—"} | दर: ₹${ratePerUnit.trim() || "—"}` : lang === "bn" ? `\nপিস: ${pieceCount.trim() || "—"} | রেট: ₹${ratePerUnit.trim() || "—"}` : `\nQty: ${pieceCount.trim() || "—"} | Rate: ₹${ratePerUnit.trim() || "—"}`
          : "";
        const rsn = reasonText.trim() || "Workshop job assigned";
        if (lang === "hi") return `नमस्ते ${name} जी,\nनया वर्कशॉप / मेंटेनेंस काम सौंपा गया है:\nजॉब नं.: #${ref}\nकाम / सामान: ${prod}${rateLine}${dueLine}\nनोट: ${rsn}\nशुरू/पूरा होने पर अपडेट दें। — ${company}`;
        if (lang === "bn") return `নমস্কার ${name},\nনতুন ওয়ার্কশপ / মেইনটেন্যান্স কাজ দেওয়া হয়েছে:\nজব নং: #${ref}\nকাজ / পণ্য: ${prod}${rateLine}${dueLine}\nনোট: ${rsn}\nশুরু/শেষ হলে আপডেট দিন। — ${company}`;
        return `Hello ${name},\nNew workshop / maintenance job assigned:\nJob Ref: #${ref}\nWork / Item: ${prod}${rateLine}${dueLine}\nNotes: ${rsn}\nPlease update once started / completed. — ${company}`;
      }

      case "STAFF_WORKSHEET_PAYOUT": {
        const ded = deductionAmount.trim() && Number(deductionAmount.trim()) > 0
          ? lang === "hi" ? `\nएडवांस कटौती: ₹${deductionAmount.trim()}` : lang === "bn" ? `\nঅ্যাডভান্স কাটা: ₹${deductionAmount.trim()}` : `\nAdvance Adjusted: ₹${deductionAmount.trim()}`
          : "";
        const net = netAmount.trim() || amt;
        const mode = paymentMode.trim() || "Cash / UPI";
        const rcpt = receiptNo.trim() || ref;
        if (lang === "hi") return `नमस्ते ${name} जी,\nवर्क शीट पेआउट रसीद (${date}):\nजॉब / अवधि: ${ref}\nकुल कमाई: ₹${amt}${ded}\nशुद्ध भुगतान: ₹${net} (${mode}, संदर्भ: ${rcpt})\nधन्यवाद! — ${company}`;
        if (lang === "bn") return `নমস্কার ${name},\nওয়ার্ক শিট পেআউট রশিদ (${date}):\nজব / সময়কাল: ${ref}\nমোট আয়: ₹${amt}${ded}\nনিট প্রদত্ত: ₹${net} (${mode}, রেফারেন্স: ${rcpt})\nধন্যবাদ! — ${company}`;
        return `Hello ${name},\nWork Sheet Payout Receipt (${date}):\nJob / Period: ${ref}\nGross Earned: ₹${amt}${ded}\nNet Paid: ₹${net} via ${mode} (Ref: ${rcpt})\nThank you! — ${company}`;
      }

      case "STAFF_ADVANCE_GIVEN": {
        const mode = paymentMode.trim() || "Cash / UPI";
        const rcpt = receiptNo.trim() || ref;
        const bal = balance.trim() || amt;
        if (lang === "hi") return `नमस्ते ${name} जी,\n${date} को स्टाफ एडवांस दिया गया:\nराशि: ₹${amt} (${mode}, संदर्भ: ${rcpt})\nकुल बकाया एडवांस: ₹${bal}\nधन्यवाद! — ${company}`;
        if (lang === "bn") return `নমস্কার ${name},\n${date} তারিখে স্টাফ অ্যাডভান্স দেওয়া হয়েছে:\nটাকা: ₹${amt} (${mode}, রেফারেন্স: ${rcpt})\nমোট বাকি অ্যাডভান্স: ₹${bal}\nধন্যবাদ! — ${company}`;
        return `Hello ${name},\nStaff Advance Disbursed on ${date}:\nAmount: ₹${amt} via ${mode} (Ref: ${rcpt})\nTotal Pending Advance: ₹${bal}\nThank you! — ${company}`;
      }

      case "STAFF_DELIVERY_TASK": {
        const cust = referredCustomerName.trim() || "Customer";
        const prod = productName.trim() || "Furniture Order";
        const gps = gpsLink.trim() ? (lang === "hi" ? `\nमैप लिंक: ${gpsLink.trim()}` : lang === "bn" ? `\nম্যাপ লিঙ্ক: ${gpsLink.trim()}` : `\nMap Link: ${gpsLink.trim()}`) : "";
        const rsn = reasonText.trim() || "Call before arriving";
        if (lang === "hi") return `नमस्ते ${name} जी,\nडिलीवरी / पिकअप ड्यूटी स्लिप #${ref} (${date}):\nग्राहक: ${cust}\nसामान: ${prod}\nलेने योग्य राशि: ₹${amt}${gps}\nनोट: ${rsn}\n— ${company}`;
        if (lang === "bn") return `নমস্কার ${name},\nডেলিভারি / পিকআপ ডিউটি স্লিপ #${ref} (${date}):\nগ্রাহক: ${cust}\nপণ্য: ${prod}\nসংগ্রহযোগ্য টাকা: ₹${amt}${gps}\nনোট: ${rsn}\n— ${company}`;
        return `Hello ${name},\nDelivery / Pickup Duty Slip #${ref} (${date}):\nCustomer: ${cust}\nItems: ${prod}\nCollect Amount: ₹${amt}${gps}\nNotes: ${rsn}\n— ${company}`;
      }

      case "STAFF_LEAVE_DECISION": {
        const p = period.trim() || date;
        const st = statusLabel.trim() || "APPROVED";
        const rsn = reasonText.trim() || "Updated by HR";
        if (lang === "hi") return `नमस्ते ${name} जी,\nआपकी छुट्टी (${p}) का अनुरोध ${st} कर दिया गया है।\nनोट: ${rsn}\n— ${company}`;
        if (lang === "bn") return `নমস্কার ${name},\nআপনার ছুটির আবেদন (${p}) ${st} করা হয়েছে।\nনোট: ${rsn}\n— ${company}`;
        return `Hello ${name},\nYour leave request (${p}) has been ${st}.\nNotes: ${rsn}\n— ${company}`;
      }

      case "STAFF_EXPENSE_UPDATE": {
        const st = statusLabel.trim() || "APPROVED";
        const rsn = reasonText.trim() || "Reimbursement update";
        if (lang === "hi") return `नमस्ते ${name} जी,\nखर्च क्लेम #${ref} अपडेट:\nस्थिति: ${st} | राशि: ₹${amt}\nनोट: ${rsn}\n— ${company}`;
        if (lang === "bn") return `নমস্কার ${name},\nখরচ ক্লেম #${ref} আপডেট:\nঅবস্থা: ${st} | টাকা: ₹${amt}\nনোট: ${rsn}\n— ${company}`;
        return `Hello ${name},\nExpense claim #${ref} update:\nStatus: ${st} | Amount: ₹${amt}\nNotes: ${rsn}\n— ${company}`;
      }

      case "STAFF_MATERIAL_SLIP": {
        const st = statusLabel.trim() || "ISSUED";
        const mat = materialSummary.trim() || productName.trim() || "Polish / Nails / Fevicol / Wood";
        if (lang === "hi") return `नमस्ते ${name} जी,\nवर्कशॉप मटेरियल स्लिप #${ref} (${date}):\nस्थिति: ${st}\nसामग्री: ${mat}\nकृपया बचा हुआ सामान संभाल कर रखें। — ${company}`;
        if (lang === "bn") return `নমস্কার ${name},\nওয়ার্কশপ মেটেরিয়াল স্লিপ #${ref} (${date}):\nঅবস্থা: ${st}\nমালপত্র: ${mat}\nবাকি মালপত্র যত্নে রাখুন। — ${company}`;
        return `Hello ${name},\nWorkshop Material Slip #${ref} (${date}):\nStatus: ${st}\nMaterials: ${mat}\nPlease keep remaining material safe. — ${company}`;
      }

      case "PARTNER_COMMISSION_PAID": {
        const mode = paymentMode.trim() || "UPI / Bank";
        const rcpt = receiptNo.trim() || ref;
        const bal = balance.trim() || "0.00";
        if (lang === "hi") return `नमस्ते पार्टनर ${name} जी,\n${date} को आपका कमीशन भुगतान पूरा हुआ:\nवाउचर: #${ref} | भुगतान: ₹${amt}\nमाध्यम: ${mode} | UTR: ${rcpt}\nशेष बैलेंस: ₹${bal}\nधन्यवाद! — ${company}`;
        if (lang === "bn") return `নমস্কার পার্টনার ${name},\n${date} তারিখে আপনার কমিশন পেমেন্ট সম্পন্ন হয়েছে:\nভাউচার: #${ref} | প্রদত্ত: ₹${amt}\nমাধ্যম: ${mode} | UTR: ${rcpt}\nবাকি ব্যালেন্স: ₹${bal}\nধন্যবাদ! — ${company}`;
        return `Dear Partner ${name},\nYour commission payout is PAID (${date}):\nVoucher: #${ref} | Paid: ₹${amt}\nMode: ${mode} | UTR: ${rcpt}\nRemaining Balance: ₹${bal}\nThank you! — ${company}`;
      }

      case "PARTNER_CUSTOMER_OVERDUE": {
        const cust = referredCustomerName.trim() || "Customer";
        if (lang === "hi") return `नमस्ते पार्टनर ${name} जी,\nफॉलो-अप अनुरोध:\nग्राहक: ${cust} | संदर्भ: ${ref}\nबकाया राशि: ₹${amt}${dueLine}\nकृपया समय पर भुगतान के लिए संपर्क करें। — ${company}`;
        if (lang === "bn") return `নমস্কার পার্টনার ${name},\nফলো-আপ অনুরোধ:\nগ্রাহক: ${cust} | রেফারেন্স: ${ref}\nবকেয়া টাকা: ₹${amt}${dueLine}\nসময়মতো পেমেন্টের জন্য যোগাযোগ করুন। — ${company}`;
        return `Dear Partner ${name},\nFollow-up request:\nCustomer: ${cust} | Ref: ${ref}\nOverdue Amount: ₹${amt}${dueLine}\nKindly help follow up for timely payment. — ${company}`;
      }

      case "PARTNER_MONTHLY_SUMMARY": {
        const p = period.trim() || date;
        const cnt = customerCount.trim() || "0";
        const act = activeContracts.trim() || "0";
        const sum = customerSummary.trim() || "";
        if (lang === "hi") return `नमस्ते पार्टनर ${name} जी,\nमासिक रिपोर्ट (${p}):\nकुल ग्राहक: ${cnt} | सक्रिय कॉन्ट्रैक्ट: ${act}\nअर्जित कमीशन: ₹${amt}${sum ? `\n${sum}` : ""}\nधन्यवाद! — ${company}`;
        if (lang === "bn") return `নমস্কার পার্টনার ${name},\nমাসিক রিপোর্ট (${p}):\nমোট গ্রাহক: ${cnt} | সক্রিয় চুক্তি: ${act}\nঅর্জিত কমিশন: ₹${amt}${sum ? `\n${sum}` : ""}\nধন্যবাদ! — ${company}`;
        return `Dear Partner ${name},\nMonthly Performance Summary (${p}):\nCustomers: ${cnt} | Active Contracts: ${act}\nCommission Earned: ₹${amt}${sum ? `\n${sum}` : ""}\nThank you! — ${company}`;
      }

      case "PARTNER_BENEFIT_ALERT": {
        const cust = referredCustomerName.trim() || "Customer";
        const mNo = benefitMonth.trim() || period.trim() || "This Month";
        const sIdLine = sfemiId.trim() ? `\nSFEMI ID: ${sfemiId.trim()}` : "";
        if (lang === "hi") return `नमस्ते पार्टनर ${name} जी,\nSFEMI मासिक प्रमोशनल बेनिफिट अपडेट:\nग्राहक: ${cust}${batchLine}${sIdLine}\nमाह: ${mNo}\nलाभ: बाकी भविष्य की किस्तें माफ (Waived)। — ${company}`;
        if (lang === "bn") return `নমস্কার পার্টনার ${name},\nSFEMI মাসিক প্রোমোশনাল বেনিফিট আপডেট:\nগ্রাহক: ${cust}${batchLine}${sIdLine}\nমাস: ${mNo}\nসুবিধা: বাকি ভবিষ্যতের কিস্তি মকুব (Waived)। — ${company}`;
        return `Dear Partner ${name},\nSFEMI Monthly Promotional Benefit update:\nCustomer: ${cust}${batchLine}${sIdLine}\nMonth: ${mNo}\nBenefit: Remaining future EMIs waived under SFEMI rules. — ${company}`;
      }

      case "PARTNER_WELCOME": {
        const pc = partnerCode.trim() ? (lang === "hi" ? `\nपार्टनर कोड: ${partnerCode.trim()}` : lang === "bn" ? `\nপার্টনার কোড: ${partnerCode.trim()}` : `\nPartner Code: ${partnerCode.trim()}`) : "";
        const cr = commissionRate.trim() ? (lang === "hi" ? `\nकमीशन दर: ${commissionRate.trim()}%` : lang === "bn" ? `\nকমিশন হার: ${commissionRate.trim()}%` : `\nCommission Rate: ${commissionRate.trim()}%`) : "";
        const uid = username.trim() || phone.trim() || ref;
        const pHint = passwordHint.trim() || "Use your partner login password / OTP";
        if (lang === "hi") return `${company} में आपका स्वागत है, पार्टनर ${name} जी!${pc}${cr}\nपोर्टल लॉगिन: ${defaultLoginUrl}\nयूजर आईडी: ${uid}\nएक्सेस नोट: ${pHint}\nआइए साथ आगे बढ़ें! — ${company}`;
        if (lang === "bn") return `${company}-এ স্বাগতম, পার্টনার ${name}!${pc}${cr}\nপোর্টাল লগইন: ${defaultLoginUrl}\nইউজার আইডি: ${uid}\nঅ্যাক্সেস নোট: ${pHint}\nচলুন একসাথে এগিয়ে যাই! — ${company}`;
        return `Welcome to ${company}, Partner ${name}!${pc}${cr}\nPortal Login: ${defaultLoginUrl}\nUser ID: ${uid}\nAccess Note: ${pHint}\nLet us grow together! — ${company}`;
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
    dueDate,
    batchCode,
    billingDay,
    msgLang,
    penaltyAmount,
    deductionAmount,
    netAmount,
    gpsLink,
    driverInfo,
    materialSummary,
    pieceCount,
    ratePerUnit,
    partnerCode,
    commissionRate,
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
      due_date: dueDate || undefined,
      batch_code: batchCode || undefined,
      billing_day: billingDay || undefined,
      language: msgLang,
      penalty_amount: penaltyAmount || undefined,
      deduction_amount: deductionAmount || undefined,
      net_amount: netAmount || undefined,
      gps_link: gpsLink || undefined,
      driver_info: driverInfo || undefined,
      material_summary: materialSummary || undefined,
      piece_count: pieceCount || undefined,
      rate_per_unit: ratePerUnit || undefined,
      partner_code: partnerCode || undefined,
      commission_rate: commissionRate || undefined,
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
      send_push: alsoSendPush,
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
    dueDate,
    batchCode,
    billingDay,
    msgLang,
    penaltyAmount,
    deductionAmount,
    netAmount,
    gpsLink,
    driverInfo,
    materialSummary,
    pieceCount,
    ratePerUnit,
    partnerCode,
    commissionRate,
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
    alsoSendPush,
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

  const isValidEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipientEmail.trim());
  const smtpEnabled = Boolean(emailStatus?.enabled);
  const autoEmailSubject = useMemo(() => {
    const refPart = refNo.trim() ? ` — ${refNo.trim()}` : "";
    const ev = eventType.toUpperCase();
    const rawPlan = (planLabel || "").trim();
    const prettyPlan =
      rawPlan.toLowerCase() === "rent"
        ? "Rent"
        : rawPlan.toLowerCase() === "lease"
          ? "Lease"
          : !rawPlan || ["emi", "sfemi", "advance emi"].includes(rawPlan.toLowerCase())
            ? "SFEMI"
            : `${rawPlan.slice(0, 1).toUpperCase()}${rawPlan.slice(1)}`;
    const labelMap: Record<string, string> = {
      BILL_INVOICE: "Tax Invoice / Bill",
      PAYMENT_RECEIPT: "Payment Receipt",
      CONTRACT_CREATED: `${prettyPlan} Contract`,
      CONTRACT_ACTIVATED: `${prettyPlan} Contract & Schedule`,
      DEPOSIT_SETTLEMENT: `${prettyPlan} Contract Closing & Security Deposit Settlement`,
      DUE_REMINDER: "Payment Due Reminder",
      OUTSTANDING_REMINDER: "Outstanding Balance Reminder",
      RENT_RECURRING_REMINDER: "Monthly Rent Reminder",
      SFEMI_BATCH_ENTRY: "SFEMI Batch Enrollment Confirmation",
      SFEMI_GROUP_PROMOTION: "SFEMI Monthly Promotional Benefit Update",
      SFEMI_GROUP_DUE: "SFEMI Monthly Due Reminder",
      DELIVERY_SCHEDULED: "Delivery Scheduled",
      DELIVERED: "Product Handover Confirmation",
      STAFF_SALARY_PAYMENT: "Salary Payment Receipt",
      STAFF_PAYSLIP: "Monthly Salary Slip",
      VENDOR_PO: "Purchase Order",
      VENDOR_PURCHASE_BILL: "Purchase Bill Update",
    };
    const base = labelMap[ev] || productName.trim() || "Message from Subidha Furniture";
    return `Subidha Furniture: ${base}${refPart}`;
  }, [eventType, planLabel, productName, refNo]);

  const effectiveEmailSubject = isSubjectManuallyEdited ? emailSubject : autoEmailSubject;
  const resolvedSubscriptionId =
    subscriptionId ??
    (sourceModel.toLowerCase() === "subscription" && /^\d+$/.test(sourceId.trim())
      ? Number(sourceId.trim())
      : null);

  const handleSendEmail = async ({ alsoOpenWhatsApp }: { alsoOpenWhatsApp: boolean }) => {
    if (!smtpEnabled) {
      setStatusMessage({
        type: "error",
        text:
          emailStatus?.reason ||
          "Gmail SMTP is not enabled yet. Enable it under Settings → Business Setup → Email SMTP.",
      });
      return;
    }
    if (!isValidEmail) {
      setStatusMessage({
        type: "error",
        text: "Please enter a valid recipient Gmail / email address.",
      });
      return;
    }
    if (!editableBody.trim()) {
      setStatusMessage({ type: "error", text: "Message body cannot be empty." });
      return;
    }
    if (alsoOpenWhatsApp && !isValidPhone) {
      setStatusMessage({
        type: "error",
        text: "Enter a valid 10-digit mobile number for Hybrid send, or switch to Gmail (SMTP) only.",
      });
      return;
    }

    setIsSendingEmail(true);
    setStatusMessage(null);
    setEmailDeliveryState({
      phase: "SENDING",
      recipient: recipientEmail.trim(),
      fromEmail: emailStatus?.from_email || "",
    });
    try {
      const resolvedCustomerId =
        partyCategory === "CUSTOMER" || partyCategory === "DIRECT"
          ? (selectedParty?.customerId ?? selectedParty?.id ?? undefined)
          : undefined;
      const basePayload: SendHybridEmailPayload = {
        email: recipientEmail.trim(),
        subject: effectiveEmailSubject.trim() || undefined,
        text: editableBody,
        event_type: eventType,
        name: recipientName.trim() || undefined,
        phone: phone.trim() || undefined,
        customer: resolvedCustomerId ?? undefined,
        subscription: resolvedSubscriptionId ?? undefined,
        source_model: sourceModel || undefined,
        source_id: sourceId || undefined,
        ref: refNo.trim() || undefined,
        plan_label: planLabel.trim() || undefined,
        product: productName.trim() || undefined,
        pdf_api_path: attachPdfToEmail ? pdfApiPath || undefined : undefined,
        pdf_filename: attachPdfToEmail ? pdfFilename || undefined : undefined,
        attach_pdf: attachPdfToEmail,
        include_schedule: includeScheduleInEmail,
        also_queue_whatsapp: alsoOpenWhatsApp,
        send_push: alsoSendPush,
        language: msgLang,
      };

      let res;
      if (attachedFile) {
        const fd = new FormData();
        Object.entries(basePayload).forEach(([k, v]) => {
          if (v !== undefined && v !== null && v !== "") {
            fd.append(k, String(v));
          }
        });
        fd.append("attachment", attachedFile);
        res = await sendHybridEmail(fd);
      } else {
        res = await sendHybridEmail(basePayload);
      }

      if (alsoOpenWhatsApp) {
        openWhatsAppUrl(res.whatsapp_message?.web_link || webUrl);
      }

      setEmailDeliveryState({
        phase: "SENT",
        recipient: res.recipient_email,
        fromEmail: res.from_email,
        deliveryId: res.delivery_id,
        messageId: res.message_id,
        durationMs: res.duration_ms,
        attachedFiles: res.attached_files,
        scheduleRows: res.schedule_rows,
        webhookEvents: res.webhook_events,
      });
      void getHybridEmailLogs()
        .then((logs) => setRecentEmailLogs(logs.results || []))
        .catch(() => {});

      const fileInfo = res.attached_files.length
        ? ` · Attached: ${res.attached_files.join(", ")}`
        : "";
      const schedInfo = res.schedule_included
        ? ` · Schedule table (${res.schedule_rows} rows)`
        : "";
      setStatusMessage({
        type: "success",
        text: `Gmail accepted & sent to ${res.recipient_email}${fileInfo}${schedInfo}${alsoOpenWhatsApp ? " & WhatsApp Web opened!" : "!"}`,
      });
    } catch (err) {
      const errText = err instanceof Error ? err.message : "Failed to send Gmail via SMTP.";
      setEmailDeliveryState({
        phase: "FAILED",
        recipient: recipientEmail.trim(),
        fromEmail: emailStatus?.from_email || "",
        error: errText,
      });
      void getHybridEmailLogs()
        .then((logs) => setRecentEmailLogs(logs.results || []))
        .catch(() => {});
      setStatusMessage({
        type: "error",
        text: errText,
      });
    } finally {
      setIsSendingEmail(false);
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
              WhatsApp &amp; Gmail Hybrid · Universal Party Hub
              <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                WhatsApp Web Ready
              </span>
              {isLoadingEmailStatus ? (
                <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                  Checking Gmail SMTP…
                </span>
              ) : smtpEnabled ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-blue-500/10 px-2 py-0.5 text-[11px] font-medium text-blue-700 dark:text-blue-300">
                  <Mail className="size-3" />
                  Gmail SMTP Ready{emailStatus?.source === "ENV" ? " (.env)" : ""}
                  {emailStatus?.from_email ? ` (${emailStatus.from_email})` : ""}
                </span>
              ) : (
                <Link
                  href={emailStatus?.settings_path || "/admin/settings/business-setup/email-smtp"}
                  onClick={handleClose}
                  className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:text-amber-300 hover:underline no-underline"
                >
                  <Mail className="size-3" />
                  Gmail SMTP Off · Enable
                </Link>
              )}
            </h2>
            <p className="text-xs text-muted-foreground">
              Registered &amp; walk-in snapshot customers, vendors, partners, and staff — invoices, contracts, EMI/rent schedules &amp; slips via WhatsApp + Gmail SMTP.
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
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 rounded-xl border border-border bg-muted/20 p-3">
              <div>
                <label className="block text-xs font-medium text-foreground mb-1">
                  Mobile Number <span className="text-muted-foreground">(WhatsApp)</span>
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
                <label className="block text-xs font-medium text-foreground mb-1">
                  Gmail / Email ID <span className="text-muted-foreground">(SMTP)</span>
                </label>
                <div className="relative">
                  <Mail className="absolute left-2.5 top-2 size-3.5 text-muted-foreground" />
                  <input
                    type="email"
                    placeholder="customer@gmail.com"
                    value={recipientEmail}
                    onChange={(e) => setRecipientEmail(e.target.value)}
                    className="w-full pl-8 pr-3 py-1.5 text-sm rounded-lg border border-border bg-background focus:ring-1 focus:ring-primary focus:outline-none"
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
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="tel"
                      placeholder="Edit phone"
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      className="w-28 px-2 py-0.5 text-xs rounded border border-border bg-background font-mono"
                    />
                    <input
                      type="email"
                      placeholder="Recipient Gmail ID"
                      aria-label="Recipient Gmail or Email ID"
                      value={recipientEmail}
                      onChange={(e) => setRecipientEmail(e.target.value)}
                      className="w-44 sm:w-52 px-2 py-0.5 text-xs rounded border border-border bg-background"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedParty(null);
                        setRecipientName("");
                        setPhone("");
                        setRecipientEmail("");
                        setSubscriptionId(null);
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

          {/* Template Selection + Language Switcher */}
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
              <label className="block text-xs font-semibold text-foreground uppercase tracking-wider">
                Select Message Template
              </label>
              <div className="inline-flex items-center rounded-lg border border-border bg-muted/40 p-0.5 text-[11px]">
                {([
                  { code: "en", label: "English" },
                  { code: "hi", label: "हिन्दी" },
                  { code: "bn", label: "বাংলা" },
                ] as const).map((lng) => (
                  <button
                    key={lng.code}
                    type="button"
                    onClick={() => {
                      setMsgLang(lng.code);
                      setIsBodyManuallyEdited(false);
                    }}
                    className={cn(
                      "rounded-md px-2 py-0.5 font-semibold transition",
                      msgLang === lng.code
                        ? "bg-[#25D366] text-slate-950 shadow-xs"
                        : "text-muted-foreground hover:text-foreground"
                    )}
                  >
                    {lng.label}
                  </button>
                ))}
              </div>
            </div>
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

                {(eventType === "OVERDUE_NOTICE" ||
                  eventType === "DEPOSIT_SETTLEMENT" ||
                  eventType === "STAFF_WORKSHEET_PAYOUT" ||
                  eventType === "STAFF_JOB_ASSIGNED" ||
                  eventType === "STAFF_DELIVERY_TASK" ||
                  eventType === "STAFF_MATERIAL_SLIP" ||
                  eventType === "PICKUP_SCHEDULED" ||
                  eventType === "PARTNER_WELCOME" ||
                  eventType === "PARTNER_CUSTOMER_OVERDUE" ||
                  eventType === "PARTNER_BENEFIT_ALERT" ||
                  eventType === "LEASE_RENEWAL_REMINDER" ||
                  eventType === "QUOTATION_SHARE" ||
                  eventType === "SFEMI_BATCH_COMPLETED") && (
                  <>
                    {eventType === "OVERDUE_NOTICE" && (
                      <div>
                        <label className="block text-[11px] font-medium text-foreground mb-1">Late Fee / Penalty (₹)</label>
                        <input type="text" value={penaltyAmount} onChange={(e) => setPenaltyAmount(e.target.value)} placeholder="e.g. 150.00" className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-border bg-background" />
                      </div>
                    )}
                    {(eventType === "DEPOSIT_SETTLEMENT" || eventType === "STAFF_WORKSHEET_PAYOUT") && (
                      <>
                        <div>
                          <label className="block text-[11px] font-medium text-foreground mb-1">Deduction / Advance Cut (₹)</label>
                          <input type="text" value={deductionAmount} onChange={(e) => setDeductionAmount(e.target.value)} placeholder="e.g. 500.00" className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-border bg-background" />
                        </div>
                        <div>
                          <label className="block text-[11px] font-medium text-foreground mb-1">Net Paid / Refund (₹)</label>
                          <input type="text" value={netAmount} onChange={(e) => setNetAmount(e.target.value)} placeholder="Auto or override" className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-border bg-background" />
                        </div>
                        {eventType === "DEPOSIT_SETTLEMENT" && (
                          <>
                            <div>
                              <label className="block text-[11px] font-medium text-foreground mb-1">Balance / Shortfall Due (₹)</label>
                              <input type="text" value={balance} onChange={(e) => setBalance(e.target.value)} placeholder="0.00 (QR/UPI/Bank/Cash)" className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-border bg-background" />
                            </div>
                            <div>
                              <label className="block text-[11px] font-medium text-foreground mb-1">Contract Status</label>
                              <input type="text" value={statusLabel} onChange={(e) => setStatusLabel(e.target.value)} placeholder="RETURNED / CLOSED" className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-border bg-background" />
                            </div>
                            <div className="sm:col-span-2">
                              <label className="block text-[11px] font-medium text-foreground mb-1">Deduction Reason / Breakdown</label>
                              <textarea rows={2} value={reasonText} onChange={(e) => setReasonText(e.target.value)} placeholder="e.g. Overstay 3 days ₹300 + repair ₹500" className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-border bg-background" />
                            </div>
                          </>
                        )}
                      </>
                    )}
                    {eventType === "STAFF_JOB_ASSIGNED" && (
                      <>
                        <div>
                          <label className="block text-[11px] font-medium text-foreground mb-1">Pieces / Qty</label>
                          <input type="text" value={pieceCount} onChange={(e) => setPieceCount(e.target.value)} placeholder="e.g. 2" className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-border bg-background" />
                        </div>
                        <div>
                          <label className="block text-[11px] font-medium text-foreground mb-1">Rate per Unit (₹)</label>
                          <input type="text" value={ratePerUnit} onChange={(e) => setRatePerUnit(e.target.value)} placeholder="e.g. 600" className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-border bg-background" />
                        </div>
                      </>
                    )}
                    {eventType === "STAFF_DELIVERY_TASK" && (
                      <div>
                        <label className="block text-[11px] font-medium text-foreground mb-1">Customer GPS / Map Link</label>
                        <input type="text" value={gpsLink} onChange={(e) => setGpsLink(e.target.value)} placeholder="https://maps.google.com/..." className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-border bg-background" />
                      </div>
                    )}
                    {eventType === "PICKUP_SCHEDULED" && (
                      <div>
                        <label className="block text-[11px] font-medium text-foreground mb-1">Driver / Pickup Time</label>
                        <input type="text" value={driverInfo} onChange={(e) => setDriverInfo(e.target.value)} placeholder="e.g. Ramu 98765... · 11 AM" className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-border bg-background" />
                      </div>
                    )}
                    {eventType === "STAFF_MATERIAL_SLIP" && (
                      <div className="sm:col-span-2">
                        <label className="block text-[11px] font-medium text-foreground mb-1">Materials Issued / Returned</label>
                        <input type="text" value={materialSummary} onChange={(e) => setMaterialSummary(e.target.value)} placeholder="e.g. Polish 1.5 Ltr, Fevicol 2 Kg, Nails 500 g" className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-border bg-background" />
                      </div>
                    )}
                    {eventType === "PARTNER_WELCOME" && (
                      <>
                        <div>
                          <label className="block text-[11px] font-medium text-foreground mb-1">Partner Code</label>
                          <input type="text" value={partnerCode} onChange={(e) => setPartnerCode(e.target.value)} placeholder="e.g. PRT-101" className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-border bg-background" />
                        </div>
                        <div>
                          <label className="block text-[11px] font-medium text-foreground mb-1">Commission Rate (%)</label>
                          <input type="text" value={commissionRate} onChange={(e) => setCommissionRate(e.target.value)} placeholder="e.g. 5" className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-border bg-background" />
                        </div>
                      </>
                    )}
                    {(eventType === "OVERDUE_NOTICE" ||
                      eventType === "LEASE_RENEWAL_REMINDER" ||
                      eventType === "QUOTATION_SHARE" ||
                      eventType === "STAFF_JOB_ASSIGNED" ||
                      eventType === "PARTNER_CUSTOMER_OVERDUE") && (
                      <div>
                        <label className="block text-[11px] font-medium text-foreground mb-1">Due / Target Date</label>
                        <input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-border bg-background" />
                      </div>
                    )}
                    {(eventType === "PARTNER_CUSTOMER_OVERDUE" || eventType === "PARTNER_BENEFIT_ALERT" || eventType === "STAFF_DELIVERY_TASK") && (
                      <div>
                        <label className="block text-[11px] font-medium text-foreground mb-1">Customer Name</label>
                        <input type="text" value={referredCustomerName} onChange={(e) => setReferredCustomerName(e.target.value)} placeholder="Customer Name" className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-border bg-background" />
                      </div>
                    )}
                    {(eventType === "PARTNER_BENEFIT_ALERT" || eventType === "SFEMI_BATCH_COMPLETED") && (
                      <>
                        <div>
                          <label className="block text-[11px] font-medium text-foreground mb-1">Batch Code</label>
                          <input type="text" value={batchCode} onChange={(e) => setBatchCode(e.target.value)} placeholder="e.g. JAN2027" className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-border bg-background" />
                        </div>
                        <div>
                          <label className="block text-[11px] font-medium text-foreground mb-1">SFEMI ID</label>
                          <input type="text" value={sfemiId} onChange={(e) => setSfemiId(e.target.value)} placeholder="e.g. 42" className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-border bg-background" />
                        </div>
                      </>
                    )}
                  </>
                )}

                {(eventType === "DUE_REMINDER" ||
                  eventType === "OUTSTANDING_REMINDER" ||
                  eventType === "RENT_RECURRING_REMINDER" ||
                  eventType === "SFEMI_BATCH_ENTRY" ||
                  eventType === "SFEMI_GROUP_PROMOTION" ||
                  eventType === "SFEMI_GROUP_DUE" ||
                  eventType === "DRAW_WINNER" ||
                  eventType === "CONTRACT_CREATED" ||
                  eventType === "CONTRACT_ACTIVATED") && (
                  <>
                    {eventType !== "SFEMI_GROUP_PROMOTION" && (
                      <div>
                        <label className="block text-[11px] font-medium text-foreground mb-1">Due Date / Next Billing Date</label>
                        <input
                          type="date"
                          value={dueDate}
                          onChange={(e) => setDueDate(e.target.value)}
                          className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-border bg-background"
                        />
                      </div>
                    )}
                    {eventType === "RENT_RECURRING_REMINDER" && (
                      <div>
                        <label className="block text-[11px] font-medium text-foreground mb-1">Monthly Billing Day (1–28)</label>
                        <input
                          type="text"
                          value={billingDay}
                          onChange={(e) => setBillingDay(e.target.value)}
                          placeholder="e.g. 5 (every month on 5th)"
                          className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-border bg-background"
                        />
                      </div>
                    )}
                    {(eventType === "SFEMI_BATCH_ENTRY" ||
                      eventType === "SFEMI_GROUP_PROMOTION" ||
                      eventType === "SFEMI_GROUP_DUE" ||
                      eventType === "DRAW_WINNER" ||
                      eventType === "DUE_REMINDER" ||
                      eventType === "CONTRACT_CREATED" ||
                      eventType === "CONTRACT_ACTIVATED") && (
                      <div>
                        <label className="block text-[11px] font-medium text-foreground mb-1">Batch Code</label>
                        <input
                          type="text"
                          value={batchCode}
                          onChange={(e) => setBatchCode(e.target.value)}
                          placeholder="e.g. JAN2027"
                          className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-border bg-background"
                        />
                      </div>
                    )}
                    {(eventType === "SFEMI_GROUP_PROMOTION" || eventType === "SFEMI_GROUP_DUE" || eventType === "DRAW_WINNER") && (
                      <div>
                        <label className="block text-[11px] font-medium text-foreground mb-1">Month / Cycle</label>
                        <input
                          type="text"
                          value={benefitMonth}
                          onChange={(e) => setBenefitMonth(e.target.value)}
                          placeholder="e.g. Dec 2026 / Month 4"
                          className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-border bg-background"
                        />
                      </div>
                    )}
                    {(eventType === "SFEMI_GROUP_PROMOTION" || eventType === "SFEMI_BATCH_ENTRY" || eventType === "DRAW_WINNER") && (
                      <div>
                        <label className="block text-[11px] font-medium text-foreground mb-1">SFEMI ID</label>
                        <input
                          type="text"
                          value={sfemiId}
                          onChange={(e) => setSfemiId(e.target.value)}
                          placeholder="e.g. 42"
                          className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-border bg-background"
                        />
                      </div>
                    )}
                    {eventType === "SFEMI_GROUP_PROMOTION" && (
                      <div>
                        <label className="block text-[11px] font-medium text-foreground mb-1">Member Name (Optional)</label>
                        <input
                          type="text"
                          value={referredCustomerName}
                          onChange={(e) => setReferredCustomerName(e.target.value)}
                          placeholder="Shown beside SFEMI ID"
                          className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-border bg-background"
                        />
                      </div>
                    )}
                    {(eventType === "RENT_RECURRING_REMINDER" || eventType === "SFEMI_BATCH_ENTRY") && (
                      <div>
                        <label className="block text-[11px] font-medium text-foreground mb-1">Product / Item</label>
                        <input
                          type="text"
                          value={productName}
                          onChange={(e) => setProductName(e.target.value)}
                          placeholder="e.g. Teak Bed / Sofa"
                          className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-border bg-background"
                        />
                      </div>
                    )}
                  </>
                )}

                {(eventType === "CUSTOMER_WELCOME" ||
                  eventType === "STAFF_JOINING_WELCOME" ||
                  eventType === "PARTNER_WELCOME") && (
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
            {/* Hybrid Channel Selector */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                <span>Delivery Channel</span>
                {channel !== "whatsapp" && !smtpEnabled && (
                  <Link
                    href={emailStatus?.settings_path || "/admin/settings/business-setup/email-smtp"}
                    onClick={handleClose}
                    className="text-amber-700 dark:text-amber-300 hover:underline normal-case"
                  >
                    Configure SMTP →
                  </Link>
                )}
              </div>
              <div className="grid grid-cols-3 gap-1 rounded-lg border border-border bg-muted/40 p-1">
                {(
                  [
                    ["whatsapp", "WhatsApp", MessageCircle],
                    ["email", "Gmail (SMTP)", Mail],
                    ["hybrid", "Hybrid (Both)", Send],
                  ] as const
                ).map(([mode, label, Icon]) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => setChannel(mode)}
                    className={cn(
                      "flex items-center justify-center gap-1 rounded-md px-2 py-1.5 text-[11px] font-semibold transition cursor-pointer",
                      channel === mode
                        ? mode === "email"
                          ? "bg-blue-600 text-white shadow-xs"
                          : mode === "hybrid"
                            ? "bg-primary text-primary-foreground shadow-xs"
                            : "bg-[#25D366] text-slate-950 shadow-xs"
                        : "text-muted-foreground hover:text-foreground hover:bg-background/60"
                    )}
                  >
                    <Icon className="size-3.5 shrink-0" />
                    <span className="truncate">{label}</span>
                  </button>
                ))}
              </div>
            </div>

            {channel !== "whatsapp" && (
              <div className="rounded-xl border border-blue-500/25 bg-blue-500/5 p-2.5 space-y-2">
                <div>
                  <label className="block text-[11px] font-semibold text-foreground mb-1">
                    Recipient Gmail / Email ID <span className="text-destructive">*</span>
                  </label>
                  <div className="relative">
                    <Mail className="absolute left-2.5 top-2 size-3.5 text-muted-foreground" />
                    <input
                      type="email"
                      value={recipientEmail}
                      onChange={(e) => setRecipientEmail(e.target.value)}
                      placeholder="Enter recipient Gmail ID (e.g. name@gmail.com)"
                      className="w-full pl-8 pr-3 py-1.5 text-xs rounded-lg border border-border bg-background focus:ring-1 focus:ring-primary focus:outline-none"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-foreground mb-1">
                    Email Subject
                  </label>
                  <input
                    type="text"
                    value={effectiveEmailSubject}
                    onChange={(e) => {
                      setIsSubjectManuallyEdited(true);
                      setEmailSubject(e.target.value);
                    }}
                    placeholder={autoEmailSubject}
                    className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-border bg-background focus:ring-1 focus:ring-primary focus:outline-none"
                  />
                </div>
                <div className="flex flex-col gap-1.5 pt-0.5 text-[11px]">
                  <label className="flex items-center gap-2 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={attachPdfToEmail}
                      onChange={(e) => setAttachPdfToEmail(e.target.checked)}
                      className="size-3.5 accent-blue-600 rounded cursor-pointer"
                    />
                    <span className="font-medium text-foreground">Attach PDF Document</span>
                    <span className="ml-auto text-[10px] text-muted-foreground truncate max-w-[140px]">
                      {attachedFile?.name ||
                        pdfFilename ||
                        (resolvedSubscriptionId ? "Auto Contract PDF" : "None selected")}
                    </span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={includeScheduleInEmail}
                      onChange={(e) => setIncludeScheduleInEmail(e.target.checked)}
                      className="size-3.5 accent-blue-600 rounded cursor-pointer"
                    />
                    <span className="font-medium text-foreground">Include EMI / Rent Schedule</span>
                    <span className="ml-auto text-[10px] text-muted-foreground">
                      {resolvedSubscriptionId ? `Contract #${resolvedSubscriptionId}` : "Auto if linked"}
                    </span>
                  </label>
                </div>
              </div>
            )}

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
                  <span>
                    {channel === "email"
                      ? "Gmail SMTP · Ready"
                      : channel === "hybrid"
                        ? "Hybrid · Gmail + WhatsApp"
                        : "WhatsApp Web · Ready"}
                  </span>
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
            <label className="flex items-center gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-foreground cursor-pointer select-none hover:bg-muted/70 transition">
              <input
                type="checkbox"
                checked={alsoSendPush}
                onChange={(e) => setAlsoSendPush(e.target.checked)}
                className="size-4 accent-primary rounded cursor-pointer"
              />
              <Bell className="size-3.5 shrink-0 text-primary" />
              <span className="font-semibold">Also send App Push</span>
              <span className="ml-auto text-[11px] text-muted-foreground">Free lock-screen alert</span>
            </label>

            {channel === "email" && (
              <button
                type="button"
                onClick={() => void handleSendEmail({ alsoOpenWhatsApp: false })}
                disabled={!smtpEnabled || !isValidEmail || !editableBody.trim() || isSendingEmail}
                className="w-full flex items-center justify-center gap-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold py-2.5 px-4 shadow-lg shadow-blue-600/20 transition disabled:opacity-50 cursor-pointer"
              >
                <Mail className="size-4" />
                <span>
                  {isSendingEmail
                    ? "Sending via Gmail SMTP…"
                    : !smtpEnabled
                      ? "Enable Gmail SMTP in Settings"
                      : "Send via Gmail (SMTP)"}
                </span>
              </button>
            )}

            {channel === "hybrid" && (
              <button
                type="button"
                onClick={() => void handleSendEmail({ alsoOpenWhatsApp: true })}
                disabled={
                  !smtpEnabled ||
                  !isValidEmail ||
                  !isValidPhone ||
                  !editableBody.trim() ||
                  isSendingEmail
                }
                className="w-full flex items-center justify-center gap-2 rounded-xl bg-primary hover:bg-primary/90 text-primary-foreground font-bold py-2.5 px-4 shadow-lg transition disabled:opacity-50 cursor-pointer"
              >
                <Send className="size-4" />
                <span>
                  {isSendingEmail
                    ? "Sending Gmail + Opening WhatsApp…"
                    : !smtpEnabled
                      ? "Enable Gmail SMTP for Hybrid Send"
                      : "Send Gmail + Open WhatsApp Web"}
                </span>
              </button>
            )}

            {emailDeliveryState.phase !== "IDLE" && (
              <div
                className={cn(
                  "rounded-lg border p-2.5 text-[11px] space-y-1.5",
                  emailDeliveryState.phase === "SENT"
                    ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-900 dark:text-emerald-200"
                    : emailDeliveryState.phase === "FAILED"
                      ? "border-destructive/40 bg-destructive/10 text-destructive"
                      : "border-blue-500/40 bg-blue-500/10 text-blue-900 dark:text-blue-200"
                )}
              >
                <div className="flex flex-wrap items-center gap-2 font-semibold">
                  <span className="inline-flex items-center gap-1">
                    <CheckCircle2 className="size-3.5" />
                    1. Sending: {emailDeliveryState.phase === "SENDING" ? "In progress…" : "Logged"}
                  </span>
                  <span className="opacity-50">→</span>
                  <span className="inline-flex items-center gap-1">
                    {emailDeliveryState.phase === "SENT" ? (
                      <>
                        <Check className="size-3.5" />
                        2. Sent (Gmail SMTP Accepted)
                      </>
                    ) : emailDeliveryState.phase === "FAILED" ? (
                      <>
                        <AlertCircle className="size-3.5" />
                        2. Failed
                      </>
                    ) : (
                      <>
                        <Clock className="size-3.5" />
                        2. Waiting for Gmail SMTP…
                      </>
                    )}
                  </span>
                </div>
                <div className="text-[10px] opacity-90 font-mono break-all">
                  {emailDeliveryState.fromEmail ? `${emailDeliveryState.fromEmail} → ` : "To: "}
                  {emailDeliveryState.recipient}
                  {emailDeliveryState.durationMs != null ? ` · ${emailDeliveryState.durationMs}ms` : ""}
                </div>
                {emailDeliveryState.deliveryId ? (
                  <div className="text-[10px] opacity-85 font-mono break-all">
                    Ref: {emailDeliveryState.deliveryId}
                    {emailDeliveryState.messageId ? ` · ${emailDeliveryState.messageId}` : ""}
                  </div>
                ) : null}
                {emailDeliveryState.phase === "SENT" && (emailDeliveryState.attachedFiles?.length || emailDeliveryState.scheduleRows) ? (
                  <div className="text-[10px] opacity-90">
                    {emailDeliveryState.attachedFiles?.length
                      ? `PDF: ${emailDeliveryState.attachedFiles.join(", ")}`
                      : ""}
                    {emailDeliveryState.attachedFiles?.length && emailDeliveryState.scheduleRows ? " · " : ""}
                    {emailDeliveryState.scheduleRows ? `Schedule: ${emailDeliveryState.scheduleRows} rows` : ""}
                  </div>
                ) : null}
                {emailDeliveryState.webhookEvents?.sending?.configured ||
                emailDeliveryState.webhookEvents?.sent?.configured ? (
                  <div className="text-[10px] opacity-85">
                    Webhooks:{" "}
                    {emailDeliveryState.webhookEvents?.sending?.delivered ? "sending ✓" : "sending ✕"} ·{" "}
                    {emailDeliveryState.webhookEvents?.sent?.delivered ? "sent ✓" : "sent ✕"}
                  </div>
                ) : null}
                {emailDeliveryState.error ? (
                  <div className="text-[10px] font-medium">{emailDeliveryState.error}</div>
                ) : null}
              </div>
            )}

            {channel !== "whatsapp" && recentEmailLogs.length > 0 && (
              <div className="rounded-lg border border-border bg-card/70 text-[11px]">
                <button
                  type="button"
                  onClick={() => setShowEmailLogs((v) => !v)}
                  className="w-full flex items-center justify-between px-2.5 py-1.5 font-semibold text-muted-foreground hover:text-foreground cursor-pointer"
                >
                  <span>Gmail Delivery Log ({recentEmailLogs.length})</span>
                  <span>{showEmailLogs ? "Hide" : "Show"}</span>
                </button>
                {showEmailLogs && (
                  <div className="max-h-32 overflow-y-auto divide-y divide-border border-t border-border">
                    {recentEmailLogs.slice(0, 8).map((log) => (
                      <div key={log.id} className="px-2.5 py-1.5 flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="truncate font-mono text-[10px] text-foreground">
                            {log.recipient_email}
                          </div>
                          <div className="truncate text-[9px] text-muted-foreground">
                            {log.ref || log.delivery_id}
                            {log.duration_ms != null ? ` · ${log.duration_ms}ms` : ""}
                          </div>
                        </div>
                        <span
                          className={cn(
                            "shrink-0 rounded px-1.5 py-0.5 text-[9px] font-semibold",
                            log.status === "SENT"
                              ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                              : log.status === "FAILED"
                                ? "bg-destructive/15 text-destructive"
                                : "bg-blue-500/15 text-blue-700 dark:text-blue-300"
                          )}
                        >
                          {log.status}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {channel !== "email" &&
              ((isValidPhone || eventType === "SFEMI_GROUP_PROMOTION" || eventType === "SFEMI_GROUP_DUE") && editableBody.trim() ? (
                <a
                  href={webUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={isValidPhone ? handleOpenWhatsAppWebClick : undefined}
                  className="w-full flex items-center justify-center gap-2 rounded-xl bg-[#25D366] hover:bg-[#22c35e] text-slate-950 font-bold py-2.5 px-4 shadow-lg shadow-[#25D366]/20 transition cursor-pointer no-underline"
                >
                  <ExternalLink className="size-4" />
                  <span>Open in WhatsApp Web</span>
                  <span className="text-[10px] bg-slate-950/15 text-slate-950 rounded px-1.5 py-0.5 ml-1">
                    {isValidPhone ? "Direct Chat" : "Pick Group"}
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
              ))}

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

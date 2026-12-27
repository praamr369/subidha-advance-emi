"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowLeftRight,
  BellRing,
  Building2,
  CheckCircle2,
  FileText,
  Package,
  Plus,
  Printer,
  QrCode,
  RefreshCw,
  Search,
  Trash2,
  Wallet,
} from "lucide-react";

import { openDynamicUpiQrModal } from "@/components/payments/dynamic-upi-qr-events";

import ERPEmptyState from "@/components/erp/ERPEmptyState";
import ERPErrorState from "@/components/erp/ERPErrorState";
import ERPLoadingState from "@/components/erp/ERPLoadingState";
import ERPPageShell from "@/components/erp/ERPPageShell";
import ERPSectionShell from "@/components/erp/ERPSectionShell";
import ERPStatusBadge from "@/components/erp/ERPStatusBadge";
import DrawerShell from "@/components/ui/DrawerShell";
import { ROUTES } from "@/lib/routes";
import { buildAdminB2bSalePrintRoute, buildAdminB2bSaleRoute } from "@/lib/route-builders";
import { formatRupee } from "@/lib/utils/currency";
import { listFinanceAccounts, type FinanceAccount } from "@/services/accounting";
import {
  createB2bVendorSale,
  getB2bVendorSalesSummary,
  listB2bVendorSales,
  postB2bVendorSale,
  quickB2bStockIn,
  recordB2bVendorPayment,
  type B2BPartyMode,
  type B2BPaymentKind,
  type B2BTaxCalculationMode,
  type B2BTaxMode,
  type B2BTransactionKind,
  type B2BVendorSale,
  type B2BVendorSaleSummary,
} from "@/services/b2b-sales";
import { getComplianceTaxProfile } from "@/services/compliance";
import { searchAdminBillingProducts, type BillingProductSearchRow } from "@/services/direct-sale-workspace";
import { listStockLocations, type StockLocation } from "@/services/inventory";
import { requestSelectionStockRefill } from "@/services/inventory-ops";
import { getAdminVendorOutstanding, type VendorOutstanding } from "@/services/vendor-ops";
import { listVendors, type Vendor } from "@/services/vendors";
import ProductAttributeBadges, { ProductThumbnail } from "@/components/ui/ProductAttributeBadges";

type DraftLine = {
  id: string;
  product_id: number | null;
  product_name: string;
  product_code: string;
  thumbnail_url?: string | null;
  attributes?: Record<string, unknown>;
  item_type: string;
  available_stock: string;
  reorder_level_qty?: string;
  is_low_stock?: boolean;
  recommended_refill_qty?: string;
  cost_price: string;
  cost_source: string;
  retail_price: string;
  wholesale_price: string | null;
  unit_price: string;
  quantity: string;
  discount_amount: string;
  gst_rate: string;
  hsn_sac_code: string;
  using_wholesale_rate: boolean;
};

function newDraftLine(): DraftLine {
  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    product_id: null,
    product_name: "",
    product_code: "",
    thumbnail_url: null,
    attributes: undefined,
    item_type: "",
    available_stock: "0",
    cost_price: "0.00",
    cost_source: "",
    retail_price: "0.00",
    wholesale_price: null,
    unit_price: "0.00",
    quantity: "1",
    discount_amount: "0.00",
    gst_rate: "18.00",
    hsn_sac_code: "",
    using_wholesale_rate: false,
  };
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function errorMessage(err: unknown, fallback: string): string {
  if (err && typeof err === "object") {
    const anyErr = err as { detail?: string; message?: string; data?: { detail?: string } };
    return anyErr.data?.detail || anyErr.detail || anyErr.message || fallback;
  }
  return fallback;
}

export default function AdminB2bVendorSalesPage() {
  const searchParams = useSearchParams();
  const initialVendorParam = searchParams.get("vendor");

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [sales, setSales] = useState<B2BVendorSale[]>([]);
  const [summary, setSummary] = useState<B2BVendorSaleSummary | null>(null);
  const [vendors, setVendors] = useState<Vendor[]>([]);
  const [stockLocations, setStockLocations] = useState<StockLocation[]>([]);
  const [financeAccounts, setFinanceAccounts] = useState<FinanceAccount[]>([]);
  const [sellerStateCode, setSellerStateCode] = useState<string>("");
  const [isGstRegistered, setIsGstRegistered] = useState<boolean>(false);

  // Register filters
  const [filterSearch, setFilterSearch] = useState("");
  const [filterStatus, setFilterStatus] = useState<string>("");
  const [filterTaxMode, setFilterTaxMode] = useState<string>("");
  const [filterKind, setFilterKind] = useState<string>("");
  const [filterBuyerType, setFilterBuyerType] = useState<string>("");
  const [filterVendorId, setFilterVendorId] = useState<string>(initialVendorParam || "");

  // Create form state
  const [showCreateForm, setShowCreateForm] = useState(Boolean(initialVendorParam));
  const [partyMode, setPartyMode] = useState<B2BPartyMode>("EXISTING");
  const [vendorSearch, setVendorSearch] = useState("");
  const [selectedVendorId, setSelectedVendorId] = useState<number | "">(
    initialVendorParam && Number(initialVendorParam) > 0 ? Number(initialVendorParam) : ""
  );
  // New Vendor or Walk-in Unregistered B2B buyer fields
  const [buyerName, setBuyerName] = useState("");
  const [buyerPhone, setBuyerPhone] = useState("");
  const [buyerEmail, setBuyerEmail] = useState("");
  const [buyerGstin, setBuyerGstin] = useState("");
  const [buyerStateCode, setBuyerStateCode] = useState("");
  const [buyerAddress, setBuyerAddress] = useState("");
  const [saveWalkinAsVendor, setSaveWalkinAsVendor] = useState(false);

  const [vendorOutstanding, setVendorOutstanding] = useState<VendorOutstanding | null>(null);
  const [saleDate, setSaleDate] = useState(todayIso());
  const [dueDate, setDueDate] = useState("");
  const [transactionKind, setTransactionKind] = useState<B2BTransactionKind>("WHOLESALE_SALE");
  const [taxMode, setTaxMode] = useState<B2BTaxMode>("NON_GST");
  const [taxCalcMode, setTaxCalcMode] = useState<B2BTaxCalculationMode>("NON_GST");
  const [stockLocationId, setStockLocationId] = useState<string>("");
  const [referenceNo, setReferenceNo] = useState("");
  const [notes, setNotes] = useState("");
  const [allowNegativeStock, setAllowNegativeStock] = useState(false);

  // Initial payment on post
  const [collectNow, setCollectNow] = useState(false);
  const [initPayKind, setInitPayKind] = useState<B2BPaymentKind>("RECEIPT");
  const [initPayAmount, setInitPayAmount] = useState("");
  const [initFinanceAccountId, setInitFinanceAccountId] = useState<string>("");
  const [initPayMethod, setInitPayMethod] = useState("CASH");
  const [initPayRef, setInitPayRef] = useState("");

  // Line items + product picker
  const [lines, setLines] = useState<DraftLine[]>([newDraftLine()]);
  const [productQuery, setProductQuery] = useState("");
  const [productTypeFilter, setProductTypeFilter] = useState<"ALL" | "FINISHED_GOOD" | "RAW_MATERIAL" | "ACCESSORY">("ALL");
  const [productResults, setProductResults] = useState<BillingProductSearchRow[]>([]);
  const [searchingProducts, setSearchingProducts] = useState(false);
  const [activeLineIdx, setActiveLineIdx] = useState<number>(0);
  const [submitting, setSubmitting] = useState(false);

  // Quick Collect / Offset drawer
  const [collectSale, setCollectSale] = useState<B2BVendorSale | null>(null);
  const [drawerPayKind, setDrawerPayKind] = useState<B2BPaymentKind>("RECEIPT");
  const [drawerPayDate, setDrawerPayDate] = useState(todayIso());
  const [drawerPayAmount, setDrawerPayAmount] = useState("");
  const [drawerFinanceAccountId, setDrawerFinanceAccountId] = useState("");
  const [drawerPayMethod, setDrawerPayMethod] = useState("CASH");
  const [drawerPayRef, setDrawerPayRef] = useState("");
  const [drawerPayNotes, setDrawerPayNotes] = useState("");
  const [drawerSubmitting, setDrawerSubmitting] = useState(false);
  const [drawerError, setDrawerError] = useState<string | null>(null);

  // Quick Stock-In drawer
  const [stockInProduct, setStockInProduct] = useState<BillingProductSearchRow | null>(null);
  const [stockInQty, setStockInQty] = useState("10");
  const [stockInCost, setStockInCost] = useState("");
  const [stockInLocId, setStockInLocId] = useState("");
  const [stockInNotes, setStockInNotes] = useState("");
  const [stockInBusy, setStockInBusy] = useState(false);
  const [stockInError, setStockInError] = useState<string | null>(null);
  const [productRefreshTick, setProductRefreshTick] = useState(0);
  const [refillBusyProductId, setRefillBusyProductId] = useState<number | null>(null);
  const [refillNoticeByProductId, setRefillNoticeByProductId] = useState<Record<number, string>>({});

  async function handleRequestB2bRefill(
    productId: number,
    productName: string,
    qtyHint?: string | number
  ) {
    setRefillBusyProductId(productId);
    try {
      const res = await requestSelectionStockRefill({
        product_id: productId,
        channel: "B2B_SALE",
        requested_quantity: qtyHint || "1.000",
        note: `B2B wholesale refill request for ${productName}.`,
      });
      setRefillNoticeByProductId((prev) => ({
        ...prev,
        [productId]: res.message || `Refill request sent for ${productName}.`,
      }));
      setNotice(res.message || `Refill request sent to Admin Stock Queue for ${productName}.`);
    } catch (err) {
      setError(errorMessage(err, "Failed to request B2B stock refill."));
    } finally {
      setRefillBusyProductId(null);
    }
  }

  const loadWorkspace = useCallback(async () => {
    setLoading(true);
    try {
      const [salesRes, sumRes, vendorsRes, locsRes, faRes, taxRes] = await Promise.all([
        listB2bVendorSales({
          vendor: filterVendorId || undefined,
          buyer_type: filterBuyerType || undefined,
          status: filterStatus || undefined,
          tax_mode: filterTaxMode || undefined,
          transaction_kind: filterKind || undefined,
          search: filterSearch.trim() || undefined,
          page_size: 100,
        }),
        getB2bVendorSalesSummary(),
        listVendors({ page_size: 200 }),
        listStockLocations({ page_size: 100 }),
        listFinanceAccounts({ is_active: "true", page_size: 100 }),
        getComplianceTaxProfile().catch(() => null),
      ]);
      const salesList = Array.isArray(salesRes) ? salesRes : (salesRes.results ?? []);
      const vendorList = Array.isArray(vendorsRes) ? vendorsRes : (vendorsRes.results ?? []);
      const locList = Array.isArray(locsRes) ? locsRes : (locsRes.results ?? []);
      const faList = (faRes.results ?? []).filter((fa) => fa.is_real_settlement_account !== false);
      setSales(salesList);
      setSummary(sumRes);
      setVendors(vendorList);
      setStockLocations(locList);
      setFinanceAccounts(faList);
      if (!initFinanceAccountId && faList.length > 0) {
        setInitFinanceAccountId(String(faList[0].id));
      }
      if (!drawerFinanceAccountId && faList.length > 0) {
        setDrawerFinanceAccountId(String(faList[0].id));
      }
      if (taxRes?.active) {
        const reg = taxRes.active.mode === "GST_REGULAR" || taxRes.active.mode === "GST_COMPOSITION";
        setIsGstRegistered(reg);
        setSellerStateCode((taxRes.active.state_code || "").trim().toUpperCase());
      }
      setError(null);
    } catch (err) {
      setError(errorMessage(err, "Failed to load B2B vendor sales workspace."));
    } finally {
      setLoading(false);
    }
  }, [filterVendorId, filterBuyerType, filterStatus, filterTaxMode, filterKind, filterSearch, initFinanceAccountId, drawerFinanceAccountId]);

  useEffect(() => {
    void loadWorkspace();
  }, [loadWorkspace]);

  useEffect(() => {
    if (partyMode !== "EXISTING" || !selectedVendorId) {
      setVendorOutstanding(null);
      return;
    }
    let mounted = true;
    getAdminVendorOutstanding(Number(selectedVendorId))
      .then((res) => {
        if (mounted) setVendorOutstanding(res);
      })
      .catch(() => {
        if (mounted) setVendorOutstanding(null);
      });
    return () => {
      mounted = false;
    };
  }, [partyMode, selectedVendorId]);

  // Search products for B2B (includes Finished Goods, Raw Materials, Accessories — NOT gated by direct_sale_enabled!)
  useEffect(() => {
    const timer = setTimeout(async () => {
      setSearchingProducts(true);
      try {
        const res = await searchAdminBillingProducts({
          q: productQuery.trim() || undefined,
          include_inventory: true,
          stock_location_id: stockLocationId ? Number(stockLocationId) : null,
          page_size: 40,
        });
        const items = (res.results ?? []).filter((row) =>
          productTypeFilter === "ALL" ? true : row.stock_item_type === productTypeFilter
        );
        setProductResults(items);
      } catch {
        setProductResults([]);
      } finally {
        setSearchingProducts(false);
      }
    }, 220);
    return () => clearTimeout(timer);
  }, [productQuery, productTypeFilter, stockLocationId, productRefreshTick]);

  const selectedVendor = useMemo(
    () => vendors.find((v) => v.id === Number(selectedVendorId)) ?? null,
    [vendors, selectedVendorId]
  );

  const filteredVendors = useMemo(() => {
    const q = vendorSearch.trim().toLowerCase();
    if (!q) return vendors;
    return vendors.filter(
      (v) =>
        v.name.toLowerCase().includes(q) ||
        (v.vendor_code || "").toLowerCase().includes(q) ||
        (v.phone || "").toLowerCase().includes(q) ||
        (v.gstin || "").toLowerCase().includes(q)
    );
  }, [vendors, vendorSearch]);

  const isInterState = useMemo(() => {
    if (!sellerStateCode) return false;
    let vState = "";
    if (partyMode === "EXISTING") {
      if (!selectedVendor) return false;
      vState = (
        selectedVendor.state_code ||
        (selectedVendor.gstin && selectedVendor.gstin.length >= 2 ? selectedVendor.gstin.slice(0, 2) : "")
      )
        .trim()
        .toUpperCase();
    } else {
      vState = (
        buyerStateCode ||
        (buyerGstin.trim().length >= 2 ? buyerGstin.trim().slice(0, 2) : "")
      )
        .trim()
        .toUpperCase();
    }
    return Boolean(vState && vState !== sellerStateCode);
  }, [partyMode, selectedVendor, buyerStateCode, buyerGstin, sellerStateCode]);

  const previewTotals = useMemo(() => {
    let subtotal = 0;
    let discount = 0;
    let taxable = 0;
    let cgst = 0;
    let sgst = 0;
    let igst = 0;
    let grand = 0;
    let cogs = 0;
    for (const ln of lines) {
      if (!ln.product_id) continue;
      const qty = Math.max(0, Number(ln.quantity || 0));
      const rate = Math.max(0, Number(ln.unit_price || 0));
      const unitCost = Math.max(0, Number(ln.cost_price || 0));
      const disc = Math.max(0, Number(ln.discount_amount || 0));
      const gross = qty * rate;
      const net = Math.max(0, gross - disc);
      subtotal += gross;
      discount += disc;
      cogs += qty * unitCost;
      if (taxMode === "NON_GST") {
        taxable += net;
        grand += net;
      } else {
        const gstPct = Math.max(0, Number(ln.gst_rate || 0));
        let lineTaxable = net;
        let lineTax = 0;
        if (taxCalcMode === "GST_INCLUSIVE" && gstPct > 0) {
          lineTaxable = net / (1 + gstPct / 100);
          lineTax = net - lineTaxable;
        } else {
          lineTax = (net * gstPct) / 100;
        }
        taxable += lineTaxable;
        if (isInterState) {
          igst += lineTax;
        } else {
          cgst += lineTax / 2;
          sgst += lineTax / 2;
        }
        grand += lineTaxable + lineTax;
      }
    }
    const grossProfit = taxable - cogs;
    const marginPct = taxable > 0 ? (grossProfit / taxable) * 100 : 0;
    return {
      subtotal,
      discount,
      taxable,
      cgst,
      sgst,
      igst,
      tax: cgst + sgst + igst,
      grand,
      cogs,
      grossProfit,
      marginPct,
    };
  }, [lines, taxMode, taxCalcMode, isInterState]);

  function assignProductToLine(idx: number, row: BillingProductSearchRow) {
    const hasWholesale = row.wholesale_price != null && row.wholesale_price !== "" && Number(row.wholesale_price) >= 0;
    const chosenRate = hasWholesale ? String(row.wholesale_price) : String(row.base_price || "0.00");
    const avail =
      row.location_available_qty ??
      row.inventory_status?.location_available_qty ??
      row.inventory_status?.available ??
      row.current_stock_qty ??
      "0";
    setLines((prev) =>
      prev.map((ln, i) =>
        i === idx
          ? {
              ...ln,
              product_id: row.id,
              product_name: row.full_name || row.name,
              product_code: row.product_code || row.sku || "",
              thumbnail_url: row.thumbnail_url || row.image_url || row.image || null,
              attributes: row.attributes ?? row.base_specs,
              item_type: row.stock_item_type || "FINISHED_GOOD",
              available_stock: avail,
              reorder_level_qty: row.inventory_status?.reorder_level_qty || "0.000",
              is_low_stock: Boolean(row.inventory_status?.is_low_stock),
              recommended_refill_qty: row.inventory_status?.recommended_refill_qty || "1.000",
              cost_price: row.cost_price || "0.00",
              cost_source: row.cost_source || "",
              retail_price: row.base_price || "0.00",
              wholesale_price: row.wholesale_price ?? null,
              unit_price: chosenRate,
              gst_rate: row.gst_rate || "18.00",
              hsn_sac_code: row.hsn_sac_code || "",
              using_wholesale_rate: hasWholesale,
            }
          : ln
      )
    );
  }

  function openQuickStockInDrawer(row: BillingProductSearchRow) {
    setStockInProduct(row);
    setStockInQty("10");
    setStockInCost(row.cost_price || row.wholesale_price || "");
    setStockInLocId(stockLocationId || (stockLocations[0]?.id ? String(stockLocations[0].id) : ""));
    setStockInNotes(`Stock replenished for B2B wholesale (${row.product_code || row.sku || row.name})`);
    setStockInError(null);
  }

  async function handleQuickStockInSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!stockInProduct) return;
    if (Number(stockInQty || 0) <= 0) {
      setStockInError("Quantity must be greater than zero.");
      return;
    }
    if (!stockInCost || Number(stockInCost) <= 0) {
      setStockInError("Positive Unit Cost is required to value inventory & COGS.");
      return;
    }
    setStockInBusy(true);
    setStockInError(null);
    try {
      const res = await quickB2bStockIn({
        product_id: stockInProduct.id,
        quantity: stockInQty,
        unit_cost: stockInCost,
        stock_location_id: stockInLocId ? Number(stockInLocId) : null,
        notes: stockInNotes.trim(),
      });
      setLines((prev) =>
        prev.map((ln) =>
          ln.product_id === stockInProduct.id
            ? {
                ...ln,
                available_stock: res.new_available,
                cost_price: Number(ln.cost_price || 0) > 0 ? ln.cost_price : res.unit_cost,
              }
            : ln
        )
      );
      setNotice(
        `Added ${res.added_quantity} stock (${res.adjustment_no} @ ${res.stock_location_name}). Available: ${res.new_available}`
      );
      setStockInProduct(null);
      setProductRefreshTick((t) => t + 1);
    } catch (err) {
      setStockInError(errorMessage(err, "Failed to add stock."));
    } finally {
      setStockInBusy(false);
    }
  }

  async function handleSubmitBill(autoPost: boolean) {
    if (partyMode === "EXISTING" && !selectedVendorId) {
      setError("Please select a Vendor, or switch mode to New Vendor / Walk-in Unregistered.");
      return;
    }
    if ((partyMode === "NEW" || partyMode === "WALK_IN") && !buyerName.trim()) {
      setError("Please enter the Buyer / Business Name.");
      return;
    }
    const validLines = lines.filter((ln) => ln.product_id && Number(ln.quantity) > 0);
    if (validLines.length === 0) {
      setError("Please add at least one product line with quantity > 0.");
      return;
    }
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const created = await createB2bVendorSale({
        party_mode: partyMode,
        vendor_id: partyMode === "EXISTING" ? Number(selectedVendorId) : null,
        walkin_create_vendor_profile: partyMode === "WALK_IN" ? saveWalkinAsVendor : false,
        buyer_name: partyMode === "WALK_IN" ? buyerName.trim() : "",
        buyer_phone: partyMode === "WALK_IN" ? buyerPhone.trim() : "",
        buyer_gstin: partyMode === "WALK_IN" ? buyerGstin.trim().toUpperCase() : "",
        buyer_address: partyMode === "WALK_IN" ? buyerAddress.trim() : "",
        buyer_state_code: partyMode === "WALK_IN" ? buyerStateCode.trim().toUpperCase() : "",
        new_vendor_name: partyMode === "NEW" ? buyerName.trim() : "",
        new_vendor_phone: partyMode === "NEW" ? buyerPhone.trim() : "",
        new_vendor_email: partyMode === "NEW" ? buyerEmail.trim() : "",
        new_vendor_gstin: partyMode === "NEW" ? buyerGstin.trim().toUpperCase() : "",
        new_vendor_address: partyMode === "NEW" ? buyerAddress.trim() : "",
        new_vendor_state_code: partyMode === "NEW" ? buyerStateCode.trim().toUpperCase() : "",
        sale_date: saleDate,
        due_date: dueDate || null,
        stock_location: stockLocationId ? Number(stockLocationId) : null,
        transaction_kind: transactionKind,
        tax_mode: taxMode,
        tax_calculation_mode: taxMode === "NON_GST" ? "NON_GST" : taxCalcMode,
        place_of_supply_state_code: partyMode !== "EXISTING" ? buyerStateCode.trim().toUpperCase() : "",
        reference_no: referenceNo.trim(),
        notes: notes.trim(),
        auto_post: autoPost,
        allow_negative_stock: allowNegativeStock,
        initial_payment:
          autoPost && collectNow && Number(initPayAmount || 0) > 0
            ? {
                amount: initPayAmount,
                payment_date: saleDate,
                payment_kind: partyMode === "WALK_IN" && !saveWalkinAsVendor ? "RECEIPT" : initPayKind,
                finance_account_id:
                  (partyMode === "WALK_IN" && !saveWalkinAsVendor ? "RECEIPT" : initPayKind) === "RECEIPT" &&
                  initFinanceAccountId
                    ? Number(initFinanceAccountId)
                    : null,
                payment_method: initPayKind === "PAYABLE_OFFSET" && partyMode !== "WALK_IN" ? "PAYABLE_OFFSET" : initPayMethod,
                reference_no: initPayRef.trim(),
              }
            : null,
        lines: validLines.map((ln) => ({
          product_id: Number(ln.product_id),
          description: ln.product_name,
          quantity: ln.quantity,
          unit_price: ln.unit_price,
          discount_amount: ln.discount_amount || "0.00",
          gst_rate: taxMode === "GST" ? (ln.gst_rate || "0.00") : null,
          hsn_sac_code: ln.hsn_sac_code,
        })),
      });
      setNotice(
        `B2B Bill ${created.bill_no} (${created.vendor_name_snapshot}) ${
          autoPost ? "posted to stock, COGS, wholesale revenue (B2B-4000) & ledger" : "saved as draft"
        }.`
      );
      setLines([newDraftLine()]);
      setActiveLineIdx(0);
      setReferenceNo("");
      setNotes("");
      setCollectNow(false);
      setInitPayAmount("");
      setInitPayRef("");
      if (partyMode === "NEW" || partyMode === "WALK_IN") {
        setBuyerName("");
        setBuyerPhone("");
        setBuyerEmail("");
        setBuyerGstin("");
        setBuyerStateCode("");
        setBuyerAddress("");
        setSaveWalkinAsVendor(false);
      }
      setProductRefreshTick((t) => t + 1);
      setShowCreateForm(false);
      await loadWorkspace();
    } catch (err) {
      setError(errorMessage(err, "Failed to save B2B bill."));
    } finally {
      setSubmitting(false);
    }
  }

  async function handlePostDraft(sale: B2BVendorSale) {
    setError(null);
    setNotice(null);
    try {
      const res = await postB2bVendorSale(sale.id);
      setNotice(`Posted B2B bill ${res.b2b_sale.bill_no} to inventory, accounting, and vendor ledger.`);
      await loadWorkspace();
    } catch (err) {
      setError(errorMessage(err, "Failed to post B2B bill."));
    }
  }

  function openCollectDrawer(sale: B2BVendorSale) {
    setCollectSale(sale);
    setDrawerPayKind("RECEIPT");
    setDrawerPayDate(todayIso());
    setDrawerPayAmount(sale.balance_total);
    setDrawerPayMethod("CASH");
    setDrawerPayRef("");
    setDrawerPayNotes("");
    setDrawerError(null);
  }

  async function handleDrawerCollect(e: React.FormEvent) {
    e.preventDefault();
    if (!collectSale) return;
    setDrawerSubmitting(true);
    setDrawerError(null);
    try {
      const res = await recordB2bVendorPayment(collectSale.id, {
        payment_date: drawerPayDate,
        amount: drawerPayAmount,
        payment_kind: drawerPayKind,
        finance_account_id:
          drawerPayKind === "RECEIPT" && drawerFinanceAccountId ? Number(drawerFinanceAccountId) : null,
        payment_method: drawerPayKind === "PAYABLE_OFFSET" ? "PAYABLE_OFFSET" : drawerPayMethod,
        reference_no: drawerPayRef.trim(),
        notes: drawerPayNotes.trim(),
      });
      setNotice(`Recorded ${res.payment.receipt_no} (${formatRupee(res.payment.amount)}) for ${collectSale.bill_no}.`);
      setCollectSale(null);
      await loadWorkspace();
    } catch (err) {
      setDrawerError(errorMessage(err, "Failed to record B2B payment / offset."));
    } finally {
      setDrawerSubmitting(false);
    }
  }

  return (
    <ERPPageShell
      eyebrow="B2B Wholesale & Vendor Transfers"
      title="B2B Vendor Sales & Stock Transfers"
      subtitle="Sell or transfer Finished Goods, Raw Materials, and Accessories to Suppliers/Vendors at PIM Wholesale Rates with GST or Non-GST bills and unified Vendor Ledger tracking."
      breadcrumbs={[
        { label: "Admin", href: ROUTES.admin.dashboard },
        { label: "Billing", href: ROUTES.admin.billing },
        { label: "B2B Vendor Sales" },
      ]}
      actions={[
        { href: ROUTES.admin.pimProducts, label: "Configure PIM Wholesale Prices", variant: "secondary" },
        { href: ROUTES.admin.vendorsLedger, label: "Vendor Ledger", variant: "secondary" },
        {
          label: showCreateForm ? "Hide New B2B Bill" : "+ New B2B Sale / Transfer",
          onClick: () => setShowCreateForm((v) => !v),
          variant: "primary",
        },
      ]}
      stats={[
        { label: "B2B Billed (Posted)", value: formatRupee(summary?.total_billed ?? 0), tone: "info" },
        { label: "Collected / Offset", value: formatRupee(summary?.total_received ?? 0), tone: "success" },
        { label: "B2B Receivable Due", value: formatRupee(summary?.total_balance ?? 0), tone: "warning" },
        {
          label: "Gross Profit (COGS Deducted)",
          value: formatRupee(summary?.total_profit ?? 0),
          tone: Number(summary?.total_profit ?? 0) >= 0 ? "success" : "danger",
        },
      ]}
    >
      {summary?.channel_ledger_accounts?.length ? (
        <div className="mb-4 rounded-xl border bg-card px-4 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
            <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Channel-to-Ledger Routing (Wholesale · Direct · SFEMI · Rent · Lease · COGS)
            </div>
            <div className="text-[11px] text-muted-foreground">
              Posted Bills: <strong>{summary?.registered_count ?? 0}</strong> Registered ·{" "}
              <strong>{summary?.walkin_count ?? 0}</strong> Walk-in · GST/Non-GST{" "}
              <strong>
                {summary?.gst_count ?? 0} / {summary?.non_gst_count ?? 0}
              </strong>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {summary.channel_ledger_accounts.map((acc) => (
              <div
                key={acc.channel}
                className={`rounded-lg border px-2.5 py-1.5 text-[11px] flex items-center gap-1.5 ${
                  acc.channel === "WHOLESALE_B2B"
                    ? "border-indigo-300 bg-indigo-50/70 text-indigo-900 dark:border-indigo-700 dark:bg-indigo-950/30 dark:text-indigo-200"
                    : "bg-muted/30 text-foreground"
                }`}
              >
                <span className="font-mono font-bold">{acc.code}</span>
                <span className="text-muted-foreground">·</span>
                <span className="font-medium">{acc.label}</span>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {notice ? (
        <div className="mb-4 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-200 flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{notice}</span>
        </div>
      ) : null}

      {error ? (
        <div className="mb-4">
          <ERPErrorState title="Action needed" description={error} onRetry={() => setError(null)} />
        </div>
      ) : null}

      {/* Create B2B Sale / Transfer Workbench */}
      {showCreateForm ? (
        <ERPSectionShell
          title="New B2B Wholesale Bill / Vendor Transfer"
          description="Completely separate from Direct Sales & Contracts. Uses each item's PIM Wholesale Price by default and posts directly to Inventory, Accounting, and Vendor Ledger."
        >
          <div className="space-y-6">
            {/* Step 1: Vendor + Bill Metadata */}
            <div className="grid gap-4 lg:grid-cols-4">
              <div className="lg:col-span-2 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="block text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    Buyer / Business / Vendor *
                  </label>
                  <div className="inline-flex rounded-lg border bg-muted/40 p-0.5 text-[11px] font-semibold">
                    {(
                      [
                        { id: "EXISTING", label: "Existing Vendor" },
                        { id: "NEW", label: "+ Create Vendor" },
                        { id: "WALK_IN", label: "Walk-in / Unregistered" },
                      ] as const
                    ).map((mode) => (
                      <button
                        key={mode.id}
                        type="button"
                        onClick={() => {
                          setPartyMode(mode.id);
                          if (mode.id === "WALK_IN") setInitPayKind("RECEIPT");
                        }}
                        className={`rounded-md px-2.5 py-1 transition ${
                          partyMode === mode.id
                            ? "bg-primary text-primary-foreground shadow-sm"
                            : "text-muted-foreground hover:text-foreground"
                        }`}
                      >
                        {mode.label}
                      </button>
                    ))}
                  </div>
                </div>

                {partyMode === "EXISTING" ? (
                  <>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={vendorSearch}
                        onChange={(e) => setVendorSearch(e.target.value)}
                        placeholder="Filter vendors by name, code, GSTIN…"
                        className="h-9 w-48 rounded-lg border bg-background px-3 text-xs"
                      />
                      <select
                        value={selectedVendorId}
                        onChange={(e) => setSelectedVendorId(e.target.value ? Number(e.target.value) : "")}
                        className="h-9 flex-1 rounded-lg border bg-background px-3 text-sm font-medium"
                      >
                        <option value="">-- Select Registered Vendor --</option>
                        {filteredVendors.map((v) => (
                          <option key={v.id} value={v.id}>
                            {v.display_name || v.name} ({v.vendor_code}){v.gstin ? ` · GSTIN ${v.gstin}` : ""}
                          </option>
                        ))}
                      </select>
                    </div>
                    {selectedVendor ? (
                      <div className="rounded-lg border bg-muted/30 px-3 py-2 text-xs flex flex-wrap items-center gap-x-4 gap-y-1">
                        <span className="font-semibold flex items-center gap-1">
                          <Building2 className="h-3.5 w-3.5 text-primary" />
                          {selectedVendor.name}
                        </span>
                        {selectedVendor.gstin ? (
                          <span className="font-mono text-emerald-700 dark:text-emerald-300">
                            GSTIN: {selectedVendor.gstin}
                          </span>
                        ) : (
                          <span className="text-amber-700 dark:text-amber-300">Unregistered / No GSTIN</span>
                        )}
                        {vendorOutstanding ? (
                          <>
                            <span>
                              Payable to Vendor:{" "}
                              <strong className="text-foreground">{formatRupee(vendorOutstanding.outstanding)}</strong>
                            </span>
                            <span>
                              B2B Receivable:{" "}
                              <strong className="text-indigo-700 dark:text-indigo-300">
                                {formatRupee(vendorOutstanding.b2b_receivable ?? "0.00")}
                              </strong>
                            </span>
                          </>
                        ) : null}
                      </div>
                    ) : null}
                  </>
                ) : (
                  <div className="rounded-xl border bg-muted/20 p-3 space-y-2.5 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-foreground">
                        {partyMode === "NEW"
                          ? "Create New Registered Vendor & Bill Immediately"
                          : "Direct Walk-in / Unregistered B2B Business Sale"}
                      </span>
                      {partyMode === "WALK_IN" ? (
                        <label className="inline-flex items-center gap-1.5 cursor-pointer text-[11px] font-medium">
                          <input
                            type="checkbox"
                            checked={saveWalkinAsVendor}
                            onChange={(e) => setSaveWalkinAsVendor(e.target.checked)}
                          />
                          <span>Also save as Vendor profile</span>
                        </label>
                      ) : null}
                    </div>
                    <div className="grid gap-2 sm:grid-cols-3">
                      <input
                        type="text"
                        value={buyerName}
                        onChange={(e) => setBuyerName(e.target.value)}
                        placeholder="Business / Buyer Name *"
                        className="h-8 rounded-lg border bg-background px-2.5 sm:col-span-2"
                      />
                      <input
                        type="text"
                        value={buyerPhone}
                        onChange={(e) => setBuyerPhone(e.target.value)}
                        placeholder="Phone / Mobile"
                        className="h-8 rounded-lg border bg-background px-2.5"
                      />
                    </div>
                    <div className="grid gap-2 sm:grid-cols-3">
                      <input
                        type="text"
                        value={buyerGstin}
                        onChange={(e) => setBuyerGstin(e.target.value)}
                        placeholder="GSTIN (leave blank if unregistered)"
                        className="h-8 rounded-lg border bg-background px-2.5 font-mono uppercase"
                      />
                      <input
                        type="text"
                        value={buyerStateCode}
                        onChange={(e) => setBuyerStateCode(e.target.value)}
                        placeholder="State Code (e.g. 19)"
                        className="h-8 rounded-lg border bg-background px-2.5 font-mono uppercase"
                      />
                      {partyMode === "NEW" ? (
                        <input
                          type="email"
                          value={buyerEmail}
                          onChange={(e) => setBuyerEmail(e.target.value)}
                          placeholder="Vendor Email"
                          className="h-8 rounded-lg border bg-background px-2.5"
                        />
                      ) : (
                        <input
                          type="text"
                          value={buyerAddress}
                          onChange={(e) => setBuyerAddress(e.target.value)}
                          placeholder="City / Address"
                          className="h-8 rounded-lg border bg-background px-2.5"
                        />
                      )}
                    </div>
                    {partyMode === "NEW" ? (
                      <input
                        type="text"
                        value={buyerAddress}
                        onChange={(e) => setBuyerAddress(e.target.value)}
                        placeholder="Vendor Full Address"
                        className="h-8 w-full rounded-lg border bg-background px-2.5"
                      />
                    ) : null}
                  </div>
                )}
              </div>

              <div className="space-y-2">
                <label className="block text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Transaction Kind
                </label>
                <select
                  value={transactionKind}
                  onChange={(e) => setTransactionKind(e.target.value as B2BTransactionKind)}
                  className="h-9 w-full rounded-lg border bg-background px-3 text-sm font-medium"
                >
                  <option value="WHOLESALE_SALE">B2B Wholesale Sale</option>
                  <option value="VENDOR_TRANSFER">Vendor Stock Transfer / Issue</option>
                </select>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[11px] text-muted-foreground mb-0.5">Bill Date</label>
                    <input
                      type="date"
                      value={saleDate}
                      onChange={(e) => setSaleDate(e.target.value)}
                      className="h-8 w-full rounded-lg border bg-background px-2 text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-muted-foreground mb-0.5">Due Date</label>
                    <input
                      type="date"
                      value={dueDate}
                      onChange={(e) => setDueDate(e.target.value)}
                      className="h-8 w-full rounded-lg border bg-background px-2 text-xs"
                    />
                  </div>
                </div>
              </div>

              <div className="space-y-2">
                <label className="block text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Billing Tax Mode
                </label>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setTaxMode("NON_GST");
                      setTaxCalcMode("NON_GST");
                    }}
                    className={`flex-1 h-9 rounded-lg border text-xs font-semibold transition ${
                      taxMode === "NON_GST"
                        ? "border-primary bg-primary text-primary-foreground"
                        : "bg-background hover:bg-muted"
                    }`}
                  >
                    Without GST
                  </button>
                  <button
                    type="button"
                    disabled={!isGstRegistered}
                    title={
                      isGstRegistered
                        ? "Issue GST Tax Invoice (CGST+SGST or IGST)"
                        : "Enable GST registration in Compliance settings to issue GST bills"
                    }
                    onClick={() => {
                      setTaxMode("GST");
                      setTaxCalcMode("GST_EXCLUSIVE");
                    }}
                    className={`flex-1 h-9 rounded-lg border text-xs font-semibold transition disabled:opacity-40 ${
                      taxMode === "GST"
                        ? "border-emerald-600 bg-emerald-600 text-white"
                        : "bg-background hover:bg-muted"
                    }`}
                  >
                    With GST
                  </button>
                </div>
                {taxMode === "GST" ? (
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <select
                      value={taxCalcMode}
                      onChange={(e) => setTaxCalcMode(e.target.value as B2BTaxCalculationMode)}
                      className="h-8 flex-1 rounded-lg border bg-background px-2 text-xs"
                    >
                      <option value="GST_EXCLUSIVE">GST Exclusive (+Tax)</option>
                      <option value="GST_INCLUSIVE">GST Inclusive</option>
                    </select>
                    <span className="rounded bg-emerald-50 dark:bg-emerald-950/40 px-2 py-1 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                      {isInterState ? "IGST (Inter-state)" : "CGST + SGST"}
                    </span>
                  </div>
                ) : null}
              </div>
            </div>

            {/* Step 2: Product Search Palette (Finished Goods, Raw Materials, Accessories) */}
            <div className="rounded-xl border bg-muted/20 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h4 className="text-sm font-semibold flex items-center gap-1.5">
                    <Package className="h-4 w-4 text-primary" />
                    Pick Products for Line #{activeLineIdx + 1} (Finished Goods, Raw Materials &amp; Accessories)
                  </h4>
                  <p className="text-xs text-muted-foreground">
                    Select a row below or click any item to auto-fill its <strong>PIM Wholesale Price</strong>.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {(["ALL", "FINISHED_GOOD", "RAW_MATERIAL", "ACCESSORY"] as const).map((tp) => (
                    <button
                      key={tp}
                      type="button"
                      onClick={() => setProductTypeFilter(tp)}
                      className={`px-2.5 py-1 rounded-lg text-xs font-semibold border transition ${
                        productTypeFilter === tp
                          ? "bg-primary text-primary-foreground border-primary"
                          : "bg-background hover:bg-muted"
                      }`}
                    >
                      {tp === "ALL"
                        ? "All Types"
                        : tp === "FINISHED_GOOD"
                        ? "Finished Goods"
                        : tp === "RAW_MATERIAL"
                        ? "Raw Materials"
                        : "Accessories"}
                    </button>
                  ))}
                  <div className="relative">
                    <Search className="h-3.5 w-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
                    <input
                      type="text"
                      value={productQuery}
                      onChange={(e) => setProductQuery(e.target.value)}
                      placeholder="Search SKU, name, barcode…"
                      className="h-8 w-56 rounded-lg border bg-background pl-8 pr-3 text-xs"
                    />
                  </div>
                </div>
              </div>

              <div className="max-h-72 overflow-y-auto rounded-lg border bg-card divide-y">
                {searchingProducts ? (
                  <div className="p-4 text-center text-xs text-muted-foreground">Searching catalog…</div>
                ) : productResults.length === 0 ? (
                  <div className="p-4 text-center text-xs text-muted-foreground">No matching products found.</div>
                ) : (
                  productResults.map((row) => {
                    const hasWholesale = row.wholesale_price != null && row.wholesale_price !== "";
                    const availQty =
                      row.location_available_qty ??
                      row.inventory_status?.location_available_qty ??
                      row.inventory_status?.available ??
                      "0";
                    const hasStock = Number(availQty) > 0;
                    const isLowStock = Boolean(row.inventory_status?.is_low_stock);
                    const needsRefill = !hasStock || isLowStock;
                    const displayName = row.full_name || row.name;
                    const thumbSrc = row.thumbnail_url || row.image_url || row.image;
                    const attrObj = row.attributes && Object.keys(row.attributes).length > 0 ? row.attributes : row.base_specs;
                    return (
                      <div
                        key={row.id}
                        className="px-3 py-2.5 hover:bg-muted/50 transition flex flex-wrap items-start justify-between gap-2 text-xs"
                      >
                        <button
                          type="button"
                          onClick={() => assignProductToLine(activeLineIdx, row)}
                          className="flex-1 min-w-0 text-left flex items-start gap-2.5"
                        >
                          <ProductThumbnail src={thumbSrc} alt={displayName} size="sm" className="mt-0.5" />
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-mono font-semibold text-foreground">{row.product_code || row.sku}</span>
                              <span className="font-semibold text-foreground whitespace-normal break-words">{displayName}</span>
                              <span className="rounded-full border px-2 py-0.5 text-[10px] font-semibold bg-muted/60">
                                {row.stock_item_type || "FINISHED_GOOD"}
                              </span>
                            </div>
                            <div className="flex flex-wrap items-center gap-3 tabular-nums">
                              <span className="text-muted-foreground">
                                Stock:{" "}
                                <strong className={!hasStock ? "text-rose-600" : isLowStock ? "text-amber-600" : "text-emerald-600"}>
                                  {availQty}
                                </strong>
                                {isLowStock ? " (Low Stock)" : !hasStock ? " (Out of Stock)" : ""}
                              </span>
                              <span className="text-muted-foreground">
                                Cost: {row.cost_price ? formatRupee(row.cost_price) : "—"}
                              </span>
                              <span className="text-muted-foreground">Retail: {formatRupee(row.base_price)}</span>
                              <span className={hasWholesale ? "font-bold text-indigo-700 dark:text-indigo-300" : "text-amber-700 dark:text-amber-300"}>
                                Wholesale: {hasWholesale ? formatRupee(row.wholesale_price) : `${formatRupee(row.base_price)} (base)`}
                              </span>
                            </div>
                            <ProductAttributeBadges
                              attributes={attrObj}
                              nameFallback={displayName}
                              size="xs"
                            />
                          </div>
                        </button>
                        <div className="flex shrink-0 items-center gap-1.5">
                          {needsRefill && (
                            <button
                              type="button"
                              disabled={refillBusyProductId === row.id}
                              onClick={() =>
                                void handleRequestB2bRefill(
                                  row.id,
                                  displayName,
                                  row.inventory_status?.recommended_refill_qty || "1.000"
                                )
                              }
                              className="inline-flex items-center gap-1 rounded-md border border-amber-400 bg-amber-100 px-2 py-1 text-[11px] font-semibold text-amber-900 hover:bg-amber-200 disabled:opacity-50 dark:border-amber-700 dark:bg-amber-900/50 dark:text-amber-100"
                              title="Send refill / purchase request to Admin Dashboard"
                            >
                              <BellRing className="h-3 w-3" />
                              {refillBusyProductId === row.id
                                ? "Sending…"
                                : refillNoticeByProductId[row.id]
                                  ? "Requested"
                                  : "Request Refill"}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => openQuickStockInDrawer(row)}
                            className={`shrink-0 rounded-md border px-2 py-1 text-[11px] font-semibold transition ${
                              hasStock
                                ? "bg-background hover:bg-muted text-muted-foreground"
                                : "border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200"
                            }`}
                            title="Post Quick Stock-In Adjustment for this item"
                          >
                            + Stock In
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            {/* Step 3: Lines Table */}
            <div className="overflow-x-auto rounded-xl border bg-card">
              <table className="w-full text-xs">
                <thead className="bg-muted/50 border-b text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2 text-left">#</th>
                    <th className="px-3 py-2 text-left">Item / Type</th>
                    <th className="px-3 py-2 text-right">Stock → After</th>
                    <th className="px-3 py-2 text-right">Qty</th>
                    <th className="px-3 py-2 text-right">Cost / Retail</th>
                    <th className="px-3 py-2 text-right">Wholesale Rate *</th>
                    <th className="px-3 py-2 text-right">Discount</th>
                    {taxMode === "GST" ? (
                      <>
                        <th className="px-3 py-2 text-left">HSN/SAC</th>
                        <th className="px-3 py-2 text-right">GST %</th>
                      </>
                    ) : null}
                    <th className="px-3 py-2 text-right">Est. Profit</th>
                    <th className="px-3 py-2 text-right">Line Total</th>
                    <th className="px-3 py-2"><span className="sr-only">Remove line</span></th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {lines.map((ln, idx) => {
                    const qty = Math.max(0, Number(ln.quantity || 0));
                    const rate = Math.max(0, Number(ln.unit_price || 0));
                    const disc = Math.max(0, Number(ln.discount_amount || 0));
                    const net = Math.max(0, qty * rate - disc);
                    const gstPct = taxMode === "GST" ? Math.max(0, Number(ln.gst_rate || 0)) : 0;
                    const lineTaxable =
                      taxMode === "NON_GST"
                        ? net
                        : taxCalcMode === "GST_INCLUSIVE" && gstPct > 0
                        ? net / (1 + gstPct / 100)
                        : net;
                    const lineTotal =
                      taxMode === "NON_GST" || taxCalcMode === "GST_INCLUSIVE"
                        ? net
                        : net + (net * gstPct) / 100;
                    const lineCogs = qty * Math.max(0, Number(ln.cost_price || 0));
                    const lineProfit = lineTaxable - lineCogs;
                    const stockBefore = Number(ln.available_stock || 0);
                    const stockAfter = stockBefore - qty;
                    return (
                      <tr
                        key={ln.id}
                        onClick={() => setActiveLineIdx(idx)}
                        className={activeLineIdx === idx ? "bg-primary/5" : "hover:bg-muted/20"}
                      >
                        <td className="px-3 py-2 font-mono">{idx + 1}</td>
                        <td className="px-3 py-2">
                          {ln.product_id ? (
                            <div className="flex items-start gap-2 min-w-[200px]">
                              <ProductThumbnail src={ln.thumbnail_url} alt={ln.product_name} size="xs" className="mt-0.5" />
                              <div className="min-w-0 flex-1">
                                <div className="font-semibold text-foreground whitespace-normal break-words">{ln.product_name}</div>
                                <div className="text-[11px] text-muted-foreground flex flex-wrap items-center gap-1.5">
                                  <span className="font-mono">{ln.product_code}</span>
                                  <span>·</span>
                                  <span>{ln.item_type}</span>
                                  {ln.using_wholesale_rate ? (
                                    <span className="rounded bg-indigo-50 text-indigo-700 dark:bg-indigo-950/40 dark:text-indigo-300 px-1.5 py-0.2 font-semibold">
                                      PIM Wholesale
                                    </span>
                                  ) : (
                                    <span className="rounded bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300 px-1.5 py-0.2">
                                      Base fallback
                                    </span>
                                  )}
                                </div>
                                <ProductAttributeBadges
                                  attributes={ln.attributes}
                                  nameFallback={ln.product_name}
                                  size="xs"
                                  className="mt-1"
                                />
                              </div>
                            </div>
                          ) : (
                            <span className="text-muted-foreground italic">
                              Click any product above to assign to Line #{idx + 1}
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums">
                          {ln.product_id ? (
                            <div className="flex flex-col items-end gap-1">
                              <span className={stockAfter < 0 ? "font-semibold text-rose-600" : ln.is_low_stock ? "font-semibold text-amber-600" : "text-foreground"}>
                                {stockBefore.toFixed(1)} → {stockAfter.toFixed(1)}
                              </span>
                              {(stockAfter < 0 || stockBefore <= 0 || ln.is_low_stock) && (
                                <button
                                  type="button"
                                  disabled={refillBusyProductId === ln.product_id}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void handleRequestB2bRefill(
                                      ln.product_id!,
                                      ln.product_name,
                                      Math.max(1, Number(ln.recommended_refill_qty || 1), Math.abs(stockAfter))
                                    );
                                  }}
                                  className="inline-flex items-center gap-1 rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900 hover:bg-amber-100"
                                >
                                  <BellRing className="h-2.5 w-2.5" />
                                  {refillNoticeByProductId[ln.product_id] ? "Refill Sent" : "Request Refill"}
                                </button>
                              )}
                            </div>
                          ) : (
                            "—"
                          )}
                        </td>
                        <td className="px-3 py-2 text-right">
                          <input
                            type="number"
                            min="0.001"
                            step="0.001"
                            value={ln.quantity}
                            onChange={(e) =>
                              setLines((prev) =>
                                prev.map((row, i) => (i === idx ? { ...row, quantity: e.target.value } : row))
                              )
                            }
                            className="h-8 w-20 rounded border bg-background px-2 text-right tabular-nums"
                          />
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums text-muted-foreground">
                          <div>{Number(ln.cost_price || 0) > 0 ? formatRupee(ln.cost_price) : "—"}</div>
                          <div className="text-[10px]">Ret: {formatRupee(ln.retail_price)}</div>
                        </td>
                        <td className="px-3 py-2 text-right">
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            value={ln.unit_price}
                            onChange={(e) =>
                              setLines((prev) =>
                                prev.map((row, i) => (i === idx ? { ...row, unit_price: e.target.value } : row))
                              )
                            }
                            className="h-8 w-24 rounded border border-indigo-300 bg-background px-2 text-right font-semibold tabular-nums"
                          />
                        </td>
                        <td className="px-3 py-2 text-right">
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            value={ln.discount_amount}
                            onChange={(e) =>
                              setLines((prev) =>
                                prev.map((row, i) => (i === idx ? { ...row, discount_amount: e.target.value } : row))
                              )
                            }
                            className="h-8 w-20 rounded border bg-background px-2 text-right tabular-nums"
                          />
                        </td>
                        {taxMode === "GST" ? (
                          <>
                            <td className="px-3 py-2">
                              <input
                                type="text"
                                value={ln.hsn_sac_code}
                                onChange={(e) =>
                                  setLines((prev) =>
                                    prev.map((row, i) => (i === idx ? { ...row, hsn_sac_code: e.target.value } : row))
                                  )
                                }
                                placeholder="HSN"
                                className="h-8 w-20 rounded border bg-background px-2 font-mono"
                              />
                            </td>
                            <td className="px-3 py-2 text-right">
                              <input
                                type="number"
                                min="0"
                                step="0.01"
                                value={ln.gst_rate}
                                onChange={(e) =>
                                  setLines((prev) =>
                                    prev.map((row, i) => (i === idx ? { ...row, gst_rate: e.target.value } : row))
                                  )
                                }
                                className="h-8 w-16 rounded border bg-background px-2 text-right tabular-nums"
                              />
                            </td>
                          </>
                        ) : null}
                        <td className="px-3 py-2 text-right tabular-nums">
                          {ln.product_id ? (
                            <span className={lineProfit >= 0 ? "text-emerald-700 dark:text-emerald-300 font-semibold" : "text-rose-600 font-semibold"}>
                              {formatRupee(lineProfit)}
                            </span>
                          ) : (
                            "—"
                          )}
                        </td>
                        <td className="px-3 py-2 text-right font-bold tabular-nums">{formatRupee(lineTotal)}</td>
                        <td className="px-3 py-2 text-right">
                          {lines.length > 1 ? (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setLines((prev) => prev.filter((_, i) => i !== idx));
                                setActiveLineIdx(0);
                              }}
                              className="text-rose-600 hover:text-rose-800 p-1"
                              title="Remove line"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          ) : null}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <div className="border-t px-3 py-2 flex flex-wrap items-center justify-between gap-2 bg-muted/20">
                <button
                  type="button"
                  onClick={() => {
                    setLines((prev) => {
                      const next = [...prev, newDraftLine()];
                      setActiveLineIdx(next.length - 1);
                      return next;
                    });
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border bg-background px-3 py-1.5 text-xs font-semibold hover:bg-muted"
                >
                  <Plus className="h-3.5 w-3.5" /> Add Another Item Line
                </button>
                <div className="flex flex-wrap items-center gap-4 text-xs">
                  <label className="inline-flex items-center gap-1.5">
                    <span>Warehouse / Location:</span>
                    <select
                      value={stockLocationId}
                      onChange={(e) => setStockLocationId(e.target.value)}
                      className="h-8 rounded border bg-background px-2 text-xs"
                    >
                      <option value="">Item Default Location</option>
                      {stockLocations.map((loc) => (
                        <option key={loc.id} value={loc.id}>
                          {loc.name} ({loc.code})
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={allowNegativeStock}
                      onChange={(e) => setAllowNegativeStock(e.target.checked)}
                    />
                    <span>Allow negative stock dispatch</span>
                  </label>
                </div>
              </div>
            </div>

            {/* Step 4: Notes, Optional Immediate Settlement & Totals */}
            <div className="grid gap-6 lg:grid-cols-3">
              <div className="space-y-3">
                <div>
                  <label className="block text-xs font-medium mb-1">Vendor PO / Challan Reference</label>
                  <input
                    type="text"
                    value={referenceNo}
                    onChange={(e) => setReferenceNo(e.target.value)}
                    placeholder="e.g. VPO-2026-108 or Tempo No"
                    className="h-9 w-full rounded-lg border bg-background px-3 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">Bill Notes / Transfer Remarks</label>
                  <textarea
                    rows={3}
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="Wholesale terms, vehicle/dispatch notes…"
                    className="w-full rounded-lg border bg-background p-2.5 text-sm"
                  />
                </div>
              </div>

              <div className="rounded-xl border bg-muted/20 p-4 space-y-3">
                <label className="flex items-center gap-2 text-xs font-semibold cursor-pointer">
                  <input
                    type="checkbox"
                    checked={collectNow}
                    onChange={(e) => {
                      setCollectNow(e.target.checked);
                      if (e.target.checked && !initPayAmount) {
                        setInitPayAmount(previewTotals.grand.toFixed(2));
                      }
                    }}
                  />
                  Record Payment / Payable Offset Immediately on Post
                </label>
                {collectNow ? (
                  <div className="space-y-2.5 text-xs">
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => setInitPayKind("RECEIPT")}
                        className={`h-8 rounded-lg border font-semibold ${
                          initPayKind === "RECEIPT" ? "bg-primary text-primary-foreground border-primary" : "bg-background"
                        }`}
                      >
                        Cash / Bank Receipt
                      </button>
                      {partyMode !== "WALK_IN" || saveWalkinAsVendor ? (
                        <button
                          type="button"
                          onClick={() => setInitPayKind("PAYABLE_OFFSET")}
                          className={`h-8 rounded-lg border font-semibold ${
                            initPayKind === "PAYABLE_OFFSET"
                              ? "bg-indigo-600 text-white border-indigo-600"
                              : "bg-background"
                          }`}
                        >
                          Offset vs Payable
                        </button>
                      ) : null}
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="block text-[11px] text-muted-foreground mb-0.5">Amount</label>
                        <input
                          type="number"
                          min="0.01"
                          step="0.01"
                          value={initPayAmount}
                          onChange={(e) => setInitPayAmount(e.target.value)}
                          className="h-8 w-full rounded border bg-background px-2 text-right font-semibold"
                        />
                      </div>
                      {initPayKind === "RECEIPT" ? (
                        <div>
                          <label className="block text-[11px] text-muted-foreground mb-0.5">Method</label>
                          <select
                            value={initPayMethod}
                            onChange={(e) => setInitPayMethod(e.target.value)}
                            className="h-8 w-full rounded border bg-background px-2"
                          >
                            <option value="CASH">Cash</option>
                            <option value="BANK_TRANSFER">Bank / NEFT</option>
                            <option value="UPI">UPI</option>
                            <option value="CHEQUE">Cheque</option>
                          </select>
                        </div>
                      ) : null}
                    </div>
                    {initPayKind === "RECEIPT" ? (
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="block text-[11px] text-muted-foreground mb-0.5">Finance Account</label>
                          <select
                            value={initFinanceAccountId}
                            onChange={(e) => setInitFinanceAccountId(e.target.value)}
                            className="h-8 w-full rounded border bg-background px-2"
                          >
                            {financeAccounts.map((fa) => (
                              <option key={fa.id} value={fa.id}>
                                {fa.name} ({fa.kind})
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="block text-[11px] text-muted-foreground mb-0.5">UTR / Ref</label>
                          <input
                            type="text"
                            value={initPayRef}
                            onChange={(e) => setInitPayRef(e.target.value)}
                            placeholder="Optional ref"
                            className="h-8 w-full rounded border bg-background px-2"
                          />
                        </div>
                      </div>
                    ) : (
                      <p className="text-[11px] text-indigo-700 dark:text-indigo-300">
                        Reduces what you owe this vendor (Accounts Payable) without cash movement.
                      </p>
                    )}
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    Leave unchecked to post on credit to the Vendor&apos;s B2B Ledger and collect or offset later.
                  </p>
                )}
              </div>

              <div className="rounded-xl border bg-card p-4 space-y-2 text-sm">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Subtotal</span>
                  <span className="tabular-nums">{formatRupee(previewTotals.subtotal)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Discount</span>
                  <span className="tabular-nums">-{formatRupee(previewTotals.discount)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Taxable Value</span>
                  <span className="tabular-nums font-medium">{formatRupee(previewTotals.taxable)}</span>
                </div>
                {taxMode === "GST" ? (
                  isInterState ? (
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">IGST</span>
                      <span className="tabular-nums">{formatRupee(previewTotals.igst)}</span>
                    </div>
                  ) : (
                    <>
                      <div className="flex justify-between">
                        <span className="text-muted-foreground">CGST</span>
                        <span className="tabular-nums">{formatRupee(previewTotals.cgst)}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-muted-foreground">SGST</span>
                        <span className="tabular-nums">{formatRupee(previewTotals.sgst)}</span>
                      </div>
                    </>
                  )
                ) : null}
                <div className="border-t pt-2 flex justify-between text-base font-bold">
                  <span>Grand Total</span>
                  <span className="tabular-nums text-primary">{formatRupee(previewTotals.grand)}</span>
                </div>
                <div className="rounded-lg bg-muted/40 px-3 py-2 text-xs space-y-1">
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Est. COGS (Inventory Relief)</span>
                    <span className="tabular-nums">{formatRupee(previewTotals.cogs)}</span>
                  </div>
                  <div className="flex justify-between font-semibold">
                    <span className="text-muted-foreground">Est. Gross Profit ({previewTotals.marginPct.toFixed(1)}%)</span>
                    <span className={`tabular-nums ${previewTotals.grossProfit >= 0 ? "text-emerald-700 dark:text-emerald-300" : "text-rose-600"}`}>
                      {formatRupee(previewTotals.grossProfit)}
                    </span>
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    Posts revenue to <strong>B2B-4000</strong> + auto Stock Out + COGS
                  </div>
                </div>
                <div className="pt-2 flex gap-2">
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void handleSubmitBill(false)}
                    className="flex-1 h-10 rounded-xl border bg-background text-xs font-semibold hover:bg-muted disabled:opacity-50"
                  >
                    {submitting ? "Saving…" : "Save as Draft"}
                  </button>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void handleSubmitBill(true)}
                    className="flex-1 h-10 rounded-xl bg-primary text-xs font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-50"
                  >
                    {submitting ? "Posting…" : "Create & Post Bill"}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </ERPSectionShell>
      ) : null}

      {/* Register Table */}
      <ERPSectionShell
        title="B2B Bills & Vendor Transfers Register"
        description="All wholesale sales and stock transfers to vendors, with GST / Non-GST status, ledger balance, and collection actions."
        actions={
          <button
            type="button"
            onClick={() => void loadWorkspace()}
            className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium hover:bg-muted"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Refresh
          </button>
        }
      >
        <div className="mb-4 flex flex-wrap gap-2">
          <div className="relative w-full min-w-0 flex-1 sm:min-w-[220px]">
            <Search className="h-3.5 w-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <input
              type="text"
              value={filterSearch}
              onChange={(e) => setFilterSearch(e.target.value)}
              placeholder="Search bill no, vendor name, GSTIN, reference…"
              className="h-9 w-full rounded-lg border bg-background pl-9 pr-3 text-sm"
            />
          </div>
          <select
            value={filterVendorId}
            onChange={(e) => setFilterVendorId(e.target.value)}
            className="h-9 rounded-lg border bg-background px-3 text-sm"
          >
            <option value="">All Vendors</option>
            {vendors.map((v) => (
              <option key={v.id} value={v.id}>
                {v.display_name || v.name}
              </option>
            ))}
          </select>
          <select
            value={filterBuyerType}
            onChange={(e) => setFilterBuyerType(e.target.value)}
            className="h-9 rounded-lg border bg-background px-3 text-sm"
          >
            <option value="">All Buyer Types</option>
            <option value="REGISTERED_VENDOR">Registered Vendors</option>
            <option value="WALKIN_UNREGISTERED">Walk-in / Unregistered</option>
          </select>
          <select
            value={filterKind}
            onChange={(e) => setFilterKind(e.target.value)}
            className="h-9 rounded-lg border bg-background px-3 text-sm"
          >
            <option value="">All Kinds</option>
            <option value="WHOLESALE_SALE">Wholesale Sale</option>
            <option value="VENDOR_TRANSFER">Vendor Transfer</option>
          </select>
          <select
            value={filterTaxMode}
            onChange={(e) => setFilterTaxMode(e.target.value)}
            className="h-9 rounded-lg border bg-background px-3 text-sm"
          >
            <option value="">All Tax Modes</option>
            <option value="GST">GST</option>
            <option value="NON_GST">Non-GST</option>
          </select>
          <select
            value={filterStatus}
            onChange={(e) => setFilterStatus(e.target.value)}
            className="h-9 rounded-lg border bg-background px-3 text-sm"
          >
            <option value="">All Statuses</option>
            <option value="DRAFT">Draft</option>
            <option value="POSTED">Posted</option>
            <option value="CANCELLED">Cancelled</option>
          </select>
        </div>

        {loading ? (
          <ERPLoadingState label="Loading B2B sales register…" />
        ) : sales.length === 0 ? (
          <ERPEmptyState
            title="No B2B vendor bills yet"
            description="Create a B2B Wholesale Sale or Vendor Stock Transfer using PIM wholesale pricing."
            action={
              <button
                type="button"
                onClick={() => setShowCreateForm(true)}
                className="rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground"
              >
                + New B2B Sale / Transfer
              </button>
            }
          />
        ) : (
          <div className="overflow-x-auto rounded-xl border">
            <table className="w-full text-sm">
              <thead className="bg-muted/50 border-b text-xs text-muted-foreground">
                <tr>
                  <th className="px-3 py-2.5 text-left">Bill No</th>
                  <th className="px-3 py-2.5 text-left">Date</th>
                  <th className="px-3 py-2.5 text-left">Vendor / Buyer</th>
                  <th className="px-3 py-2.5 text-left">Kind</th>
                  <th className="px-3 py-2.5 text-left">Tax</th>
                  <th className="px-3 py-2.5 text-right">Total / Profit</th>
                  <th className="px-3 py-2.5 text-right">Paid / Offset</th>
                  <th className="px-3 py-2.5 text-right">Balance</th>
                  <th className="px-3 py-2.5 text-center">Status</th>
                  <th className="px-3 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {sales.map((s) => (
                  <tr key={s.id} className="hover:bg-muted/20">
                    <td className="px-3 py-2.5 font-mono text-xs font-semibold">
                      <Link href={buildAdminB2bSaleRoute(s.id)} className="text-primary hover:underline">
                        {s.bill_no || `B2B-${s.id}`}
                      </Link>
                    </td>
                    <td className="px-3 py-2.5 text-xs tabular-nums">{s.sale_date}</td>
                    <td className="px-3 py-2.5 text-xs">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {s.vendor ? (
                          <Link href={`/admin/vendors/${s.vendor}`} className="font-semibold hover:underline">
                            {s.vendor_name_snapshot}
                          </Link>
                        ) : (
                          <span className="font-semibold text-foreground">{s.vendor_name_snapshot}</span>
                        )}
                        {s.buyer_type === "WALKIN_UNREGISTERED" ? (
                          <span className="rounded-full bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300 px-1.5 py-0.5 text-[10px] font-semibold">
                            Walk-in B2B
                          </span>
                        ) : null}
                      </div>
                      {s.vendor_gstin_snapshot ? (
                        <div className="font-mono text-[11px] text-muted-foreground">{s.vendor_gstin_snapshot}</div>
                      ) : null}
                    </td>
                    <td className="px-3 py-2.5 text-xs">
                      <span className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium">
                        <ArrowLeftRight className="h-3 w-3" />
                        {s.transaction_kind === "VENDOR_TRANSFER" ? "Transfer" : "Wholesale"}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 text-xs">
                      <span
                        className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                          s.tax_mode === "GST"
                            ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300"
                            : "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300"
                        }`}
                      >
                        {s.tax_mode === "GST" ? "GST" : "Non-GST"}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 text-right font-semibold tabular-nums">
                      <div>{formatRupee(s.grand_total)}</div>
                      {s.gross_profit !== undefined ? (
                        <div className={`text-[11px] font-medium ${Number(s.gross_profit) >= 0 ? "text-emerald-700 dark:text-emerald-300" : "text-rose-600"}`}>
                          Profit: {formatRupee(s.gross_profit)}
                        </div>
                      ) : null}
                    </td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-emerald-700 dark:text-emerald-300">
                      {formatRupee(s.received_total)}
                    </td>
                    <td className="px-3 py-2.5 text-right tabular-nums font-semibold">
                      {Number(s.balance_total) > 0 ? (
                        <span className="text-amber-700 dark:text-amber-300">{formatRupee(s.balance_total)}</span>
                      ) : (
                        <span className="text-muted-foreground">₹0.00</span>
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-center">
                      <ERPStatusBadge status={s.status} size="sm" />
                    </td>
                    <td className="px-3 py-2.5 text-right">
                      <div className="inline-flex items-center gap-2 text-xs">
                        {s.status === "DRAFT" ? (
                          <button
                            type="button"
                            onClick={() => void handlePostDraft(s)}
                            className="rounded-lg bg-primary px-2.5 py-1 font-semibold text-primary-foreground hover:opacity-90"
                          >
                            Post
                          </button>
                        ) : null}
                        {s.status === "POSTED" && Number(s.balance_total) > 0 ? (
                          <>
                            <button
                              type="button"
                              onClick={() =>
                                openDynamicUpiQrModal({
                                  title: "B2B Sale Payment QR",
                                  subtitle: `${s.bill_no || `B2B-${s.id}`} · ${s.vendor_name_snapshot}`,
                                  referenceNo: s.bill_no || `B2B-${s.id}`,
                                  customerName: s.vendor_name_snapshot || "",
                                  customerPhone: s.vendor_phone_snapshot || "",
                                  defaultAmount: Number(s.balance_total || 0),
                                  presets: [
                                    {
                                      label: "B2B Balance Due",
                                      amount: Number(s.balance_total || 0),
                                      defaultNote: `B2B ${s.bill_no || `B2B-${s.id}`}`,
                                    },
                                  ],
                                  sourceType: "BILLING_INVOICE",
                                  sourceId: s.id,
                                })
                              }
                              className="inline-flex items-center gap-1 rounded-lg border border-indigo-400/50 bg-indigo-500/10 px-2.5 py-1 font-semibold text-indigo-800 hover:bg-indigo-500/20 dark:text-indigo-300 cursor-pointer"
                            >
                              <QrCode className="h-3 w-3" /> Payment QR
                            </button>
                            <button
                              type="button"
                              onClick={() => openCollectDrawer(s)}
                              className="inline-flex items-center gap-1 rounded-lg border border-indigo-300 bg-indigo-50 px-2.5 py-1 font-semibold text-indigo-700 hover:bg-indigo-100 dark:border-indigo-800 dark:bg-indigo-950/40 dark:text-indigo-300"
                            >
                              <Wallet className="h-3 w-3" /> Collect / Offset
                            </button>
                          </>
                        ) : null}
                        <Link
                          href={buildAdminB2bSaleRoute(s.id)}
                          className="inline-flex items-center gap-1 rounded-lg border px-2 py-1 font-medium hover:bg-muted"
                        >
                          <FileText className="h-3 w-3" /> Open
                        </Link>
                        <Link
                          href={buildAdminB2bSalePrintRoute(s.id)}
                          className="inline-flex items-center gap-1 rounded-lg border px-2 py-1 font-medium hover:bg-muted"
                        >
                          <Printer className="h-3 w-3" /> Print
                        </Link>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </ERPSectionShell>

      {/* Collect / Offset Drawer */}
      <DrawerShell
        open={Boolean(collectSale)}
        onClose={() => setCollectSale(null)}
        title={`Collect / Offset — ${collectSale?.bill_no || ""}`}
        description={
          collectSale
            ? `${collectSale.vendor_name_snapshot} · Balance Due: ${formatRupee(collectSale.balance_total)}`
            : undefined
        }
      >
        {collectSale ? (
          <form onSubmit={handleDrawerCollect} className="space-y-4 text-sm">
            {drawerError ? (
              <div className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800">
                {drawerError}
              </div>
            ) : null}

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setDrawerPayKind("RECEIPT")}
                className={`h-9 rounded-lg border text-xs font-semibold ${
                  drawerPayKind === "RECEIPT"
                    ? "bg-primary text-primary-foreground border-primary"
                    : "bg-background"
                }`}
              >
                Receive Payment (Cash/Bank/UPI)
              </button>
              {collectSale.vendor ? (
                <button
                  type="button"
                  onClick={() => setDrawerPayKind("PAYABLE_OFFSET")}
                  className={`h-9 rounded-lg border text-xs font-semibold ${
                    drawerPayKind === "PAYABLE_OFFSET"
                      ? "bg-indigo-600 text-white border-indigo-600"
                      : "bg-background"
                  }`}
                >
                  Offset Against Vendor Payable
                </button>
              ) : null}
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-medium mb-1">Payment Date</label>
                <input
                  type="date"
                  required
                  value={drawerPayDate}
                  onChange={(e) => setDrawerPayDate(e.target.value)}
                  className="h-9 w-full rounded-lg border bg-background px-3 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">Amount (Max {collectSale.balance_total})</label>
                <input
                  type="number"
                  required
                  min="0.01"
                  max={collectSale.balance_total}
                  step="0.01"
                  value={drawerPayAmount}
                  onChange={(e) => setDrawerPayAmount(e.target.value)}
                  className="h-9 w-full rounded-lg border bg-background px-3 text-right font-semibold"
                />
              </div>
            </div>

            {drawerPayKind === "RECEIPT" ? (
              <>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="block text-xs font-medium mb-1">Finance Account</label>
                    <select
                      required
                      value={drawerFinanceAccountId}
                      onChange={(e) => setDrawerFinanceAccountId(e.target.value)}
                      className="h-9 w-full rounded-lg border bg-background px-3 text-sm"
                    >
                      {financeAccounts.map((fa) => (
                        <option key={fa.id} value={fa.id}>
                          {fa.name} ({fa.kind})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium mb-1">Method</label>
                    <select
                      value={drawerPayMethod}
                      onChange={(e) => setDrawerPayMethod(e.target.value)}
                      className="h-9 w-full rounded-lg border bg-background px-3 text-sm"
                    >
                      <option value="CASH">Cash</option>
                      <option value="BANK_TRANSFER">Bank / NEFT / RTGS</option>
                      <option value="UPI">UPI</option>
                      <option value="CHEQUE">Cheque</option>
                    </select>
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">Reference / UTR / Cheque No</label>
                  <input
                    type="text"
                    value={drawerPayRef}
                    onChange={(e) => setDrawerPayRef(e.target.value)}
                    className="h-9 w-full rounded-lg border bg-background px-3 text-sm"
                  />
                </div>
              </>
            ) : (
              <div className="rounded-lg border border-indigo-200 bg-indigo-50 p-3 text-xs text-indigo-800 dark:border-indigo-800 dark:bg-indigo-950/30 dark:text-indigo-200">
                Contra-settles this B2B receivable against what you owe {collectSale.vendor_name_snapshot} on Purchase Bills (Dr Accounts Payable / Cr Accounts Receivable).
              </div>
            )}

            <div>
              <label className="block text-xs font-medium mb-1">Notes</label>
              <textarea
                rows={2}
                value={drawerPayNotes}
                onChange={(e) => setDrawerPayNotes(e.target.value)}
                className="w-full rounded-lg border bg-background p-2.5 text-sm"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setCollectSale(null)}
                className="h-9 rounded-lg border px-4 text-xs font-semibold hover:bg-muted"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={drawerSubmitting}
                className="h-9 rounded-lg bg-primary px-4 text-xs font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-50"
              >
                {drawerSubmitting ? "Posting…" : "Post Receipt / Offset"}
              </button>
            </div>
          </form>
        ) : null}
      </DrawerShell>

      {/* Quick Stock-In Drawer */}
      <DrawerShell
        open={Boolean(stockInProduct)}
        onClose={() => setStockInProduct(null)}
        title={`Quick Stock In — ${stockInProduct?.name || ""}`}
        description={
          stockInProduct
            ? `Posts an approved Stock Adjustment (StockLedger ADJUSTMENT_IN + Inventory Asset Journal) for ${stockInProduct.product_code || stockInProduct.sku || ""}`
            : undefined
        }
      >
        {stockInProduct ? (
          <form onSubmit={handleQuickStockInSubmit} className="space-y-4 text-sm">
            {stockInError ? (
              <div className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800">
                {stockInError}
              </div>
            ) : null}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-medium mb-1">Quantity to Add *</label>
                <input
                  type="number"
                  required
                  min="0.001"
                  step="0.001"
                  value={stockInQty}
                  onChange={(e) => setStockInQty(e.target.value)}
                  className="h-9 w-full rounded-lg border bg-background px-3 text-right font-semibold"
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">Unit Cost (Valuation) *</label>
                <input
                  type="number"
                  required
                  min="0.01"
                  step="0.01"
                  value={stockInCost}
                  onChange={(e) => setStockInCost(e.target.value)}
                  className="h-9 w-full rounded-lg border bg-background px-3 text-right font-semibold"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium mb-1">Warehouse / Stock Location</label>
              <select
                value={stockInLocId}
                onChange={(e) => setStockInLocId(e.target.value)}
                className="h-9 w-full rounded-lg border bg-background px-3 text-sm"
              >
                {stockLocations.map((loc) => (
                  <option key={loc.id} value={loc.id}>
                    {loc.name} ({loc.code})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium mb-1">Adjustment Reason / Notes</label>
              <input
                type="text"
                value={stockInNotes}
                onChange={(e) => setStockInNotes(e.target.value)}
                className="h-9 w-full rounded-lg border bg-background px-3 text-sm"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setStockInProduct(null)}
                className="h-9 rounded-lg border px-4 text-xs font-semibold hover:bg-muted"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={stockInBusy}
                className="h-9 rounded-lg bg-primary px-4 text-xs font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-50"
              >
                {stockInBusy ? "Posting Stock…" : "Post Stock Adjustment"}
              </button>
            </div>
          </form>
        ) : null}
      </DrawerShell>
    </ERPPageShell>
  );
}

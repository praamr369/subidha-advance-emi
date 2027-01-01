"""Click-to-send WhatsApp outbox.

Every customer-facing event (receipt, delivery update, draw result, KYC
decision, contract activation, due reminder) queues a pre-filled message here.
Staff open it in their own WhatsApp through a wa.me link and tap Send, then
confirm it was sent. Nothing is sent automatically: wa.me cannot send on its
own, and unofficial automation of WhatsApp breaks its terms and gets business
numbers banned.

Queueing is always best-effort. A missing phone number, a template problem, or
a database hiccup must never break the payment, delivery, or draw that
triggered it, so every public entry point swallows its own errors.
"""
from __future__ import annotations

import logging
from decimal import Decimal
from urllib.parse import quote

from django.db import IntegrityError, transaction
from django.utils import timezone

from reminders.models import WhatsAppEventType, WhatsAppMessage, WhatsAppMessageStatus

logger = logging.getLogger(__name__)

DEFAULT_COMPANY = "Subidha Furniture"

TEMPLATES: dict[str, str] = {
    WhatsAppEventType.PAYMENT_RECEIPT: (
        "Dear {name}, we have received your payment of ₹{amount} on {date} for {ref}. "
        "Receipt: {receipt}. Thank you for paying on time. — {company}"
    ),
    WhatsAppEventType.DUE_REMINDER: (
        "Dear {name},\n"
        "Reminder: Your {plan_label} instalment for {ref} is due.\n"
        "Amount Due: ₹{amount}\n"
        "Due Date: {due_date_display}\n"
        "{batch_line}"
        "Please pay on time to keep your plan active. Reply here for UPI payment help. — {company}"
    ),
    WhatsAppEventType.RENT_RECURRING_REMINDER: (
        "Dear {name},\n"
        "Monthly Rent Reminder from {company}:\n"
        "Contract: {ref}\n"
        "Item: {product}\n"
        "Monthly Rent: ₹{amount}\n"
        "{recurring_day_line}"
        "Due Date: {due_date_display}\n\n"
        "Please pay on or before the due date to continue uninterrupted service. Reply here for UPI link. — {company}"
    ),
    WhatsAppEventType.SFEMI_BATCH_ENTRY: (
        "Welcome to {company}, {name}!\n"
        "Your SFEMI Advance EMI batch entry is confirmed.\n"
        "Contract: {ref}\n"
        "Product: {product}\n"
        "{batch_line}"
        "{sfemi_id_line}"
        "Tenure: {tenure} months | Monthly: ₹{amount}\n"
        "{due_date_line}"
        "{doc_line}\n"
        "Thank you for joining {company}!"
    ),
    WhatsAppEventType.SFEMI_GROUP_PROMOTION: (
        "Dear SFEMI Members ({batch_display}),\n"
        "Monthly Promotional Benefit Update from {company}:\n"
        "Month: {month}\n"
        "Selected SFEMI ID: {sfemi_id}{winner_name_line}\n"
        "Benefit: Remaining future EMIs waived as per SFEMI program rules.\n\n"
        "Hearty congratulations! Next cycle updates will be shared in this group. — {company}"
    ),
    WhatsAppEventType.SFEMI_GROUP_DUE: (
        "Dear SFEMI Members ({batch_display}),\n"
        "Monthly EMI Due Date Reminder from {company}:\n"
        "Month: {month}\n"
        "Due Date: {due_date_display}\n"
        "{monthly_amount_line}"
        "Please pay on or before the due date to keep your SFEMI ID active for monthly updates. Reply/contact showroom for UPI payment. — {company}"
    ),
    WhatsAppEventType.BILL_INVOICE: (
        "Dear {name},\n"
        "Thank you for your purchase at {company}!\n"
        "Bill / Invoice: {ref}\n"
        "Date: {date}{items_line}\n"
        "Total Amount: ₹{amount}{payment_line}{doc_line}\n\n"
        "Thank you for shopping with us! — {company}"
    ),
    WhatsAppEventType.OUTSTANDING_REMINDER: (
        "Dear {name}, this is a gentle reminder from {company}.\n"
        "Account / Ref: {ref}\n"
        "Outstanding Balance: ₹{amount}\n"
        "{due_date_line}"
        "Please clear the payment at the earliest. For assistance or UPI payment, reply to this chat. — {company}"
    ),
    WhatsAppEventType.BROCHURE_CATALOG: (
        "Hello {name}, greetings from {company}! "
        "Here is the product brochure & catalog: {doc_url}. "
        "Browse our latest collections with easy EMI and rent/lease plans. Contact us for any inquiries. — {company}"
    ),
    WhatsAppEventType.OFFER_PROMOTION: (
        "Exciting offers at {company}! {offer_text} "
        "Visit our store or check catalog: {doc_url}. Grab the best deals today! — {company}"
    ),
    WhatsAppEventType.CRM_FOLLOW_UP: (
        "Hello {name}, following up regarding your inquiry with {company} for {product}. "
        "We are here to assist you with the best plans and quick delivery. Let us know if you have any questions! — {company}"
    ),
    WhatsAppEventType.DELIVERY_SCHEDULED: (
        "Dear {name}, delivery of your {product} ({ref}) is scheduled for {date}. "
        "Our team will call before arriving. — {company}"
    ),
    WhatsAppEventType.OUT_FOR_DELIVERY: (
        "Dear {name}, your {product} ({ref}) is out for delivery today. "
        "Please keep your phone reachable. — {company}"
    ),
    WhatsAppEventType.DELIVERED: (
        "Dear {name}, your {product} ({ref}) has been delivered. "
        "Thank you for choosing us. For any issue, reply to this chat. — {company}"
    ),
    WhatsAppEventType.HANDOVER_RETURNED: (
        "Dear {name}, we have received back the {product} from your rental {ref}. "
        "Your security deposit settlement will follow after inspection. — {company}"
    ),
    WhatsAppEventType.DRAW_WINNER: (
        "Congratulations {name}!\n"
        "Your SFEMI subscription {ref} has been selected for the SFEMI Monthly Promotional Benefit for month {month}.\n"
        "{batch_line}"
        "{sfemi_id_line}"
        "Benefit: Remaining future EMIs waived as per SFEMI scheme rules. Our team will contact you shortly. — {company}"
    ),
    WhatsAppEventType.KYC_VERIFIED: (
        "Dear {name}, your KYC documents are verified. Your account is ready. — {company}"
    ),
    WhatsAppEventType.KYC_REJECTED: (
        "Dear {name}, we could not verify your KYC documents ({reason}). "
        "Please share clear copies so we can continue. — {company}"
    ),
    WhatsAppEventType.CUSTOMER_WELCOME: (
        "Welcome to {company}, {name}!\n"
        "Your customer profile is created ({ref}).\n"
        "Login Portal: {portal_url}\n"
        "User ID / Phone: {username}\n"
        "Password / Access: {password_hint}\n\n"
        "You can view contracts, receipts & delivery status anytime. — {company}"
    ),
    WhatsAppEventType.CONTRACT_CREATED: (
        "Dear {name}, your {plan_label} contract {ref} for {product} has been created on {date}.\n"
        "{batch_line}"
        "Tenure: {tenure} months | Monthly: ₹{amount}\n"
        "SFEMI ID: {sfemi_id} | Status: {status}\n"
        "{due_date_line}"
        "📄 View Contract: {doc_url}\n\n"
        "Thank you for choosing {company}!"
    ),
    WhatsAppEventType.CONTRACT_ACTIVATED: (
        "Dear {name}, your {plan_label} contract {ref} for {product} is now active.\n"
        "{batch_line}"
        "Monthly amount: ₹{amount} | SFEMI ID: {sfemi_id}.\n"
        "{due_date_line}"
        "📄 Contract Document: {doc_url}\n\n"
        "Thank you! — {company}"
    ),
    WhatsAppEventType.WARRANTY_CLAIM: (
        "Dear {name}, warranty/repair update for {product} (Case #{ref}):\n"
        "Status: {status}\nDetails: {reason}\nCharge/Estimate: ₹{amount}\n"
        "📄 Service Sheet: {doc_url}\n\n"
        "Reply to this chat for support. — {company}"
    ),
    WhatsAppEventType.SERVICE_UPDATE: (
        "Dear {name}, service desk update for #{ref} ({product}):\n"
        "Status: {status} | Payable / Summary: ₹{amount}\n"
        "Notes: {reason}\n📄 Document: {doc_url}\n\n"
        "Thank you for choosing {company}!"
    ),
    # Vendor Templates
    WhatsAppEventType.VENDOR_PO: (
        "Dear {name},\nPlease find Purchase Order #{ref} from {company}.\n"
        "Total Amount: ₹{amount}.\nExpected Delivery: {delivery_date}.\n"
        "📄 View Order: {doc_url}\n\n"
        "Please confirm receipt and dispatch schedule. Thank you! — {company}"
    ),
    WhatsAppEventType.VENDOR_PURCHASE_BILL: (
        "Dear {name},\nPurchase Bill #{ref} dated {date} has been recorded by {company}.\n"
        "Bill Total: ₹{amount} | PO Ref: {po_ref}.\n"
        "📄 View Bill: {doc_url}\n\n"
        "Thank you! — {company}"
    ),
    WhatsAppEventType.VENDOR_LEDGER: (
        "Dear {name},\nHere is your account ledger & outstanding statement from {company} as of {date}.\n"
        "Outstanding Balance: ₹{amount}.\n"
        "📄 View Statement: {doc_url}\n\n"
        "For reconciliation or queries, reply to this chat. Thank you! — {company}"
    ),
    WhatsAppEventType.VENDOR_PAYMENT: (
        "Dear {name},\nWe have processed payment of ₹{amount} against Voucher #{ref} via {payment_mode} on {date}.\n"
        "Reference / Receipt: {receipt}.\n"
        "📄 View Advice: {doc_url}\n\n"
        "Thank you! — {company}"
    ),
    # Partner Templates
    WhatsAppEventType.PARTNER_COMMISSION: (
        "Dear Partner {name},\nYour commission payout statement for {date} from {company} is ready.\n"
        "Net Payable Commission: ₹{amount}.\n"
        "📄 View Statement: {doc_url}\n\n"
        "Thank you for your partnership! — {company}"
    ),
    WhatsAppEventType.PARTNER_LEDGER: (
        "Dear Partner {name},\nHere is your partner ledger statement from {company} as of {date}.\n"
        "Current Balance: ₹{amount}.\n"
        "📄 View Statement: {doc_url}\n\n"
        "Thank you! — {company}"
    ),
    WhatsAppEventType.PARTNER_REFERRAL: (
        "Dear Partner {name},\nCustomer enrollment update from {company}:\n"
        "Customer: {customer_name}\nPlan: {product}\nContract: #{ref}\nMonthly: ₹{amount}.\n"
        "📄 View Details: {doc_url}\n\n"
        "Thank you! — {company}"
    ),
    WhatsAppEventType.PARTNER_CUSTOMER_LIST: (
        "Dear Partner {name},\nYour attached customer list summary with {company} (as of {date}):\n"
        "Total Customers: {customer_count} | Active Contracts: {active_contracts}\n"
        "{customer_summary}\n"
        "📄 Portal Customer List: {doc_url}\n\n"
        "Thank you for growing with {company}!"
    ),
    WhatsAppEventType.PARTNER_CUSTOMER_PAYMENT: (
        "Dear Partner {name},\nLinked customer payment receipt notification from {company}:\n"
        "Customer: {customer_name}\nContract / Invoice: #{ref}\n"
        "Paid Amount: ₹{paid_amount} on {date} (Receipt: {receipt})\n"
        "Your Commission / Note: ₹{amount}\n"
        "📄 View Payments: {doc_url}\n\n"
        "Thank you! — {company}"
    ),
    # Staff Templates
    WhatsAppEventType.STAFF_SALARY: (
        "Dear {name},\nYour salary statement for {period} ({date}) from {company} is ready.\n"
        "Net Salary: ₹{amount}.\nOutstanding Balance: ₹{balance}.\n"
        "📄 View Pay Slip: {doc_url}\n\n"
        "Thank you! — {company}"
    ),
    WhatsAppEventType.STAFF_SALARY_PAYMENT: (
        "Dear {name},\nYour salary payment of ₹{amount} for {period} has been processed on {date}.\n"
        "Mode: {payment_mode} | Ref / UTR: {receipt}\nBalance Pending: ₹{balance}\n"
        "📄 View Payslip / Receipt: {doc_url}\n\n"
        "Thank you! — {company}"
    ),
    WhatsAppEventType.STAFF_ATTENDANCE: (
        "Dear {name},\nMonthly attendance report for {date} from {company}:\n"
        "Present: {present_days} days | Absent: {absent_days} days | Overtime: {overtime_hours} hrs.\n\n"
        "Please verify with HR for any queries. Thank you! — {company}"
    ),
    WhatsAppEventType.STAFF_ADVANCE: (
        "Dear {name},\nStaff advance ledger update from {company}:\n"
        "Sanctioned Advance: ₹{amount}\nRecovered this cycle: ₹{recovered_amount}\nRemaining Balance: ₹{balance}.\n\n"
        "Thank you! — {company}"
    ),
    WhatsAppEventType.STAFF_JOINING_WELCOME: (
        "Welcome to {company}, {name}!\n"
        "Employee Code: {ref}\nLogin ID: {username}\nAccess Note: {password_hint}\n"
        "Agreed Monthly / Base Rate: ₹{amount}\nPortal: {portal_url}\n"
        "📄 Profile & Salary Agreement: {doc_url}\n\n"
        "Glad to have you with us! — {company}"
    ),
    WhatsAppEventType.OVERDUE_NOTICE: (
        "Dear {name},\n"
        "URGENT PAYMENT NOTICE from {company}:\n"
        "Account / Ref: {ref}\n"
        "Overdue Amount: ₹{amount}\n"
        "{penalty_line}"
        "{due_date_line}"
        "Please clear the overdue balance immediately to avoid further charges or service interruption. Reply here for UPI payment link. — {company}"
    ),
    WhatsAppEventType.CONTRACT_SIGN_LINK: (
        "Dear {name},\n"
        "Your {plan_label} contract ({ref}) for {product} is ready for digital signature.\n"
        "Please open the link below to review terms and sign on your mobile:\n{doc_url}\n\n"
        "Thank you! — {company}"
    ),
    WhatsAppEventType.DEPOSIT_SETTLEMENT: (
        "Dear {name},\n"
        "Your {closing_plan} contract {ref} ({product}) closing & security deposit settlement summary:\n"
        "{status_line}"
        "Security Deposit Held: ₹{amount}\n"
        "{deduction_line}"
        "{deduction_reason_line}"
        "Net Refund / Remaining Deposit: ₹{net_amount}\n"
        "{balance_due_line}"
        "Mode / Ref: {payment_mode} | {receipt} ({date})\n"
        "{closing_doc_line}"
        "Thank you for choosing {company}!"
    ),
    WhatsAppEventType.QUOTATION_SHARE: (
        "Hello {name},\n"
        "Quotation / Estimate #{ref} from {company}:\n"
        "Item(s): {product}\n"
        "Estimated Amount: ₹{amount}\n"
        "{due_date_line}"
        "📄 View Quotation: {doc_url}\n\n"
        "Reply here to confirm or ask any question! — {company}"
    ),
    WhatsAppEventType.LEASE_RENEWAL_REMINDER: (
        "Dear {name},\n"
        "Your {plan_label} contract {ref} ({product}) is nearing end of tenure.\n"
        "{due_date_line}"
        "Monthly Amount: ₹{amount}\n"
        "Please let us know if you would like to renew, buy out, or schedule a return pickup. — {company}"
    ),
    WhatsAppEventType.CONTRACT_AMENDMENT: (
        "Dear {name},\n"
        "Your contract {ref} ({product}) has been updated ({status}).\n"
        "Updated Monthly / Amount: ₹{amount}\n"
        "Details: {reason}\n"
        "📄 Updated Contract: {doc_url}\n\n"
        "Thank you! — {company}"
    ),
    WhatsAppEventType.REFUND_CREDIT_NOTE: (
        "Dear {name},\n"
        "Credit Note / Refund #{ref} processed by {company} on {date}:\n"
        "Refund Amount: ₹{amount}\n"
        "Mode / Ref: {payment_mode} | {receipt}\n"
        "Reason: {reason}\n"
        "Thank you! — {company}"
    ),
    WhatsAppEventType.SUPPORT_TICKET_UPDATE: (
        "Dear {name},\n"
        "Support Ticket #{ref} update from {company}:\n"
        "Status: {status}\n"
        "Details: {reason}\n"
        "Reply to this chat if you need further assistance. — {company}"
    ),
    WhatsAppEventType.SFEMI_BATCH_COMPLETED: (
        "Congratulations {name}!\n"
        "Your SFEMI Advance EMI contract ({ref}) for {product} has completed successfully.\n"
        "{batch_line}"
        "{sfemi_id_line}"
        "Status: {status} | Settlement / Balance: ₹{balance}\n"
        "Thank you for your trust in {company}!"
    ),
    WhatsAppEventType.PICKUP_SCHEDULED: (
        "Dear {name},\n"
        "Return pickup for your {product} ({ref}) is scheduled on {delivery_date}.\n"
        "{driver_line}"
        "Please keep the item ready for handover inspection. — {company}"
    ),
    # Staff & Workshop Additions (EN)
    WhatsAppEventType.STAFF_JOB_ASSIGNED: (
        "Hello {name},\n"
        "New workshop / maintenance job assigned at {company}:\n"
        "Job Ref: #{ref}\n"
        "Work / Item: {product}\n"
        "{job_rate_line}"
        "{due_date_line}"
        "Notes: {reason}\n"
        "Please update once started / completed. — {company}"
    ),
    WhatsAppEventType.STAFF_WORKSHEET_PAYOUT: (
        "Hello {name},\n"
        "Work Sheet Payout Receipt from {company} ({date}):\n"
        "Job / Period: {ref}\n"
        "Gross Work Earned: ₹{amount}\n"
        "{deduction_line}"
        "Net Paid: ₹{net_amount} via {payment_mode} (Ref: {receipt})\n"
        "Thank you for your hard work! — {company}"
    ),
    WhatsAppEventType.STAFF_ADVANCE_GIVEN: (
        "Hello {name},\n"
        "Staff Advance Disbursed from {company} on {date}:\n"
        "Advance Given: ₹{amount} via {payment_mode} (Ref: {receipt})\n"
        "Total Pending Advance Balance: ₹{balance}\n"
        "Thank you! — {company}"
    ),
    WhatsAppEventType.STAFF_DELIVERY_TASK: (
        "Hello {name},\n"
        "Delivery / Pickup Duty Slip #{ref} ({date}):\n"
        "Customer: {customer_name}\n"
        "Items: {product}\n"
        "Amount to Collect: ₹{amount}\n"
        "{gps_line}"
        "Notes: {reason}\n"
        "Safe drive! — {company}"
    ),
    WhatsAppEventType.STAFF_LEAVE_DECISION: (
        "Hello {name},\n"
        "Your leave request ({period}) has been {status}.\n"
        "Notes: {reason}\n"
        "Contact HR for any questions. — {company}"
    ),
    WhatsAppEventType.STAFF_EXPENSE_UPDATE: (
        "Hello {name},\n"
        "Expense claim #{ref} update from {company}:\n"
        "Status: {status} | Amount: ₹{amount}\n"
        "Notes: {reason}\n"
        "Thank you! — {company}"
    ),
    WhatsAppEventType.STAFF_MATERIAL_SLIP: (
        "Hello {name},\n"
        "Workshop Material Slip #{ref} ({date}) from {company}:\n"
        "Status: {status}\n"
        "{material_line}"
        "Please keep remaining material safely for return/audit. — {company}"
    ),
    # Partner Additions (EN)
    WhatsAppEventType.PARTNER_COMMISSION_PAID: (
        "Dear Partner {name},\n"
        "Your commission payout has been PAID by {company} on {date}:\n"
        "Voucher: #{ref} | Paid Amount: ₹{amount}\n"
        "Mode: {payment_mode} | UTR / Ref: {receipt}\n"
        "Remaining Balance: ₹{balance}\n"
        "Thank you for your partnership! — {company}"
    ),
    WhatsAppEventType.PARTNER_CUSTOMER_OVERDUE: (
        "Dear Partner {name},\n"
        "Follow-up request from {company}:\n"
        "Customer: {customer_name} | Ref: {ref}\n"
        "Overdue Amount: ₹{amount}\n"
        "{due_date_line}"
        "Kindly help follow up with the customer for timely payment. — {company}"
    ),
    WhatsAppEventType.PARTNER_MONTHLY_SUMMARY: (
        "Dear Partner {name},\n"
        "Monthly Performance Summary ({period}) from {company}:\n"
        "Enrollments / Customers: {customer_count} | Active Contracts: {active_contracts}\n"
        "Commission Earned: ₹{amount}\n"
        "{customer_summary}\n"
        "Thank you for growing with {company}!"
    ),
    WhatsAppEventType.PARTNER_BENEFIT_ALERT: (
        "Dear Partner {name},\n"
        "SFEMI Monthly Promotional Benefit update from {company}:\n"
        "Customer: {customer_name}\n"
        "{batch_line}"
        "{sfemi_id_line}"
        "Month: {month}\n"
        "Benefit: Remaining future EMIs waived as per SFEMI scheme rules. — {company}"
    ),
    WhatsAppEventType.PARTNER_WELCOME: (
        "Welcome to {company}, Partner {name}!\n"
        "{partner_code_line}"
        "{commission_rate_line}"
        "Portal Login: {portal_url}\n"
        "User ID: {username}\n"
        "Access Note: {password_hint}\n\n"
        "Let us grow together! — {company}"
    ),
    WhatsAppEventType.CUSTOM: "{text}",
}

TEMPLATES_HI: dict[str, str] = {
    WhatsAppEventType.PAYMENT_RECEIPT: (
        "नमस्ते {name} जी,\n"
        "{company} में आपका ₹{amount} का भुगतान ({date}) {ref} के लिए प्राप्त हो गया है।\n"
        "रसीद नं.: {receipt}\n"
        "समय पर भुगतान के लिए धन्यवाद! — {company}"
    ),
    WhatsAppEventType.DUE_REMINDER: (
        "नमस्ते {name} जी,\n"
        "याद दिलाना: आपके {plan_label} ({ref}) की किस्त बकाया है।\n"
        "देय राशि: ₹{amount}\n"
        "अंतिम तिथि (Due Date): {due_date_display}\n"
        "{batch_line}"
        "कृपया समय पर भुगतान करें। UPI पेमेंट के लिए यहाँ रिप्लाई करें। — {company}"
    ),
    WhatsAppEventType.RENT_RECURRING_REMINDER: (
        "नमस्ते {name} जी,\n"
        "{company} की ओर से मासिक किराया (Rent) रिमाइंडर:\n"
        "कॉन्ट्रैक्ट: {ref}\n"
        "सामान: {product}\n"
        "मासिक किराया: ₹{amount}\n"
        "{recurring_day_line}"
        "अंतिम तिथि (Due Date): {due_date_display}\n\n"
        "कृपया समय पर भुगतान करें ताकि सेवा सुचारू रहे। UPI लिंक के लिए रिप्लाई करें। — {company}"
    ),
    WhatsAppEventType.OUTSTANDING_REMINDER: (
        "नमस्ते {name} जी,\n"
        "{company} की ओर से विनम्र निवेदन:\n"
        "खाता / बिल: {ref}\n"
        "कुल बकाया राशि: ₹{amount}\n"
        "{due_date_line}"
        "कृपया जल्द से जल्द भुगतान करें। UPI पेमेंट या सहायता के लिए रिप्लाई करें। — {company}"
    ),
    WhatsAppEventType.SFEMI_BATCH_ENTRY: (
        "{company} में आपका स्वागत है, {name} जी!\n"
        "आपकी SFEMI बैच एंट्री कन्फर्म हो गई है।\n"
        "कॉन्ट्रैक्ट: {ref}\n"
        "प्रोडक्ट: {product}\n"
        "{batch_line}"
        "{sfemi_id_line}"
        "अवधि: {tenure} महीने | मासिक राशि: ₹{amount}\n"
        "{due_date_line}"
        "{doc_line}\n"
        "हमारे साथ जुड़ने के लिए धन्यवाद! — {company}"
    ),
    WhatsAppEventType.SFEMI_GROUP_PROMOTION: (
        "सभी SFEMI सदस्यों ({batch_display}) को नमस्ते,\n"
        "{company} की ओर से मासिक प्रमोशनल बेनिफिट अपडेट:\n"
        "माह: {month}\n"
        "चयनित SFEMI ID: {sfemi_id}{winner_name_line}\n"
        "लाभ: SFEMI नियमों के अनुसार बाकी भविष्य की किस्तें माफ (Waived)।\n\n"
        "हार्दिक बधाई! अगले महीने की जानकारी इसी ग्रुप में दी जाएगी। — {company}"
    ),
    WhatsAppEventType.SFEMI_GROUP_DUE: (
        "सभी SFEMI सदस्यों ({batch_display}) को नमस्ते,\n"
        "{company} की ओर से मासिक किस्त अंतिम तिथि रिमाइंडर:\n"
        "माह: {month}\n"
        "अंतिम तिथि (Due Date): {due_date_display}\n"
        "{monthly_amount_line}"
        "कृपया समय पर भुगतान कर अपना SFEMI ID सक्रिय रखें। UPI के लिए शोरूम से संपर्क करें। — {company}"
    ),
    WhatsAppEventType.DRAW_WINNER: (
        "बधाई हो {name} जी!\n"
        "आपका SFEMI कॉन्ट्रैक्ट ({ref}) मासिक प्रमोशनल बेनिफिट के लिए चुना गया है।\n"
        "{batch_line}"
        "{sfemi_id_line}"
        "माह: {month}\n"
        "लाभ: SFEMI योजना नियमों के अनुसार बाकी भविष्य की किस्तें माफ (Waived) की गई हैं। हमारी टीम जल्द संपर्क करेगी। — {company}"
    ),
    WhatsAppEventType.BILL_INVOICE: (
        "नमस्ते {name} जी,\n"
        "{company} से खरीदारी के लिए धन्यवाद!\n"
        "बिल / इनवॉइस: {ref}\n"
        "दिनांक: {date}{items_line}\n"
        "कुल राशि: ₹{amount}{payment_line}{doc_line}\n\n"
        "धन्यवाद! — {company}"
    ),
    WhatsAppEventType.CONTRACT_CREATED: (
        "नमस्ते {name} जी,\n"
        "आपका {plan_label} कॉन्ट्रैक्ट {ref} ({product}) {date} को बन गया है।\n"
        "{batch_line}"
        "अवधि: {tenure} महीने | मासिक: ₹{amount}\n"
        "SFEMI ID: {sfemi_id} | स्थिति: {status}\n"
        "{due_date_line}"
        "📄 कॉन्ट्रैक्ट देखें: {doc_url}\n\n"
        "धन्यवाद! — {company}"
    ),
    WhatsAppEventType.CONTRACT_ACTIVATED: (
        "नमस्ते {name} जी,\n"
        "आपका {plan_label} कॉन्ट्रैक्ट {ref} ({product}) अब सक्रिय (ACTIVE) है।\n"
        "{batch_line}"
        "मासिक राशि: ₹{amount} | SFEMI ID: {sfemi_id}\n"
        "{due_date_line}"
        "📄 कॉन्ट्रैक्ट: {doc_url}\n\n"
        "धन्यवाद! — {company}"
    ),
    WhatsAppEventType.DELIVERY_SCHEDULED: (
        "नमस्ते {name} जी,\n"
        "आपके {product} ({ref}) की डिलीवरी {date} को तय की गई है। आने से पहले हमारी टीम कॉल करेगी। — {company}"
    ),
    WhatsAppEventType.OUT_FOR_DELIVERY: (
        "नमस्ते {name} जी,\n"
        "आपका {product} ({ref}) आज डिलीवरी के लिए निकल चुका है। कृपया अपना फोन चालू रखें। — {company}"
    ),
    WhatsAppEventType.DELIVERED: (
        "नमस्ते {name} जी,\n"
        "आपका {product} ({ref}) सफलतापूर्वक डिलीवर हो गया है। किसी भी सहायता के लिए इस चैट पर रिप्लाई करें। — {company}"
    ),
    WhatsAppEventType.HANDOVER_RETURNED: (
        "नमस्ते {name} जी,\n"
        "आपके रेंट कॉन्ट्रैक्ट {ref} का सामान ({product}) वापस प्राप्त हो गया है। जांच के बाद सिक्योरिटी डिपॉजिट सेटल किया जाएगा। — {company}"
    ),
    WhatsAppEventType.KYC_VERIFIED: (
        "नमस्ते {name} जी, आपका KYC सत्यापन पूरा हो गया है। आपका खाता तैयार है। — {company}"
    ),
    WhatsAppEventType.KYC_REJECTED: (
        "नमस्ते {name} जी, आपका KYC सत्यापन पूरा नहीं हो सका ({reason})। कृपया साफ दस्तावेज़ दोबारा भेजें। — {company}"
    ),
    WhatsAppEventType.WARRANTY_CLAIM: (
        "नमस्ते {name} जी,\n"
        "{product} (केस #{ref}) का वारंटी/रिपेयर अपडेट:\n"
        "स्थिति: {status}\nविवरण: {reason}\nअनुमान/शुल्क: ₹{amount}\n"
        "📄 सर्विस शीट: {doc_url}\n\n— {company}"
    ),
    WhatsAppEventType.SERVICE_UPDATE: (
        "नमस्ते {name} जी,\n"
        "सर्विस अपडेट #{ref} ({product}):\n"
        "स्थिति: {status} | शुल्क: ₹{amount}\nनोट: {reason}\n"
        "📄 विवरण: {doc_url}\n\nधन्यवाद! — {company}"
    ),
    WhatsAppEventType.CUSTOMER_WELCOME: (
        "{company} में आपका स्वागत है, {name} जी!\n"
        "आपकी ग्राहक प्रोफाइल बन गई है ({ref})।\n"
        "पोर्टल लॉगिन: {portal_url}\n"
        "यूजर आईडी / फोन: {username}\n"
        "पासवर्ड / एक्सेस: {password_hint}\n\n"
        "आप कभी भी अपने कॉन्ट्रैक्ट, रसीद और डिलीवरी स्टेटस देख सकते हैं। — {company}"
    ),
    WhatsAppEventType.BROCHURE_CATALOG: (
        "नमस्ते {name} जी,\n"
        "{company} की ओर से शुभकामनाएं!\n"
        "हमारा नवीनतम प्रोडक्ट ब्रोशर और कैटलॉग देखें: {doc_url}\n"
        "आसान SFEMI और रेंट/लीज प्लान के लिए हमसे संपर्क करें। — {company}"
    ),
    WhatsAppEventType.OFFER_PROMOTION: (
        "{company} में शानदार ऑफर!\n"
        "{offer_text}\n"
        "हमारे शोरूम आएं या कैटलॉग देखें: {doc_url}\n"
        "आज ही बेस्ट डील पाएं! — {company}"
    ),
    WhatsAppEventType.CRM_FOLLOW_UP: (
        "नमस्ते {name} जी,\n"
        "{product} के बारे में आपकी पूछताछ के लिए {company} से फॉलो-अप।\n"
        "बेस्ट प्राइस, SFEMI / रेंट / लीज प्लान और होम डिलीवरी के लिए हमें बताएं! — {company}"
    ),
    # Vendor Templates (Hindi)
    WhatsAppEventType.VENDOR_PO: (
        "नमस्ते {name} जी,\n"
        "{company} की ओर से परचेज ऑर्डर #{ref} संलग्न है।\n"
        "कुल राशि: ₹{amount}\n"
        "अपेक्षित डिलीवरी: {delivery_date}\n"
        "📄 ऑर्डर देखें: {doc_url}\n\n"
        "कृपया ऑर्डर प्राप्त होने और डिस्पैच शेड्यूल की पुष्टि करें। धन्यवाद! — {company}"
    ),
    WhatsAppEventType.VENDOR_PURCHASE_BILL: (
        "नमस्ते {name} जी,\n"
        "{company} द्वारा दिनांक {date} का परचेज बिल #{ref} दर्ज कर लिया गया है।\n"
        "बिल कुल: ₹{amount} | PO संदर्भ: {po_ref}\n"
        "📄 बिल देखें: {doc_url}\n\n"
        "धन्यवाद! — {company}"
    ),
    WhatsAppEventType.VENDOR_LEDGER: (
        "नमस्ते {name} जी,\n"
        "{date} तक {company} से आपका सप्लायर लेजर और बकाया विवरण:\n"
        "कुल देय बकाया: ₹{amount}\n"
        "📄 स्टेटमेंट देखें: {doc_url}\n\n"
        "किसी भी पूछताछ के लिए यहाँ रिप्लाई करें। धन्यवाद! — {company}"
    ),
    WhatsAppEventType.VENDOR_PAYMENT: (
        "नमस्ते {name} जी,\n"
        "{date} को वाउचर #{ref} के विरुद्ध {payment_mode} द्वारा ₹{amount} का भुगतान किया गया है।\n"
        "संदर्भ / रसीद: {receipt}\n"
        "📄 पेमेंट एडवाइस देखें: {doc_url}\n\n"
        "धन्यवाद! — {company}"
    ),
    # Partner Templates (Hindi)
    WhatsAppEventType.PARTNER_COMMISSION: (
        "नमस्ते पार्टनर {name} जी,\n"
        "{company} से {date} का आपका कमीशन पेआउट विवरण तैयार है।\n"
        "देय कमीशन राशि: ₹{amount}\n"
        "📄 स्टेटमेंट देखें: {doc_url}\n\n"
        "आपकी साझेदारी के लिए धन्यवाद! — {company}"
    ),
    WhatsAppEventType.PARTNER_LEDGER: (
        "नमस्ते पार्टनर {name} जी,\n"
        "{date} तक {company} से आपका पार्टनर लेजर स्टेटमेंट:\n"
        "वर्तमान बैलेंस: ₹{amount}\n"
        "📄 स्टेटमेंट देखें: {doc_url}\n\n"
        "धन्यवाद! — {company}"
    ),
    WhatsAppEventType.PARTNER_REFERRAL: (
        "नमस्ते पार्टनर {name} जी,\n"
        "{company} में नए ग्राहक नामांकन का अपडेट:\n"
        "ग्राहक: {customer_name}\nप्लान: {product}\nकॉन्ट्रैक्ट: #{ref}\nमासिक किस्त: ₹{amount}\n"
        "📄 विवरण देखें: {doc_url}\n\n"
        "धन्यवाद! — {company}"
    ),
    WhatsAppEventType.PARTNER_CUSTOMER_LIST: (
        "नमस्ते पार्टनर {name} जी,\n"
        "{company} के साथ आपके जुड़े ग्राहकों का सारांश ({date}):\n"
        "कुल ग्राहक: {customer_count} | सक्रिय कॉन्ट्रैक्ट: {active_contracts}\n"
        "{customer_summary}\n"
        "📄 पोर्टल ग्राहक सूची: {doc_url}\n\n"
        "धन्यवाद! — {company}"
    ),
    WhatsAppEventType.PARTNER_CUSTOMER_PAYMENT: (
        "नमस्ते पार्टनर {name} जी,\n"
        "{company} से जुड़े ग्राहक के भुगतान की सूचना:\n"
        "ग्राहक: {customer_name}\nकॉन्ट्रैक्ट / बिल: #{ref}\n"
        "प्राप्त भुगतान: ₹{paid_amount} ({date}, रसीद: {receipt})\n"
        "आपका कमीशन: ₹{amount}\n"
        "📄 भुगतान देखें: {doc_url}\n\n"
        "धन्यवाद! — {company}"
    ),
    # Staff Templates (Hindi)
    WhatsAppEventType.STAFF_SALARY: (
        "नमस्ते {name} जी,\n"
        "{company} से {period} ({date}) का आपका सैलरी स्टेटमेंट तैयार है।\n"
        "कुल वेतन (Net Salary): ₹{amount}\nबकाया बैलेंस: ₹{balance}\n"
        "📄 पे स्लिप देखें: {doc_url}\n\n"
        "धन्यवाद! — {company}"
    ),
    WhatsAppEventType.STAFF_SALARY_PAYMENT: (
        "नमस्ते {name} जी,\n"
        "{date} को {period} के लिए ₹{amount} का वेतन भुगतान कर दिया गया है।\n"
        "माध्यम: {payment_mode} | संदर्भ / UTR: {receipt}\nशेष बकाया: ₹{balance}\n"
        "📄 रसीद देखें: {doc_url}\n\n"
        "आपकी सेवा के लिए धन्यवाद! — {company}"
    ),
    WhatsAppEventType.STAFF_ATTENDANCE: (
        "नमस्ते {name} जी,\n"
        "{company} से {date} की मासिक उपस्थिति रिपोर्ट:\n"
        "उपस्थित: {present_days} दिन | अनुपस्थित: {absent_days} दिन | ओवरटाइम: {overtime_hours} घंटे।\n\n"
        "किसी भी सुधार के लिए HR से संपर्क करें। धन्यवाद! — {company}"
    ),
    WhatsAppEventType.STAFF_ADVANCE: (
        "नमस्ते {name} जी,\n"
        "{company} से स्टाफ एडवांस अपडेट:\n"
        "दिया गया एडवांस: ₹{amount}\nइस माह कटौती: ₹{recovered_amount}\nशेष बकाया: ₹{balance}\n\n"
        "धन्यवाद! — {company}"
    ),
    WhatsAppEventType.STAFF_JOINING_WELCOME: (
        "{company} में आपका स्वागत है, {name} जी!\n"
        "कर्मचारी कोड: {ref}\nलॉगिन आईडी: {username}\nएक्सेस नोट: {password_hint}\n"
        "तय मासिक / बेस रेट: ₹{amount}\nपोर्टल: {portal_url}\n"
        "📄 प्रोफाइल और सैलरी समझौता: {doc_url}\n\n"
        "हमारी टीम में आपका स्वागत है! — {company}"
    ),
    WhatsAppEventType.OVERDUE_NOTICE: (
        "नमस्ते {name} जी,\n"
        "{company} की ओर से आवश्यक भुगतान सूचना (OVERDUE):\n"
        "खाता / संदर्भ: {ref}\n"
        "बकाया राशि: ₹{amount}\n"
        "{penalty_line}"
        "{due_date_line}"
        "कृपया अतिरिक्त शुल्क से बचने के लिए तुरंत भुगतान करें। UPI लिंक के लिए रिप्लाई करें। — {company}"
    ),
    WhatsAppEventType.CONTRACT_SIGN_LINK: (
        "नमस्ते {name} जी,\n"
        "आपका {plan_label} कॉन्ट्रैक्ट ({ref}, {product}) डिजिटल हस्ताक्षर के लिए तैयार है।\n"
        "कृपया नीचे दिए लिंक से शर्तें पढ़कर साइन करें:\n{doc_url}\n\n"
        "धन्यवाद! — {company}"
    ),
    WhatsAppEventType.DEPOSIT_SETTLEMENT: (
        "नमस्ते {name} जी,\n"
        "आपके {closing_plan} कॉन्ट्रैक्ट {ref} ({product}) का क्लोजिंग और सिक्योरिटी डिपॉजिट सेटलमेंट विवरण:\n"
        "{status_line}"
        "जमा सिक्योरिटी डिपॉजिट: ₹{amount}\n"
        "{deduction_line}"
        "{deduction_reason_line}"
        "शुद्ध रिफंड / शेष डिपॉजिट: ₹{net_amount}\n"
        "{balance_due_line}"
        "माध्यम / संदर्भ: {payment_mode} | {receipt} ({date})\n"
        "{closing_doc_line}"
        "{company} चुनने के लिए धन्यवाद!"
    ),
    WhatsAppEventType.QUOTATION_SHARE: (
        "नमस्ते {name} जी,\n"
        "{company} से कोटेशन / अनुमान #{ref}:\n"
        "सामान: {product}\n"
        "अनुमानित राशि: ₹{amount}\n"
        "{due_date_line}"
        "📄 कोटेशन देखें: {doc_url}\n\n"
        "बुक करने या किसी सवाल के लिए यहाँ रिप्लाई करें! — {company}"
    ),
    WhatsAppEventType.LEASE_RENEWAL_REMINDER: (
        "नमस्ते {name} जी,\n"
        "आपका {plan_label} कॉन्ट्रैक्ट {ref} ({product}) समाप्त होने वाला है।\n"
        "{due_date_line}"
        "मासिक राशि: ₹{amount}\n"
        "कृपया बताएं कि आप रिन्यू, खरीद (Buyout) या रिटर्न पिकअप करना चाहते हैं। — {company}"
    ),
    WhatsAppEventType.CONTRACT_AMENDMENT: (
        "नमस्ते {name} जी,\n"
        "आपका कॉन्ट्रैक्ट {ref} ({product}) अपडेट किया गया है ({status})।\n"
        "नई मासिक / कुल राशि: ₹{amount}\n"
        "विवरण: {reason}\n"
        "📄 अपडेटेड कॉन्ट्रैक्ट: {doc_url}\n\n"
        "धन्यवाद! — {company}"
    ),
    WhatsAppEventType.REFUND_CREDIT_NOTE: (
        "नमस्ते {name} जी,\n"
        "{date} को {company} द्वारा क्रेडिट नोट / रिफंड #{ref} प्रोसेस किया गया:\n"
        "रिफंड राशि: ₹{amount}\n"
        "माध्यम / संदर्भ: {payment_mode} | {receipt}\n"
        "कारण: {reason}\n"
        "धन्यवाद! — {company}"
    ),
    WhatsAppEventType.SUPPORT_TICKET_UPDATE: (
        "नमस्ते {name} जी,\n"
        "{company} सपोर्ट टिकट #{ref} अपडेट:\n"
        "स्थिति: {status}\n"
        "विवरण: {reason}\n"
        "अधिक सहायता के लिए इस चैट पर रिप्लाई करें। — {company}"
    ),
    WhatsAppEventType.SFEMI_BATCH_COMPLETED: (
        "बधाई हो {name} जी!\n"
        "आपका SFEMI कॉन्ट्रैक्ट ({ref}, {product}) सफलतापूर्वक पूरा हो गया है।\n"
        "{batch_line}"
        "{sfemi_id_line}"
        "स्थिति: {status} | शेष बैलेंस: ₹{balance}\n"
        "{company} पर विश्वास के लिए धन्यवाद!"
    ),
    WhatsAppEventType.PICKUP_SCHEDULED: (
        "नमस्ते {name} जी,\n"
        "आपके {product} ({ref}) का रिटर्न पिकअप {delivery_date} को तय किया गया है।\n"
        "{driver_line}"
        "कृपया सामान निरीक्षण के लिए तैयार रखें। — {company}"
    ),
    # Staff & Workshop Additions (HI)
    WhatsAppEventType.STAFF_JOB_ASSIGNED: (
        "नमस्ते {name} जी,\n"
        "{company} में नया वर्कशॉप / मेंटेनेंस काम सौंपा गया है:\n"
        "जॉब नं.: #{ref}\n"
        "काम / सामान: {product}\n"
        "{job_rate_line}"
        "{due_date_line}"
        "नोट: {reason}\n"
        "काम शुरू/पूरा होने पर अपडेट दें। — {company}"
    ),
    WhatsAppEventType.STAFF_WORKSHEET_PAYOUT: (
        "नमस्ते {name} जी,\n"
        "{company} से वर्क शीट पेआउट रसीद ({date}):\n"
        "जॉब / अवधि: {ref}\n"
        "कुल काम की कमाई: ₹{amount}\n"
        "{deduction_line}"
        "शुद्ध भुगतान: ₹{net_amount} ({payment_mode}, संदर्भ: {receipt})\n"
        "आपकी मेहनत के लिए धन्यवाद! — {company}"
    ),
    WhatsAppEventType.STAFF_ADVANCE_GIVEN: (
        "नमस्ते {name} जी,\n"
        "{date} को {company} से स्टाफ एडवांस दिया गया:\n"
        "एडवांस राशि: ₹{amount} ({payment_mode}, संदर्भ: {receipt})\n"
        "कुल बकाया एडवांस: ₹{balance}\n"
        "धन्यवाद! — {company}"
    ),
    WhatsAppEventType.STAFF_DELIVERY_TASK: (
        "नमस्ते {name} जी,\n"
        "डिलीवरी / पिकअप ड्यूटी स्लिप #{ref} ({date}):\n"
        "ग्राहक: {customer_name}\n"
        "सामान: {product}\n"
        "लेने योग्य राशि: ₹{amount}\n"
        "{gps_line}"
        "नोट: {reason}\n"
        "सुरक्षित यात्रा! — {company}"
    ),
    WhatsAppEventType.STAFF_LEAVE_DECISION: (
        "नमस्ते {name} जी,\n"
        "आपकी छुट्टी ({period}) का अनुरोध {status} कर दिया गया है।\n"
        "नोट: {reason}\n"
        "किसी भी सवाल के लिए HR से संपर्क करें। — {company}"
    ),
    WhatsAppEventType.STAFF_EXPENSE_UPDATE: (
        "नमस्ते {name} जी,\n"
        "खर्च क्लेम #{ref} का अपडेट ({company}):\n"
        "स्थिति: {status} | राशि: ₹{amount}\n"
        "नोट: {reason}\n"
        "धन्यवाद! — {company}"
    ),
    WhatsAppEventType.STAFF_MATERIAL_SLIP: (
        "नमस्ते {name} जी,\n"
        "वर्कशॉप मटेरियल स्लिप #{ref} ({date}) - {company}:\n"
        "स्थिति: {status}\n"
        "{material_line}"
        "कृपया बचा हुआ सामान वापसी/हिसाब के लिए संभाल कर रखें। — {company}"
    ),
    # Partner Additions (HI)
    WhatsAppEventType.PARTNER_COMMISSION_PAID: (
        "नमस्ते पार्टनर {name} जी,\n"
        "{date} को {company} द्वारा आपका कमीशन भुगतान पूरा कर दिया गया है:\n"
        "वाउचर: #{ref} | भुगतान राशि: ₹{amount}\n"
        "माध्यम: {payment_mode} | UTR / संदर्भ: {receipt}\n"
        "शेष बैलेंस: ₹{balance}\n"
        "धन्यवाद! — {company}"
    ),
    WhatsAppEventType.PARTNER_CUSTOMER_OVERDUE: (
        "नमस्ते पार्टनर {name} जी,\n"
        "{company} की ओर से फॉलो-अप अनुरोध:\n"
        "ग्राहक: {customer_name} | संदर्भ: {ref}\n"
        "बकाया राशि: ₹{amount}\n"
        "{due_date_line}"
        "कृपया समय पर भुगतान के लिए ग्राहक से संपर्क करें। — {company}"
    ),
    WhatsAppEventType.PARTNER_MONTHLY_SUMMARY: (
        "नमस्ते पार्टनर {name} जी,\n"
        "मासिक प्रदर्शन रिपोर्ट ({period}) - {company}:\n"
        "कुल ग्राहक: {customer_count} | सक्रिय कॉन्ट्रैक्ट: {active_contracts}\n"
        "अर्जित कमीशन: ₹{amount}\n"
        "{customer_summary}\n"
        "साथ आगे बढ़ने के लिए धन्यवाद! — {company}"
    ),
    WhatsAppEventType.PARTNER_BENEFIT_ALERT: (
        "नमस्ते पार्टनर {name} जी,\n"
        "{company} से SFEMI मासिक प्रमोशनल बेनिफिट अपडेट:\n"
        "ग्राहक: {customer_name}\n"
        "{batch_line}"
        "{sfemi_id_line}"
        "माह: {month}\n"
        "लाभ: SFEMI नियमों के अनुसार बाकी भविष्य की किस्तें माफ (Waived)। — {company}"
    ),
    WhatsAppEventType.PARTNER_WELCOME: (
        "{company} में आपका स्वागत है, पार्टनर {name} जी!\n"
        "{partner_code_line}"
        "{commission_rate_line}"
        "पोर्टल लॉगिन: {portal_url}\n"
        "यूजर आईडी: {username}\n"
        "एक्सेस नोट: {password_hint}\n\n"
        "आइए साथ मिलकर आगे बढ़ें! — {company}"
    ),
}

TEMPLATES_BN: dict[str, str] = {
    WhatsAppEventType.PAYMENT_RECEIPT: (
        "নমস্কার {name},\n"
        "{company}-এ আপনার ₹{amount} টাকা পেমেন্ট ({date}) {ref}-এর জন্য পাওয়া গেছে।\n"
        "রশিদ নং: {receipt}\n"
        "সময়মতো পেমেন্টের জন্য ধন্যবাদ! — {company}"
    ),
    WhatsAppEventType.DUE_REMINDER: (
        "নমস্কার {name},\n"
        "মনে করিয়ে দেওয়া: আপনার {plan_label} ({ref})-এর কিস্তি বাকি আছে।\n"
        "দেয় টাকা: ₹{amount}\n"
        "শেষ তারিখ (Due Date): {due_date_display}\n"
        "{batch_line}"
        "দয়া করে সময়মতো পেমেন্ট করুন। UPI পেমেন্টের জন্য এখানে রিপ্লাই করুন। — {company}"
    ),
    WhatsAppEventType.RENT_RECURRING_REMINDER: (
        "নমস্কার {name},\n"
        "{company} থেকে মাসিক ভাড়া (Rent) রিমাইন্ডার:\n"
        "চুক্তি: {ref}\n"
        "পণ্য: {product}\n"
        "মাসিক ভাড়া: ₹{amount}\n"
        "{recurring_day_line}"
        "শেষ তারিখ (Due Date): {due_date_display}\n\n"
        "নিরবচ্ছিন্ন পরিষেবার জন্য শেষ তারিখের মধ্যে পেমেন্ট করুন। UPI লিঙ্কের জন্য রিপ্লাই করুন। — {company}"
    ),
    WhatsAppEventType.OUTSTANDING_REMINDER: (
        "নমস্কার {name},\n"
        "{company} থেকে বিনীত অনুরোধ:\n"
        "অ্যাকাউন্ট / বিল: {ref}\n"
        "মোট বকেয়া: ₹{amount}\n"
        "{due_date_line}"
        "অনুগ্রহ করে দ্রুত পেমেন্ট পরিশোধ করুন। UPI পেমেন্ট বা সাহায্যের জন্য রিপ্লাই করুন। — {company}"
    ),
    WhatsAppEventType.SFEMI_BATCH_ENTRY: (
        "{company}-এ স্বাগতম, {name}!\n"
        "আপনার SFEMI ব্যাচ এন্ট্রি কনফার্ম হয়েছে।\n"
        "চুক্তি: {ref}\n"
        "পণ্য: {product}\n"
        "{batch_line}"
        "{sfemi_id_line}"
        "মেয়াদ: {tenure} মাস | মাসিক কিস্তি: ₹{amount}\n"
        "{due_date_line}"
        "{doc_line}\n"
        "আমাদের সাথে যুক্ত হওয়ার জন্য ধন্যবাদ! — {company}"
    ),
    WhatsAppEventType.SFEMI_GROUP_PROMOTION: (
        "সম্মানিত SFEMI সদস্যবৃন্দ ({batch_display}),\n"
        "{company} থেকে মাসিক প্রোমোশনাল বেনিফিট আপডেট:\n"
        "মাস: {month}\n"
        "নির্বাচিত SFEMI ID: {sfemi_id}{winner_name_line}\n"
        "সুবিধা: SFEMI নিয়ম অনুযায়ী বাকি ভবিষ্যতের কিস্তি মকুব (Waived)।\n\n"
        "আন্তরিক অভিনন্দন! পরবর্তী মাসের আপডেট এই গ্রুপেই জানানো হবে। — {company}"
    ),
    WhatsAppEventType.SFEMI_GROUP_DUE: (
        "সম্মানিত SFEMI সদস্যবৃন্দ ({batch_display}),\n"
        "{company} থেকে মাসিক কিস্তির শেষ তারিখ রিমাইন্ডার:\n"
        "মাস: {month}\n"
        "শেষ তারিখ (Due Date): {due_date_display}\n"
        "{monthly_amount_line}"
        "সময়মতো পেমেন্ট করে আপনার SFEMI ID সক্রিয় রাখুন। UPI-এর জন্য শোরুমে যোগাযোগ করুন। — {company}"
    ),
    WhatsAppEventType.DRAW_WINNER: (
        "অভিনন্দন {name}!\n"
        "আপনার SFEMI চুক্তি ({ref}) মাসিক প্রোমোশনাল বেনিফিটের জন্য নির্বাচিত হয়েছে।\n"
        "{batch_line}"
        "{sfemi_id_line}"
        "মাস: {month}\n"
        "সুবিধা: SFEMI নিয়ম অনুযায়ী বাকি ভবিষ্যতের কিস্তি মকুব (Waived) করা হয়েছে। আমাদের টিম শীঘ্রই যোগাযোগ করবে। — {company}"
    ),
    WhatsAppEventType.BILL_INVOICE: (
        "নমস্কার {name},\n"
        "{company} থেকে কেনাকাটার জন্য ধন্যবাদ!\n"
        "বিল / ইনভয়েস: {ref}\n"
        "তারিখ: {date}{items_line}\n"
        "মোট টাকা: ₹{amount}{payment_line}{doc_line}\n\n"
        "ধন্যবাদ! — {company}"
    ),
    WhatsAppEventType.CONTRACT_CREATED: (
        "নমস্কার {name},\n"
        "আপনার {plan_label} চুক্তি {ref} ({product}) {date} তারিখে তৈরি হয়েছে।\n"
        "{batch_line}"
        "মেয়াদ: {tenure} মাস | মাসিক: ₹{amount}\n"
        "SFEMI ID: {sfemi_id} | অবস্থা: {status}\n"
        "{due_date_line}"
        "📄 চুক্তি দেখুন: {doc_url}\n\n"
        "ধন্যবাদ! — {company}"
    ),
    WhatsAppEventType.CONTRACT_ACTIVATED: (
        "নমস্কার {name},\n"
        "আপনার {plan_label} চুক্তি {ref} ({product}) এখন সক্রিয় (ACTIVE)।\n"
        "{batch_line}"
        "মাসিক টাকা: ₹{amount} | SFEMI ID: {sfemi_id}\n"
        "{due_date_line}"
        "📄 চুক্তি: {doc_url}\n\n"
        "ধন্যবাদ! — {company}"
    ),
    WhatsAppEventType.DELIVERY_SCHEDULED: (
        "নমস্কার {name},\n"
        "আপনার {product} ({ref})-এর ডেলিভারি {date} তারিখে নির্ধারিত হয়েছে। আসার আগে আমাদের টিম ফোন করবে। — {company}"
    ),
    WhatsAppEventType.OUT_FOR_DELIVERY: (
        "নমস্কার {name},\n"
        "আপনার {product} ({ref}) আজ ডেলিভারির জন্য বেরিয়ে গেছে। অনুগ্রহ করে ফোন চালু রাখুন। — {company}"
    ),
    WhatsAppEventType.DELIVERED: (
        "নমস্কার {name},\n"
        "আপনার {product} ({ref}) সফলভাবে ডেলিভারি হয়েছে। যেকোনো সাহায্যের জন্য এখানে রিপ্লাই করুন। — {company}"
    ),
    WhatsAppEventType.HANDOVER_RETURNED: (
        "নমস্কার {name},\n"
        "আপনার রেন্ট চুক্তি {ref}-এর পণ্য ({product}) ফেরত পাওয়া গেছে। যাচাইয়ের পর সিকিউরিটি ডিপোজিট নিষ্পত্তি হবে। — {company}"
    ),
    WhatsAppEventType.KYC_VERIFIED: (
        "নমস্কার {name}, আপনার KYC যাচাই সম্পন্ন হয়েছে। আপনার অ্যাকাউন্ট প্রস্তুত। — {company}"
    ),
    WhatsAppEventType.KYC_REJECTED: (
        "নমস্কার {name}, আপনার KYC যাচাই সম্পন্ন হয়নি ({reason})। অনুগ্রহ করে পরিষ্কার কপি পুনরায় পাঠান। — {company}"
    ),
    WhatsAppEventType.WARRANTY_CLAIM: (
        "নমস্কার {name},\n"
        "{product} (কেস #{ref}) ওয়ারেন্টি/রিপেয়ার আপডেট:\n"
        "অবস্থা: {status}\nবিবরণ: {reason}\nআনুমানিক খরচ: ₹{amount}\n"
        "📄 সার্ভিস শিট: {doc_url}\n\n— {company}"
    ),
    WhatsAppEventType.SERVICE_UPDATE: (
        "নমস্কার {name},\n"
        "সার্ভিস আপডেট #{ref} ({product}):\n"
        "অবস্থা: {status} | খরচ: ₹{amount}\nনোট: {reason}\n"
        "📄 বিবরণ: {doc_url}\n\nধন্যবাদ! — {company}"
    ),
    WhatsAppEventType.CUSTOMER_WELCOME: (
        "{company}-এ স্বাগতম, {name}!\n"
        "আপনার গ্রাহক প্রোফাইল তৈরি হয়েছে ({ref})।\n"
        "পোর্টাল লগইন: {portal_url}\n"
        "ইউজার আইডি / ফোন: {username}\n"
        "পাসওয়ার্ড / অ্যাক্সেস: {password_hint}\n\n"
        "আপনি যেকোনো সময় চুক্তি, রশিদ ও ডেলিভারি স্ট্যাটাস দেখতে পারবেন। — {company}"
    ),
    WhatsAppEventType.BROCHURE_CATALOG: (
        "নমস্কার {name},\n"
        "{company} থেকে শুভেচ্ছা!\n"
        "আমাদের নতুন পণ্যের ব্রোশার ও ক্যাটালগ দেখুন: {doc_url}\n"
        "সহজ SFEMI এবং রেন্ট/লিজ প্ল্যানের জন্য আমাদের সাথে যোগাযোগ করুন। — {company}"
    ),
    WhatsAppEventType.OFFER_PROMOTION: (
        "{company}-এ দারুণ অফার!\n"
        "{offer_text}\n"
        "আমাদের শোরুমে আসুন বা ক্যাটালগ দেখুন: {doc_url}\n"
        "আজই সেরা ডিল সংগ্রহ করুন! — {company}"
    ),
    WhatsAppEventType.CRM_FOLLOW_UP: (
        "নমস্কার {name},\n"
        "{product} সম্পর্কে আপনার অনুসন্ধানের জন্য {company} থেকে ফলো-আপ।\n"
        "সেরা দাম, SFEMI / রেন্ট / লিজ প্ল্যান ও হোম ডেলিভারির জন্য আমাদের জানান! — {company}"
    ),
    # Vendor Templates (Bengali)
    WhatsAppEventType.VENDOR_PO: (
        "নমস্কার {name},\n"
        "{company} থেকে পারচেজ অর্ডার #{ref} পাঠানো হলো।\n"
        "মোট টাকা: ₹{amount}\n"
        "সম্ভাব্য ডেলিভারি: {delivery_date}\n"
        "📄 অর্ডার দেখুন: {doc_url}\n\n"
        "অনুগ্রহ করে প্রাপ্তি ও ডিসপ্যাচ সময়সূচী নিশ্চিত করুন। ধন্যবাদ! — {company}"
    ),
    WhatsAppEventType.VENDOR_PURCHASE_BILL: (
        "নমস্কার {name},\n"
        "{company} কর্তৃক {date} তারিখের পারচেজ বিল #{ref} নথিভুক্ত হয়েছে।\n"
        "মোট বিল: ₹{amount} | PO রেফারেন্স: {po_ref}\n"
        "📄 বিল দেখুন: {doc_url}\n\n"
        "ধন্যবাদ! — {company}"
    ),
    WhatsAppEventType.VENDOR_LEDGER: (
        "নমস্কার {name},\n"
        "{date} পর্যন্ত {company} থেকে আপনার সাপ্লায়ার লেজার ও বকেয়া বিবরণ:\n"
        "মোট প্রদেয় বকেয়া: ₹{amount}\n"
        "📄 স্টেটমেন্ট দেখুন: {doc_url}\n\n"
        "যেকোনো প্রশ্নের জন্য এখানে রিপ্লাই করুন। ধন্যবাদ! — {company}"
    ),
    WhatsAppEventType.VENDOR_PAYMENT: (
        "নমস্কার {name},\n"
        "{date} তারিখে ভাউচার #{ref}-এর বিপরীতে {payment_mode} মাধ্যমে ₹{amount} পেমেন্ট করা হয়েছে।\n"
        "রেফারেন্স / রশিদ: {receipt}\n"
        "📄 পেমেন্ট অ্যাডভাইস দেখুন: {doc_url}\n\n"
        "ধন্যবাদ! — {company}"
    ),
    # Partner Templates (Bengali)
    WhatsAppEventType.PARTNER_COMMISSION: (
        "নমস্কার পার্টনার {name},\n"
        "{company} থেকে {date} তারিখের আপনার কমিশন পেআউট বিবরণ প্রস্তুত।\n"
        "প্রদেয় কমিশন: ₹{amount}\n"
        "📄 স্টেটমেন্ট দেখুন: {doc_url}\n\n"
        "আপনার অংশীদারিত্বের জন্য ধন্যবাদ! — {company}"
    ),
    WhatsAppEventType.PARTNER_LEDGER: (
        "নমস্কার পার্টনার {name},\n"
        "{date} পর্যন্ত {company} থেকে আপনার পার্টনার লেজার স্টেটমেন্ট:\n"
        "বর্তমান ব্যালেন্স: ₹{amount}\n"
        "📄 স্টেটমেন্ট দেখুন: {doc_url}\n\n"
        "ধন্যবাদ! — {company}"
    ),
    WhatsAppEventType.PARTNER_REFERRAL: (
        "নমস্কার পার্টনার {name},\n"
        "{company}-এ নতুন গ্রাহক অন্তর্ভুক্তির আপডেট:\n"
        "গ্রাহক: {customer_name}\nপ্ল্যান: {product}\nচুক্তি: #{ref}\nমাসিক কিস্তি: ₹{amount}\n"
        "📄 বিবরণ দেখুন: {doc_url}\n\n"
        "ধন্যবাদ! — {company}"
    ),
    WhatsAppEventType.PARTNER_CUSTOMER_LIST: (
        "নমস্কার পার্টনার {name},\n"
        "{company}-এ আপনার যুক্ত গ্রাহকদের সারাংশ ({date}):\n"
        "মোট গ্রাহক: {customer_count} | সক্রিয় চুক্তি: {active_contracts}\n"
        "{customer_summary}\n"
        "📄 পোর্টাল গ্রাহক তালিকা: {doc_url}\n\n"
        "ধন্যবাদ! — {company}"
    ),
    WhatsAppEventType.PARTNER_CUSTOMER_PAYMENT: (
        "নমস্কার পার্টনার {name},\n"
        "{company} থেকে যুক্ত গ্রাহকের পেমেন্ট প্রাপ্তির তথ্য:\n"
        "গ্রাহক: {customer_name}\nচুক্তি / বিল: #{ref}\n"
        "প্রাপ্ত পেমেন্ট: ₹{paid_amount} ({date}, রশিদ: {receipt})\n"
        "আপনার কমিশন: ₹{amount}\n"
        "📄 পেমেন্ট দেখুন: {doc_url}\n\n"
        "ধন্যবাদ! — {company}"
    ),
    # Staff Templates (Bengali)
    WhatsAppEventType.STAFF_SALARY: (
        "নমস্কার {name},\n"
        "{company} থেকে {period} ({date})-এর আপনার বেতন স্লিপ প্রস্তুত।\n"
        "মোট বেতন (Net Salary): ₹{amount}\nবকেয়া ব্যালেন্স: ₹{balance}\n"
        "📄 পে স্লিপ দেখুন: {doc_url}\n\n"
        "ধন্যবাদ! — {company}"
    ),
    WhatsAppEventType.STAFF_SALARY_PAYMENT: (
        "নমস্কার {name},\n"
        "{date} তারিখে {period}-এর জন্য ₹{amount} বেতন প্রদান করা হয়েছে।\n"
        "মাধ্যম: {payment_mode} | রেফারেন্স / UTR: {receipt}\nবাকি ব্যালেন্স: ₹{balance}\n"
        "📄 রশিদ দেখুন: {doc_url}\n\n"
        "আপনার সেবার জন্য ধন্যবাদ! — {company}"
    ),
    WhatsAppEventType.STAFF_ATTENDANCE: (
        "নমস্কার {name},\n"
        "{company} থেকে {date}-এর মাসিক উপস্থিতি রিপোর্ট:\n"
        "উপস্থিত: {present_days} দিন | অনুপস্থিত: {absent_days} দিন | ওভারটাইম: {overtime_hours} ঘন্টা।\n\n"
        "কোনো সংশোধনের জন্য HR-এ যোগাযোগ করুন। ধন্যবাদ! — {company}"
    ),
    WhatsAppEventType.STAFF_ADVANCE: (
        "নমস্কার {name},\n"
        "{company} থেকে স্টাফ অ্যাডভান্স আপডেট:\n"
        "প্রদত্ত অ্যাডভান্স: ₹{amount}\nএই মাসে কাটা: ₹{recovered_amount}\nবাকি ব্যালেন্স: ₹{balance}\n\n"
        "ধন্যবাদ! — {company}"
    ),
    WhatsAppEventType.STAFF_JOINING_WELCOME: (
        "{company}-এ স্বাগতম, {name}!\n"
        "কর্মচারী কোড: {ref}\nলগইন আইডি: {username}\nঅ্যাক্সেস নোট: {password_hint}\n"
        "নির্ধারিত মাসিক / বেস রেট: ₹{amount}\nপোর্টাল: {portal_url}\n"
        "📄 প্রোফাইল ও বেতন চুক্তি: {doc_url}\n\n"
        "আমাদের টিমে আপনাকে স্বাগতম! — {company}"
    ),
    WhatsAppEventType.OVERDUE_NOTICE: (
        "নমস্কার {name},\n"
        "{company} থেকে জরুরি পেমেন্ট নোটিশ (OVERDUE):\n"
        "অ্যাকাউন্ট / রেফারেন্স: {ref}\n"
        "বকেয়া টাকা: ₹{amount}\n"
        "{penalty_line}"
        "{due_date_line}"
        "অতিরিক্ত চার্জ এড়াতে দ্রুত পেমেন্ট পরিশোধ করুন। UPI লিঙ্কের জন্য রিপ্লাই করুন। — {company}"
    ),
    WhatsAppEventType.CONTRACT_SIGN_LINK: (
        "নমস্কার {name},\n"
        "আপনার {plan_label} চুক্তি ({ref}, {product}) ডিজিটাল স্বাক্ষরের জন্য প্রস্তুত।\n"
        "নিচের লিঙ্কে ক্লিক করে শর্ত দেখে স্বাক্ষর করুন:\n{doc_url}\n\n"
        "ধন্যবাদ! — {company}"
    ),
    WhatsAppEventType.DEPOSIT_SETTLEMENT: (
        "নমস্কার {name},\n"
        "আপনার {closing_plan} চুক্তি {ref} ({product})-এর ক্লোজিং ও সিকিউরিটি ডিপোজিট নিষ্পত্তির বিবরণ:\n"
        "{status_line}"
        "জমা সিকিউরিটি ডিপোজিট: ₹{amount}\n"
        "{deduction_line}"
        "{deduction_reason_line}"
        "নিট রিফান্ড / বাকি ডিপোজিট: ₹{net_amount}\n"
        "{balance_due_line}"
        "মাধ্যম / রেফারেন্স: {payment_mode} | {receipt} ({date})\n"
        "{closing_doc_line}"
        "{company} বেছে নেওয়ার জন্য ধন্যবাদ!"
    ),
    WhatsAppEventType.QUOTATION_SHARE: (
        "নমস্কার {name},\n"
        "{company} থেকে কোটেশন / এস্টিমেট #{ref}:\n"
        "পণ্য: {product}\n"
        "আনুমানিক মূল্য: ₹{amount}\n"
        "{due_date_line}"
        "📄 কোটেশন দেখুন: {doc_url}\n\n"
        "বুক করতে বা যেকোনো প্রশ্নের জন্য এখানে রিপ্লাই করুন! — {company}"
    ),
    WhatsAppEventType.LEASE_RENEWAL_REMINDER: (
        "নমস্কার {name},\n"
        "আপনার {plan_label} চুক্তি {ref} ({product}) মেয়াদ শেষ হতে চলেছে।\n"
        "{due_date_line}"
        "মাসিক টাকা: ₹{amount}\n"
        "আপনি কি রিনিউ, ক্রয় (Buyout), নাকি রিটার্ন পিকআপ চান অনুগ্রহ করে জানান। — {company}"
    ),
    WhatsAppEventType.CONTRACT_AMENDMENT: (
        "নমস্কার {name},\n"
        "আপনার চুক্তি {ref} ({product}) আপডেট হয়েছে ({status})।\n"
        "নতুন মাসিক / মোট টাকা: ₹{amount}\n"
        "বিবরণ: {reason}\n"
        "📄 আপডেটেড চুক্তি: {doc_url}\n\n"
        "ধন্যবাদ! — {company}"
    ),
    WhatsAppEventType.REFUND_CREDIT_NOTE: (
        "নমস্কার {name},\n"
        "{date} তারিখে {company} কর্তৃক ক্রেডিট নোট / রিফান্ড #{ref} প্রসেস করা হয়েছে:\n"
        "রিফান্ড টাকা: ₹{amount}\n"
        "মাধ্যম / রেফারেন্স: {payment_mode} | {receipt}\n"
        "কারণ: {reason}\n"
        "ধন্যবাদ! — {company}"
    ),
    WhatsAppEventType.SUPPORT_TICKET_UPDATE: (
        "নমস্কার {name},\n"
        "{company} সাপোর্ট টিকিট #{ref} আপডেট:\n"
        "অবস্থা: {status}\n"
        "বিবরণ: {reason}\n"
        "আরও সাহায্যের জন্য এই চ্যাটে রিপ্লাই করুন। — {company}"
    ),
    WhatsAppEventType.SFEMI_BATCH_COMPLETED: (
        "অভিনন্দন {name}!\n"
        "আপনার SFEMI চুক্তি ({ref}, {product}) সফলভাবে সম্পন্ন হয়েছে।\n"
        "{batch_line}"
        "{sfemi_id_line}"
        "অবস্থা: {status} | বাকি ব্যালেন্স: ₹{balance}\n"
        "{company}-এর ওপর আস্থার জন্য ধন্যবাদ!"
    ),
    WhatsAppEventType.PICKUP_SCHEDULED: (
        "নমস্কার {name},\n"
        "আপনার {product} ({ref})-এর রিটার্ন পিকআপ {delivery_date} তারিখে নির্ধারিত হয়েছে।\n"
        "{driver_line}"
        "অনুগ্রহ করে পণ্যটি যাচাইয়ের জন্য প্রস্তুত রাখুন। — {company}"
    ),
    # Staff & Workshop Additions (BN)
    WhatsAppEventType.STAFF_JOB_ASSIGNED: (
        "নমস্কার {name},\n"
        "{company}-এ নতুন ওয়ার্কশপ / মেইনটেন্যান্স কাজ দেওয়া হয়েছে:\n"
        "জব নং: #{ref}\n"
        "কাজ / পণ্য: {product}\n"
        "{job_rate_line}"
        "{due_date_line}"
        "নোট: {reason}\n"
        "কাজ শুরু/শেষ হলে আপডেট দিন। — {company}"
    ),
    WhatsAppEventType.STAFF_WORKSHEET_PAYOUT: (
        "নমস্কার {name},\n"
        "{company} থেকে ওয়ার্ক শিট পেআউট রশিদ ({date}):\n"
        "জব / সময়কাল: {ref}\n"
        "মোট কাজের আয়: ₹{amount}\n"
        "{deduction_line}"
        "নিট প্রদত্ত: ₹{net_amount} ({payment_mode}, রেফারেন্স: {receipt})\n"
        "আপনার পরিশ্রমের জন্য ধন্যবাদ! — {company}"
    ),
    WhatsAppEventType.STAFF_ADVANCE_GIVEN: (
        "নমস্কার {name},\n"
        "{date} তারিখে {company} থেকে স্টাফ অ্যাডভান্স দেওয়া হয়েছে:\n"
        "প্রদত্ত অ্যাডভান্স: ₹{amount} ({payment_mode}, রেফারেন্স: {receipt})\n"
        "মোট বাকি অ্যাডভান্স: ₹{balance}\n"
        "ধন্যবাদ! — {company}"
    ),
    WhatsAppEventType.STAFF_DELIVERY_TASK: (
        "নমস্কার {name},\n"
        "ডেলিভারি / পিকআপ ডিউটি স্লিপ #{ref} ({date}):\n"
        "গ্রাহক: {customer_name}\n"
        "পণ্য: {product}\n"
        "সংগ্রহযোগ্য টাকা: ₹{amount}\n"
        "{gps_line}"
        "নোট: {reason}\n"
        "সাবধানে গাড়ি চালান! — {company}"
    ),
    WhatsAppEventType.STAFF_LEAVE_DECISION: (
        "নমস্কার {name},\n"
        "আপনার ছুটির আবেদন ({period}) {status} করা হয়েছে।\n"
        "নোট: {reason}\n"
        "যেকোনো প্রশ্নের জন্য HR-এ যোগাযোগ করুন। — {company}"
    ),
    WhatsAppEventType.STAFF_EXPENSE_UPDATE: (
        "নমস্কার {name},\n"
        "খরচ ক্লেম #{ref} আপডেট ({company}):\n"
        "অবস্থা: {status} | টাকা: ₹{amount}\n"
        "নোট: {reason}\n"
        "ধন্যবাদ! — {company}"
    ),
    WhatsAppEventType.STAFF_MATERIAL_SLIP: (
        "নমস্কার {name},\n"
        "ওয়ার্কশপ মেটেরিয়াল স্লিপ #{ref} ({date}) - {company}:\n"
        "অবস্থা: {status}\n"
        "{material_line}"
        "বাকি মালপত্র ফেরত/হিসাবের জন্য যত্নে রাখুন। — {company}"
    ),
    # Partner Additions (BN)
    WhatsAppEventType.PARTNER_COMMISSION_PAID: (
        "নমস্কার পার্টনার {name},\n"
        "{date} তারিখে {company} থেকে আপনার কমিশন পেমেন্ট সম্পন্ন হয়েছে:\n"
        "ভাউচার: #{ref} | প্রদত্ত টাকা: ₹{amount}\n"
        "মাধ্যম: {payment_mode} | UTR / রেফারেন্স: {receipt}\n"
        "বাকি ব্যালেন্স: ₹{balance}\n"
        "ধন্যবাদ! — {company}"
    ),
    WhatsAppEventType.PARTNER_CUSTOMER_OVERDUE: (
        "নমস্কার পার্টনার {name},\n"
        "{company} থেকে ফলো-আপ অনুরোধ:\n"
        "গ্রাহক: {customer_name} | রেফারেন্স: {ref}\n"
        "বকেয়া টাকা: ₹{amount}\n"
        "{due_date_line}"
        "অনুগ্রহ করে সময়মতো পেমেন্টের জন্য গ্রাহকের সাথে যোগাযোগ করুন। — {company}"
    ),
    WhatsAppEventType.PARTNER_MONTHLY_SUMMARY: (
        "নমস্কার পার্টনার {name},\n"
        "মাসিক পারফরম্যান্স রিপোর্ট ({period}) - {company}:\n"
        "মোট গ্রাহক: {customer_count} | সক্রিয় চুক্তি: {active_contracts}\n"
        "অর্জিত কমিশন: ₹{amount}\n"
        "{customer_summary}\n"
        "একসাথে এগিয়ে যাওয়ার জন্য ধন্যবাদ! — {company}"
    ),
    WhatsAppEventType.PARTNER_BENEFIT_ALERT: (
        "নমস্কার পার্টনার {name},\n"
        "{company} থেকে SFEMI মাসিক প্রোমোশনাল বেনিফিট আপডেট:\n"
        "গ্রাহক: {customer_name}\n"
        "{batch_line}"
        "{sfemi_id_line}"
        "মাস: {month}\n"
        "সুবিধা: SFEMI নিয়ম অনুযায়ী বাকি ভবিষ্যতের কিস্তি মকুব (Waived)। — {company}"
    ),
    WhatsAppEventType.PARTNER_WELCOME: (
        "{company}-এ স্বাগতম, পার্টনার {name}!\n"
        "{partner_code_line}"
        "{commission_rate_line}"
        "পোর্টাল লগইন: {portal_url}\n"
        "ইউজার আইডি: {username}\n"
        "অ্যাক্সেস নোট: {password_hint}\n\n"
        "চলুন একসাথে এগিয়ে যাই! — {company}"
    ),
}

TEMPLATE_SETS: dict[str, dict[str, str]] = {
    "en": TEMPLATES,
    "hi": TEMPLATES_HI,
    "bn": TEMPLATES_BN,
}

PLAN_LABELS = {"EMI": "SFEMI Advance EMI", "RENT": "rent", "LEASE": "lease"}


class _SafeDict(dict):
    """format_map helper: an unknown placeholder renders as a dash, never KeyError."""

    def __missing__(self, key):
        return "—"


def normalize_phone_e164(raw: str | None) -> str:
    """E.164 without '+'. Bare 10-digit numbers are Indian mobiles, so prefix 91."""
    digits = "".join(ch for ch in (raw or "") if ch.isdigit())
    if len(digits) == 10:
        return f"91{digits}"
    if len(digits) == 11 and digits.startswith("0"):
        return f"91{digits[1:]}"
    return digits


def company_name() -> str:
    try:
        from business_setup.models import BusinessProfile

        profile = BusinessProfile.get_current()
    except Exception:  # pragma: no cover - profile table missing in odd setups
        profile = None
    if profile is None:
        return DEFAULT_COMPANY
    for attr in ("display_name", "trade_name", "business_name", "legal_name", "name"):
        value = (getattr(profile, attr, "") or "").strip()
        if value:
            return value
    return DEFAULT_COMPANY


def _money(value) -> str:
    try:
        return f"{Decimal(str(value)):,.2f}"
    except Exception:
        return str(value or "0")


def _contract_ref(subscription) -> str:
    if subscription is None:
        return "your account"
    return (
        getattr(subscription, "subscription_number", "")
        or getattr(subscription, "contract_reference", "")
        or f"#{subscription.pk}"
    )


def render_message(event_type: str, context: dict, language: str = "en") -> str:
    lang = str(language or context.get("language") or "en").strip().lower()
    lang_map = TEMPLATE_SETS.get(lang, TEMPLATES)
    template = lang_map.get(event_type) or TEMPLATES.get(event_type) or TEMPLATES[WhatsAppEventType.CUSTOM]
    clean_ctx = dict(context or {})
    doc_url_val = str(clean_ctx.get("doc_url") or "").strip()
    items_val = str(clean_ctx.get("items_summary") or clean_ctx.get("product") or "").strip()
    paid_val = str(clean_ctx.get("paid_amount") or "").strip()
    balance_val = str(clean_ctx.get("balance") or "").strip()
    status_val = str(clean_ctx.get("status") or "").strip()
    due_val = str(clean_ctx.get("due_date") or clean_ctx.get("date") or "").strip()
    explicit_due = str(clean_ctx.get("due_date") or "").strip()
    batch_val = str(clean_ctx.get("batch_code") or "").strip()
    sfemi_val = str(clean_ctx.get("sfemi_id") or "").strip()
    billing_day_val = str(clean_ctx.get("billing_day") or "").strip()
    amount_val = str(clean_ctx.get("amount") or "").strip()
    winner_name_val = str(clean_ctx.get("customer_name") or "").strip()

    clean_ctx["due_date_display"] = due_val or "—"
    if lang == "hi":
        clean_ctx["due_date_line"] = f"अंतिम तिथि (Due Date): {explicit_due}\n" if explicit_due else ""
        clean_ctx["batch_line"] = f"बैच: {batch_val}\n" if batch_val else ""
        clean_ctx["sfemi_id_line"] = f"SFEMI ID: {sfemi_val}\n" if sfemi_val else ""
        clean_ctx["recurring_day_line"] = f"मासिक बिलिंग दिन: हर महीने की {billing_day_val} तारीख\n" if billing_day_val else ""
        clean_ctx["monthly_amount_line"] = f"मासिक राशि: ₹{amount_val}\n" if amount_val and amount_val not in {"0", "0.00"} else ""
        clean_ctx["winner_name_line"] = f" ({winner_name_val})" if winner_name_val else ""
    elif lang == "bn":
        clean_ctx["due_date_line"] = f"শেষ তারিখ (Due Date): {explicit_due}\n" if explicit_due else ""
        clean_ctx["batch_line"] = f"ব্যাচ: {batch_val}\n" if batch_val else ""
        clean_ctx["sfemi_id_line"] = f"SFEMI ID: {sfemi_val}\n" if sfemi_val else ""
        clean_ctx["recurring_day_line"] = f"মাসিক বিলিং দিন: প্রতি মাসের {billing_day_val} তারিখ\n" if billing_day_val else ""
        clean_ctx["monthly_amount_line"] = f"মাসিক কিস্তি: ₹{amount_val}\n" if amount_val and amount_val not in {"0", "0.00"} else ""
        clean_ctx["winner_name_line"] = f" ({winner_name_val})" if winner_name_val else ""
    else:
        clean_ctx["due_date_line"] = f"Due Date: {explicit_due}\n" if explicit_due else ""
        clean_ctx["batch_line"] = f"Batch: {batch_val}\n" if batch_val else ""
        clean_ctx["sfemi_id_line"] = f"SFEMI ID: {sfemi_val}\n" if sfemi_val else ""
        clean_ctx["recurring_day_line"] = f"Recurring Billing Day: Every month on day {billing_day_val}\n" if billing_day_val else ""
        clean_ctx["monthly_amount_line"] = f"Monthly Amount: ₹{amount_val}\n" if amount_val and amount_val not in {"0", "0.00"} else ""
        clean_ctx["winner_name_line"] = f" ({winner_name_val})" if winner_name_val else ""
    clean_ctx["batch_display"] = batch_val or "SFEMI Batch"

    penalty_val = str(clean_ctx.get("penalty_amount") or "").strip()
    deduction_val = str(clean_ctx.get("deduction_amount") or "").strip()
    gps_val = str(clean_ctx.get("gps_link") or "").strip()
    driver_val = str(clean_ctx.get("driver_info") or "").strip()
    material_val = str(clean_ctx.get("material_summary") or "").strip()
    piece_val = str(clean_ctx.get("piece_count") or "").strip()
    rate_val = str(clean_ctx.get("rate_per_unit") or "").strip()
    pcode_val = str(clean_ctx.get("partner_code") or "").strip()
    crate_val = str(clean_ctx.get("commission_rate") or "").strip()
    net_val = str(clean_ctx.get("net_amount") or amount_val).strip()
    clean_ctx["net_amount"] = net_val
    reason_val = str(clean_ctx.get("reason") or "").strip()
    plan_raw = str(clean_ctx.get("plan_label") or "").strip()
    plan_up = plan_raw.upper()

    if lang == "hi":
        clean_ctx["closing_plan"] = "रेंट" if plan_up == "RENT" else "लीज" if plan_up == "LEASE" else (plan_raw or "रेंट / लीज")
        clean_ctx["status_line"] = f"स्थिति: {status_val}\n" if status_val else ""
        clean_ctx["penalty_line"] = f"विलंब शुल्क / पेनल्टी: ₹{penalty_val}\n" if penalty_val and penalty_val not in {"0", "0.00"} else ""
        clean_ctx["deduction_line"] = f"कटौती / एडवांस समायोजन: ₹{deduction_val}\n" if deduction_val and deduction_val not in {"0", "0.00"} else ""
        clean_ctx["deduction_reason_line"] = f"कटौती का कारण / विवरण: {reason_val}\n" if reason_val else ""
        clean_ctx["balance_due_line"] = f"बकाया राशि (QR / UPI / बैंक / कैश से भुगतान करें): ₹{balance_val}\n" if balance_val and balance_val not in {"0", "0.00"} else ""
        clean_ctx["closing_doc_line"] = f"📄 क्लोजिंग कॉन्ट्रैक्ट PDF / पोर्टल: {doc_url_val}\n" if doc_url_val else ""
        clean_ctx["gps_line"] = f"लोकेशन / मैप लिंक: {gps_val}\n" if gps_val else ""
        clean_ctx["driver_line"] = f"ड्राइवर / समय: {driver_val}\n" if driver_val else ""
        clean_ctx["material_line"] = f"सामग्री: {material_val}\n" if material_val else ""
        clean_ctx["job_rate_line"] = f"पीस: {piece_val} | दर: ₹{rate_val}\n" if (piece_val or rate_val) else ""
        clean_ctx["partner_code_line"] = f"पार्टनर कोड: {pcode_val}\n" if pcode_val else ""
        clean_ctx["commission_rate_line"] = f"कमीशन दर: {crate_val}%\n" if crate_val else ""
    elif lang == "bn":
        clean_ctx["closing_plan"] = "রেন্ট" if plan_up == "RENT" else "লিজ" if plan_up == "LEASE" else (plan_raw or "রেন্ট / লিজ")
        clean_ctx["status_line"] = f"অবস্থা: {status_val}\n" if status_val else ""
        clean_ctx["penalty_line"] = f"বিলম্ব ফি / পেনাল্টি: ₹{penalty_val}\n" if penalty_val and penalty_val not in {"0", "0.00"} else ""
        clean_ctx["deduction_line"] = f"কাটা / অ্যাডভান্স সমন্বয়: ₹{deduction_val}\n" if deduction_val and deduction_val not in {"0", "0.00"} else ""
        clean_ctx["deduction_reason_line"] = f"কাটার কারণ / বিবরণ: {reason_val}\n" if reason_val else ""
        clean_ctx["balance_due_line"] = f"বকেয়া টাকা (QR / UPI / ব্যাংক / ক্যাশে পরিশোধ করুন): ₹{balance_val}\n" if balance_val and balance_val not in {"0", "0.00"} else ""
        clean_ctx["closing_doc_line"] = f"📄 ক্লোজিং চুক্তির PDF / পোর্টাল: {doc_url_val}\n" if doc_url_val else ""
        clean_ctx["gps_line"] = f"লোকেশন / ম্যাপ লিঙ্ক: {gps_val}\n" if gps_val else ""
        clean_ctx["driver_line"] = f"ড্রাইভার / সময়: {driver_val}\n" if driver_val else ""
        clean_ctx["material_line"] = f"মালপত্র: {material_val}\n" if material_val else ""
        clean_ctx["job_rate_line"] = f"পিস: {piece_val} | রেট: ₹{rate_val}\n" if (piece_val or rate_val) else ""
        clean_ctx["partner_code_line"] = f"পার্টনার কোড: {pcode_val}\n" if pcode_val else ""
        clean_ctx["commission_rate_line"] = f"কমিশন হার: {crate_val}%\n" if crate_val else ""
    else:
        clean_ctx["closing_plan"] = "Rent" if plan_up == "RENT" else "Lease" if plan_up == "LEASE" else (plan_raw or "Rent / Lease")
        clean_ctx["status_line"] = f"Contract Status: {status_val}\n" if status_val else ""
        clean_ctx["penalty_line"] = f"Late Fee / Penalty: ₹{penalty_val}\n" if penalty_val and penalty_val not in {"0", "0.00"} else ""
        clean_ctx["deduction_line"] = f"Deduction / Advance Adjusted: ₹{deduction_val}\n" if deduction_val and deduction_val not in {"0", "0.00"} else ""
        clean_ctx["deduction_reason_line"] = f"Deduction Reason / Details: {reason_val}\n" if reason_val else ""
        clean_ctx["balance_due_line"] = f"Balance / Shortfall Due (Pay via QR / UPI / Bank / Cash): ₹{balance_val}\n" if balance_val and balance_val not in {"0", "0.00"} else ""
        clean_ctx["closing_doc_line"] = f"📄 Closing Contract PDF / Portal: {doc_url_val}\n" if doc_url_val else ""
        clean_ctx["gps_line"] = f"Location / Map Link: {gps_val}\n" if gps_val else ""
        clean_ctx["driver_line"] = f"Driver / Time: {driver_val}\n" if driver_val else ""
        clean_ctx["material_line"] = f"Materials: {material_val}\n" if material_val else ""
        clean_ctx["job_rate_line"] = f"Qty: {piece_val} | Rate: ₹{rate_val}\n" if (piece_val or rate_val) else ""
        clean_ctx["partner_code_line"] = f"Partner Code: {pcode_val}\n" if pcode_val else ""
        clean_ctx["commission_rate_line"] = f"Commission Rate: {crate_val}%\n" if crate_val else ""

    clean_ctx["items_line"] = f"\nItems: {items_val}" if items_val else ""
    pay_bits = []
    if paid_val:
        pay_bits.append(f"Paid: ₹{paid_val}")
    if balance_val and balance_val not in {"0", "0.00"}:
        pay_bits.append(f"Balance Due: ₹{balance_val}")
    elif status_val:
        pay_bits.append(f"Status: {status_val}")
    clean_ctx["payment_line"] = f"\n{' | '.join(pay_bits)}" if pay_bits else ""
    clean_ctx["doc_line"] = f"\nView Invoice: {doc_url_val}" if doc_url_val else ""

    values = _SafeDict(clean_ctx)
    values.setdefault("company", company_name())
    values.setdefault("name", "Customer")
    rendered = template.format_map(values).strip()
    if not doc_url_val:
        # Remove empty portal link lines when walk-in / unregistered recipient has no online link
        filtered_lines = [
            ln
            for ln in rendered.splitlines()
            if not (ln.strip().endswith(": —") and ("View " in ln or "Portal" in ln or "Document" in ln or "Order" in ln or "Advice" in ln or "Statement" in ln or "Pay Slip" in ln or "Payslip" in ln))
        ]
        rendered = "\n".join(filtered_lines).strip()
    return rendered


def build_wa_me_link(phone_e164: str, body: str) -> str:
    if phone_e164:
        return f"https://wa.me/{phone_e164}?text={quote(body)}"
    return f"https://wa.me/?text={quote(body)}"


def build_whatsapp_web_link(phone_e164: str, body: str) -> str:
    if phone_e164:
        return f"https://web.whatsapp.com/send?phone={phone_e164}&text={quote(body)}"
    return f"https://web.whatsapp.com/send?text={quote(body)}"


def queue_whatsapp_message(
    *,
    event_type: str,
    customer=None,
    subscription=None,
    context: dict | None = None,
    source_model: str = "",
    source_id: str | int = "",
    dedupe_key: str | None = None,
    phone: str | None = None,
    language: str = "en",
    send_push: bool = True,
) -> WhatsAppMessage | None:
    """Queue one message and mirror to free Web Push on commit. Returns None (never raises) when it cannot be queued."""
    try:
        if customer is None and subscription is not None:
            customer = getattr(subscription, "customer", None)
        raw_phone = phone or getattr(customer, "phone", "") or ""
        phone_e164 = normalize_phone_e164(raw_phone)
        if len(phone_e164) < 11:
            return None

        ctx = dict(context or {})
        ctx.setdefault("name", getattr(customer, "name", "") or "Customer")
        if subscription is not None:
            ctx.setdefault("ref", _contract_ref(subscription))
            ctx.setdefault("plan_label", PLAN_LABELS.get(str(subscription.plan_type), "plan"))
            ctx.setdefault("product", getattr(getattr(subscription, "product", None), "name", "") or "your product")
            batch = getattr(subscription, "batch", None)
            if batch is not None:
                ctx.setdefault("batch_code", getattr(batch, "batch_code", "") or "")
        body = render_message(event_type, ctx, language=language)

        if dedupe_key:
            existing = WhatsAppMessage.objects.filter(dedupe_key=dedupe_key).first()
            if existing:
                return existing
        with transaction.atomic():
            msg = WhatsAppMessage.objects.create(
                event_type=event_type,
                customer=customer,
                subscription=subscription,
                phone=raw_phone,
                phone_e164=phone_e164,
                body=body,
                opted_in_snapshot=bool(getattr(customer, "whatsapp_opted_in", False)),
                source_model=source_model,
                source_id=str(source_id or ""),
                dedupe_key=dedupe_key,
            )
            if send_push:
                batch_code = str(ctx.get("batch_code") or "")
                msg_pk = msg.pk

                def _dispatch_push():
                    try:
                        from system_jobs.tasks import enqueue_whatsapp_event_push_async

                        enqueue_whatsapp_event_push_async(
                            event_type=event_type,
                            body=body,
                            customer=customer,
                            subscription=subscription,
                            phone_e164=phone_e164,
                            source_model=source_model,
                            source_id=source_id,
                            batch_code=batch_code,
                            language=language,
                            tag=f"wa-{msg_pk}",
                        )
                    except Exception:  # pragma: no cover - push must never break outbox
                        logger.warning("Push mirror callback failed for WA#%s", msg_pk)

                transaction.on_commit(_dispatch_push)
            return msg
    except IntegrityError:
        # Lost a dedupe race to a concurrent writer: the message already exists.
        return WhatsAppMessage.objects.filter(dedupe_key=dedupe_key).first() if dedupe_key else None
    except Exception:  # pragma: no cover - outbox must never break its caller
        logger.exception("WhatsApp outbox queue failed for %s", event_type)
        return None


# ── staff actions ───────────────────────────────────────────────────────────


def open_message(*, message: WhatsAppMessage, performed_by=None) -> dict:
    if message.status == WhatsAppMessageStatus.SKIPPED:
        raise ValueError("This message was skipped. Re-queue it before sending.")
    if not message.phone_e164:
        raise ValueError("No WhatsApp number on file for this customer.")
    if message.status == WhatsAppMessageStatus.QUEUED:
        message.status = WhatsAppMessageStatus.OPENED
        message.opened_at = timezone.now()
        message.opened_by = performed_by
        message.save(update_fields=["status", "opened_at", "opened_by", "updated_at"])
    return {
        "id": message.pk,
        "link": build_wa_me_link(message.phone_e164, message.body),
        "web_link": build_whatsapp_web_link(message.phone_e164, message.body),
        "phone_e164": message.phone_e164,
        "body": message.body,
        "status": message.status,
    }


def mark_sent(*, message: WhatsAppMessage, performed_by=None) -> WhatsAppMessage:
    if message.status == WhatsAppMessageStatus.SENT:
        return message
    if message.status == WhatsAppMessageStatus.SKIPPED:
        raise ValueError("A skipped message cannot be marked as sent.")
    message.status = WhatsAppMessageStatus.SENT
    message.sent_at = timezone.now()
    message.sent_by = performed_by
    message.save(update_fields=["status", "sent_at", "sent_by", "updated_at"])
    return message


def skip_message(*, message: WhatsAppMessage, performed_by=None, reason: str = "") -> WhatsAppMessage:
    if message.status == WhatsAppMessageStatus.SENT:
        raise ValueError("This message was already sent and cannot be skipped.")
    message.status = WhatsAppMessageStatus.SKIPPED
    message.skip_reason = (reason or "Skipped by staff").strip()[:240]
    message.save(update_fields=["status", "skip_reason", "updated_at"])
    return message


# ── event helpers (each one best-effort) ────────────────────────────────────


def queue_payment_receipt(payment) -> WhatsAppMessage | None:
    try:
        subscription = getattr(payment, "subscription", None)
        return queue_whatsapp_message(
            event_type=WhatsAppEventType.PAYMENT_RECEIPT,
            customer=getattr(payment, "customer", None),
            subscription=subscription,
            context={
                "amount": _money(payment.amount),
                "date": payment.payment_date.strftime("%d %b %Y") if payment.payment_date else "today",
                "receipt": (payment.reference_no or f"PAY-{payment.pk}"),
            },
            source_model="Payment",
            source_id=payment.pk,
            dedupe_key=f"payment-receipt:{payment.pk}",
        )
    except Exception:  # pragma: no cover
        logger.exception("WhatsApp receipt queue failed")
        return None


_DELIVERY_EVENT_BY_STATUS = {
    "SCHEDULED": WhatsAppEventType.DELIVERY_SCHEDULED,
    "OUT_FOR_DELIVERY": WhatsAppEventType.OUT_FOR_DELIVERY,
    "DELIVERED": WhatsAppEventType.DELIVERED,
    "RETURNED": WhatsAppEventType.HANDOVER_RETURNED,
}


def queue_delivery_update(delivery) -> WhatsAppMessage | None:
    try:
        event_type = _DELIVERY_EVENT_BY_STATUS.get(str(getattr(delivery, "status", "")))
        if event_type is None:
            return None
        scheduled = getattr(delivery, "scheduled_date", None)
        return queue_whatsapp_message(
            event_type=event_type,
            subscription=delivery.subscription,
            context={"date": scheduled.strftime("%d %b %Y") if scheduled else "the agreed date"},
            source_model="SubscriptionDelivery",
            source_id=delivery.pk,
            dedupe_key=f"delivery:{delivery.pk}:{delivery.status}",
        )
    except Exception:  # pragma: no cover
        logger.exception("WhatsApp delivery queue failed")
        return None


def queue_draw_winner(*, subscription, draw_month) -> WhatsAppMessage | None:
    try:
        return queue_whatsapp_message(
            event_type=WhatsAppEventType.DRAW_WINNER,
            subscription=subscription,
            context={"month": draw_month},
            source_model="Subscription",
            source_id=subscription.pk,
            dedupe_key=f"draw-winner:{subscription.pk}:{draw_month}",
        )
    except Exception:  # pragma: no cover
        logger.exception("WhatsApp winner queue failed")
        return None


def queue_kyc_decision(*, customer, verified: bool, reason: str = "") -> WhatsAppMessage | None:
    try:
        event_type = WhatsAppEventType.KYC_VERIFIED if verified else WhatsAppEventType.KYC_REJECTED
        stamp = timezone.now().strftime("%Y%m%d%H%M")
        return queue_whatsapp_message(
            event_type=event_type,
            customer=customer,
            context={"reason": (reason or "documents unclear").strip()},
            source_model="Customer",
            source_id=customer.pk,
            dedupe_key=f"kyc:{customer.pk}:{event_type}:{stamp}",
        )
    except Exception:  # pragma: no cover
        logger.exception("WhatsApp KYC queue failed")
        return None


def queue_contract_activated(subscription) -> WhatsAppMessage | None:
    try:
        return queue_whatsapp_message(
            event_type=WhatsAppEventType.CONTRACT_ACTIVATED,
            subscription=subscription,
            context={"amount": _money(getattr(subscription, "monthly_amount", 0))},
            source_model="Subscription",
            source_id=subscription.pk,
            dedupe_key=f"contract-activated:{subscription.pk}",
        )
    except Exception:  # pragma: no cover
        logger.exception("WhatsApp contract queue failed")
        return None


def queue_upcoming_emi_reminders(*, days_ahead: int = 2, on_date: timezone.datetime.date | None = None) -> dict:
    """Queue click-to-send WhatsApp due reminders for EMIs coming due in `days_ahead` days.

    Staff open these from the WhatsApp Outbox workbench to send with 1-click on wa.me / WhatsApp Web.
    Idempotent via dedupe_key=f"emi_due_{emi.id}_{emi.due_date}".
    """
    from datetime import timedelta
    from subscriptions.models import Emi, EmiStatus, SubscriptionStatus

    target_date = on_date if on_date is not None else (timezone.localdate() + timedelta(days=days_ahead))
    excluded_statuses = [
        SubscriptionStatus.CANCELLED,
        SubscriptionStatus.CLOSED,
        SubscriptionStatus.WON,
        SubscriptionStatus.COMPLETED,
    ]

    emis = (
        Emi.objects.select_related("subscription", "subscription__customer", "subscription__product")
        .filter(
            status=EmiStatus.PENDING,
            due_date=target_date,
        )
        .exclude(subscription__status__in=excluded_statuses)
    )

    queued = 0
    skipped = 0
    for emi in emis:
        try:
            sub = emi.subscription
            cust = getattr(sub, "customer", None) if sub else None
            phone = getattr(cust, "phone", "") or ""
            if not phone:
                skipped += 1
                continue

            msg = queue_whatsapp_message(
                event_type=WhatsAppEventType.DUE_REMINDER,
                customer=cust,
                subscription=sub,
                context={
                    "amount": _money(emi.amount),
                    "date": emi.due_date.strftime("%d %b %Y"),
                    "due_date": emi.due_date.strftime("%d %b %Y"),
                    "product": getattr(getattr(sub, "product", None), "name", "") or "SFEMI Plan",
                },
                source_model="Emi",
                source_id=emi.pk,
                dedupe_key=f"emi_due_{emi.id}_{emi.due_date}",
            )
            if msg:
                queued += 1
            else:
                skipped += 1
        except Exception:
            logger.exception("Failed queueing upcoming EMI reminder for EMI %s", emi.id)
            skipped += 1

    return {
        "target_date": target_date.isoformat(),
        "queued_count": queued,
        "skipped_count": skipped,
        "total_checked": len(emis),
    }


def queue_batch_entry_confirmation(*, subscription, due_date=None, language: str = "en") -> WhatsAppMessage | None:
    try:
        batch = getattr(subscription, "batch", None)
        lucky_id = getattr(subscription, "lucky_id", None)
        return queue_whatsapp_message(
            event_type=WhatsAppEventType.SFEMI_BATCH_ENTRY,
            subscription=subscription,
            context={
                "amount": _money(getattr(subscription, "monthly_amount", 0)),
                "tenure": str(getattr(subscription, "tenure_months", "") or ""),
                "batch_code": str(getattr(batch, "batch_code", "") or ""),
                "sfemi_id": str(getattr(lucky_id, "lucky_number", "") or ""),
                "due_date": due_date.strftime("%d %b %Y") if due_date else "",
            },
            source_model="Subscription",
            source_id=subscription.pk,
            dedupe_key=f"sfemi-batch-entry:{subscription.pk}",
            language=language,
        )
    except Exception:
        logger.exception("WhatsApp batch entry queue failed")
        return None


def queue_rent_recurring_reminder(*, subscription, due_date, language: str = "en") -> WhatsAppMessage | None:
    try:
        bday = str(getattr(getattr(subscription, "start_date", None), "day", "") or "")
        return queue_whatsapp_message(
            event_type=WhatsAppEventType.RENT_RECURRING_REMINDER,
            subscription=subscription,
            context={
                "amount": _money(getattr(subscription, "monthly_amount", 0)),
                "due_date": due_date.strftime("%d %b %Y") if due_date else "",
                "billing_day": bday,
            },
            source_model="Subscription",
            source_id=subscription.pk,
            dedupe_key=f"rent-recurring:{subscription.pk}:{due_date}",
            language=language,
        )
    except Exception:
        logger.exception("WhatsApp rent recurring queue failed")
        return None


def queue_staff_job_assigned(
    *,
    employee,
    job_ref: str,
    work_item: str,
    piece_count: str = "",
    rate_per_unit: str = "",
    due_date: str = "",
    reason: str = "",
    language: str = "en",
) -> WhatsAppMessage | None:
    try:
        phone = getattr(employee, "phone", "") or ""
        return queue_whatsapp_message(
            event_type=WhatsAppEventType.STAFF_JOB_ASSIGNED,
            phone=phone,
            context={
                "name": getattr(employee, "name", "") or "Staff",
                "ref": job_ref,
                "product": work_item,
                "piece_count": piece_count,
                "rate_per_unit": rate_per_unit,
                "due_date": due_date,
                "reason": reason or "Workshop job assigned",
            },
            source_model="EmployeeProfile",
            source_id=getattr(employee, "pk", ""),
            language=language,
        )
    except Exception:
        logger.exception("WhatsApp staff job assigned queue failed")
        return None


def queue_deposit_settlement(
    *,
    subscription,
    deposit_held,
    deduction_amount=0,
    net_refund=0,
    payment_mode: str = "UPI",
    reference: str = "",
    deduction_reason: str = "",
    balance_due=0,
    contract_status: str = "",
    plan_label: str = "",
    doc_url: str = "",
    language: str = "en",
) -> WhatsAppMessage | None:
    try:
        context = {
            "amount": _money(deposit_held),
            "deduction_amount": _money(deduction_amount),
            "net_amount": _money(net_refund),
            "payment_mode": payment_mode,
            "receipt": reference or f"DEP-{subscription.pk}",
            "date": timezone.localdate().strftime("%d %b %Y"),
            "plan_label": plan_label or getattr(subscription, "plan_type", "") or "Rent / Lease",
        }
        if deduction_reason:
            context["reason"] = deduction_reason
        if balance_due:
            context["balance"] = _money(balance_due)
        if contract_status:
            context["status"] = contract_status
        if doc_url:
            context["doc_url"] = doc_url
        return queue_whatsapp_message(
            event_type=WhatsAppEventType.DEPOSIT_SETTLEMENT,
            subscription=subscription,
            context=context,
            source_model="Subscription",
            source_id=subscription.pk,
            dedupe_key=f"deposit-settlement:{subscription.pk}:{reference or 'final'}",
            language=language,
        )
    except Exception:
        logger.exception("WhatsApp deposit settlement queue failed")
        return None


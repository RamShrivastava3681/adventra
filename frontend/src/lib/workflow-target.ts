/**
 * Shared "where does this task's next action live?" mapper used by both the
 * Action Centre and the Command Centre. Accepts either raw API snake_case or
 * camelCase (Command Centre) task shapes.
 */
export type WorkflowTaskLike = {
  doc_type?: string | null;
  docType?: string | null;
  doc_id?: string | null;
  docId?: string | null;
  stage?: string | null;
  linked_docs?: Array<{ type: string; id: string; number: string | null }>;
  linkedDocs?: Array<{ type: string; id: string; number: string | null }>;
};

export type TaskTarget = {
  to?: string;
  search?: Record<string, string>;
  modal?: "tally_create_confirm" | "record_irn_ewb";
  id?: string;
};

function linkedDocId(t: WorkflowTaskLike, type: string): string | null {
  const docs = t.linked_docs ?? t.linkedDocs ?? [];
  return docs.find((d) => d.type === type)?.id ?? null;
}

export function taskTarget(t: WorkflowTaskLike): TaskTarget {
  const stage = (t.stage ?? "").toLowerCase();
  const id = t.doc_id ?? t.docId ?? "";
  const docType = t.doc_type ?? t.docType ?? "";

  switch (docType) {
    case "sales_order":
      if (stage === "create_invoice") return { to: "/app/invoices", search: { createFromSo: id } };
      if (stage === "create_proforma")
        return { to: "/app/proformas", search: { createFromSo: id, side: "sales" } };
      return { to: "/app/sales-orders", search: { soId: id } };
    case "sales_invoice":
      if (stage === "tally_create_invoice") return { modal: "tally_create_confirm", id };
      if (stage === "record_irn_ewb") return { modal: "record_irn_ewb", id };
      if (stage === "record_irn") return { to: "/app/invoices", search: { irnFor: id } };
      if (stage === "record_utr" || stage === "await_payment")
        return { to: "/app/invoices", search: { utrFor: id } };
      if (stage === "prepare_dispatch" || stage === "confirm_dispatch")
        return { to: "/app/dispatches", search: { createFromInvoice: id } };
      return { to: "/app/invoices", search: { view: id } };
    case "proforma":
      return { to: "/app/proformas", search: { pfId: id } };
    case "purchase_order":
      if (stage === "create_proforma")
        return { to: "/app/proformas", search: { createFromPo: id, side: "purchase" } };
      if (stage === "record_supplier_invoice") {
        const pfId = linkedDocId(t, "proforma");
        return {
          to: "/app/purchases",
          search: pfId ? { createFromPo: id, createFromPf: pfId } : { createFromPo: id },
        };
      }
      if (stage === "await_goods" || stage === "create_grn")
        return { to: "/app/grn", search: { createFromPo: id } };
      return { to: "/app/purchase-orders", search: { poId: id } };
    case "purchase_invoice": {
      if (stage === "await_goods" || stage === "create_grn")
        return { to: "/app/grn", search: { createFromPo: linkedDocId(t, "purchase_order") ?? "" } };
      const poId = linkedDocId(t, "purchase_order");
      const pfId = linkedDocId(t, "proforma");
      if (poId || pfId) {
        const search: Record<string, string> = { openInvoice: id };
        if (poId) search.createFromPo = poId;
        if (pfId) search.createFromPf = pfId;
        return { to: "/app/purchases", search };
      }
      return { to: "/app/purchases", search: { openInvoice: id } };
    }
    case "grn":
      return { to: "/app/grn", search: { grnId: id } };
    case "dispatch":
      return { to: "/app/dispatches", search: { dispatchId: id } };
    case "payment":
      return { to: "/app/finance-workbench" };
    case "inventory":
      return { to: "/app/inventory", search: { productId: id } };
    case "marketplace_exception":
      return { to: "/app/amazon-exceptions", search: { exceptionId: id } };
    // Amazon Easy Ship lifecycle: warehouse steps open the warehouse page, everything else the Easy Ship tab.
    case "marketplace_order":
      return stage === "sku_mapping" ? { to: "/app/amazon-sku-mappings" } : { to: "/app/warehouse" };
    case "marketplace_packing_slip":
    case "marketplace_invoice":
    case "marketplace_dispatch":
    case "marketplace_cancellation":
      return { to: "/app/amazon-dashboard", search: { tab: "easy-ship", order: id } };
    case "marketplace_return":
    case "marketplace_credit_note":
    case "marketplace_settlement":
      return { to: "/app/amazon-dashboard", search: { tab: "easy-ship" } };
    default:
      return { to: "/app/dashboard" };
  }
}

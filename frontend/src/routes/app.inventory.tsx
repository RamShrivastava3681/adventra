import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import api from "@/lib/api-client";
import { useAuth } from "@/lib/auth-context";
import { PageHeader, Card, fmtMoney, fmtDate } from "@/components/ledger-ui";
import { StatTile } from "@/components/workbench";
import {
  Dialog,
  DialogWithStickyFooter,
  Field,
  inputBase,
  textareaBase,
  selectBase,
  TwoFieldGrid,
  InfoPanel,
} from "@/components/dialog";
import { LineHeaders, AddLineButton } from "@/components/dialog/LineRow";
import { ProductThumb } from "@/components/product-thumb";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { SearchSkeleton, TableSkeleton, SkeletonRow } from "@/components/skeletons";
import { toast } from "sonner";
import * as XLSX from "xlsx";
import { Plus, X, Loader2, ArrowDownToLine, ArrowUpFromLine, Trash2, Check, Ban, Package, Pencil, Boxes, Upload, FileSpreadsheet, AlertTriangle, RefreshCw, Settings, Search, ArrowDownAZ, ArrowUpAZ, LayoutGrid, List, ArrowRightLeft, Filter } from "lucide-react";

function clean(v: unknown): string {
  return typeof v === "string" ? v.trim() : v != null ? String(v).trim() : "";
}

export const Route = createFileRoute("/app/inventory")({
  component: InventoryPage,
});

type Movement = {
  id: string;
  movement_number: string;
  movementNumber?: string;
  product_id: string | null;
  productId?: string | null;
  direction: "in" | "out";
  item_name: string;
  itemName?: string;
  sku: string | null;
  quantity: number;
  unit: string;
  unit_cost: number | null;
  warehouse: string | null;
  reason: string | null;
  linked_document_type: string | null;
  linked_document_number: string | null;
  status: "draft" | "confirmed" | "cancelled";
  created_by_id: string | null;
  created_by_name: string | null;
  confirmed_by_id: string | null;
  confirmed_by_name: string | null;
  confirmed_at: string | null;
  notes: string | null;
  movement_date: string;
  movementDate?: string;
  invoice_id: string | null;
  purchase_invoice_id: string | null;
  goods_receipt_id: string | null;
  goods_dispatch_id: string | null;
  purchase_order_id: string | null;
  created_at: string;
};

// Reasons a user may pick on a MANUAL entry. Goods receipt & Dispatch are
// system-generated (confirmed GRNs / dispatched invoices).
const MANUAL_REASONS: { label: string; direction: "in" | "out"; docType: string }[] = [
  { label: "Opening stock", direction: "in", docType: "Adjustment" },
  { label: "Stock adjustment", direction: "in", docType: "Adjustment" },
  { label: "Damage", direction: "out", docType: "Adjustment" },
  { label: "Samples / internal use", direction: "out", docType: "Adjustment" },
  { label: "Customer return", direction: "in", docType: "Return" },
  { label: "Supplier return", direction: "out", docType: "Return" },
];

const LINKED_DOC_TYPES = [
  "GRN",
  "Dispatch",
  "PO",
  "Purchase Invoice",
  "Sales Invoice",
  "Return",
  "Adjustment",
];

function invalidateStock(qc: ReturnType<typeof useQueryClient>) {
  qc.invalidateQueries({ queryKey: ["stock_movements"] });
  qc.invalidateQueries({ queryKey: ["stock_movements_all"] });
  qc.invalidateQueries({ queryKey: ["movements-forecast"] });
  qc.invalidateQueries({ queryKey: ["forecast-variables"] });
  qc.invalidateQueries({ queryKey: ["products-forecast"] });
}

// ── Standard colour codes (used as suffixes in SKU) ──────────────────────────
const STANDARD_COLOUR_CODES: Record<string, string> = {
  BLK: "Black",
  WHT: "White",
  GRY: "Grey",
  CHR: "Charcoal",
  SLV: "Silver",
  BLU: "Blue",
  NVY: "Navy Blue",
  RYL: "Royal Blue",
  SKY: "Sky Blue",
  IBL: "Ice Blue",
  TEL: "Teal",
  TRQ: "Turquoise",
  GRN: "Green",
  OLV: "Olive Green",
  FGR: "Forest Green",
  KHK: "Khaki",
  RED: "Red",
  MAR: "Maroon",
  BRG: "Burgundy",
  ORG: "Orange",
  YLW: "Yellow",
  PUR: "Purple",
  PNK: "Pink",
  BRN: "Brown",
  CYB: "Coyote Brown",
  TAN: "Tan",
  BEI: "Beige",
  SND: "Sand",
  STN: "Stone",
  GLD: "Gold",
  CPR: "Copper",
  CAM: "Camouflage",
  MLT: "Multi Colour",
  AST: "Assorted",
  CLR: "Transparent",
};

// ── Standard gender codes ───────────────────────────────────────────────────
const STANDARD_GENDER_CODES: Record<string, string> = {
  MEN: "Men",
  WOM: "Women",
  UNI: "Unisex",
  KID: "Kids",
  BOY: "Boys",
  GRL: "Girls",
};

// ── Direction badges ────────────────────────────────────────────────────────
function DirBadge({ direction }: { direction: "in" | "out" }) {
  return direction === "in" ? (
    <span className="inline-flex items-center gap-1 text-sem-success">
      <ArrowDownToLine className="h-3.5 w-3.5" /> Credit
    </span>
  ) : (
    <span className="inline-flex items-center gap-1 text-sem-attention">
      <ArrowUpFromLine className="h-3.5 w-3.5" /> Debit
    </span>
  );
}

// ── Stock state pill ──────────────────────────────────────────────────────
function StockStatePill({ state }: { state: "in" | "low" | "out" }) {
  if (state === "out")
    return (
      <span className="inline-flex items-center gap-1.5 text-[13px] font-medium text-destructive">
        <span className="h-1.5 w-1.5 rounded-full bg-destructive" /> Out of Stock
      </span>
    );
  if (state === "low")
    return (
      <span className="inline-flex items-center gap-1.5 text-[13px] font-medium text-sem-attention">
        <span className="h-1.5 w-1.5 rounded-full bg-sem-attention" /> Low Stock
      </span>
    );
  return (
    <span className="inline-flex items-center gap-1.5 text-[13px] font-medium text-sem-success">
      <span className="h-1.5 w-1.5 rounded-full bg-sem-success" /> In Stock
    </span>
  );
}

// ── KPI Card ──────────────────────────────────────────────────────────────
function KpiCard({
  title,
  value,
  subtitle,
  Icon,
  className,
}: {
  title: string;
  value: string | number;
  subtitle: string;
  Icon: React.ElementType;
  className: string;
}) {
  return (
    <Card className={className} shadow-sm>
      <div className="p-4">
        <div className="flex items-start justify-between">
          <div>
            <p className="text-[10px] uppercase tracking-widest text-muted-foreground">{title}</p>
            <p className="mt-1 font-display text-lg font-semibold text-primary">{String(value)}</p>
            <p className="text-[10px] text-muted-foreground">{subtitle}</p>
          </div>
          <Icon className="h-6 w-6 text-primary" />
        </div>
      </div>
    </Card>
  );
}

// ── Inventory hierarchical data ────────────────────────────────────────────
function useInventoryData() {
  const productsQ = useQuery({
    queryKey: ["products-inventory"],
    queryFn: async () => {
      const data = await api.products.list();
      return (Array.isArray(data) ? data : []).map((p: any) => ({
        id: String(p.id ?? ""),
        name: String(p.name ?? ""),
        sku: String(p.sku ?? ""),
        model: p.model ?? null,
        category: p.category,
        gender: p.gender,
        image_url: p.imageUrl ?? p.image_url ?? null,
        unit_of_measure: p.unit_of_measure ?? p.unitOfMeasure ?? "unit",
        parent_id: p.parent_id ?? p.parentId ?? null,
        // Colour variants have parent_id set to master; size variants have parent_id set to colour
        color: p.color,
        size: p.size,
      }));
    },
    refetchInterval: 5000,
  });

  const movementsQ = useQuery({
    queryKey: ["stock_movements"],
    queryFn: async () => {
      const data = await api.stockMovements.list();
      return (Array.isArray(data) ? data : []).slice().reverse();
    },
    refetchInterval: 5000,
  });

  // Build hierarchy: Master → Colour → Size
  const masterProducts = useMemo(() => {
    const masters: any[] = [];
    const colourMap = new Map<string, any[]>();
    const sizeMap = new Map<string, any[]>();

    for (const p of productsQ.data ?? []) {
      if (p.parent_id === null || !p.parent_id) {
        // Master product
        masters.push(p);
        if (!colourMap.has(p.id)) colourMap.set(p.id, []);
      } else {
        // Colour or size variant
        const parentId = p.parent_id;
        if (!colourMap.has(parentId)) colourMap.set(parentId, []);
        colourMap.get(parentId)!.push(p);

        // If this variant has its own children (sizes), track them
        if (!sizeMap.has(parentId)) sizeMap.set(parentId, []);
        sizeMap.get(parentId)!.push(p);
      }
    }

    return { masters, colourMap, sizeMap };
  }, [productsQ.data]);

  // Damaged stock sits in a quarantine location and is never sellable, so it
  // is left out of the stock and "available" figures on this page.
  const locationsQ = useQuery({
    queryKey: ["stock-locations"],
    queryFn: () => api.stockLocations.list(),
  });
  const quarantineIds = useMemo(
    () => new Set(((locationsQ.data ?? []) as any[])
      .filter((l) => /quarantine|damaged|inspection/i.test(String(l.name ?? "")))
      .map((l) => String(l.id))),
    [locationsQ.data],
  );

  // Calculate confirmed stock per product/SKU
  const confirmedMovements = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of (movementsQ.data ?? []) as Movement[]) {
      if (r.status !== "confirmed") continue;
      const loc = r.direction === "in"
        ? (r as any).destination_location_id ?? (r as any).destinationLocationId
        : (r as any).source_location_id ?? (r as any).sourceLocationId;
      if (loc && quarantineIds.has(String(loc))) continue;
      const key = r.sku ?? r.product_id ?? r.productId ?? `${r.item_name ?? r.itemName}|${r.unit}`;
      const sign = r.direction === "in" ? 1 : -1;
      m.set(key, (m.get(key) ?? 0) + sign * Number(r.quantity));
    }
    return m;
  }, [movementsQ.data, quarantineIds]);

  // Calculate stock state per product family
  const stockByProduct = useMemo(() => {
    const m = new Map<string, number>();
    for (const [key, qty] of confirmedMovements) {
      m.set(key, (m.get(key) ?? 0) + qty);
    }
    return m;
  }, [confirmedMovements]);

  // Calculate KPIs
  const totalProducts = masterProducts.masters.length;
  const totalVariants = useMemo(() => {
    let count = 0;
    for (const colourList of masterProducts.colourMap.values()) {
      count += colourList.length;
    }
    return count;
  }, [masterProducts.colourMap]);
  const totalStockUnits = useMemo(() => {
    let total = 0;
    for (const [, qty] of stockByProduct) {
      total += Math.max(0, qty);
    }
    return total;
  }, [stockByProduct]);
  const lowOutStockCount = useMemo(() => {
    let count = 0;
    for (const [, qty] of stockByProduct) {
      if (qty > 0 && qty <= 5) count++; // low stock threshold
      if (qty <= 0) count++; // out of stock
    }
    return count;
  }, [stockByProduct]);

  // Build product → colour → size hierarchy with stock
  const productHierarchy = useMemo(() => {
    const hierarchy: any[] = [];

    for (const master of masterProducts.masters) {
      const colours = masterProducts.colourMap.get(master.id) ?? [];
      const colourEntries = (colours.length > 0 ? colours : [master]).map((colour: any) => {
        const sizes = masterProducts.sizeMap.get(colour.id) ?? [];
        const sizeData = sizes.map((size: any) => {
          const sku = size.sku ?? "";
          const stock = stockByProduct.get(sku) ?? stockByProduct.get(size.id) ?? 0;
          return {
            id: size.id,
            sku: sku,
            name: size.name || "",
            size: size.size || "",
            color: colour.color || "",
            stock,
            stockState: stock <= 0 ? "out" : stock <= 5 ? "low" : "in",
          };
        });

        const leafRows = sizeData.length > 0
          ? sizeData
          : [{
              id: colour.id,
              sku: colour.sku ?? "",
              name: colour.name || "",
              size: colour.size || "",
              color: colour.color || "",
              sizes: [],
              stock: stockByProduct.get(colour.sku ?? "") ?? stockByProduct.get(colour.id) ?? 0,
              stockState: "in",
            }];
        const colourStock = leafRows.reduce((sum: number, s: any) => sum + (s.stock ?? 0), 0);
        const totalColoursStock = colourStock;

        return {
          id: colour.id,
          sku: colour.sku ?? "",
          name: colour.name || "",
          color: colour.color || "",
          sizes: leafRows,
          colourStock,
          totalColoursStock,
        };
      });

      hierarchy.push({
        id: master.id,
        sku: master.sku,
        name: master.name,
        image_url: master.image_url,
        model: master.model,
        category: master.category,
        gender: master.gender,
        colours: colourEntries,
        totalColours: colours.length,
        totalVariants: colourEntries.reduce((sum: number, c: any) => sum + c.sizes.length, 0),
        stockState: masterProducts.masters.length > 0 ? "ok" : "out",
      });
    }

    return hierarchy;
  }, [masterProducts, stockByProduct, masterProducts.sizeMap]);

  return {
    productsQ,
    movementsQ,
    masterProducts,
    confirmedMovements,
    stockByProduct,
    totalProducts,
    totalVariants,
    totalStockUnits,
    lowOutStockCount,
    productHierarchy,
  };
}

// ── Movement mutation helpers ──────────────────────────────────────────────
function useMovementMutations(qc: ReturnType<typeof useQueryClient>) {
  const confirmMut = useMutation({
    mutationFn: async (id: string) => api.stockMovements.confirm(id),
    onSuccess: () => {
      invalidateStock(qc);
      toast.success("Movement confirmed — stock updated");
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Failed"),
  });

  const actMut = useMutation({
    mutationFn: async ({ kind, id }: { kind: "cancel" | "delete"; id: string }) => {
      if (kind === "cancel") await api.stockMovements.cancel(id);
      else await api.stockMovements.delete(id);
    },
    onSuccess: (_d, vars) => {
      invalidateStock(qc);
      toast.success(vars.kind === "cancel" ? "Movement cancelled" : "Movement deleted");
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Failed"),
  });

  const bulkCreateMut = useMutation({
    mutationFn: async (data: {
      productId: string;
      reason: string;
      warehouse: string | undefined;
      notes: string | undefined;
      status: "draft" | "confirmed";
      movements: Array<{
        date: string;
        direction: "in" | "out";
        quantity: number;
        reason?: string;
      }>;
    }) => {
      return api.stockMovements.bulkCreate(data);
    },
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ["stock_movements"] });
      qc.invalidateQueries({ queryKey: ["stock_movements_all"] });
      qc.invalidateQueries({ queryKey: ["movements-forecast"] });
      qc.invalidateQueries({ queryKey: ["forecast-variables"] });
      qc.invalidateQueries({ queryKey: ["products-forecast"] });
      toast.success(`Imported ${data.created} movement(s) successfully`);
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Import failed"),
  });

  return { confirmMut, actMut, bulkCreateMut };
}

// ── Filter state ──────────────────────────────────────────────────────────
function useFilterState() {
  const [search, setSearch] = useState("");

  const resetFilters = () => {
    setSearch("");
  };

  return { search, setSearch, resetFilters };
}

// ── Inventory Page ────────────────────────────────────────────────────────
export function InventoryPage({
  initialViewMode = "overview",
}: {
  initialViewMode?: "overview" | "detailed";
}) {
  const { user, isAdmin, isClient, isChecker, isTreasury, isOperations } = useAuth();
  const canWrite = isAdmin || (isClient && !isChecker && !isTreasury);
  const qc = useQueryClient();
  const {
    productsQ,
    movementsQ,
    masterProducts,
    confirmedMovements,
    stockByProduct,
    totalProducts,
    totalVariants,
    totalStockUnits,
    lowOutStockCount,
    productHierarchy,
  } = useInventoryData();

  const { search, setSearch, resetFilters } = useFilterState();

  const { confirmMut, actMut, bulkCreateMut } = useMovementMutations(qc);

  // ── KPI calculation ────────────────────────────────────────────────────
  // Every sellable leaf (colour/size row, or a flat product) is one variant.
  const leafStats = useMemo(() => {
    let variants = 0,
      lowOut = 0;
    for (const p of productHierarchy)
      for (const c of p.colours)
        for (const s of c.sizes) {
          variants++;
          if ((s.stock ?? 0) <= 5) lowOut++;
        }
    return { variants, lowOut };
  }, [productHierarchy]);
  void totalVariants;
  void lowOutStockCount;

  // ── Filtered hierarchy ───────────────────────────────────────────────────
  const filteredHierarchy = useMemo(() => {
    const lower = search.toLowerCase();
    return productHierarchy.filter((p) =>
      p.name.toLowerCase().includes(lower) ||
      p.sku.toLowerCase().includes(lower) ||
      p.colours.some((c: any) =>
        c.color.toLowerCase().includes(lower) ||
        c.sizes.some((s: any) => s.size.toLowerCase().includes(lower) || s.sku.toLowerCase().includes(lower)),
      ),
    );
  }, [productHierarchy, search]);

  // ── Inventory Views state ──────────────────────────────────────────────
  const [viewMode, setViewMode] = useState<"overview" | "detailed">(initialViewMode);

  // ── Movement / import modal state ──────────────────────────────────────
  const [openMovement, setOpenMovement] = useState(false);
  const [presetProductId, setPresetProductId] = useState<string | undefined>(undefined);
  const [bulkOpen, setBulkOpen] = useState(false);
  void confirmMut;
  void actMut;
  void bulkCreateMut;

  function openNewMovement(productId?: string) {
    setPresetProductId(productId);
    setOpenMovement(true);
  }

  const stockClass = (n: number) =>
    n <= 0 ? "text-destructive" : n <= 5 ? "text-sem-attention" : "text-foreground";

  // ── Overview: one row per product family ────────────────────────────────
  function renderOverviewTable() {
    const rows = filteredHierarchy;
    if (rows.length === 0) {
      return (
        <div className="py-12 text-center text-sm text-muted-foreground">
          No products match your search.
        </div>
      );
    }
    return (
      <div className="-mx-5 overflow-x-auto">
        <table className="table-premium w-full min-w-[760px] text-sm">
          <thead className="text-[11px] uppercase tracking-wider text-muted-foreground">
            <tr className="border-b border-border bg-muted/40">
              <th className="px-4 py-2.5 text-left font-medium">Product</th>
              <th className="px-4 py-2.5 text-left font-medium">Master SKU</th>
              <th className="px-4 py-2.5 text-left font-medium">Category</th>
              <th className="px-4 py-2.5 text-right font-medium">Variants</th>
              <th className="px-4 py-2.5 text-right font-medium">Total stock</th>
              <th className="px-4 py-2.5 text-right font-medium" />
            </tr>
          </thead>
          <tbody>
            {rows.map((product) => {
              const total = product.colours.reduce((sum: number, c: any) => sum + c.colourStock, 0);
              return (
                <tr key={product.id} className="border-b border-border/60 hover:bg-muted/30">
                  <td className="px-4 py-2.5">
                    <div className="flex items-center gap-2.5">
                      <ProductThumb imageUrl={product.image_url} name={product.name} size="sm" rounded="md" />
                      <div className="min-w-0">
                        <div className="truncate text-[13px] font-medium text-foreground">{product.name}</div>
                        <div className="text-[11px] text-muted-foreground">{product.model ?? "—"}</div>
                      </div>
                    </div>
                  </td>
                  <td className="px-4 py-2.5 font-mono text-xs text-foreground">{product.sku ?? "—"}</td>
                  <td className="px-4 py-2.5 text-[13px] text-muted-foreground">{product.category ?? "—"}</td>
                  <td className="num px-4 py-2.5 text-right text-[13px]">{product.totalVariants}</td>
                  <td className={`num px-4 py-2.5 text-right text-[13px] font-semibold ${stockClass(total)}`}>
                    {total.toLocaleString()}
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <button
                      onClick={() => {
                        setSearch(product.sku ?? product.name);
                        setViewMode("detailed");
                      }}
                      className="text-xs font-medium text-primary hover:underline"
                    >
                      See variants
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    );
  }

  // ── Detailed: one row per sellable variant ──────────────────────────────
  function renderDetailedTable() {
    const flatVariants: any[] = [];
    filteredHierarchy.forEach((product) => {
      product.colours.forEach((colour: any) => {
        colour.sizes.forEach((size: any) => {
          flatVariants.push({
            ...size,
            productId: product.id,
            productSku: product.sku,
            productName: product.name,
            image_url: product.image_url,
            colourName: colour.color || size.color || "",
            sku: size.sku || `${product.sku}-${colour.color ?? "—"}-${size.size ?? "—"}`,
          });
        });
      });
    });
    flatVariants.sort((a: any, b: any) =>
      `${a.productName} ${a.colourName} ${a.size}`.toLowerCase().localeCompare(`${b.productName} ${b.colourName} ${b.size}`.toLowerCase()),
    );
    if (flatVariants.length === 0) {
      return (
        <div className="py-12 text-center text-sm text-muted-foreground">
          No variants match your search.
        </div>
      );
    }
    return (
      <div className="-mx-5 overflow-x-auto">
        <table className="table-premium w-full min-w-[860px] text-sm">
          <thead className="text-[11px] uppercase tracking-wider text-muted-foreground">
            <tr className="border-b border-border bg-muted/40">
              <th className="px-4 py-2.5 text-left font-medium">Product</th>
              <th className="px-4 py-2.5 text-left font-medium">Sellable SKU</th>
              <th className="px-4 py-2.5 text-left font-medium">Colour</th>
              <th className="px-4 py-2.5 text-left font-medium">Size</th>
              <th className="px-4 py-2.5 text-right font-medium">In stock</th>
              <th className="px-4 py-2.5 text-left font-medium">Status</th>
              {canWrite && <th className="px-4 py-2.5 text-right font-medium">Actions</th>}
            </tr>
          </thead>
          <tbody>
            {flatVariants.map((variant) => (
              <tr key={`${variant.productId}-${variant.id}`} className="border-b border-border/60 hover:bg-muted/30">
                <td className="px-4 py-2.5">
                  <div className="flex items-center gap-2.5">
                    <ProductThumb imageUrl={variant.image_url ?? undefined} name={variant.productName} size="sm" rounded="md" />
                    <div className="min-w-0">
                      <div className="truncate text-[13px] font-medium text-foreground">{variant.productName}</div>
                      <div className="font-mono text-[11px] text-muted-foreground">{variant.productSku}</div>
                    </div>
                  </div>
                </td>
                <td className="px-4 py-2.5 font-mono text-xs text-foreground">{variant.sku}</td>
                <td className="px-4 py-2.5">
                  {variant.colourName ? (
                    <span className="inline-flex items-center rounded-full border border-border bg-muted/50 px-2 py-0.5 text-[11px] font-medium text-foreground">
                      {variant.colourName}
                    </span>
                  ) : (
                    <span className="text-xs text-muted-foreground">—</span>
                  )}
                </td>
                <td className="px-4 py-2.5 text-[13px] text-foreground">{variant.size || "—"}</td>
                <td className={`num px-4 py-2.5 text-right text-[13px] font-semibold ${stockClass(variant.stock ?? 0)}`}>
                  {(variant.stock ?? 0).toLocaleString()}
                </td>
                <td className="px-4 py-2.5">
                  <StockStatePill state={variant.stock <= 0 ? "out" : variant.stock <= 5 ? "low" : "in"} />
                </td>
                {canWrite && (
                  <td className="px-4 py-2.5 text-right">
                    <button
                      onClick={() => openNewMovement(variant.id)}
                      className="inline-flex h-8 items-center gap-1 rounded-md border border-border px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:border-primary/40 hover:text-primary"
                      title="Record a stock movement for this variant"
                    >
                      <Pencil className="h-3.5 w-3.5" /> Adjust
                    </button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  // ── KPI tiles ───────────────────────────────────────────────────────────
  function renderKpiSection() {
    return (
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label="Products" value={totalProducts} loading={productsQ.isLoading} hint="Product families" icon={<Package className="h-4 w-4" />} />
        <StatTile label="Sellable SKUs" value={leafStats.variants} loading={productsQ.isLoading} hint="Each colour and size" icon={<Boxes className="h-4 w-4" />} />
        <StatTile
          label="Units in stock"
          value={totalStockUnits.toLocaleString("en-IN")}
          loading={movementsQ.isLoading}
          hint="Confirmed stock, damaged units left out"
          tone="blue"
          icon={<ArrowRightLeft className="h-4 w-4" />}
        />
        <StatTile
          label="Low / out of stock"
          value={leafStats.lowOut}
          loading={productsQ.isLoading || movementsQ.isLoading}
          hint="SKUs with 5 units or fewer"
          tone={leafStats.lowOut > 0 ? "amber" : "neutral"}
          icon={<AlertTriangle className="h-4 w-4" />}
        />
      </div>
    );
  }

  // ── Search + view toggle (inside the table card) ────────────────────────
  function renderFilterToolbar() {
    const views: Array<{ id: "overview" | "detailed"; label: string; Icon: typeof List }> = [
      { id: "overview", label: "By product", Icon: LayoutGrid },
      { id: "detailed", label: "By variant", Icon: List },
    ];
    return (
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="relative min-w-[240px] flex-1">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Search inventory"
            placeholder="Search by product name, SKU, colour or size…"
            className="h-10 w-full rounded-lg border border-border bg-card pl-9 pr-3 text-[13px] text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/15"
          />
        </div>
        {search && (
          <button
            onClick={resetFilters}
            className="inline-flex h-9 items-center gap-1 rounded-lg border border-border px-3 text-xs font-medium text-muted-foreground hover:border-primary/40 hover:text-primary"
          >
            <X className="h-3.5 w-3.5" /> Clear
          </button>
        )}
        <div className="ml-auto inline-flex rounded-lg border border-border bg-muted/40 p-0.5" role="tablist" aria-label="Inventory view">
          {views.map(({ id, label, Icon }) => (
            <button
              key={id}
              role="tab"
              aria-selected={viewMode === id}
              onClick={() => setViewMode(id)}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                viewMode === id ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
              }`}
            >
              <Icon className="h-3.5 w-3.5" /> {label}
            </button>
          ))}
        </div>
      </div>
    );
  }

  function renderModals() {
    return (
      <>
        {openMovement && user && (
          <MovementModal
            userId={user.id}
            presetProductId={presetProductId}
            products={productsQ.data ?? []}
            stockByProduct={stockByProduct}
            onClose={() => setOpenMovement(false)}
          />
        )}
        {bulkOpen && user && <BulkImportModal userId={user.id} onClose={() => setBulkOpen(false)} />}
      </>
    );
  }

  // ── Header Section ──────────────────────────────────────────────────────
  function renderHeader() {
    return (
      <PageHeader
        eyebrow="Inventory"
        title="Inventory"
        description="Monitor stock levels, manage product variants, and track inventory movements across your business."
        icon={<Package className="h-5 w-5" />}
        actions={
          canWrite ? (
            <div className="flex items-center gap-2">
              <button
                onClick={() => openNewMovement()}
                className="inline-flex items-center gap-2 rounded-[10px] bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground shadow-sm transition-all hover:-translate-y-px hover:shadow-md"
              >
                <Plus className="h-4 w-4" /> New movement
              </button>
              <button
                onClick={() => setBulkOpen(true)}
                className="inline-flex items-center gap-2 rounded-[10px] border border-border px-4 py-2 text-sm font-medium transition hover:bg-muted/40"
              >
                <FileSpreadsheet className="h-4 w-4" /> Bulk import
              </button>
            </div>
          ) : (
            <span className="inline-flex items-center gap-2 rounded-md border border-border px-3 py-1.5 text-[10px] uppercase tracking-widest text-muted-foreground">
              Read-only
            </span>
          )}
      />
    );
  }

  // ── Render Main Content ─────────────────────────────────────────────────
  function renderMainContent() {
    return (
      <div className="mx-auto w-full max-w-[1440px] space-y-6 px-4 py-6 md:px-8 md:py-8">
        {renderKpiSection()}
        <Card>
          {renderFilterToolbar()}
          {productsQ.isLoading || movementsQ.isLoading ? (
            <TableSkeleton rows={6} cols={6} />
          ) : viewMode === "overview" ? (
            renderOverviewTable()
          ) : (
            renderDetailedTable()
          )}
        </Card>
        {(canWrite || isOperations) && <QuarantinePanel products={productsQ.data ?? []} />}
        {renderModals()}
      </div>
    );
  }

  return (
    <div>
      {renderHeader()}
      {renderMainContent()}
    </div>
  );
}// ── Quarantine (damaged returns) ────────────────────────────────────────
/** Damaged units held in the returns quarantine: write them off, or release them to sellable stock. */
function QuarantinePanel({ products }: { products: any[] }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["quarantine-stock"], queryFn: () => api.quarantine.list() });
  const [form, setForm] = useState<Record<string, { qty: string; note: string }>>({});
  const run = useMutation({
    mutationFn: (v: { row: any; action: "write_off" | "release" }) => {
      const f = form[`${v.row.location_id}:${v.row.product_id}`] ?? { qty: "", note: "" };
      return api.quarantine.resolve({ locationId: v.row.location_id, productId: v.row.product_id,
        quantity: Number(f.qty || v.row.quantity), action: v.action, note: f.note });
    },
    onSuccess: (r: any) => {
      toast.success(r.action === "write_off"
        ? `${r.quantity} unit(s) written off (${r.reference})`
        : `${r.quantity} unit(s) released to ${r.to?.name ?? "stock"} (${r.reference})`);
      setForm({});
      for (const key of [["quarantine-stock"], ["stock-movements"], ["stock-summary"], ["products"]]) qc.invalidateQueries({ queryKey: key });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Failed"),
  });
  const rows = q.data ?? [];
  if (!rows.length) return null;
  const name = (id: string) => { const p = products.find((x: any) => x.id === id); return p ? `${p.name}${p.sku ? ` · ${p.sku}` : ""}` : id; };
  return (
    <Card>
      <div className="flex items-center gap-2 border-b border-border px-5 py-3">
        <AlertTriangle className="h-4 w-4 text-amber-600" />
        <h2 className="text-sm font-semibold">Damaged stock in quarantine</h2>
        <span className="text-xs text-muted-foreground">Not sellable. Write it off, or release it to sellable stock after re-inspection.</span>
      </div>
      <table className="w-full text-sm" aria-label="Quarantine stock">
        <thead><tr className="text-left text-xs text-muted-foreground">
          <th className="px-5 py-2">Product</th><th className="px-3 py-2">Location</th><th className="px-3 py-2 text-right">Held</th>
          <th className="px-3 py-2">Quantity</th><th className="px-3 py-2">Note (required)</th><th className="px-5 py-2 text-right">Action</th>
        </tr></thead>
        <tbody>
          {rows.map((r: any) => {
            const key = `${r.location_id}:${r.product_id}`;
            const f = form[key] ?? { qty: String(r.quantity), note: "" };
            const set = (patch: Partial<typeof f>) => setForm((all) => ({ ...all, [key]: { ...f, ...patch } }));
            const busy = run.isPending && run.variables?.row === r;
            return (
              <tr key={key} className="border-t border-border">
                <td className="px-5 py-2">{name(r.product_id)}</td>
                <td className="px-3 py-2 text-muted-foreground">{r.location_name}</td>
                <td className="px-3 py-2 text-right tabular-nums">{r.quantity}</td>
                <td className="px-3 py-2"><input type="number" min={1} max={r.quantity} value={f.qty} aria-label="Quantity"
                  onChange={(e) => set({ qty: e.target.value })} className="w-20 rounded-md border border-border bg-background px-2 py-1" /></td>
                <td className="px-3 py-2"><input value={f.note} placeholder="e.g. torn seam, cannot repair" aria-label="Note"
                  onChange={(e) => set({ note: e.target.value })} className="w-full min-w-[200px] rounded-md border border-border bg-background px-2 py-1" /></td>
                <td className="px-5 py-2 text-right whitespace-nowrap">
                  <button disabled={busy || !f.note.trim()} onClick={() => run.mutate({ row: r, action: "release" })}
                    className="mr-2 rounded-md border border-border px-3 py-1 text-xs font-medium hover:bg-muted/40 disabled:opacity-50">Release to stock</button>
                  <button disabled={busy || !f.note.trim()} onClick={() => run.mutate({ row: r, action: "write_off" })}
                    className="rounded-md bg-destructive px-3 py-1 text-xs font-medium text-destructive-foreground disabled:opacity-50">Write off</button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </Card>
  );
}

// ── Stock Movement Modal ────────────────────────────────────────────────
function MovementModal({
  userId,
  movement,
  presetProductId,
  products,
  stockByProduct,
  onClose,
}: {
  userId: string;
  movement?: Movement;
  /** Open the form with this sellable variant already picked. */
  presetProductId?: string;
  products: any[];
  stockByProduct: Map<string, number>;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [draftCategory, setDraftCategory] = useState("");
  const [draftProductId, setDraftProductId] = useState("");
  const [draftColor, setDraftColor] = useState("");
  const [draftSize, setDraftSize] = useState("");
  const [direction, setDirection] = useState<"in" | "out">(movement?.direction ?? "in");
  const [quantity, setQuantity] = useState(String(movement?.quantity ?? 1));
  const [reason, setReason] = useState("");

  const byId = useMemo(() => {
    const m = new Map<string, any>();
    for (const p of products) m.set(p.id, p);
    return m;
  }, [products]);

  const childrenByParent = useMemo(() => {
    const m = new Map<string, any[]>();
    for (const p of products) {
      if (p.parent_id) {
        const list = m.get(p.parent_id) ?? [];
        list.push(p);
        m.set(p.parent_id, list);
      }
    }
    return m;
  }, [products]);

  const categoryList = useMemo(() => {
    const set = new Set<string>();
    for (const p of products) {
      const c = clean(p.category);
      if (c) set.add(c);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [products]);

  const parents = useMemo(() => {
    return products
      .filter((p) => !p.parent_id && (!draftCategory || clean(p.category) === draftCategory))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [products, draftCategory]);

  const parent = useMemo(() => (draftProductId ? byId.get(draftProductId) : undefined), [byId, draftProductId]);

  const descendantPool = useMemo(() => {
    if (!draftProductId) return [];
    const direct = childrenByParent.get(draftProductId) ?? [];
    const out: any[] = [];
    for (const d of direct) {
      const grand = childrenByParent.get(d.id);
      if (grand && grand.length > 0) out.push(...grand);
      else out.push(d);
    }
    if (out.length === 0 && parent) out.push(parent);
    return out;
  }, [draftProductId, childrenByParent, parent]);

  const availableColors = useMemo(() => {
    const set = new Set<string>();
    for (const p of descendantPool) {
      const c = clean(p.color);
      if (c) set.add(c);
    }
    return Array.from(set).sort();
  }, [descendantPool]);

  const sizeChildren = useMemo(() => {
    if (!draftProductId) return [];
    if (availableColors.length > 0 && draftColor) {
      return descendantPool.filter((p) => clean(p.color).toLowerCase() === clean(draftColor).toLowerCase());
    }
    return descendantPool;
  }, [descendantPool, availableColors.length, draftColor]);

  const availableSizes = useMemo(() => {
    const set = new Set<string>();
    for (const p of sizeChildren) {
      const s = clean(p.size);
      if (s) set.add(s);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  }, [sizeChildren]);

  const selectedVariant = useMemo(() => {
    if (!draftProductId) return undefined;
    if (availableSizes.length > 0 && draftSize) {
      return sizeChildren.find((p) => clean(p.size) === draftSize);
    }
    if (availableColors.length > 0 && draftColor) {
      return sizeChildren.find((p) => clean(p.color).toLowerCase() === clean(draftColor).toLowerCase() && !clean(p.size));
    }
    if (descendantPool.length > 0) return descendantPool[0];
    return parent;
  }, [draftProductId, draftColor, draftSize, availableColors.length, availableSizes.length, sizeChildren, descendantPool, parent]);

  const resolvedProductId = selectedVariant?.id ?? "";
  const resolvedSku = selectedVariant?.sku ?? null;
  const resolvedName = selectedVariant?.name ?? "";
  const availableStock = resolvedProductId ? stockByProduct.get(resolvedProductId) : null;

  useEffect(() => {
    if (!movement) return;
    const p = byId.get(movement.product_id ?? "");
    if (p) {
      setDraftProductId(p.id);
      setDraftCategory(clean(p.category) || "");
      setDraftColor(clean(p.color) || "");
      setDraftSize(clean(p.size) || "");
    }
  }, [movement, byId]);

  // Pre-select a variant (Adjust button): walk up to its master product and
  // fill colour / size so the picker resolves to exactly that variant.
  useEffect(() => {
    if (!presetProductId || movement) return;
    const leaf = byId.get(presetProductId);
    if (!leaf) return;
    let master = leaf;
    while (master?.parent_id && byId.get(master.parent_id)) master = byId.get(master.parent_id);
    setDraftCategory(clean(master.category) || "");
    setDraftProductId(master.id);
    setDraftColor(clean(leaf.color) || "");
    setDraftSize(clean(leaf.size) || "");
  }, [presetProductId, movement, byId]);

  const handleProductChange = (productId: string) => {
    setDraftProductId(productId);
    setDraftColor("");
    setDraftSize("");
  };

  const handleColorChange = (color: string) => {
    setDraftColor(color);
    setDraftSize("");
  };

  const save = useMutation({
    mutationFn: async () =>
      api.stockMovements.manual({
        productId: resolvedProductId,
        quantity: Number(quantity) || 0,
        direction,
        // The API accepts only this reason for manual entries; the typed reason is kept in the notes.
        reason: "Manual addition",
        notes: `${reason.trim() ? reason.trim() + " · " : ""}Recorded by ${userId} — ${resolvedName} (${resolvedSku ?? "no SKU"})`,
        status: "confirmed",
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["stock-movements"] });
      qc.invalidateQueries({ queryKey: ["stock-summary"] });
      toast.success(movement ? "Stock movement updated" : "Stock movement recorded");
      onClose();
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Failed to save movement"),
  });

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <div className="w-full max-w-md space-y-4 rounded-xl border border-border bg-card p-5 shadow-xl">
        <div className="flex items-center justify-between border-b border-border pb-2">
          <h3 className="text-sm font-semibold">
            {movement ? "Edit stock movement" : "New stock movement"}
          </h3>
          <button onClick={onClose} className="text-muted-foreground hover:text-foreground" aria-label="Close">
            ✕
          </button>
        </div>
        <div className="space-y-3 text-xs">
          <label className="block space-y-1">
            <span className="text-muted-foreground">Category</span>
            {categoryList.length > 0 ? (
              <SearchableSelect
                value={draftCategory}
                onChange={(v) => {
                  setDraftCategory(v);
                  setDraftProductId("");
                  setDraftColor("");
                  setDraftSize("");
                }}
                placeholder="All categories"
                searchPlaceholder="Search categories…"
                fullLabel
                options={[
                  { value: "", label: "All categories" },
                  ...categoryList.map((c) => ({ value: c, label: c })),
                ]}
              />
            ) : (
              <div className="h-10 w-full rounded-md border border-border bg-input px-3 text-sm text-muted-foreground flex items-center">
                No categories
              </div>
            )}
          </label>
          <label className="block space-y-1">
            <span className="text-muted-foreground">Product / Parent SKU</span>
            <SearchableSelect
              value={draftProductId}
              onChange={handleProductChange}
              disabled={!draftCategory && categoryList.length > 0 ? false : false}
              placeholder="Select product…"
              searchPlaceholder="Type product name or SKU…"
              fullLabel
              options={parents.map((p) => ({
                value: p.id,
                label: p.name,
                hint: p.sku ? `SKU ${p.sku}` : undefined,
              }))}
            />
          </label>
          {draftProductId && (
            <>
              <label className="block space-y-1">
                <span className="text-muted-foreground">Colour</span>
                {availableColors.length > 0 ? (
                  <SearchableSelect
                    value={draftColor}
                    onChange={handleColorChange}
                    placeholder="Select colour…"
                    searchPlaceholder="Type colour…"
                    fullLabel
                    options={availableColors.map((c) => ({
                      value: c,
                      label: c,
                      hint: sizeChildren.filter((p) => clean(p.color).toLowerCase() === c.toLowerCase() && clean(p.size)).length > 0
                        ? "has sizes"
                        : undefined,
                    }))}
                  />
                ) : (
                  <div className="h-10 w-full rounded-md border border-border bg-muted/30 px-3 text-xs text-muted-foreground flex items-center">
                    No colour variants
                  </div>
                )}
              </label>
              <label className="block space-y-1">
                <span className="text-muted-foreground">Size</span>
                {availableSizes.length > 0 ? (
                  <SearchableSelect
                    value={draftSize}
                    onChange={(v) => setDraftSize(v)}
                    placeholder={!draftColor ? "Select colour first…" : "Select size…"}
                    disabled={!draftColor && availableColors.length > 0}
                    searchPlaceholder="Type size…"
                    fullLabel
                    options={sizeChildren
                      .filter((p) => {
                        if (draftColor && availableColors.length > 0) return clean(p.color).toLowerCase() === clean(draftColor).toLowerCase();
                        return true;
                      })
                      .map((p) => ({
                        value: clean(p.size),
                        label: clean(p.size) || "One Size",
                        hint: p.sku ? `SKU ${p.sku}` : undefined,
                      }))}
                  />
                ) : availableColors.length === 0 ? (
                  <div className="h-10 w-full rounded-md border border-border bg-muted/30 px-3 text-xs text-muted-foreground flex items-center">
                    Standard product (no size)
                  </div>
                ) : (
                  <div className="h-10 w-full rounded-md border border-border bg-muted/30 px-3 text-xs text-muted-foreground flex items-center">
                    Select a colour first
                  </div>
                )}
              </label>
            </>
          )}
          {resolvedProductId && (
            <div className="flex items-center gap-2 px-2 py-1.5 rounded-md border border-border bg-muted/20 text-[10px]">
              <span className="font-mono">{resolvedSku ?? "—"}</span>
              <span className="text-muted-foreground">·</span>
              <span className="truncate">{resolvedName}</span>
              <span className="ml-auto">
                Available stock:{availableStock != null ? (
                  <span className={`font-medium ${availableStock <= 0 ? "text-destructive" : "text-sem-success"}`}>
                    {availableStock.toLocaleString()}
                  </span>
                ) : (
                  <span className="text-muted-foreground">—</span>
                )}
              </span>
            </div>
          )}
          <div className="grid grid-cols-2 gap-3">
            <label className="block space-y-1">
              <span className="text-muted-foreground">Direction</span>
              <select
                value={direction}
                onChange={(e) => setDirection(e.target.value as "in" | "out")}
                className={selectBase}
              >
                <option value="in">Stock in</option>
                <option value="out">Stock out</option>
              </select>
            </label>
            <label className="block space-y-1">
              <span className="text-muted-foreground">Quantity</span>
              <input
                type="number"
                min="1"
                value={quantity}
                onChange={(e) => setQuantity(e.target.value)}
                className={inputBase}
              />
            </label>
          </div>
          <label className="block space-y-1">
            <span className="text-muted-foreground">Reason</span>
            <textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              className={textareaBase}
              rows={2}
              placeholder="Manual addition"
            />
          </label>
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <button onClick={onClose} className="rounded-md border border-border px-3 py-1.5 text-xs">
            Cancel
          </button>
          <button
            onClick={() => save.mutate()}
            disabled={save.isPending || !resolvedProductId}
            className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground disabled:opacity-50"
          >
            {save.isPending ? "Saving…" : "Save movement"}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Bulk Import Modal ───────────────────────────────────────────────────
function BulkImportModal({ userId, onClose }: { userId: string; onClose: () => void }) {
  const qc = useQueryClient();
  const [csv, setCsv] = useState("");

  const run = useMutation({
    mutationFn: async () => {
      const rows = csv
        .split(/\r?\n/)
        .map((line) => line.split(/[,\t]/).map((part) => part.trim()))
        .filter((parts) => parts.length >= 2 && parts[0]);
      for (const row of rows) {
        await api.stockMovements.manual({
          productId: row[0],
          quantity: Number(row[1]) || 0,
          direction: "in",
          reason: "Manual addition",
          notes: "Bulk import by " + userId,
          status: "confirmed",
        });
      }
      return rows.length;
    },
    onSuccess: (count: number) => {
      qc.invalidateQueries({ queryKey: ["stock-movements"] });
      qc.invalidateQueries({ queryKey: ["stock-summary"] });
      toast.success(count + " stock movements imported");
      onClose();
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Bulk import failed"),
  });

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <div className="w-full max-w-lg space-y-4 rounded-xl border border-border bg-card p-5 shadow-xl">
        <div className="flex items-center justify-between border-b border-border pb-2">
          <h3 className="text-sm font-semibold">Bulk import stock</h3>
          <button onClick={onClose} className="text-muted-foreground hover:text-foreground" aria-label="Close">
            ✕
          </button>
        </div>
        <p className="text-xs text-muted-foreground">
          Paste one row per line as <span className="font-mono">SKU,QUANTITY</span>. Each row is posted as a
          confirmed stock-in movement.
        </p>
        <textarea
          value={csv}
          onChange={(e) => setCsv(e.target.value)}
          rows={8}
          placeholder={"AD-TS-BLK-M,10\nAD-TS-WHT-M,5"}
          className={textareaBase}
        />
        <div className="flex justify-end gap-2">
          <button onClick={onClose} className="rounded-md border border-border px-3 py-1.5 text-xs">
            Cancel
          </button>
          <button
            onClick={() => run.mutate()}
            disabled={run.isPending || !csv.trim()}
            className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground disabled:opacity-50"
          >
            {run.isPending ? "Importing…" : "Import"}
          </button>
        </div>
      </div>
    </div>
  );
}

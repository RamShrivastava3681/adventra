import { createFileRoute } from "@tanstack/react-router";
import { useState, useEffect, useMemo, useCallback } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BarChart3,
  BarChart2,
  ShoppingBag,
  Warehouse,
  DollarSign,
  TrendingUp,
  AlertTriangle,
  AlertCircle,
  CheckCircle,
  XCircle,
  Calendar,
  CalendarDays as Calendar2,
  Clock,
  Filter,
  Filter as Filter2,
  LayoutDashboard,
  LayoutGrid as Layout,
  Grid3x3 as Grid,
  Building2,
  Plus,
  RefreshCw,
  Settings,
  Info,
  Sparkles,
  CreditCard,
  Send,
  ChevronDown,
  ChevronUp,
  List as ListIcon,
  Loader2,
  Activity,
  ArrowDownToLine as ArrowDownTA,
  ArrowUpFromLine as ArrowUpTA,
  MapPin,
  ShieldCheck,
  BookOpen,
  Tag,
  Package,
  Users,
  ArrowRightLeft,
  Zap,
  Eye,
  FileCheck2,
  PieChart,
  Scale,
} from "lucide-react";
import { toast } from "sonner";
import {
  Table,
  TableHeader,
  TableBody,
  TableHead,
  TableRow,
  TableCell,
  Pagination,
  PaginationContent,
  PaginationItem,
  PaginationEllipsis,
  Skeleton,
  Button,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogClose,
  DialogOverlay,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Input,
  Label,
  Badge,
  KpiCard,
  StatusBadge,
  StatusPill,
  TableContainer,
} from "@/components/ui";
import { cn } from "@/lib/utils";
import api from "@/lib/api-client";
import { useAuth } from "@/lib/auth-context";

export const Route = createFileRoute("/app/amazon-sku-mappings")({
  component: AmazonSkuMappingsPage,
});

interface SkuMapping {
  id: string;
  channelSku: string;
  listingId: string;
  whizunikSku: string;
  colour: string | null;
  size: string | null;
  productName: string;
  variant: string;
  warehouse: string;
  mrp: number;
  sellingPrice: number;
  hsn: string;
  gstRate: number;
  status: "Mapped" | "Pending" | "Error" | "Active";
  safetyStock: number;
}

interface SkuMappingFormValues {
  channelSku: string;
  listingId: string;
  whizunikSku: string;
  colour: string | null;
  size: string | null;
  productName: string;
  variant: string;
  warehouse: string;
  mrp: number;
  sellingPrice: number;
  hsn: string;
  gstRate: number;
  status: "Mapped" | "Pending" | "Error" | "Active";
  safetyStock: number;
}

interface SkuMappingRow {
  id: string;
  channelSku: string;
  listingId: string;
  whizunikSku: string;
  productName: string;
  variant: string;
  warehouse: string;
  mrp: number;
  sellingPrice: number;
  hsn: string;
  gstRate: number;
  status: string;
  actions: React.ReactNode;
}

export function AmazonSkuMappingsPage() {
  const { user } = useAuth();
  const clientId = user?.id;
  const qc = useQueryClient();
  const { data: mappings, isLoading, error } = useQuery({
    queryKey: ["amazon-sku-mappings-list", clientId],
    queryFn: () => api.amazonSkuMappings.list(),
    enabled: !!clientId,
  });

  const [showMapModal, setShowMapModal] = useState(false);
  const [formMode, setFormMode] = useState<"create" | "edit">("create");
  const [formValues, setFormValues] = useState<SkuMappingFormValues>({
    channelSku: "",
    listingId: "",
    whizunikSku: "",
    colour: null,
    size: null,
    productName: "",
    variant: "",
    warehouse: "WH-AMAZON-FBA",
    mrp: 0,
    sellingPrice: 0,
    hsn: "",
    gstRate: 5,
    status: "Pending",
    safetyStock: 0,
  });
  const [saving, setSaving] = useState(false);

  const columns = useMemo<SkuMappingRow[]>(() => {
    if (!mappings) return [];
    return mappings.map((m) => ({
      id: m.id,
      channelSku: m.channelSku,
      listingId: m.listingId,
      whizunikSku: m.whizunikSku,
      productName: m.productName,
      variant: m.variant,
      warehouse: m.warehouse,
      mrp: m.mrp,
      sellingPrice: m.sellingPrice,
      hsn: m.hsn,
      gstRate: m.gstRate,
      status: m.status,
      actions: (
        <div className="flex gap-2">
          <Button
            variant="ghost"
            size="icon"
            aria-label="Edit mapping"
            onClick={() => {
              setFormMode("edit");
              setFormValues({
                channelSku: m.channelSku,
                listingId: m.listingId,
                whizunikSku: m.whizunikSku,
                colour: m.colour,
                size: m.size,
                productName: m.productName,
                variant: m.variant,
                warehouse: m.warehouse,
                mrp: m.mrp,
                sellingPrice: m.sellingPrice,
                hsn: m.hsn,
                gstRate: m.gstRate,
                status: m.status,
                safetyStock: m.safetyStock,
              });
              setShowMapModal(true);
            }}
          >
            <Eye className="w-3.5 h-3.5" />
          </Button>
        </div>
      ),
    }));
  }, [mappings]);

  const saveMapping = async (event: React.FormEvent) => {
    event.preventDefault();
    const channelSku = formValues.channelSku.trim();
    const whizunikSku = formValues.whizunikSku.trim();
    if (!channelSku || !whizunikSku) {
      toast.error("Enter both the Amazon SKU and the WhizUnik master SKU.");
      return;
    }
    setSaving(true);
    try {
      // The server upserts by seller SKU in the authenticated Amazon account.
      await api.amazonSkuMappings.create({ ...formValues, channelSku, whizunikSku });
      await qc.invalidateQueries({ queryKey: ["amazon-sku-mappings-list"] });
      setShowMapModal(false);
      toast.success("Mapping saved. Open orders are checked on the next sync.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save the mapping.");
    } finally {
      setSaving(false);
    }
  };

  if (error) return <p role="alert" className="p-6">Could not load Amazon SKU mappings: {error.message}</p>;
  if (isLoading) {
    return (
      <div className="min-h-screen p-8">
        <div className="animated-loader" />
        <p className="mt-4 text-slate-500">Loading SKU mappings...</p>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 p-4 sm:p-6 lg:p-8">
      <header className="flex flex-col sm:flex-row gap-4 mb-6">
        <div>
          <h1 className="text-3xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            Amazon SKU Mappings
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Link each Amazon SKU to an existing WhizUnik master SKU. Only Mapped or Active links release an order for warehouse review.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <Button
            variant="default"
            size="sm"
            onClick={() => {
              setFormMode("create");
              setFormValues({
                channelSku: "",
                listingId: "",
                whizunikSku: "",
                colour: null,
                size: null,
                productName: "",
                variant: "",
                warehouse: "WH-AMAZON-FBA",
                mrp: 0,
                sellingPrice: 0,
                hsn: "",
                gstRate: 5,
                status: "Pending",
                safetyStock: 0,
              });
              setShowMapModal(true);
            }}
          >
            <Plus className="w-3.5 h-3.5 stroke-[2.5]" /> Add Mapping
          </Button>
        </div>
      </header>

      <div className="space-y-4">
        {/* Mapping Table */}
        {mappings && mappings.length > 0 ? (
          <div className="overflow-x-auto rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs">
            <TableContainer>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Amazon SKU</TableHead>
                    <TableHead>WhizUnik SKU</TableHead>
                    <TableHead>Product Name</TableHead>
                    <TableHead>Variant</TableHead>
                    <TableHead>Warehouse</TableHead>
                    <TableHead>HSN</TableHead>
                    <TableHead>GST %</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {columns.map((row) => (
                    <TableRow key={row.id}>
                      <TableCell className="font-medium text-slate-800 dark:text-slate-200">
                        {row.channelSku}
                      </TableCell>
                      <TableCell className="font-medium text-indigo-600 dark:text-indigo-300">
                        {row.whizunikSku}
                      </TableCell>
                      <TableCell>{row.productName}</TableCell>
                      <TableCell>{row.variant}</TableCell>
                      <TableCell>{row.warehouse}</TableCell>
                      <TableCell>{row.hsn}</TableCell>
                      <TableCell>
                        <span className="text-[10px] font-semibold bg-slate-100 dark:bg-slate-800 rounded px-2 py-0.5">
                          {row.gstRate}%
                        </span>
                      </TableCell>
                      <TableCell>
                        <StatusPill
                          severity={row.status === "Error" ? "critical" : "neutral"}
                        >
                          {row.status}
                        </StatusPill>
                      </TableCell>
                      <TableCell>
                        {row.actions}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableContainer>
          </div>
        ) : (
          <div className="py-8 text-center text-slate-500 dark:text-slate-400">
            <ShoppingBag className="w-8 h-8 mx-auto mb-2 opacity-40" />
            <p>No SKU mappings found. Add your first Amazon SKU mapping to get started.</p>
          </div>
        )}

        {/* Mapping Form Modal */}
        {showMapModal && (
          <Dialog open={true} onOpenChange={setShowMapModal}>
            <DialogOverlay />
            <DialogContent className="p-6 sm:p-8">
              <DialogHeader>
                <DialogTitle>
                  {formMode === "create" ? "Add Amazon SKU Mapping" : "Edit SKU Mapping"}
                </DialogTitle>
                <DialogDescription>
                  Map an Amazon SKU/ASIN to a WhizUnik Master SKU
                </DialogDescription>
              </DialogHeader>

              <form onSubmit={saveMapping} className="mt-4 space-y-4">
                <div className="grid grid-cols-2 gap-4">
                  <Label htmlFor="channel-sku">Amazon SKU / ASIN</Label>
                  <Input
                    id="channel-sku"
                    type="text"
                    placeholder="e.g. AMZ-TS-BLK-M"
                    value={formValues.channelSku}
                    onChange={(e) =>
                      setFormValues({ ...formValues, channelSku: e.target.value })
                    }
                    disabled={formMode === "edit"}
                  />
                  <Label htmlFor="listing-id">Amazon Listing ID (ASIN)</Label>
                  <Input
                    id="listing-id"
                    type="text"
                    placeholder="e.g. ASIN-B08123456"
                    value={formValues.listingId}
                    onChange={(e) =>
                      setFormValues({ ...formValues, listingId: e.target.value })
                    }
                  />
                  <Label htmlFor="whizunik-sku">WhizUnik Master SKU</Label>
                  <Input
                    id="whizunik-sku"
                    type="text"
                    placeholder="e.g. AD-TS-BLK-M"
                    value={formValues.whizunikSku}
                    onChange={(e) =>
                      setFormValues({ ...formValues, whizunikSku: e.target.value })
                    }
                  />
                  <Label htmlFor="product-name">Product Name</Label>
                  <Input
                    id="product-name"
                    type="text"
                    placeholder="e.g. Adventra Classic Tee"
                    value={formValues.productName}
                    onChange={(e) =>
                      setFormValues({ ...formValues, productName: e.target.value })
                    }
                  />
                  <Label htmlFor="variant">Variant</Label>
                  <Input
                    id="variant"
                    type="text"
                    placeholder="e.g. Black / M"
                    value={formValues.variant}
                    onChange={(e) =>
                      setFormValues({ ...formValues, variant: e.target.value })
                    }
                  />
                  <Label htmlFor="warehouse">Warehouse</Label>
                  <Input
                    id="warehouse"
                    type="text"
                    value={formValues.warehouse}
                    onChange={(e) =>
                      setFormValues({ ...formValues, warehouse: e.target.value })
                    }
                  />
                  <Label htmlFor="mrp">MRP</Label>
                  <Input
                    id="mrp"
                    type="number"
                    value={formValues.mrp}
                    onChange={(e) =>
                      setFormValues({ ...formValues, mrp: Number(e.target.value) || 0 })
                    }
                  />
                  <Label htmlFor="selling-price">Selling Price</Label>
                  <Input
                    id="selling-price"
                    type="number"
                    value={formValues.sellingPrice}
                    onChange={(e) =>
                      setFormValues({ ...formValues, sellingPrice: Number(e.target.value) || 0 })
                    }
                  />
                  <Label htmlFor="hsn">HSN Code</Label>
                  <Input
                    id="hsn"
                    type="text"
                    value={formValues.hsn}
                    onChange={(e) =>
                      setFormValues({ ...formValues, hsn: e.target.value })
                    }
                  />
                  <Label htmlFor="gst-rate">GST Rate %</Label>
                  <Input
                    id="gst-rate"
                    type="number"
                    value={formValues.gstRate}
                    onChange={(e) =>
                      setFormValues({ ...formValues, gstRate: Number(e.target.value) || 5 })
                    }
                  />
                </div>

                <div>
                  <Label htmlFor="status">Status</Label>
                  <Select
                    value={formValues.status}
                    onValueChange={(value) =>
                      setFormValues({ ...formValues, status: value as any })
                    }
                  >
                    <SelectTrigger>
                      <SelectValue placeholder="Select status" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="Mapped">Mapped</SelectItem>
                      <SelectItem value="Pending">Pending</SelectItem>
                      <SelectItem value="Error">Error</SelectItem>
                      <SelectItem value="Active">Active</SelectItem>
                    </SelectContent>
                  </Select>

                  <Label htmlFor="safety-stock">Safety Stock</Label>
                  <Input
                    id="safety-stock"
                    type="number"
                    value={formValues.safetyStock}
                    onChange={(e) =>
                      setFormValues({ ...formValues, safetyStock: Number(e.target.value) || 0 })
                    }
                  />
                </div>

                <div className="flex gap-3 mt-6">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      setShowMapModal(false);
                    }}
                  >
                    Cancel
                  </Button>
                  <Button
                    type="submit"
                    disabled={saving}
                    variant="default"
                    size="sm"
                  >
                    {formMode === "create" ? "Create Mapping" : "Update Mapping"}
                  </Button>
                </div>
              </form>
            </DialogContent>
          </Dialog>
        )}
      </div>
    </div>
  );
}
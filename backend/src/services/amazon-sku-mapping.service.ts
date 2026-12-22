import {
  list as listMappings,
  create as createMapping,
  update as updateMapping,
  findByChannelSku,
  updateMappingStatus,
  get as getMapping,
} from "../models/marketplace-amazon-sku-mapping.js";
import * as GoodsSO from "../models/goods-sales-order.js";
import { loadProductIndex, refreshAmazonLinks } from "./marketplace-sales-orders.service.js";

export class AmazonSkuMappingService {

  static async getMappings(clientId: string) {
    return await listMappings(clientId);
  }

  static async createMapping(data: {
    clientId: string;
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
    status?: "Mapped" | "Pending" | "Error";
    safetyStock?: number;
  }) {
    data.channelSku = String(data.channelSku ?? "").trim();
    data.whizunikSku = String(data.whizunikSku ?? "").trim();
    if (!data.channelSku || !data.whizunikSku) throw new Error("Both the Amazon SKU and the WhizUnik SKU are required");
    // Check for duplicate mapping
    const existing = await findByChannelSku(data.clientId, data.channelSku);
    let mapping: any;
    if (existing) {
      mapping = await updateMapping(existing.id, {
        whizunikSku: data.whizunikSku,
        colour: data.colour,
        size: data.size,
        productName: data.productName,
        variant: data.variant,
        warehouse: data.warehouse,
        mrp: data.mrp,
        sellingPrice: data.sellingPrice,
        hsn: data.hsn,
        gstRate: data.gstRate,
        status: data.status ?? "Mapped",
        safetyStock: data.safetyStock ?? 0,
      });
    } else {
      mapping = await createMapping({
        clientId: data.clientId,
        channelSku: data.channelSku,
        listingId: data.listingId,
        whizunikSku: data.whizunikSku,
        colour: data.colour,
        size: data.size,
        productName: data.productName,
        variant: data.variant,
        warehouse: data.warehouse,
        mrp: data.mrp,
        sellingPrice: data.sellingPrice,
        hsn: data.hsn,
        gstRate: data.gstRate,
        status: data.status ?? "Pending",
        safetyStock: data.safetyStock ?? 0,
      });
    }
    // A catalogue mapping can change while a marketplace order sits waiting.
    // Re-link pending orders that carry this (unmapped) channel SKU so the
    // warehouse sees the resolved product immediately instead of at the next sync.
    try {
      await AmazonSkuMappingService.relinkPendingOrders(data.clientId, data.channelSku);
    } catch {
      // Non-fatal: the mapping is saved; orders will be relinked on the next sync.
    }
    return mapping;
  }

  /** Re-link pending marketplace orders whose lines carry an unmapped channel SKU. */
  static async relinkPendingOrders(clientId: string, channelSku: string) {
    const index = await loadProductIndex(clientId);
    const orders = await GoodsSO.list(clientId);
    const sku = String(channelSku ?? "").trim().toUpperCase();
    if (!sku) return;
    for (const so of orders) {
      if (
        (so.channel === "Amazon" || so.channel === "Flipkart")
        && so.status === "warehouse_pending"
        && so.warehouseStatus !== "approved"
        && so.stockStatus !== "reserved"
        && Array.isArray(so.lines)
        && so.lines.some((line: any) => String(line.marketplaceSku ?? line.sku ?? "").trim().toUpperCase() === sku && !line.productId)
      ) {
        await refreshAmazonLinks(so as any, index);
      }
    }
  }

  static async updateMapping(id: string, updates: Partial<{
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
    status: "Mapped" | "Pending" | "Error";
    safetyStock: number;
  }>) {
    return await updateMapping(id, updates);
  }

  static async deleteMapping(id: string) {
    const mapping = await getMapping(id);
    if (mapping) {
      return await updateMappingStatus(mapping.id, "Error");
    }
    return null;
  }

  static async validateSku(clientId: string, amazonSku: string): Promise<{
    isMapped: boolean;
    whizunikSku?: string;
    mapping?: Awaited<ReturnType<typeof findByChannelSku>>;
    error?: string;
  }> {
    const mapping = await findByChannelSku(clientId, amazonSku);
    if (mapping && ["Mapped", "Active"].includes(mapping.status) && mapping.whizunikSku?.trim()) {
      return { isMapped: true, whizunikSku: mapping.whizunikSku, mapping };
    }
    return { isMapped: false, error: `Amazon SKU "${amazonSku}" is not mapped to a WhizUnik SKU. Manual mapping required.` };
  }

  static async getUnmappedSkus(clientId: string, amazonSkus: string[]): Promise<{
    unmapped: string[];
    mapped: Array<{ amazonSku: string; whizunikSku: string; productName: string }>;
  }> {
    const mapped: Array<{ amazonSku: string; whizunikSku: string; productName: string }> = [];
    const unmapped: string[] = [];

    for (const sku of amazonSkus) {
      const result = await this.validateSku(clientId, sku);
      if (result.isMapped && result.mapping) {
        mapped.push({
          amazonSku: result.mapping.channelSku,
          whizunikSku: result.mapping.whizunikSku,
          productName: result.mapping.productName,
        });
      } else {
        unmapped.push(sku);
      }
    }

    return { unmapped, mapped };
  }
}

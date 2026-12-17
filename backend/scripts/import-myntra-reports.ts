import { existsSync } from "node:fs";
import { resolve } from "node:path";
import XLSX from "xlsx";
import * as MyntraModel from "../src/models/marketplace-myntra.js";

type ReportRow = Record<string, unknown>;
type OrderImport = Parameters<typeof MyntraModel.saveOrder>[0];
type ReturnImport = Parameters<typeof MyntraModel.saveReturn>[0];

function option(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index < 0 ? undefined : process.argv[index + 1];
}

function text(row: ReportRow, key: string): string {
  const value = row[key];
  return value === undefined || value === null ? "" : String(value).trim();
}

function numberOrNull(row: ReportRow, key: string): number | null {
  const value = text(row, key).replace(/,/g, "");
  if (!value) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function timestamp(row: ReportRow, key: string): string {
  const value = text(row, key);
  const date = new Date(value);
  if (!value || !Number.isFinite(date.getTime())) {
    throw new Error(`Invalid or missing date in report field "${key}"`);
  }
  return date.toISOString();
}

function readCsv(path: string): ReportRow[] {
  if (!existsSync(path)) throw new Error(`Report file not found: ${path}`);
  const workbook = XLSX.readFile(path, { raw: true });
  const sheetName = workbook.SheetNames[0];
  const sheet = sheetName ? workbook.Sheets[sheetName] : undefined;
  if (!sheet) throw new Error(`Report file has no worksheet: ${path}`);
  return XLSX.utils.sheet_to_json<ReportRow>(sheet, { defval: "", raw: false });
}

function mapOrders(rows: ReportRow[]): OrderImport[] {
  const orders = new Map<string, OrderImport>();
  for (const row of rows) {
    const sellerOrderId = text(row, "seller order id");
    const orderLineId = text(row, "order line id");
    const sku = text(row, "seller sku code") || text(row, "myntra sku code");
    if (!sellerOrderId || !orderLineId || !sku) {
      throw new Error(
        "Order report has a row missing seller order ID, order line ID, or SKU",
      );
    }

    const createdAt = timestamp(row, "created on");
    const line = {
      orderLineId,
      sku,
      quantity: 1,
      status: text(row, "order status") || null,
      mrp: numberOrNull(row, "total mrp"),
      lineFinalAmount: numberOrNull(row, "final amount"),
    };
    const existing = orders.get(sellerOrderId);
    if (existing) {
      if (
        !existing.orderLines.some((entry) => entry.orderLineId === orderLineId)
      ) {
        existing.orderLines.push(line);
      }
      continue;
    }

    orders.set(sellerOrderId, {
      sellerOrderId,
      orderId: text(row, "store order id") || text(row, "order id fk") || null,
      packetId: text(row, "packet id") || text(row, "seller packet id") || null,
      warehouse:
        text(row, "seller warehouse id") || text(row, "warehouse id") || null,
      status: text(row, "order status") || "UNKNOWN",
      orderDate: createdAt,
      amountDue: numberOrNull(row, "final amount"),
      trackingNumber: text(row, "order tracking number") || null,
      courierCode: text(row, "courier code") || null,
      receiverCity: text(row, "city") || null,
      receiverState: text(row, "state") || null,
      receiverZipcode: text(row, "zipcode") || null,
      orderLines: [line],
      lastEvent: "REPORT_IMPORT",
      rawPayload: JSON.stringify({ source: "Myntra seller orders report" }),
      createdAt,
    });
  }
  return [...orders.values()];
}

function mapReturns(rows: ReportRow[]): {
  records: ReturnImport[];
  skipped: number;
} {
  const returns = new Map<string, ReturnImport>();
  let skipped = 0;
  for (const row of rows) {
    const returnId = text(row, "return_id");
    if (!returnId) {
      skipped++;
      continue;
    }
    const sellerOrderId = text(row, "seller_order_id");
    const orderLineId = text(row, "order_line_id");
    if (!sellerOrderId || !orderLineId) {
      throw new Error(
        "Return report has a return ID without seller order ID or order line ID",
      );
    }

    const existing = returns.get(returnId);
    if (existing) {
      if (!existing.orderLineIds.includes(orderLineId))
        existing.orderLineIds.push(orderLineId);
      continue;
    }

    const rto = Boolean(text(row, "order_rto_date"));
    returns.set(returnId, {
      returnKey: returnId,
      returnId,
      returnReferenceId: text(row, "exchange_id") || null,
      type: rto ? "RTO" : "CUSTOMER_RETURN",
      status: text(row, "return_status") || null,
      sellerOrderId,
      orderId: text(row, "order_id") || null,
      trackingNumber:
        text(row, "return_tracking_number") ||
        text(row, "forward_tracking_number") ||
        null,
      reason: text(row, "return_reason") || null,
      returnWarehouseCode: null,
      orderLineIds: [orderLineId],
      rawPayload: JSON.stringify({ source: "Myntra return delivery report" }),
      createdAt: timestamp(row, "return_created_date"),
    });
  }
  return { records: [...returns.values()], skipped };
}

async function mapConcurrent<T, R>(
  items: T[],
  concurrency: number,
  run: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, async () => {
      while (true) {
        const index = next++;
        if (index >= items.length) return;
        results[index] = await run(items[index]);
      }
    }),
  );
  return results;
}

async function main() {
  const ordersPath = option("orders");
  const returnsPath = option("returns");
  if (!ordersPath || !returnsPath) {
    throw new Error(
      'Usage: npm run myntra:import-reports -- --orders "<orders.csv>" --returns "<returns.csv>" [--apply]',
    );
  }

  const orderRows = readCsv(resolve(ordersPath));
  const returnRows = readCsv(resolve(returnsPath));
  const orders = mapOrders(orderRows);
  const { records: returns, skipped: returnsWithoutId } =
    mapReturns(returnRows);
  const apply = process.argv.includes("--apply");

  const orderPlan = await mapConcurrent(orders, 8, async (record) => ({
    record,
    exists: Boolean(await MyntraModel.getOrder(record.sellerOrderId)),
  }));
  const returnPlan = await mapConcurrent(returns, 8, async (record) => ({
    record,
    exists: Boolean(await MyntraModel.getReturn(record.returnKey)),
  }));
  const newOrders = orderPlan
    .filter((item) => !item.exists)
    .map((item) => item.record);
  const newReturns = returnPlan
    .filter((item) => !item.exists)
    .map((item) => item.record);

  console.log(
    JSON.stringify(
      {
        mode: apply ? "apply" : "dry-run",
        orders: {
          reportRows: orderRows.length,
          uniqueOrders: orders.length,
          alreadyPresent: orders.length - newOrders.length,
          toImport: newOrders.length,
        },
        returns: {
          reportRows: returnRows.length,
          rowsWithoutReturnId: returnsWithoutId,
          uniqueReturns: returns.length,
          alreadyPresent: returns.length - newReturns.length,
          toImport: newReturns.length,
        },
      },
      null,
      2,
    ),
  );

  if (!apply) {
    console.log(
      "Dry run only. Re-run with --apply to add missing records; existing records are left unchanged.",
    );
    return;
  }

  await mapConcurrent(newOrders, 8, async (record) =>
    MyntraModel.saveOrder(record),
  );
  await mapConcurrent(newReturns, 8, async (record) =>
    MyntraModel.saveReturn(record),
  );
  console.log(
    `Imported ${newOrders.length} orders and ${newReturns.length} returns.`,
  );
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});

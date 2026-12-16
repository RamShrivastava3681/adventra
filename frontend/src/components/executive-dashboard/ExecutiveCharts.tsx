import { useId } from "react";
import { BarChart3 } from "lucide-react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  LabelList,
  Legend,
  Line,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { fmtCompact, fmtFull, fmtPct, fmtQty } from "./dashboard-utils";
import type {
  AgeingRow,
  ChannelPoint,
  CashFlowPoint,
  DonutPoint,
  TrendPoint,
} from "./useExecutiveData";

const COLORS = {
  navy: "#142B4A",
  primary: "#2563EB",
  blue: "#60A5FA",
  blueSoft: "#93C5FD",
  green: "#16A36A",
  amber: "#E5A000",
  red: "#DC4C4C",
  grid: "#E8EDF3",
  text: "#64748B",
};

const TOP_PRODUCT_COLORS = ["#2563EB", "#3B82F6", "#60A5FA", "#93C5FD", "#BFDBFE"];

function formatValue(value: number, mode: "currency" | "number" | "percent"): string {
  if (mode === "number") return fmtQty(value);
  if (mode === "percent") return fmtPct(value);
  return fmtFull(value);
}

type TooltipEntry = {
  name?: string | number;
  value?: string | number;
  dataKey?: string | number;
  color?: string;
  fill?: string;
  payload?: Record<string, unknown>;
};

type ChartTooltipProps = {
  active?: boolean;
  payload?: TooltipEntry[];
  label?: string | number;
  format?: "currency" | "number" | "percent";
  hideLabel?: boolean;
};

function ChartTooltip({
  active,
  payload,
  label,
  format = "currency",
  hideLabel = false,
}: ChartTooltipProps) {
  if (!active || !payload?.length) return null;
  const data = payload[0]?.payload ?? {};
  return (
    <div className="min-w-[190px] rounded-xl border border-[#E8EDF3] bg-white p-3 text-xs shadow-xl">
      {!hideLabel && label ? (
        <p className="border-b border-[#EEF2F7] pb-2 font-semibold text-[#142B4A]">{label}</p>
      ) : null}
      <div className="mt-2 space-y-1.5">
        {payload.map((item, index) => {
          const entry = item.payload ?? {};
          const name = String(entry.name ?? item.name ?? "Value");
          const value = Number(entry.value ?? item.value ?? 0);
          const rawColor = entry.color ?? item.color ?? item.fill;
          const color = typeof rawColor === "string" ? rawColor : COLORS.primary;
          return (
            <div
              key={`${name}-${String(item.dataKey ?? item.name ?? index)}`}
              className="flex items-center justify-between gap-4"
            >
              <span className="flex min-w-0 items-center gap-2 text-[#64748B]">
                <span
                  className="h-2 w-2 shrink-0 rounded-full"
                  style={{ backgroundColor: color }}
                />
                <span className="truncate">{name}</span>
              </span>
              <span className="num shrink-0 font-semibold text-[#142B4A]">
                {formatValue(value, format)}
              </span>
            </div>
          );
        })}
        {data.orders !== undefined ? (
          <div className="flex items-center justify-between gap-4 border-t border-[#EEF2F7] pt-1.5 text-[#64748B]">
            <span>Orders</span>
            <span className="num font-semibold text-[#142B4A]">{fmtQty(Number(data.orders))}</span>
          </div>
        ) : null}
        {data.share !== undefined ? (
          <div className="flex items-center justify-between gap-4 text-[#64748B]">
            <span>Share</span>
            <span className="num font-semibold text-[#142B4A]">{fmtPct(Number(data.share))}</span>
          </div>
        ) : null}
        {data.units !== undefined ? (
          <div className="flex items-center justify-between gap-4 text-[#64748B]">
            <span>Units</span>
            <span className="num font-semibold text-[#142B4A]">{fmtQty(Number(data.units))}</span>
          </div>
        ) : null}
      </div>
    </div>
  );
}

export function ChartEmpty({
  title = "No data for this period",
  description = "There are no records to visualise for the selected date range.",
}: {
  title?: string;
  description?: string;
}) {
  return (
    <div className="flex h-full min-h-[180px] flex-col items-center justify-center rounded-xl border border-dashed border-[#DDE6F0] bg-[#F8FAFD] px-5 py-8 text-center">
      <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-[#DCE7F3] bg-white text-[#2563EB] shadow-sm">
        <BarChart3 className="h-4 w-4" />
      </span>
      <p className="mt-3 text-sm font-semibold text-[#142B4A]">{title}</p>
      <p className="mt-1 max-w-xs text-xs leading-relaxed text-[#64748B]">{description}</p>
    </div>
  );
}

export function Sparkline({ data, color }: { data: number[]; color: string }) {
  const gradientId = `spark-${useId().replace(/:/g, "")}`;
  const chartData = (data.length > 0 ? data : [0, 0]).map((value, index) => ({ index, value }));
  return (
    <ResponsiveContainer width="100%" height="100%">
      <AreaChart data={chartData} margin={{ top: 3, right: 0, bottom: 0, left: 0 }}>
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity={0.24} />
            <stop offset="100%" stopColor={color} stopOpacity={0.01} />
          </linearGradient>
        </defs>
        <Area
          type="monotone"
          dataKey="value"
          stroke={color}
          strokeWidth={2}
          fill={`url(#${gradientId})`}
          dot={false}
          isAnimationActive={false}
        />
      </AreaChart>
    </ResponsiveContainer>
  );
}

export function RevenueProfitChart({ data }: { data: TrendPoint[] }) {
  return (
    <div className="h-[310px] w-full">
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={data} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
          <defs>
            <linearGradient id="revenueArea" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={COLORS.primary} stopOpacity={0.26} />
              <stop offset="100%" stopColor={COLORS.primary} stopOpacity={0.02} />
            </linearGradient>
            <linearGradient id="profitArea" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={COLORS.green} stopOpacity={0.16} />
              <stop offset="100%" stopColor={COLORS.green} stopOpacity={0.01} />
            </linearGradient>
          </defs>
          <CartesianGrid vertical={false} stroke={COLORS.grid} strokeDasharray="3 3" />
          <XAxis
            dataKey="label"
            tick={{ fontSize: 11, fill: COLORS.text }}
            tickLine={false}
            axisLine={false}
            minTickGap={18}
          />
          <YAxis
            tickFormatter={(value) => fmtCompact(Number(value))}
            tick={{ fontSize: 11, fill: COLORS.text }}
            tickLine={false}
            axisLine={false}
            width={66}
          />
          <Tooltip content={<ChartTooltip />} />
          <Legend wrapperStyle={{ fontSize: 12, paddingTop: 8 }} iconType="circle" iconSize={8} />
          <Area
            type="monotone"
            dataKey="revenue"
            name="Revenue"
            stroke={COLORS.primary}
            strokeWidth={2.5}
            fill="url(#revenueArea)"
          />
          <Line
            type="monotone"
            dataKey="profit"
            name="Gross profit"
            stroke={COLORS.green}
            strokeWidth={2.5}
            dot={false}
            activeDot={{ r: 4, strokeWidth: 0 }}
          />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}

export function RevenuePurchasesChart({ data }: { data: TrendPoint[] }) {
  return (
    <div className="h-[300px] w-full">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }} barGap={5}>
          <CartesianGrid vertical={false} stroke={COLORS.grid} strokeDasharray="3 3" />
          <XAxis
            dataKey="label"
            tick={{ fontSize: 11, fill: COLORS.text }}
            tickLine={false}
            axisLine={false}
            minTickGap={14}
          />
          <YAxis
            tickFormatter={(value) => fmtCompact(Number(value))}
            tick={{ fontSize: 11, fill: COLORS.text }}
            tickLine={false}
            axisLine={false}
            width={66}
          />
          <Tooltip content={<ChartTooltip />} cursor={{ fill: "#F4F7FB" }} />
          <Legend wrapperStyle={{ fontSize: 12, paddingTop: 8 }} iconType="circle" iconSize={8} />
          <Bar
            dataKey="revenue"
            name="Revenue"
            fill={COLORS.primary}
            radius={[6, 6, 0, 0]}
            maxBarSize={38}
          />
          <Bar
            dataKey="purchases"
            name="Purchases"
            fill={COLORS.blueSoft}
            radius={[6, 6, 0, 0]}
            maxBarSize={38}
          />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

export function DonutChart({
  data,
  centerLabel,
  format = "currency",
  legendColumns = 1,
}: {
  data: DonutPoint[];
  centerLabel: string;
  format?: "currency" | "number" | "percent";
  legendColumns?: 1 | 2;
}) {
  const total = data.reduce((sum, item) => sum + item.value, 0);
  if (total <= 0) {
    return (
      <ChartEmpty
        title={
          centerLabel === "SKUs"
            ? "No inventory to display"
            : `No ${centerLabel.toLowerCase()} to display`
        }
        description="The selected period has no recorded activity for this breakdown."
      />
    );
  }

  return (
    <div>
      <div className="relative h-[214px] w-full">
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Pie
              data={data}
              dataKey="value"
              nameKey="name"
              innerRadius={58}
              outerRadius={86}
              paddingAngle={2}
              stroke="none"
              isAnimationActive={false}
            >
              {data.map((item) => (
                <Cell key={item.key} fill={item.color} />
              ))}
            </Pie>
            <Tooltip content={<ChartTooltip format={format} hideLabel />} />
          </PieChart>
        </ResponsiveContainer>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
          <span className="text-[10px] font-bold uppercase tracking-[0.14em] text-[#94A3B8]">
            {centerLabel}
          </span>
          <span className="num mt-1 text-xl font-semibold text-[#142B4A]">
            {format === "number"
              ? fmtQty(total)
              : format === "percent"
                ? fmtPct(total)
                : fmtCompact(total)}
          </span>
        </div>
      </div>
      <div className={`mt-3 grid gap-2 ${legendColumns === 2 ? "grid-cols-2" : "grid-cols-1"}`}>
        {data.map((item) => (
          <div
            key={item.key}
            className="flex items-center justify-between gap-3 rounded-lg bg-[#F8FAFD] px-2.5 py-2"
          >
            <span className="flex min-w-0 items-center gap-2 text-xs text-[#64748B]">
              <span
                className="h-2 w-2 shrink-0 rounded-full"
                style={{ backgroundColor: item.color }}
              />
              <span className="truncate">{item.name}</span>
            </span>
            <span className="shrink-0 text-right">
              <span className="num block text-xs font-semibold text-[#142B4A]">
                {format === "number" ? fmtQty(item.value) : fmtCompact(item.value)}
              </span>
              <span className="block text-[10px] text-[#94A3B8]">
                {fmtPct((item.value / total) * 100)}
              </span>
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function ChannelPerformanceChart({ data }: { data: ChannelPoint[] }) {
  const height = Math.max(190, data.length * 44 + 20);
  return (
    <div className="w-full" style={{ height }}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} layout="vertical" margin={{ top: 4, right: 64, left: 4, bottom: 4 }}>
          <XAxis type="number" hide />
          <YAxis
            type="category"
            dataKey="name"
            width={104}
            tickLine={false}
            axisLine={false}
            tick={{ fontSize: 11, fill: "#475569" }}
          />
          <Tooltip content={<ChartTooltip />} cursor={{ fill: "#F4F7FB" }} />
          <Bar dataKey="value" name="Order value" radius={[0, 6, 6, 0]} barSize={18}>
            {data.map((item) => (
              <Cell key={item.name} fill={item.color} />
            ))}
            <LabelList
              dataKey="value"
              position="right"
              formatter={(value: string | number) => fmtCompact(Number(value))}
              style={{ fontSize: 10, fill: "#475569", fontWeight: 600 }}
            />
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

export function InventoryMovementChart({
  data,
}: {
  data: Array<{ label: string; inQty: number; outQty: number; netQty: number }>;
}) {
  return (
    <div className="h-[292px] w-full">
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }} barGap={4}>
          <CartesianGrid vertical={false} stroke={COLORS.grid} strokeDasharray="3 3" />
          <XAxis
            dataKey="label"
            tick={{ fontSize: 11, fill: COLORS.text }}
            tickLine={false}
            axisLine={false}
            minTickGap={14}
          />
          <YAxis
            tickFormatter={(value) => fmtQty(Number(value))}
            tick={{ fontSize: 11, fill: COLORS.text }}
            tickLine={false}
            axisLine={false}
            width={54}
          />
          <Tooltip content={<ChartTooltip format="number" />} cursor={{ fill: "#F4F7FB" }} />
          <Legend wrapperStyle={{ fontSize: 12, paddingTop: 8 }} iconType="circle" iconSize={8} />
          <Bar
            dataKey="inQty"
            name="Stock in"
            fill={COLORS.green}
            radius={[4, 4, 0, 0]}
            maxBarSize={30}
          />
          <Bar
            dataKey="outQty"
            name="Stock out"
            fill={COLORS.amber}
            radius={[4, 4, 0, 0]}
            maxBarSize={30}
          />
          <Line
            type="monotone"
            dataKey="netQty"
            name="Net movement"
            stroke={COLORS.navy}
            strokeWidth={2}
            dot={false}
          />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}

export function WarehouseDistributionChart({
  data,
}: {
  data: Array<{ name: string; value: number; units: number }>;
}) {
  const height = Math.max(200, data.length * 48 + 24);
  return (
    <div className="w-full" style={{ height }}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} layout="vertical" margin={{ top: 4, right: 64, left: 4, bottom: 4 }}>
          <CartesianGrid horizontal={false} stroke={COLORS.grid} strokeDasharray="3 3" />
          <XAxis
            type="number"
            tickFormatter={(value) => fmtCompact(Number(value))}
            tick={{ fontSize: 10, fill: COLORS.text }}
            tickLine={false}
            axisLine={false}
          />
          <YAxis
            type="category"
            dataKey="name"
            width={106}
            tickLine={false}
            axisLine={false}
            tick={{ fontSize: 11, fill: "#475569" }}
          />
          <Tooltip content={<ChartTooltip />} cursor={{ fill: "#F4F7FB" }} />
          <Bar dataKey="value" name="Inventory value" radius={[0, 6, 6, 0]} barSize={16}>
            {data.map((item, index) => (
              <Cell key={item.name} fill={TOP_PRODUCT_COLORS[index % TOP_PRODUCT_COLORS.length]} />
            ))}
            <LabelList
              dataKey="value"
              position="right"
              formatter={(value: string | number) => fmtCompact(Number(value))}
              style={{ fontSize: 10, fill: "#475569", fontWeight: 600 }}
            />
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

export function TopProductsChart({
  data,
}: {
  data: Array<{ name: string; sku: string; revenue: number; units: number }>;
}) {
  const height = Math.max(190, data.length * 44 + 20);
  return (
    <div className="w-full" style={{ height }}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} layout="vertical" margin={{ top: 4, right: 64, left: 4, bottom: 4 }}>
          <XAxis type="number" hide />
          <YAxis
            type="category"
            dataKey="name"
            width={138}
            tickLine={false}
            axisLine={false}
            tick={{ fontSize: 11, fill: "#475569" }}
            tickFormatter={(value) =>
              String(value).length > 20 ? `${String(value).slice(0, 19)}...` : String(value)
            }
          />
          <Tooltip content={<ChartTooltip />} cursor={{ fill: "#F4F7FB" }} />
          <Bar dataKey="revenue" name="Revenue" radius={[0, 6, 6, 0]} barSize={18}>
            {data.map((item, index) => (
              <Cell
                key={`${item.sku}-${index}`}
                fill={TOP_PRODUCT_COLORS[index % TOP_PRODUCT_COLORS.length]}
              />
            ))}
            <LabelList
              dataKey="revenue"
              position="right"
              formatter={(value: string | number) => fmtCompact(Number(value))}
              style={{ fontSize: 10, fill: "#475569", fontWeight: 600 }}
            />
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

export function ReceivablesAgeingChart({
  rows,
  bucketDefs,
}: {
  rows: AgeingRow[];
  bucketDefs: ReadonlyArray<{ key: string; name: string; color: string }>;
}) {
  const height = Math.max(210, rows.length * 46 + 30);
  return (
    <div className="w-full" style={{ height }}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={rows} layout="vertical" margin={{ top: 4, right: 20, left: 4, bottom: 8 }}>
          <CartesianGrid horizontal={false} stroke={COLORS.grid} strokeDasharray="3 3" />
          <XAxis
            type="number"
            tickFormatter={(value) => fmtCompact(Number(value))}
            tick={{ fontSize: 10, fill: COLORS.text }}
            tickLine={false}
            axisLine={false}
          />
          <YAxis
            type="category"
            dataKey="name"
            width={116}
            tickLine={false}
            axisLine={false}
            tick={{ fontSize: 11, fill: "#475569" }}
            tickFormatter={(value) =>
              String(value).length > 17 ? `${String(value).slice(0, 16)}...` : String(value)
            }
          />
          <Tooltip content={<ChartTooltip />} cursor={{ fill: "#F4F7FB" }} />
          <Legend wrapperStyle={{ fontSize: 11, paddingTop: 8 }} iconType="circle" iconSize={7} />
          {bucketDefs.map((bucket, index) => (
            <Bar
              key={bucket.key}
              dataKey={bucket.key}
              name={bucket.name}
              stackId="ageing"
              fill={bucket.color}
              barSize={18}
              radius={index === bucketDefs.length - 1 ? [0, 6, 6, 0] : [0, 0, 0, 0]}
            />
          ))}
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

export function CashFlowChart({ data }: { data: CashFlowPoint[] }) {
  return (
    <div className="h-[310px] w-full">
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={data} margin={{ top: 8, right: 10, left: 0, bottom: 0 }}>
          <defs>
            <linearGradient id="cashInArea" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={COLORS.green} stopOpacity={0.22} />
              <stop offset="100%" stopColor={COLORS.green} stopOpacity={0.01} />
            </linearGradient>
            <linearGradient id="cashOutArea" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={COLORS.red} stopOpacity={0.16} />
              <stop offset="100%" stopColor={COLORS.red} stopOpacity={0.01} />
            </linearGradient>
          </defs>
          <CartesianGrid vertical={false} stroke={COLORS.grid} strokeDasharray="3 3" />
          <XAxis
            dataKey="label"
            tick={{ fontSize: 11, fill: COLORS.text }}
            tickLine={false}
            axisLine={false}
            minTickGap={16}
          />
          <YAxis
            tickFormatter={(value) => fmtCompact(Number(value))}
            tick={{ fontSize: 11, fill: COLORS.text }}
            tickLine={false}
            axisLine={false}
            width={66}
          />
          <Tooltip content={<ChartTooltip />} />
          <Legend wrapperStyle={{ fontSize: 12, paddingTop: 8 }} iconType="circle" iconSize={8} />
          <Area
            type="monotone"
            dataKey="received"
            name="Money received"
            stroke={COLORS.green}
            strokeWidth={2.25}
            fill="url(#cashInArea)"
          />
          <Area
            type="monotone"
            dataKey="paid"
            name="Money paid"
            stroke={COLORS.red}
            strokeWidth={2.25}
            fill="url(#cashOutArea)"
          />
          <Line
            type="monotone"
            dataKey="net"
            name="Net cash movement"
            stroke={COLORS.navy}
            strokeWidth={2.5}
            dot={false}
            activeDot={{ r: 4, strokeWidth: 0 }}
          />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}

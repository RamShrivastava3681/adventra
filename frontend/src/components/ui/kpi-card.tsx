import type { ReactNode } from "react";
import { KpiCard as Card, type KpiTone } from "@/components/kpi-card";

/** Clickable KPI tile used by the marketplace dashboards. */
export function KpiCard({
  id,
  title,
  subtitle,
  value,
  icon,
  color = "#6366f1",
  onClick,
  className,
}: {
  id?: string;
  title: string;
  subtitle?: string;
  value: ReactNode;
  icon?: ReactNode;
  color?: string;
  onClick?: () => void;
  className?: string;
}) {
  return (
    <Card
      id={id}
      label={title}
      hint={subtitle}
      value={value}
      icon={icon}
      tone={toneOf(color)}
      onClick={onClick}
      className={className}
    />
  );
}

/** Marketplace pages still pass a hex colour; map it to the nearest card tone. */
function toneOf(hex: string): KpiTone {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  if (Math.max(r, g, b) - Math.min(r, g, b) < 60) return "neutral";
  if (r > 180 && g > 90 && b < 100) return "amber";
  if (r > 180 && g < 110) return "red";
  if (g >= b && g > r) return "green";
  return r > 110 ? "violet" : "blue";
}

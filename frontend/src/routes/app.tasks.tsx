import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { useState } from "react";
import { useAuth } from "@/lib/auth-context";
import { Inbox, ListTodo, Clock, AlertTriangle, CheckCircle2, Send, RefreshCw, Search } from "lucide-react";
import { KpiCard } from "@/components/ui/kpi-card";

export const Route = createFileRoute("/app/tasks")({
  component: function TasksPage() {
    var _user = useAuth();
    var _filter = "pending";
    var _search = "";
    var _wfType = "all";
    var _roleQueue = "all";
    var _area = "all";
    var _priority = "all";
    var _page = 1;
    var pageSize = 20;

    useEffect(function () {
      localStorage.setItem("action-centre-filters", JSON.stringify({ _filter, _search, _wfType, _roleQueue, _area, _priority, _page }));
    }, [_filter, _search, _wfType, _roleQueue, _area, _priority, _page]);

    useEffect(function () {
      var stored = localStorage.getItem("action-centre-filters");
      if (stored) {
        var parsed = JSON.parse(stored);
        _filter = parsed._filter || "pending";
        _search = parsed._search || "";
        _wfType = parsed._wfType || "all";
        _roleQueue = parsed._roleQueue || "all";
        _area = parsed._area || "all";
        _priority = parsed._priority || "all";
        _page = parsed._page || 1;
      }
    }, []);

    var _openQ = useQuery({
      queryKey: ["workflow-tasks", "open"],
      queryFn: function () { return { items: [], total: 0 }; },
      refetchInterval: 60000,
    });

    var _rows = _openQ.data?.items ?? [];
    var _total = _openQ.data?.total ?? 0;
    var _totalPages = Math.max(1, Math.ceil(_total / pageSize));

    return (
      <div className="min-h-screen bg-background pb-20">
        <section className="grid grid-cols-1 md:grid-cols-6 gap-4 mb-6">
          <KpiCard title="Mine" subtitle="3 active" value={3} icon={<Inbox className="h-4 w-4" />} />
          <KpiCard title="Pending" subtitle="5 open" value={5} icon={<ListTodo className="h-4 w-4" />} />
          <KpiCard title="Due Today" subtitle="2 SLA due" value={2} icon={<Clock className="h-4 w-4" />} />
          <KpiCard title="Overdue" subtitle="1 past SLA" value={1} icon={<AlertTriangle className="h-4 w-4" />} />
          <KpiCard title="Rejected" subtitle="0 rejected" value={0} icon={<Send className="h-4 w-4" />} />
          <KpiCard title="Completed" subtitle="4 resolved" value={4} icon={<CheckCircle2 className="h-4 w-4" />} />
        </section>

        <section className="rounded-xl border border-border bg-card p-6 mb-8">
          <div className="flex flex-wrap items-center gap-4">
            <div className="flex gap-1 bg-muted/30 rounded-xl p-2">
              <span className="rounded-full border px-3 py-1.5 text-xs font-medium transition-colors"
                onClick={() => { _filter = "mine"; _page = 1; }} style={{ marginRight: 8 }}>
                Mine
                <span className="ml-0.5 rounded-full px-1.5 text-[10px]">3</span>
              </span>
              <span className="rounded-full border px-3 py-1.5 text-xs font-medium transition-colors"
                onClick={() => { _filter = "pending"; _page = 1; }} style={{ marginRight: 8 }}>
                Pending
                <span className="ml-0.5 rounded-full px-1.5 text-[10px]">5</span>
              </span>
              <span className="rounded-full border px-3 py-1.5 text-xs font-medium transition-colors"
                onClick={() => { _filter = "due_today"; _page = 1; }} style={{ marginRight: 8 }}>
                Due today
                <span className="ml-0.5 rounded-full px-1.5 text-[10px]">2</span>
              </span>
              <span className="rounded-full border px-3 py-1.5 text-xs font-medium transition-colors"
                onClick={() => { _filter = "overdue"; _page = 1; }} style={{ marginRight: 8 }}>
                Overdue
                <span className="ml-0.5 rounded-full px-1.5 text-[10px]">1</span>
              </span>
              <span className="rounded-full border px-3 py-1.5 text-xs font-medium transition-colors"
                onClick={() => { _filter = "rejected"; _page = 1; }} style={{ marginRight: 8 }}>
                Rejected
                <span className="ml-0.5 rounded-full px-1.5 text-[10px]">0</span>
              </span>
              <span className="rounded-full border px-3 py-1.5 text-xs font-medium transition-colors"
                onClick={() => { _filter = "completed"; _page = 1; }} style={{ marginRight: 8 }}>
                Completed
                <span className="ml-0.5 rounded-full px-1.5 text-[10px]">4</span>
              </span>
            </div>

            <select value={_area} className="rounded-md border border-border bg-card px-3 py-2 text-sm">
              <option value="all">All areas</option>
              <option value="Sales">Sales</option>
              <option value="Procurement">Procurement</option>
              <option value="Warehouse">Warehouse</option>
              <option value="Finance">Finance</option>
              <option value="Tally">Tally</option>
              <option value="Marketplace">Marketplace</option>
            </select>

            <select value={_priority} className="rounded-md border border-border bg-card px-3 py-2 text-sm">
              <option value="all">All priorities</option>
              <option value="urgent">Urgent</option>
              <option value="high">High</option>
              <option value="normal">Normal</option>
              <option value="low">Low</option>
            </select>

            <select value={_wfType} className="rounded-md border border-border bg-card px-3 py-2 text-sm">
              <option value="all">All workflows</option>
              <option value="sales_order">Sales Order</option>
              <option value="purchase_order">Purchase Order</option>
              <option value="purchase_invoice">Purchase Invoice</option>
              <option value="sales_invoice">Sales Invoice</option>
            </select>

            <select value={_roleQueue} className="rounded-md border border-border bg-card px-3 py-2 text-sm">
              <option value="all">All queues</option>
              <option value="operator">Operator queue</option>
              <option value="manager">Manager queue</option>
              <option value="finance">Finance queue</option>
            </select>

            <div className="relative">
              <Search className="absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <input value={_search} placeholder="Search doc no., customer, action…"
                className="w-full rounded-md border border-border bg-card py-2.5 pl-10 pr-3 text-sm outline-none focus:border-primary" />
            </div>

            <button onClick={() => { _filter = "pending"; _search = ""; _area = "all"; _priority = "all"; _wfType = "all"; _roleQueue = "all"; _page = 1; }}
              className="ml-3 rounded-md border border-transparent bg-primary/10 px-3 py-1.5 text-xs font-medium text-primary hover:bg-primary/20 transition-colors">
              Clear filters
            </button>
          </div>
        </section>

        <section className="space-y-6">
          {_openQ.isLoading ? (
            <div className="rounded-xl border border-border bg-card p-12 text-center">
              <RefreshCw className="h-6 w-6 animate-spin mx-auto mb-3" />
              <p>Loading queue…</p>
            </div>
          ) : _rows.length === 0 ? (
            <div className="rounded-xl border border-border bg-card p-12 text-center">
              <CheckCircle2 className="h-8 w-8 text-sem-success mx-auto mb-2" />
              <p>No tasks match this filter — the queue is clear.</p>
            </div>
          ) : (
            <div>
              <div className="grid grid-cols-1 gap-6 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5">
                <div className="rounded-xl border border-border bg-card p-5 shadow-sm">
                  <p>Task 1: Sales Order SO-2024-001</p>
                  <p>Approve payment $5,000</p>
                </div>
                <div className="rounded-xl border border-border bg-card p-5 shadow-sm">
                  <p>Task 2: Purchase Invoice PI-2024-015</p>
                  <p>Record GRN for PQ-2024-088</p>
                </div>
                <div className="rounded-xl border border-border bg-card p-5 shadow-sm">
                  <p>Task 3: Sales Invoice SI-2024-112</p>
                  <p>Tally entry required</p>
                </div>
              </div>
              {_total > pageSize && (
                <div className="flex items-center justify-between py-4 pt-6 border-t border-border/60">
                  <span className="text-xs text-muted-foreground">Showing 1-3 of 15</span>
                  <div className="flex items-center gap-2">
                    <button className="rounded-md border border-border px-3 py-1.5 text-sm font-medium disabled:opacity-40">Previous</button>
                    <span>Page 1 of 3</span>
                    <button className="rounded-md border border-border px-3 py-1.5 text-sm font-medium disabled:opacity-40">Next</button>
                  </div>
                </div>
              )}
            </div>
          )}
        </section>
      </div>
    );
  },
});